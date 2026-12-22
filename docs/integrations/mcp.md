# MCP servers

`@prazzol/agent-fence/mcp` wraps an MCP tool handler so that every call is authorized,
approval-gated, and audited before it runs. It works with `McpServer.registerTool` from
the MCP TypeScript SDK in both lines:

| SDK | Package | Tested |
|---|---|---|
| v2 (current) | `@modelcontextprotocol/server` | 2.6 |
| v1 (maintenance) | `@modelcontextprotocol/sdk` | 1.32 |

The adapter does not import the SDK, so it adds no dependency and no peer dependency.

## Wrap a tool

```ts
import { McpServer } from "@modelcontextprotocol/server";
import { createGuard, createPermissionEngine } from "@prazzol/agent-fence";
import { guardMcpTool } from "@prazzol/agent-fence/mcp";
import { z } from "zod";

const guard = createGuard({ engine, approvals: myApprovalStore, audit: myAuditSink });
const server = new McpServer({ name: "support", version: "1.0.0" });

server.registerTool(
  "create_refund",
  {
    description: "Refund an order",
    inputSchema: z.object({ orderId: z.string(), amount: z.number(), approvalId: z.string().optional() }),
  },
  guardMcpTool(
    {
      guard,
      action: "refund.create",
      principal: (ctx) => principalForToken(ctx.http?.authInfo),
      resource: async (args) => ({ type: "order", id: args.orderId, tenantId: await tenantOfOrder(args.orderId) }),
      input: ({ approvalId, ...rest }) => rest,
      approvalId: (args) => args.approvalId,
    },
    async (input) => ({ content: [{ type: "text", text: await refund(input.orderId, input.amount) }] }),
  ),
);
```

The options:

| Option | Required | What it is |
|---|---|---|
| `guard` | yes | A guard from `createGuard`. |
| `action` | yes | The action this tool performs, matched by your policies. |
| `principal(extra, args)` | yes | Who is calling. Read it from trusted server state only (see below). Throw if the caller is not authenticated. |
| `resource(args, extra)` | yes | What the call acts on. Look up the owning tenant from your data. |
| `input(args)` | no | The input to authorize, bind approvals to, and pass to the handler. Defaults to `args`. Must be plain JSON data. |
| `approvalId(args, extra)` | no | Where the agent passes back an approval id. Usually an optional tool argument. |

The handler receives a deep-frozen copy of the authorized input and the SDK's second
callback argument. TypeScript infers the argument and context types from your
`inputSchema` and the SDK.

**Typing tip.** TypeScript infers the argument types from the tool's schema. If you
share a `resource` or `principal` function between tools, make it generic, or its
parameter type replaces the schema's for that tool:

```ts
const resource = <T extends { employeeId: string }>(args: T) => employeeResource(args.employeeId);
```

## Where the principal comes from

The principal is the user the agent acts for. It must come from your auth layer, never
from tool arguments, because the model writes the arguments.

- **v2:** `ctx.http?.authInfo`, set by the SDK's auth middleware for HTTP transports.
- **v1:** `extra.authInfo`, set the same way.
- **stdio or your own session handling:** look the user up from `ctx.sessionId` (v2) or
  `extra.sessionId` (v1) in your session store.

`authInfo` holds the token, client id, and scopes. Map it to a user and their roles and
tenant in your own code. If you cannot, throw: the SDK turns the error into an error
result and the tool does not run.

## What the model sees

When the call is allowed, the model gets your handler's result. Otherwise the adapter
returns an error result (`isError: true`) whose text is JSON:

| `status` | When | Fields |
|---|---|---|
| `approval_pending` | The call needs approval and no `approvalId` was passed. An approval was requested. | `approvalId`, `expiresAt` (epoch ms), `message` |
| `blocked` | Anything else that did not run: denied, approval still pending, expired, rejected, already used, for a different call, audit failure. | `effect`, `reason` (a [reason code](../policy-model.md#reason-codes)), `message` |

`message` is fixed text chosen by the reason code, written for the model (for example,
"Do not retry until it is approved."). The result never includes policy ids, roles, or
the input.

`isError` is `true` even for `approval_pending`: the call did not happen, and it makes
the SDK skip output-schema validation for tools with an `outputSchema`.

## The approval loop

1. The agent calls `create_refund`. The policy says `require_approval`, so the adapter
   creates a pending approval and returns `approval_pending` with its id.
2. The agent tells the user that the refund is waiting for approval.
3. An approver (for example a support lead) approves it in your app, which calls
   `guard.decideApproval({ approvalId, approver, outcome: "approve" })` with the
   approver's identity from their own session. The requester cannot approve their own
   call, and the model has no way to approve.
4. The agent calls `create_refund` again with the same arguments plus `approvalId`. The
   guard checks that the approval is approved, unused, unexpired, in the same tenant,
   and bound to this exact user, action, resource, and input. The handler runs once.

The `approvalId` argument is untrusted. A wrong or reused id, or an id for different
arguments, is refused. Leave `approvalId` out of `input` (as in the example), so that the
approved input and the retried input match.

How the agent learns that the approval was granted is up to you: the user can say so,
or your app can notify the agent's session. Polling with the same id is safe: until the
approval is granted, the call returns `blocked` with `approval_pending`.

## Testing

Test the tool end to end in process with the SDK's in-memory transport. To act as a
logged-in user, add `authInfo` to each request the client sends:

```ts
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const send = clientTransport.send.bind(clientTransport);
clientTransport.send = (message, options) =>
  send(message, { ...options, authInfo: { token: "test-token-finance", clientId: "agent", scopes: [] } });

const client = new Client({ name: "test", version: "1.0.0" });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
const result = await client.callTool({ name: "create_refund", arguments: { orderId: "ord_1", amount: 20 } });
```

For v1, import `Client` from `@modelcontextprotocol/sdk/client/index.js` and
`InMemoryTransport` from `@modelcontextprotocol/sdk/inMemory.js`. Use
`createMemoryApprovalStore` and `createMemoryAuditSink` from
`@prazzol/agent-fence/testing` in tests. This repository's
[`tests/integration/mcp.test.ts`](../../tests/integration/mcp.test.ts) runs the full loop
against both SDK lines.

## Without the adapter

`guardMcpTool` is a thin layer over `guardToolCall` from the main entry point. Call
`guardToolCall(guard, { request, approvalId, run })` directly if you need a different
result format; it returns `{ status: "executed", value }` or the blocked outcomes above.
