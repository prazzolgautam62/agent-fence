# agent-fence

> Typed, deny-by-default authorization, tenant isolation, and payload-bound human
> approval for AI agent tool calls.

[![npm version](https://img.shields.io/npm/v/@prazzol/agent-fence.svg)](https://www.npmjs.com/package/@prazzol/agent-fence)
[![CI](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml/badge.svg)](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> [!NOTE]
> **0.x: early release.** Policy evaluation, roles, tenant isolation, conditions,
> priorities, durable approvals, guarded execution, and audit events work and are
> tested. The API may change between minor versions until 1.0.

Not affiliated with the AgentFence security scanner (`agentfence` on npm).

## Why

AI agents call tools that read records, send messages, and move money. A prompt is not
a security boundary. agent-fence lets your server make an explicit, testable decision
before any tool runs:

- **Who** is asking (a trusted principal from your own auth, never from the model)
- **What** they want to do, and **to which resource** in **which tenant**
- Whether it is **allowed**, **denied**, or **needs approval** from a trusted person
- **Why**, as a stable reason code you can log and test

## Install

```bash
npm install @prazzol/agent-fence
# or: pnpm add @prazzol/agent-fence
```

## Usage

```ts
import { createPermissionEngine, toPublicDecision } from "@prazzol/agent-fence";

const permissions = createPermissionEngine({
  policies: [
    { id: "hr-read", action: "employee.read", effect: "allow", roles: ["admin", "hr"] },
    { id: "no-delete", action: "employee.delete", effect: "deny", roles: ["employee"] },
    {
      id: "payroll",
      action: "payroll.process",
      effect: "require_approval",
      roles: ["finance"],
      approval: { approverRoles: ["cfo"] },
    },
  ],
});

const decision = await permissions.authorize({
  action: "payroll.process",
  principal: { id: "user_123", roles: ["finance"], tenantId: "company_001" }, // from your session
  resource: { type: "payroll", id: "payroll_2026_12", tenantId: "company_001" }, // from your database
  input: toolArguments, // untrusted model output; only conditions see it
});
// => { effect: "require_approval", reason: "approval_required", policyId: "payroll" }

if (decision.effect === "allow") {
  // Run the tool.
} else if (decision.effect === "require_approval") {
  // Create an approval request. Do not run the tool yet.
} else {
  // Refuse. Tell the model only the effect and reason code, never the policy id.
  const reply = toPublicDecision(decision); // { effect: "deny", reason: "..." }
}
```

### Conditions and priorities

```ts
import { createPermissionEngine, isOwner } from "@prazzol/agent-fence";

const permissions = createPermissionEngine({
  policies: [
    // Guardrail: nothing below can override it.
    { id: "suspended", action: "*", effect: "deny", roles: "*", priority: 100,
      when: ({ principal }) => principal.attributes?.["suspended"] === true },

    // Ownership: customers read only their own tickets.
    { id: "own-tickets", action: "ticket.read", effect: "allow", roles: ["customer"],
      when: isOwner("customerId") },

    // Limits from untrusted input are fine; identity from input never is.
    { id: "small-refunds", action: "refund.create", effect: "allow", roles: ["agent"],
      when: ({ input }) => typeof (input as { amount?: unknown })?.amount === "number"
        && (input as { amount: number }).amount <= 100 },

    // Async conditions are supported and time out (deny) after conditionTimeoutMs.
    { id: "same-team", action: "ticket.reassign", effect: "allow", roles: ["supervisor"],
      when: async ({ principal, resource }) =>
        (await teams.teamOf(principal.id)) === resource.attributes?.["team"] },
  ],
  conditionTimeoutMs: 1000,
  onConditionError: (error) => logger.warn(error), // the request is denied either way
});
```

A condition must return exactly `true` to match. If it returns anything else, throws,
or times out, the **whole request is denied** with `policy_error`; a broken condition
never just skips its policy.

### Approvals and guarded execution

`createGuard` runs a tool only when it may proceed, turns `require_approval` into a
durable approval request, and records audit events:

```ts
import { createGuard } from "@prazzol/agent-fence";

const guard = createGuard({ engine: permissions, approvals: myApprovalStore, audit: myAuditSink });

// Tool handler: re-authorizes, checks the approval, audits, then runs once.
const result = await guard.execute({ request, approvalId, run: (input) => payroll.process(input) });
if (result.status === "blocked" && result.decision.reason === "approval_missing") {
  const created = await guard.requestApproval(request); // => { status: "pending", approvalId, ... }
}

// Approval UI: the approver comes from your session, never from the model.
await guard.decideApproval({ approvalId, approver: session.principal, outcome: "approve" });
```

An approval is bound to a SHA-256 hash of the exact call (policy, tenant, principal,
action, resource, and canonical JSON input), expires (default 24 hours), and runs once.
The requester can never approve their own request, approvers need one of the policy's
`approverRoles` in the same tenant, and `run` receives a frozen copy of exactly the
input that was approved. If the audit sink fails, nothing runs. You provide the store
for your database; `@prazzol/agent-fence/testing` has in-memory versions and
`verifyApprovalStore` to check yours. See [docs/approvals.md](docs/approvals.md).

Runnable examples: [basic-typescript](examples/basic-typescript) (roles and tenants),
[multi-tenant-saas](examples/multi-tenant-saas) (conditions, priorities, async lookups),
and [hr-agent](examples/hr-agent) (an agent with approvals, attacks, and an audit log).

## How decisions are made

1. **Validate the request.** A missing principal, tenant, or malformed field is a `deny`.
2. **Check the tenant.** A resource in another tenant is denied **before any policy
   runs**, so no policy can grant cross-tenant access.
3. **Go through priority groups, highest first.** In each group, try deny policies,
   then require_approval, then allow. A policy matches when its action (`employee.read`,
   `employee.*`, or `*`) and roles match and its condition, if any, returns `true`.
4. **The first match decides**, so within a group deny > require_approval > allow.
5. **No match is a deny** (`no_matching_policy`).

`authorize()` never throws: every failure is a `deny` with a stable reason code.
`createPermissionEngine()` does throw a `ConfigurationError` at startup for malformed
policies, including unknown keys, so a rule you expect to restrict access never
silently does nothing.

Full details, including the reason-code table: [docs/policy-model.md](docs/policy-model.md).

## Design principles

- **Deny by default.** No matching policy means `deny`.
- **Fail closed.** Missing identity or tenant, a malformed request, or a condition that
  throws, times out, or returns a non-boolean means `deny`.
- **Tenant isolation first.** Cross-tenant requests are denied before any policy runs.
- **Untrusted input stays untrusted.** Only conditions see `input`, as a frozen copy.
  The engine reads only own properties of the principal and resource, so prototype
  pollution cannot supply a tenant or role, and conditions get a frozen snapshot that
  cannot change mid-check.
- **Approval is not execution.** `require_approval` never runs the tool. Approvals are
  bound to the exact action, resource, tenant, principal, and payload hash, expire, and
  work only once. Execution re-checks everything immediately before `run`.
- **Zero runtime dependencies**, web-standard APIs only (Node, Bun, Deno, edge).

## Roadmap

| Version | Scope | Status |
|---|---|---|
| `0.1` | Policy evaluation, RBAC, deny by default, tenant checks, reason codes | Released |
| `0.2` | Conditions (ABAC), ownership checks, explicit priority | Released |
| `0.3` | Durable approvals bound to the payload, audit events, guarded execution | Released |
| `0.4` | MCP and Vercel AI SDK adapters | Next |

Details: [PLAN.md](PLAN.md) and the original [design document](docs/design.md).

## Requirements

- Node.js 22.12 or newer (ESM package; `require()` works on Node 22.12+)
- TypeScript 5.5 or newer (optional)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Prajwal Gautam
