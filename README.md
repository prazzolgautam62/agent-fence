# agent-fence

> Typed, deny-by-default authorization, tenant isolation, and payload-bound human
> approval for AI agent tool calls.

[![npm version](https://img.shields.io/npm/v/@prazzol/agent-fence.svg)](https://www.npmjs.com/package/@prazzol/agent-fence)
[![CI](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml/badge.svg)](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A prompt is not a security boundary. agent-fence lets your server decide, before any
tool runs, whether **this** user may do **this** action to **this** resource in **this**
tenant, and makes an approved call run **exactly once, exactly as approved**.

![The HR demo: an AI agent's tool calls allowed, denied, and approved by agent-fence](https://raw.githubusercontent.com/prazzolgautam62/agent-fence/main/docs/media/hr-demo.gif)

The [HR demo](examples/hr-demo) above, as a [2-minute video](https://github.com/prazzolgautam62/agent-fence/releases/download/v0.4.0/agent-fence-hr-demo.mp4).

## Quick start

```bash
npm install @prazzol/agent-fence
```

<!-- verified: tests/pack/readme.mjs type-checks and runs this block against the packed package -->
```ts
import { createPermissionEngine, toPublicDecision } from "@prazzol/agent-fence";

const engine = createPermissionEngine({
  policies: [
    { id: "hr-reads-employees", action: "employee.read", effect: "allow", roles: ["hr"] },
    { id: "nobody-deletes", action: "employee.delete", effect: "deny", roles: "*" },
  ],
});

// principal: from YOUR auth. resource: from YOUR database. input: from the model (untrusted).
const decision = await engine.authorize({
  action: "employee.read",
  principal: { id: "u_1", tenantId: "acme", roles: ["hr"] },
  resource: { type: "employee", id: "e_42", tenantId: "acme" },
  input: { fields: ["name", "title"] },
});
console.log(decision); // { effect: "allow", reason: "allowed_by_policy", policyId: "hr-reads-employees" }

const crossTenant = await engine.authorize({
  action: "employee.read",
  principal: { id: "u_1", tenantId: "acme", roles: ["hr"] },
  resource: { type: "employee", id: "e_7", tenantId: "globex" },
});
console.log(toPublicDecision(crossTenant)); // { effect: "deny", reason: "tenant_mismatch" }
```

Anything no policy allows is denied. Every decision has a stable reason code you can
log, test, and show to the model.

## Features

- **Deny by default, fail closed.** Missing identity, malformed requests, and failing
  conditions all deny. `authorize()` never throws.
- **Tenant isolation first.** Cross-tenant requests are denied before any policy runs.
- **Roles, conditions, and priorities.** RBAC, attribute checks such as ownership
  (`isOwner`), async conditions with timeouts, and guardrails that nothing overrides.
- **Payload-bound approvals.** `require_approval` becomes a durable request. The
  approval is bound to a hash of the exact call, expires, runs once, and can never be
  granted by the requester.
- **Guarded execution and audit.** The tool runs only after re-authorization and a
  successful audit write, with a frozen copy of the approved input.
- **MCP and AI SDK adapters.** Wrap a tool handler in one call. The model can see
  why a call was blocked, but can never approve one.
- **Small and portable.** Zero runtime dependencies, ESM, web-standard APIs only (Node,
  Bun, Deno, edge). Strict TypeScript types.

## Approvals and guarded execution

<!-- verified: tests/pack/readme.mjs type-checks and runs this block against the packed package -->
```ts
import { createGuard, createPermissionEngine } from "@prazzol/agent-fence";
import { createMemoryApprovalStore, createMemoryAuditSink } from "@prazzol/agent-fence/testing";

const engine = createPermissionEngine({
  policies: [
    {
      id: "payroll-needs-cfo",
      action: "payroll.run",
      effect: "require_approval",
      roles: ["finance"],
      approval: { approverRoles: ["cfo"], ttlMs: 4 * 60 * 60 * 1000 },
    },
  ],
});
// In production, pass your own database-backed store and audit sink.
const guard = createGuard({ engine, approvals: createMemoryApprovalStore(), audit: createMemoryAuditSink() });

const request = {
  action: "payroll.run",
  principal: { id: "fin_1", tenantId: "acme", roles: ["finance"] },
  resource: { type: "payroll", id: "2026_12", tenantId: "acme" },
  input: { month: "2026-12" },
};

// 1. The tool handler asks for approval. Nothing runs yet.
const pending = await guard.requestApproval(request);
const approvalId = pending.status === "pending" ? pending.approvalId : "";

// 2. The CFO approves in your app (their identity comes from their session).
const cfo = { id: "cfo_1", tenantId: "acme", roles: ["cfo"] };
await guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });

// 3. The approved call runs once. A changed payload or a replay is refused.
const result = await guard.execute({ request, approvalId, run: (input) => `payroll run for ${input.month}` });
console.log(result.status); // "executed"

const replay = await guard.execute({ request, approvalId, run: () => "again" });
console.log(replay.status === "blocked" && replay.decision.reason); // "approval_consumed"
```

You provide the approval store (any database) and the audit sink (any log pipeline).
[docs/approvals.md](docs/approvals.md) has the store contract, reference PostgreSQL
code, and `verifyApprovalStore` to test yours.

## MCP and the Vercel AI SDK

Adapters wrap a tool handler, so each call goes through the guard. They work with the
MCP TypeScript SDK (v1 and v2) and the Vercel AI SDK (v6 and v7), and import neither.

<!-- verified: tests/pack/readme.mjs type-checks and runs this block against the packed package -->
```ts
import { McpServer } from "@modelcontextprotocol/server";
import { createGuard, createPermissionEngine, type Principal } from "@prazzol/agent-fence";
import { guardMcpTool } from "@prazzol/agent-fence/mcp";
import { createMemoryApprovalStore } from "@prazzol/agent-fence/testing";
import { z } from "zod";

const engine = createPermissionEngine({
  policies: [
    {
      id: "refunds-need-lead",
      action: "refund.create",
      effect: "require_approval",
      roles: ["support"],
      approval: { approverRoles: ["support_lead"] },
    },
  ],
});
const guard = createGuard({ engine, approvals: createMemoryApprovalStore() });

// Stand-ins for your user directory and order database.
const users = new Map<string, Principal>([["token_1", { id: "agent_1", tenantId: "acme", roles: ["support"] }]]);
const orderTenants = new Map([["ord_1", "acme"]]);

const server = new McpServer({ name: "support", version: "1.0.0" });
server.registerTool(
  "create_refund",
  { inputSchema: z.object({ orderId: z.string(), amount: z.number(), approvalId: z.string().optional() }) },
  guardMcpTool(
    {
      guard,
      action: "refund.create",
      // Identity comes from your auth middleware, never from the model's arguments.
      principal: (ctx) => {
        const user = users.get(ctx.http?.authInfo?.token ?? "");
        if (user === undefined) throw new Error("Not signed in");
        return user;
      },
      resource: (args) => ({ type: "order", id: args.orderId, tenantId: orderTenants.get(args.orderId) ?? "unknown" }),
      input: ({ approvalId, ...rest }) => rest,
      approvalId: (args) => args.approvalId,
    },
    (input) => ({ content: [{ type: "text", text: `Refunded ${String(input.amount)} on ${input.orderId}` }] }),
  ),
);
```

A call that needs approval returns `{ "status": "approval_pending", "approvalId": ... }`.
An approver approves it in your app, and the agent calls again with the id. See
[docs/integrations/mcp.md](docs/integrations/mcp.md) and
[docs/integrations/ai-sdk.md](docs/integrations/ai-sdk.md).

## Conditions and priorities

<!-- verified: tests/pack/readme.mjs type-checks and runs this block against the packed package -->
```ts
import { createPermissionEngine, isOwner } from "@prazzol/agent-fence";

/** Reads a refund amount from untrusted tool input; NaN if there is none. */
const amountOf = (input: unknown): number =>
  typeof input === "object" && input !== null ? Number((input as { amount?: unknown }).amount) : Number.NaN;

const engine = createPermissionEngine({
  policies: [
    // Guardrail: priority 100 beats every default-priority allow.
    {
      id: "suspended",
      action: "*",
      effect: "deny",
      roles: "*",
      priority: 100,
      when: ({ principal }) => principal.attributes?.["suspended"] === true,
    },
    // Ownership: customers read only their own tickets.
    { id: "own-tickets", action: "ticket.read", effect: "allow", roles: ["customer"], when: isOwner("customerId") },
    // Limits from untrusted input are fine; identity from input never is.
    { id: "small-refunds", action: "refund.create", effect: "allow", roles: ["agent"], when: ({ input }) => amountOf(input) <= 100 },
  ],
  conditionTimeoutMs: 1000, // async conditions that take longer deny with policy_error
});
```

A condition must return exactly `true`. If it returns anything else, throws, or times
out, the whole request is denied with `policy_error`.

## How decisions are made

1. **Validate** the request. Missing principal or tenant, or malformed fields: `deny`.
2. **Check the tenant** before any policy. No policy can grant cross-tenant access.
3. **Evaluate priority groups**, highest first. In each group try deny, then
   require_approval, then allow policies. A policy matches when its action, roles, and
   condition (if any) all match.
4. **The first match decides.** No match: `deny` (`no_matching_policy`).

Details and the reason-code table: [docs/policy-model.md](docs/policy-model.md).

## Documentation

| Guide | |
|---|---|
| [Getting started](docs/getting-started.md) | From install to a guarded tool with approvals |
| [Concepts](docs/concepts.md) | Principals, resources, actions, input, decisions, trust boundaries |
| [Policy model](docs/policy-model.md) | Exact evaluation order, precedence, conditions, reason codes |
| [Approvals](docs/approvals.md) | Lifecycle, binding, store contract, audit events |
| [MCP servers](docs/integrations/mcp.md) | `guardMcpTool` for the MCP TypeScript SDK |
| [Vercel AI SDK](docs/integrations/ai-sdk.md) | `guardToolExecute` for `tool()` |
| [Security model](docs/security.md) | Threats, mitigations, assumptions, and limitations |

Runnable examples: [basic-typescript](examples/basic-typescript) (roles and tenants),
[multi-tenant-saas](examples/multi-tenant-saas) (conditions, priorities, async lookups),
[hr-agent](examples/hr-agent) (an agent with approvals, attacks, and an audit log), and
[hr-demo](examples/hr-demo) (an HTTP API with an AI SDK agent, two tenants, a manager
approval queue, and an end-to-end test per boundary).

Articles: [Prompts are not authorization boundaries](https://dev.to/prajwol_gautam/prompts-are-not-authorization-boundaries-2bf5), the first in a series
on securing AI agent tools.

## Compatibility

| | Supported |
|---|---|
| Node.js | 22.12+ (tested on 22, 24, 26). ESM; `require()` works on 22.12+. |
| Other runtimes | Bun, Deno, and edge runtimes with `crypto.subtle` and `structuredClone` (not tested in CI) |
| TypeScript | 5.5+ (tested on 5.5, 6.0, 7.0), `moduleResolution` `nodenext` or `bundler` |
| MCP TypeScript SDK | v1 (`@modelcontextprotocol/sdk` 1.32) and v2 (`@modelcontextprotocol/server` 2.6), tested in CI |
| Vercel AI SDK | `ai` v6 and v7, tested in CI |
| Runtime dependencies | None |

## Security

Read the [security model](docs/security.md) before production use. In short:
agent-fence trusts the `principal` and `resource` your server builds and never trusts
the model's `input`. It does not authenticate users, filter content, or rate-limit.

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Roadmap

| Version | Scope | Status |
|---|---|---|
| `0.1` | Policy evaluation, RBAC, deny by default, tenant checks, reason codes | Released |
| `0.2` | Conditions (ABAC), ownership checks, explicit priority | Released |
| `0.3` | Durable approvals bound to the payload, audit events, guarded execution | Released |
| `0.4` | MCP and Vercel AI SDK adapters | Released |

Next, toward 1.0: a stable API across two minor releases, and feedback from external
users. Ideas and reports are welcome in the issues.

The API may change between minor versions until 1.0. See [CHANGELOG.md](CHANGELOG.md).

Not affiliated with the AgentFence security scanner (`agentfence` on npm).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Prajwal Gautam
