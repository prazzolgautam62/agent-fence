# Vercel AI SDK

`@prazzol/agent-fence/ai-sdk` wraps a tool's `execute` function so that every call is
authorized, approval-gated, and audited before it runs. It works with `tool()` from the
`ai` package:

| SDK | Tested |
|---|---|
| `ai` v7 | 7.1 |
| `ai` v6 | 6.0 |

The adapter does not import the SDK, so it adds no dependency and no peer dependency.

## Wrap a tool

With v7, pass the signed-in user through the tool's context:

```ts
import { generateText, tool } from "ai";
import { guardToolExecute } from "@prazzol/agent-fence/ai-sdk";
import { z } from "zod";

const createRefund = tool({
  description: "Refund an order",
  inputSchema: z.object({ orderId: z.string(), amount: z.number(), approvalId: z.string().optional() }),
  contextSchema: z.object({ userId: z.string() }),
  execute: guardToolExecute(
    {
      guard,
      action: "refund.create",
      principal: (options) => loadPrincipal(options.context.userId),
      resource: async (input) => ({ type: "order", id: input.orderId, tenantId: await tenantOfOrder(input.orderId) }),
      input: ({ approvalId, ...rest }) => rest,
      approvalId: (input) => input.approvalId,
    },
    async (input) => ({ refunded: await refund(input.orderId, input.amount) }),
  ),
});

// In your route handler, after authenticating the request:
const result = await generateText({
  model,
  tools: { createRefund },
  messages,
  toolsContext: { createRefund: { userId: session.userId } },
});
```

With v6, pass `experimental_context: { userId: session.userId }` to `generateText` or
`streamText`, and read it in `principal` from `options.experimental_context`.

The options are the same as for the [MCP adapter](mcp.md#wrap-a-tool): `guard`, `action`,
`principal(options, input)`, `resource(input, options)`, and the optional `input` and
`approvalId`. The wrapped `execute` receives a deep-frozen copy of the authorized input and
the SDK's execute options.

`principal` must read the user from server-side state you set (the tool context), never
from the tool input, which the model writes. Throw if the user is not signed in; the
SDK reports a tool error and the tool does not run.

**Typing tip.** TypeScript infers the argument types from the tool's schema. If you
share a `resource` or `principal` function between tools, make it generic, or its
parameter type replaces the schema's for that tool:

```ts
const resource = <T extends { employeeId: string }>(args: T) => employeeResource(args.employeeId);
```

A complete app is in [examples/hr-demo](../../examples/hr-demo): an HTTP API with two
tenants, a scripted or real (Claude) agent, a manager approval queue, and an end-to-end
test for each boundary.

## What the model sees

When the call is allowed, the tool's output is your function's return value. Otherwise
the output is a JSON object the model can read:

| `status` | When | Fields |
|---|---|---|
| `approval_pending` | The call needs approval and no `approvalId` was passed. An approval was requested. | `approvalId`, `expiresAt` (epoch ms), `message` |
| `blocked` | Anything else that did not run. | `effect`, `reason` (a [reason code](../policy-model.md#reason-codes)), `message` |

So the tool's output type is your result or `ToolCallBlocked`. In a chat UI, render
`approval_pending` as "waiting for approval" and `blocked` as a refusal.

## Why not the SDK's own tool approval

The AI SDK has built-in tool approval (`toolApproval` in v7, `needsApproval` in v6). It
asks the person in the chat to approve the call. In most apps that person is the
requester, and agent-fence never lets a requester approve their own call. Policy
approvals here come from someone with an approver role (a manager, a CFO), are stored
in your approval store, are bound to the exact call, and survive restarts and
redeploys.

You can still use the SDK's approval as an extra "are you sure?" confirmation for the
user. The two layers are independent: a user confirmation never satisfies a
`require_approval` policy.

## The approval loop

1. The model calls `createRefund`. The policy says `require_approval`, so the tool
   returns `approval_pending` with an approval id.
2. The model tells the user the refund is waiting for approval.
3. An approver approves it in your app, which calls `guard.decideApproval` with the
   approver's identity from their own session.
4. In a later turn, the model calls `createRefund` with the same arguments plus
   `approvalId`, and the refund runs once.

See the [MCP guide](mcp.md#the-approval-loop) for the checks the guard makes on the id.

## Testing

Use `MockLanguageModelV4` from `ai/test` (v7) or `MockLanguageModelV3` from `ai/test`
(v6) to script the model's tool calls, with `createMemoryApprovalStore` from
`@prazzol/agent-fence/testing`. You can also call the wrapped function directly:

```ts
const output = await createRefund.execute?.(
  { orderId: "ord_1", amount: 20 },
  { toolCallId: "call_1", messages: [], context: { userId: "user_1" } },
);
```

This repository's [`tests/integration/ai-sdk.test.ts`](../../tests/integration/ai-sdk.test.ts)
runs the full loop with both SDK versions.
