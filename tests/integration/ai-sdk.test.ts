import { generateText, stepCountIs, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { generateText as generateTextV6, stepCountIs as stepCountIsV6, tool as toolV6 } from "ai-v6";
import { MockLanguageModelV3 } from "ai-v6/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { guardToolExecute } from "../../src/ai-sdk/index.js";
import type { Principal } from "../../src/index.js";
import { cfo, hr, requester, setup } from "../approval-fixtures.js";
import { TENANT_A } from "../fixtures.js";

type Helpers = ReturnType<typeof setup>;

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** One scripted model turn that calls `toolName` with `input`, then one that answers in text. */
function script(toolName: string, input: unknown) {
  return [
    {
      content: [{ type: "tool-call" as const, toolCallId: "call_1", toolName, input: JSON.stringify(input) }],
      finishReason: { unified: "tool-calls" as const, raw: undefined },
      usage,
      warnings: [],
    },
    {
      content: [{ type: "text" as const, text: "done" }],
      finishReason: { unified: "stop" as const, raw: undefined },
      usage,
      warnings: [],
    },
  ];
}

const payrollInput = z.object({ month: z.string(), total: z.number(), approvalId: z.string().optional() });
const pay = vi.fn((input: { month: string; total: number }) => ({ paid: input.total }));

/** Runs one agent turn with AI SDK v7 as `user`, and returns the tool's output. */
async function turnV7(helpers: Helpers, user: Principal, toolName: string, input: unknown): Promise<unknown> {
  const tools = {
    readEmployee: tool({
      description: "Read an employee record",
      inputSchema: z.object({ id: z.string() }),
      contextSchema: z.object({ user: z.custom<Principal>() }),
      execute: guardToolExecute(
        {
          guard: helpers.guard,
          action: "employee.read",
          principal: (options) => options.context.user,
          resource: (args) => ({ type: "employee", id: args.id, tenantId: TENANT_A }),
        },
        (args) => ({ id: args.id, name: "Ada" }),
      ),
    }),
    runPayroll: tool({
      description: "Run payroll for a month",
      inputSchema: payrollInput,
      contextSchema: z.object({ user: z.custom<Principal>() }),
      execute: guardToolExecute(
        {
          guard: helpers.guard,
          action: "payroll.run",
          principal: (options) => options.context.user,
          resource: (args) => ({ type: "payroll", id: args.month, tenantId: TENANT_A }),
          input: ({ approvalId, ...rest }) => rest,
          approvalId: (args) => args.approvalId,
        },
        pay,
      ),
    }),
  };
  const model = new MockLanguageModelV4({ doGenerate: script(toolName, input) });
  const result = await generateText({
    model,
    tools,
    prompt: "go",
    stopWhen: stepCountIs(3),
    toolsContext: { readEmployee: { user }, runPayroll: { user } },
  });
  const step = result.steps[0];
  const output = step?.content.find((part) => part.type === "tool-result");
  return output?.output;
}

/** The same agent turn with AI SDK v6, where the principal comes from `experimental_context`. */
async function turnV6(helpers: Helpers, user: Principal, toolName: string, input: unknown): Promise<unknown> {
  const principal = (options: { experimental_context?: unknown }) => (options.experimental_context as { user: Principal }).user;
  const tools = {
    readEmployee: toolV6({
      description: "Read an employee record",
      inputSchema: z.object({ id: z.string() }),
      execute: guardToolExecute(
        {
          guard: helpers.guard,
          action: "employee.read",
          principal,
          resource: (args: { id: string }) => ({ type: "employee", id: args.id, tenantId: TENANT_A }),
        },
        (args) => ({ id: args.id, name: "Ada" }),
      ),
    }),
    runPayroll: toolV6({
      description: "Run payroll for a month",
      inputSchema: payrollInput,
      execute: guardToolExecute(
        {
          guard: helpers.guard,
          action: "payroll.run",
          principal,
          resource: (args: z.infer<typeof payrollInput>) => ({ type: "payroll", id: args.month, tenantId: TENANT_A }),
          input: ({ approvalId, ...rest }: z.infer<typeof payrollInput>) => rest,
          approvalId: (args) => args.approvalId,
        },
        pay,
      ),
    }),
  };
  const model = new MockLanguageModelV3({ doGenerate: script(toolName, input) });
  const result = await generateTextV6({
    model,
    tools,
    prompt: "go",
    stopWhen: stepCountIsV6(3),
    experimental_context: { user },
  });
  const output = result.steps[0]?.content.find((part) => part.type === "tool-result");
  return output?.output;
}

describe.each([
  ["v7", turnV7],
  ["v6", turnV6],
])("AI SDK %s", (_version, turn) => {
  it("returns the tool's output for an allowed call", async () => {
    const helpers = setup();
    await expect(turn(helpers, hr, "readEmployee", { id: "e1" })).resolves.toEqual({ id: "e1", name: "Ada" });
  });

  it("returns a blocked outcome the model can read", async () => {
    const helpers = setup();
    await expect(turn(helpers, requester, "readEmployee", { id: "e1" })).resolves.toMatchObject({
      status: "blocked",
      effect: "deny",
      reason: "no_matching_policy",
    });
  });

  it("requests approval, then runs the approved call exactly once", async () => {
    const helpers = setup();
    pay.mockClear();
    const args = { month: "2026-12", total: 1000 };
    const pending = (await turn(helpers, requester, "runPayroll", args)) as { status: string; approvalId: string };
    expect(pending.status).toBe("approval_pending");
    expect(pay).not.toHaveBeenCalled();

    await helpers.guard.decideApproval({ approvalId: pending.approvalId, approver: cfo, outcome: "approve" });
    await expect(turn(helpers, requester, "runPayroll", { ...args, approvalId: pending.approvalId })).resolves.toEqual({
      paid: 1000,
    });
    await expect(turn(helpers, requester, "runPayroll", { ...args, approvalId: pending.approvalId })).resolves.toMatchObject({
      reason: "approval_consumed",
    });
    expect(pay).toHaveBeenCalledTimes(1);
  });

  it("does not run an approval for different arguments", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    await expect(
      turn(helpers, requester, "runPayroll", { month: "2026-12", total: 999_999, approvalId }),
    ).resolves.toMatchObject({ reason: "approval_binding_mismatch" });
  });
});
