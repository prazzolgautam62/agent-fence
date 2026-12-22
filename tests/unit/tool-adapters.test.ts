import { describe, expect, it, vi } from "vitest";
import { guardToolExecute, type ToolExecuteOptions } from "../../src/ai-sdk/index.js";
import type { Principal, Resource } from "../../src/index.js";
import { guardMcpTool } from "../../src/mcp/index.js";
import { cfo, hr, requester, setup } from "../approval-fixtures.js";
import { TENANT_A } from "../fixtures.js";

interface Extra {
  readonly user?: Principal;
}
interface PayrollArgs {
  readonly month: string;
  readonly total: number;
  readonly approvalId?: string;
}

const payroll = (args: PayrollArgs): Resource => ({ type: "payroll", id: args.month, tenantId: TENANT_A });
const fromExtra = (extra: Extra): Principal => {
  if (extra.user === undefined) throw new Error("not authenticated");
  return extra.user;
};

function payrollTool(guard: ReturnType<typeof setup>["guard"], handler = vi.fn((input: unknown) => ({ ran: input }))) {
  const tool = guardMcpTool(
    {
      guard,
      action: "payroll.run",
      principal: fromExtra,
      resource: payroll,
      input: ({ approvalId, ...rest }: PayrollArgs) => rest,
      approvalId: (args) => args.approvalId,
    },
    handler,
  );
  return { tool, handler };
}

const args: PayrollArgs = { month: "2026-12", total: 1000 };

