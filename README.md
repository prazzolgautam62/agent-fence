# agent-fence

> Typed, deny-by-default authorization, tenant isolation, and payload-bound human
> approval for AI agent tool calls.

[![npm version](https://img.shields.io/npm/v/@prazzol/agent-fence.svg)](https://www.npmjs.com/package/@prazzol/agent-fence)
[![CI](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml/badge.svg)](https://github.com/prazzolgautam62/agent-fence/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> [!WARNING]
> **Pre-release.** Versions `0.0.x` ship only the public types and a placeholder
> engine that **denies every request**. Do not use it yet. The first working release
> is `0.1.0`. See the [roadmap](#roadmap).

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

## Planned API

This is the target for `0.1.0` and may change before then.

```ts
import { createPermissionEngine } from "@prazzol/agent-fence";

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
  input: toolArguments, // untrusted model output
});

if (decision.effect === "allow") {
  // Run the tool.
} else if (decision.effect === "require_approval") {
  // Create an approval request. Do not run the tool yet.
} else {
  // Refuse, and return decision.reason to the caller.
}
```

## Design principles

- **Deny by default.** No matching policy means `deny`.
- **Fail closed.** Missing identity or tenant, malformed input, or a thrown condition all mean `deny`.
- **Tenant isolation first.** Cross-tenant requests are denied before any policy runs.
- **Approval is not execution.** `require_approval` never runs the tool. Approvals will be
  bound to the exact action, resource, tenant, and payload hash, expire, and work only once.
- **Zero runtime dependencies**, web-standard APIs only (Node, Bun, Deno, edge).

## Roadmap

| Version | Scope |
|---|---|
| `0.1` | Policy evaluation, RBAC, deny by default, tenant checks, reason codes |
| `0.2` | Conditions (ABAC), ownership checks, explicit priority |
| `0.3` | Durable approvals bound to the payload, audit events, guarded execution |
| `0.4` | MCP and Vercel AI SDK adapters |

Details: [PLAN.md](PLAN.md) and the original [design document](docs/design.md).

## Requirements

- Node.js 22.12 or newer (ESM package; `require()` works on Node 22.12+)
- TypeScript 5.5 or newer (optional)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Prajwal Gautam
