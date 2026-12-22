import { Client as ClientV2 } from "@modelcontextprotocol/client";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport as TransportV1 } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer as ServerV1 } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport as TransportV2, McpServer as ServerV2 } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Principal } from "../../src/index.js";
import { guardMcpTool } from "../../src/mcp/index.js";
import { cfo, hr, requester, setup } from "../approval-fixtures.js";
import { TENANT_A } from "../fixtures.js";

/** A fake token directory. Tokens are test strings, not credentials. */
const USERS: Readonly<Record<string, Principal>> = { "token-hr": hr, "token-finance": requester, "token-cfo": cfo };

function principalFromToken(authInfo: { token: string } | undefined): Principal {
  const user = authInfo === undefined ? undefined : USERS[authInfo.token];
  if (user === undefined) throw new Error("not authenticated");
  return user;
}

const payrollShape = { month: z.string(), total: z.number(), approvalId: z.string().optional() };
type Helpers = ReturnType<typeof setup>;

interface Connected {
  call: (name: string, args: Record<string, unknown>) => Promise<{ isError?: boolean; content: unknown; structuredContent?: unknown }>;
  close: () => Promise<void>;
}

const pay = vi.fn((input: { month: string; total: number }) => ({
  content: [{ type: "text" as const, text: `paid ${String(input.total)} for ${input.month}` }],
  structuredContent: { paid: input.total },
}));

function registerV1(helpers: Helpers): ServerV1 {
  const server = new ServerV1({ name: "payroll", version: "1.0.0" });
  server.registerTool(
    "read_employee",
    { inputSchema: { id: z.string() } },
    guardMcpTool(
      {
        guard: helpers.guard,
        action: "employee.read",
        principal: (extra) => principalFromToken(extra.authInfo),
        resource: (args) => ({ type: "employee", id: args.id, tenantId: TENANT_A }),
      },
      (input) => ({ content: [{ type: "text", text: `employee ${input.id}` }] }),
    ),
  );
  server.registerTool(
    "delete_employee",
    { inputSchema: { id: z.string() } },
    guardMcpTool(
      {
        guard: helpers.guard,
        action: "employee.delete",
        principal: (extra) => principalFromToken(extra.authInfo),
        resource: (args) => ({ type: "employee", id: args.id, tenantId: TENANT_A }),
      },
      () => ({ content: [{ type: "text", text: "deleted" }] }),
    ),
  );
  server.registerTool(
    "run_payroll",
    { inputSchema: payrollShape, outputSchema: { paid: z.number() } },
    guardMcpTool(
      {
        guard: helpers.guard,
        action: "payroll.run",
        principal: (extra) => principalFromToken(extra.authInfo),
        resource: (args) => ({ type: "payroll", id: args.month, tenantId: TENANT_A }),
        input: ({ approvalId, ...rest }) => rest,
        approvalId: (args) => args.approvalId,
      },
      pay,
    ),
  );
  return server;
}

function registerV2(helpers: Helpers): ServerV2 {
  const server = new ServerV2({ name: "payroll", version: "1.0.0" });
  server.registerTool(
    "read_employee",
    { inputSchema: z.object({ id: z.string() }) },
    guardMcpTool(
      {
        guard: helpers.guard,
        action: "employee.read",
        principal: (ctx) => principalFromToken(ctx.http?.authInfo),
        resource: (args) => ({ type: "employee", id: args.id, tenantId: TENANT_A }),
      },
      (input) => ({ content: [{ type: "text", text: `employee ${input.id}` }] }),
    ),
  );
  server.registerTool(
    "delete_employee",
    { inputSchema: z.object({ id: z.string() }) },
    guardMcpTool(
      {
        guard: helpers.guard,
        action: "employee.delete",
        principal: (ctx) => principalFromToken(ctx.http?.authInfo),
        resource: (args) => ({ type: "employee", id: args.id, tenantId: TENANT_A }),
      },
      () => ({ content: [{ type: "text", text: "deleted" }] }),
    ),
  );
  server.registerTool(
    "run_payroll",
    { inputSchema: z.object(payrollShape), outputSchema: z.object({ paid: z.number() }) },
    guardMcpTool(
      {
        guard: helpers.guard,
        action: "payroll.run",
        principal: (ctx) => principalFromToken(ctx.http?.authInfo),
        resource: (args) => ({ type: "payroll", id: args.month, tenantId: TENANT_A }),
        input: ({ approvalId, ...rest }) => rest,
        approvalId: (args) => args.approvalId,
      },
      pay,
    ),
  );
  return server;
}

