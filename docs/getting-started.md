# Getting started

This guide takes you from install to a guarded agent tool with approvals. It assumes a
TypeScript server where an AI agent calls your tools.

## 1. Install

```bash
npm install @prazzol/agent-fence
```

Requirements: Node.js 22.12 or later (or Bun, Deno, or an edge runtime with web-standard
`crypto`), and TypeScript 5.5 or later if you use TypeScript. The package is ESM; on
Node.js 22.12+ `require()` works too. It has no runtime dependencies.

## 2. Name your actions

Give every tool an action name: lowercase segments separated by dots.

| Tool | Action |
|---|---|
| `get_leave_balance` | `leave.balance.read` |
| `request_leave` | `leave.request.submit` |
| `get_salary` | `employee.salary.read` |

Policies can match a whole area with a trailing wildcard, such as `employee.*`.

## 3. Write policies

```ts
import { createPermissionEngine, isOwner } from "@prazzol/agent-fence";

export const engine = createPermissionEngine({
  policies: [
    // Employees read their own balance; HR reads anyone's in their tenant.
    { id: "own-balance", action: "leave.balance.read", effect: "allow", roles: ["employee"], when: isOwner("employeeId") },
    { id: "hr-balance", action: "leave.balance.read", effect: "allow", roles: ["hr"] },

    // Leave requests need the manager.
    {
      id: "leave-needs-manager",
      action: "leave.request.submit",
      effect: "require_approval",
      roles: ["employee"],
      when: isOwner("employeeId"),
      approval: { approverRoles: ["manager"], ttlMs: 3 * 24 * 60 * 60 * 1000 },
    },

    // Guardrail: nobody deletes employees through the agent.
    { id: "no-delete", action: "employee.delete", effect: "deny", roles: "*", priority: 100 },
  ],
});
```

Anything not allowed is denied. If a policy is malformed, `createPermissionEngine`
throws a `ConfigurationError` at startup.

## 4. Build the request on the server

```ts
async function buildRequest(session: Session, toolName: string, args: Record<string, unknown>) {
  const employee = await db.employees.find(String(args.employeeId)); // your lookup
  return {
    action: ACTIONS[toolName],
    principal: { id: session.userId, tenantId: session.companyId, roles: session.roles }, // from auth
    resource: {
      type: "employee",
      id: employee.id,
      tenantId: employee.companyId,
      attributes: { employeeId: employee.id },
    },
    input: args, // untrusted
  };
}
```

Rules:

- **`principal` comes from your session.** Never from `args`.
- **`resource` comes from your database.** The model only names it.
- **Unknown resource?** Return a "not found" result yourself, or pass a resource whose
  tenant cannot match, which agent-fence denies.

## 5. Decide

For a simple yes/no, call the engine:

```ts
const decision = await engine.authorize(request);
if (decision.effect !== "allow") return toPublicDecision(decision); // safe to show the model
return runTool(request.input);
```

`authorize` never throws. Every problem, including a malformed request, is a `deny`
with a reason code.

## 6. Guard execution and approvals

For tools with approvals, or when you want audit events, use a guard:

```ts
import { createGuard, toPublicDecision } from "@prazzol/agent-fence";

const guard = createGuard({ engine, approvals: approvalStore, audit: auditSink });

async function callTool(session: Session, toolName: string, args: Record<string, unknown>, approvalId?: string) {
  const request = await buildRequest(session, toolName, args);
  const result = await guard.execute({
    request,
    ...(approvalId ? { approvalId } : {}),
    run: (input) => tools[toolName](input), // input: frozen copy of what was authorized
  });
  if (result.status === "executed") return { ok: true, result: result.value };

  if (result.decision.reason === "approval_missing") {
    const created = await guard.requestApproval(request);
    if (created.status === "pending") {
      return { ok: false, status: "approval_pending", approvalId: created.approvalId };
    }
  }
  return { ok: false, ...toPublicDecision(result.decision) };
}
```

In your approval UI, the approver's identity comes from **their** session:

```ts
await guard.decideApproval({ approvalId, approver: approverSession.principal, outcome: "approve" });
```

Then run the stored call with its `approvalId`. The guard re-checks everything: same
call (by hash), still approved, not expired, not used, and still authorized under the
current policies.

You provide `approvalStore` (your database) and `auditSink` (your logs). See
[approvals.md](approvals.md) for the store contract and reference PostgreSQL code.

## 7. Test it

```ts
import { createMemoryApprovalStore, createMemoryAuditSink, fakePrincipal, verifyApprovalStore } from "@prazzol/agent-fence/testing";

const guard = createGuard({ engine, approvals: createMemoryApprovalStore(), audit: createMemoryAuditSink() });
const alice = fakePrincipal({ id: "alice", tenantId: "acme", roles: ["employee"] });

it("denies cross-tenant reads", async () => {
  const decision = await engine.authorize({ action: "leave.balance.read", principal: alice, resource: { type: "employee", id: "x", tenantId: "globex" } });
  expect(decision.reason).toBe("tenant_mismatch");
});

it("my store meets the contract", async () => {
  await verifyApprovalStore(() => new MyPostgresApprovalStore(pool));
});
```

Write tests for your policies the same way you test any security-critical code: the
denials matter as much as the allows.

## Production checklist

- [ ] `principal` is built only from your authenticated session.
- [ ] `resource` is loaded by your code, including its `tenantId`.
- [ ] Every tool goes through `authorize` or `guard.execute`; there is no other path.
- [ ] Decisions shown to the model or users go through `toPublicDecision`.
- [ ] Your approval store passes `verifyApprovalStore` and is scoped by tenant.
- [ ] Your approval UI shows `record.input` (what will run), not a model-written summary.
- [ ] Your audit sink is durable, and you alert on `onAuditError`.
- [ ] Conditions treat `input` as untrusted and are fast (they time out after 2 s by default).
- [ ] You have tests for cross-tenant access, missing roles, and denied actions.

Read the [security model](security.md) before going to production.
