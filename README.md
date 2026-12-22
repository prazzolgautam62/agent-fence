# agent-fence

> Typed, deny-by-default authorization and tenant isolation for AI agent tool calls,
> with payload-bound human approval on the roadmap.

[![npm version](https://img.shields.io/npm/v/@prazzol/agent-fence.svg)](https://www.npmjs.com/package/@prazzol/agent-fence)
[![CI](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml/badge.svg)](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> [!NOTE]
> **0.x: early release.** Policy evaluation, roles, and tenant isolation work and are
> tested. Conditions (0.2) and durable approvals (0.3) are not built yet. The API may
> change between minor versions until 1.0.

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
    { id: "payroll", action: "payroll.process", effect: "require_approval", roles: ["finance"] },
  ],
});

const decision = await permissions.authorize({
  action: "payroll.process",
  principal: { id: "user_123", roles: ["finance"], tenantId: "company_001" }, // from your session
  resource: { type: "payroll", id: "payroll_2026_12", tenantId: "company_001" }, // from your database
  input: toolArguments, // untrusted model output; never read by the engine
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

A runnable two-tenant example is in [examples/basic-typescript](examples/basic-typescript).

## How decisions are made

1. **Validate the request.** A missing principal, tenant, or malformed field is a `deny`.
2. **Check the tenant.** A resource in another tenant is denied **before any policy
   runs**, so no policy can grant cross-tenant access.
3. **Match policies** by action (`employee.read`, `employee.*`, or `*`) and role (any one
   of the principal's roles, or `roles: "*"`).
4. **No match is a deny** (`no_matching_policy`).
5. **The strongest effect wins:** deny > require_approval > allow.

`authorize()` never throws: every failure is a `deny` with a stable reason code.
`createPermissionEngine()` does throw a `ConfigurationError` at startup for malformed
policies, including unknown keys, so a rule you expect to restrict access never
silently does nothing.

Full details, including the reason-code table: [docs/policy-model.md](docs/policy-model.md).

## Design principles

- **Deny by default.** No matching policy means `deny`.
- **Fail closed.** Missing identity or tenant, or a malformed request, means `deny`.
- **Tenant isolation first.** Cross-tenant requests are denied before any policy runs.
- **Untrusted input stays untrusted.** The engine never reads `input`, and it reads only
  own properties of the principal and resource, so prototype pollution cannot supply a
  tenant or role.
- **Approval is not execution.** `require_approval` never runs the tool. In 0.3,
  approvals will be bound to the exact action, resource, tenant, and payload hash,
  expire, and work only once.
- **Zero runtime dependencies**, web-standard APIs only (Node, Bun, Deno, edge).

## Roadmap

| Version | Scope | Status |
|---|---|---|
| `0.1` | Policy evaluation, RBAC, deny by default, tenant checks, reason codes | Released |
| `0.2` | Conditions (ABAC), ownership checks, explicit priority | Next |
| `0.3` | Durable approvals bound to the payload, audit events, guarded execution | Planned |
| `0.4` | MCP and Vercel AI SDK adapters | Planned |

Details: [PLAN.md](PLAN.md) and the original [design document](docs/design.md).

## Requirements

- Node.js 22.12 or newer (ESM package; `require()` works on Node 22.12+)
- TypeScript 5.5 or newer (optional)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Prajwal Gautam