/** Connects a client in process; every request carries `token` as if set by auth middleware. */
async function connectV1(helpers: Helpers, token: string | undefined): Promise<Connected> {
  const [clientTransport, serverTransport] = TransportV1.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) =>
    send(message, token === undefined ? options : { ...options, authInfo: { token, clientId: "agent", scopes: [] } });
  const client = new ClientV1({ name: "agent", version: "1.0.0" });
  await Promise.all([registerV1(helpers).connect(serverTransport), client.connect(clientTransport)]);
  return {
    call: async (name, args) => (await client.callTool({ name, arguments: args })) as Awaited<ReturnType<Connected["call"]>>,
    close: () => client.close(),
  };
}

async function connectV2(helpers: Helpers, token: string | undefined): Promise<Connected> {
  const [clientTransport, serverTransport] = TransportV2.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) =>
    send(message, token === undefined ? options : { ...options, authInfo: { token, clientId: "agent", scopes: [] } });
  const client = new ClientV2({ name: "agent", version: "1.0.0" });
  await Promise.all([registerV2(helpers).connect(serverTransport), client.connect(clientTransport)]);
  return {
    call: async (name, args) => (await client.callTool({ name, arguments: args })) as Awaited<ReturnType<Connected["call"]>>,
    close: () => client.close(),
  };
}

function body(result: { content: unknown }): Record<string, unknown> {
  const [first] = result.content as [{ type: string; text: string }];
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe.each([
  ["v1 (@modelcontextprotocol/sdk)", connectV1],
  ["v2 (@modelcontextprotocol/server)", connectV2],
])("MCP SDK %s", (_version, connect) => {
  async function session(helpers: Helpers, token: string | undefined, use: (agent: Connected) => Promise<void>) {
    const agent = await connect(helpers, token);
    try {
      await use(agent);
    } finally {
      await agent.close();
    }
  }

  it("runs an allowed tool call", async () => {
    const helpers = setup();
    await session(helpers, "token-hr", async (agent) => {
      const result = await agent.call("read_employee", { id: "e1" });
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: "text", text: "employee e1" }]);
    });
    expect(helpers.audit.events().map((event) => event.type)).toEqual(["decision", "execution.succeeded"]);
  });

  it("returns a denied call as an error result the model can read", async () => {
    const helpers = setup();
    await session(helpers, "token-hr", async (agent) => {
      const result = await agent.call("delete_employee", { id: "e1" });
      expect(result.isError).toBe(true);
      expect(body(result)).toMatchObject({ status: "blocked", effect: "deny", reason: "denied_by_policy" });
    });
  });

  it("fails closed when the caller is not authenticated", async () => {
    const helpers = setup();
    await session(helpers, undefined, async (agent) => {
      const result = await agent.call("read_employee", { id: "e1" });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("not authenticated");
    });
    expect(helpers.audit.events()).toEqual([]);
  });

  it("requests approval, then runs the approved call exactly once", async () => {
    const helpers = setup();
    pay.mockClear();
    await session(helpers, "token-finance", async (agent) => {
      const args = { month: "2026-12", total: 1000 };
      const pending = await agent.call("run_payroll", args);
      // isError skips the output schema, which a pending result does not match.
      expect(pending.isError).toBe(true);
      const { status, approvalId } = body(pending) as { status: string; approvalId: string };
      expect(status).toBe("approval_pending");

      // The model retrying before approval gets told to wait.
      expect(body(await agent.call("run_payroll", { ...args, approvalId }))).toMatchObject({ reason: "approval_pending" });

      // An authorized person approves outside the agent session.
      await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });

      // Changed arguments do not match the approval.
      const changed = await agent.call("run_payroll", { ...args, total: 999_999, approvalId });
      expect(body(changed)).toMatchObject({ reason: "approval_binding_mismatch" });

      const ran = await agent.call("run_payroll", { ...args, approvalId });
      expect(ran.isError).not.toBe(true);
      expect(ran.structuredContent).toEqual({ paid: 1000 });

      expect(body(await agent.call("run_payroll", { ...args, approvalId }))).toMatchObject({ reason: "approval_consumed" });
    });
    expect(pay).toHaveBeenCalledTimes(1);
    expect(pay.mock.calls[0]?.[0]).toEqual({ month: "2026-12", total: 1000 });
  });

  it("does not let the requester approve through the tool", async () => {
    const helpers = setup();
    await session(helpers, "token-finance", async (agent) => {
      const pending = body(await agent.call("run_payroll", { month: "2026-12", total: 1 })) as { approvalId: string };
      const self = await helpers.guard.decideApproval({ approvalId: pending.approvalId, approver: requester, outcome: "approve" });
      expect(self.status).toBe("refused");
      expect(body(await agent.call("run_payroll", { month: "2026-12", total: 1, approvalId: pending.approvalId }))).toMatchObject({
        reason: "approval_pending",
      });
    });
  });
});