describe("guardMcpTool", () => {
  it("runs an allowed call with a frozen copy of the input and the extra", async () => {
    const { guard } = setup();
    const handler = vi.fn((input: unknown, extra: Extra) => ({ content: [{ type: "text" as const, text: JSON.stringify({ input, extra }) }] }));
    const tool = guardMcpTool(
      { guard, action: "employee.read", principal: fromExtra, resource: () => ({ type: "employee", id: "e1", tenantId: TENANT_A }) },
      handler,
    );
    const callArgs = { id: "e1" };
    const extra = { user: hr };
    const result = await tool(callArgs, extra);
    expect(result).toEqual({ content: [{ type: "text", text: JSON.stringify({ input: callArgs, extra }) }] });
    const [input, seenExtra]: [unknown, unknown] = handler.mock.calls[0] ?? [undefined, undefined];
    expect(input).toEqual(callArgs);
    expect(input).not.toBe(callArgs);
    expect(Object.isFrozen(input)).toBe(true);
    expect(seenExtra).toBe(extra);
  });

  it("returns an error result for a denied call", async () => {
    const { guard } = setup();
    const handler = vi.fn(() => "ran");
    const tool = guardMcpTool(
      { guard, action: "employee.delete", principal: fromExtra, resource: () => ({ type: "employee", id: "e1", tenantId: TENANT_A }) },
      handler,
    );
    const result = await tool({}, { user: hr });
    expect(result).toEqual({
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ status: "blocked", effect: "deny", reason: "denied_by_policy", message: "This call is not allowed. Do not retry it." }) }],
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("requests approval, then runs once the approval id comes back", async () => {
    const helpers = setup();
    const { tool, handler } = payrollTool(helpers.guard);
    const pending = await tool(args, { user: requester });
    expect(pending).toMatchObject({ isError: true });
    const body = JSON.parse((pending as { content: [{ text: string }] }).content[0].text) as { status: string; approvalId: string };
    expect(body.status).toBe("approval_pending");
    // The approval binds the input without the approvalId field.
    expect(helpers.store.records()[0]?.input).toBe(JSON.stringify({ month: "2026-12", total: 1000 }));

    await helpers.guard.decideApproval({ approvalId: body.approvalId, approver: cfo, outcome: "approve" });
    const result = await tool({ ...args, approvalId: body.approvalId }, { user: requester });
    expect(result).toEqual({ ran: { month: "2026-12", total: 1000 } });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("never lets the approver's identity come from the arguments", async () => {
    const helpers = setup();
    const { tool } = payrollTool(helpers.guard);
    // A model claiming to be the CFO in the arguments changes nothing: identity comes from extra.
    const result = await tool({ ...args, approver: "cfo_1" } as PayrollArgs, { user: requester });
    expect(JSON.stringify(result)).toContain("approval_pending");
  });

  it("rejects when the principal cannot be resolved, without running", async () => {
    const helpers = setup();
    const { tool, handler } = payrollTool(helpers.guard);
    await expect(tool(args, {})).rejects.toThrow("not authenticated");
    expect(handler).not.toHaveBeenCalled();
    expect(helpers.audit.events()).toEqual([]);
  });

  it("awaits async principal and resource functions", async () => {
    const { guard } = setup();
    const tool = guardMcpTool(
      {
        guard,
        action: "employee.read",
        principal: () => Promise.resolve(hr),
        resource: () => Promise.resolve({ type: "employee", id: "e1", tenantId: TENANT_A }),
      },
      () => "ok",
    );
    await expect(tool({}, undefined)).resolves.toBe("ok");
  });

  it("reads each option once, when wrapping", () => {
    const { guard } = setup();
    const reads: string[] = [];
    const options = Object.fromEntries(
      Object.entries({ guard, action: "employee.read", principal: () => hr, resource: payroll, input: (a: unknown) => a, approvalId: () => undefined }),
    );
    const spied = new Proxy(options, {
      get(target, key: string) {
        reads.push(key);
        return target[key] as unknown;
      },
    });
    guardMcpTool(spied as never, () => undefined);
    // A getter on the options object runs once per key, so a value cannot change after it is checked.
    expect(reads.toSorted()).toEqual(["action", "approvalId", "guard", "input", "principal", "resource"]);
  });

  it.each([
    ["no options", undefined, /requires an options object/],
    ["no guard", { action: "a.b", principal: () => hr, resource: payroll }, /requires a guard/],
    ["no action", { action: "", principal: () => hr, resource: payroll }, /requires an "action" string/],
    ["no principal", { action: "a.b", resource: payroll }, /requires a "principal" function/],
    ["no resource", { action: "a.b", principal: () => hr }, /requires a "resource" function/],
    ["a non-function input", { action: "a.b", principal: () => hr, resource: payroll, input: {} }, /"input" must be a function/],
    ["a non-function approvalId", { action: "a.b", principal: () => hr, resource: payroll, approvalId: "x" }, /"approvalId" must be a function/],
  ])("throws a TypeError for %s", (_label, options, message) => {
    const { guard } = setup();
    const withGuard = options === undefined || _label === "no guard" ? options : { guard, ...options };
    expect(() => guardMcpTool(withGuard as never, () => undefined)).toThrow(message);
    expect(() => guardToolExecute(withGuard as never, () => undefined)).toThrow(message);
  });

  it("throws a TypeError without a handler", () => {
    const { guard } = setup();
    const options = { guard, action: "a.b", principal: () => hr, resource: payroll };
    expect(() => guardMcpTool(options, undefined as never)).toThrow(/guardMcpTool\(\) requires a handler function/);
    expect(() => guardToolExecute(options, undefined as never)).toThrow(/guardToolExecute\(\) requires a handler function/);
  });
});

type CallOptions = ToolExecuteOptions & { readonly context: { readonly user: Principal } };

describe("guardToolExecute", () => {
  const callOptions = (user: Principal): CallOptions => ({
    toolCallId: "call_1",
    context: { user },
  });

  it("returns the tool's value when allowed and the blocked outcome otherwise", async () => {
    const { guard } = setup();
    const execute = guardToolExecute(
      {
        guard,
        action: "employee.read",
        principal: (options: CallOptions) => options.context.user,
        resource: (input: { id: string }) => ({ type: "employee", id: input.id, tenantId: TENANT_A }),
      },
      (input, options) => ({ read: input.id, call: options.toolCallId }),
    );
    await expect(execute({ id: "e1" }, callOptions(hr))).resolves.toEqual({ read: "e1", call: "call_1" });
    await expect(execute({ id: "e1" }, callOptions(requester))).resolves.toEqual({
      status: "blocked",
      effect: "deny",
      reason: "no_matching_policy",
      message: "This call is not allowed. Do not retry it.",
    });
  });

  it("returns approval_pending as the tool output", async () => {
    const helpers = setup();
    const execute = guardToolExecute(
      {
        guard: helpers.guard,
        action: "payroll.run",
        principal: (options: CallOptions) => options.context.user,
        resource: payroll,
        input: ({ approvalId, ...rest }: PayrollArgs) => rest,
        approvalId: (input) => input.approvalId,
      },
      () => "paid",
    );
    const pending = await execute(args, callOptions(requester));
    expect(pending).toMatchObject({ status: "approval_pending", approvalId: helpers.store.records()[0]?.id });
    const approvalId = (pending as { approvalId: string }).approvalId;
    await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
    await expect(execute({ ...args, approvalId }, callOptions(requester))).resolves.toBe("paid");
  });
});
