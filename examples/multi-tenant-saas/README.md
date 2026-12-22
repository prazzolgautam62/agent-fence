# Example: multi-tenant SaaS support desk

An AI agent handles support tickets and refunds for many tenants. Policies use
conditions, priorities, and an async lookup.

It shows:

- **ownership**: customers read only their own tickets (`isOwner("customerId")`), agents
  update only tickets assigned to them (`isOwner("assigneeId")`)
- **an async condition**: supervisors reassign tickets only within their own team, via a
  simulated database lookup with a timeout
- **limits from untrusted input**: refunds up to $100 are allowed, $100 to $1,000 need
  approval, and anything larger or non-numeric is denied
- **a priority guardrail**: a `priority: 100` deny for suspended accounts beats every
  default-priority allow
- **failing closed**: a condition that depends on an unavailable fraud service denies with
  `policy_error` and is reported through `onConditionError`
- **tenant isolation and a global resource type** (knowledge-base articles)

Each scenario asserts its expected decision.

## Run

From the repository root (Node.js 22.18+):

```bash
pnpm install
pnpm build
pnpm examples
```
