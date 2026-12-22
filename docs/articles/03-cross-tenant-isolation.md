# Cross-tenant isolation in AI SaaS

*Draft.*

In a multi-tenant SaaS product, the worst bug is not "a user saw something they
shouldn't". It is "customer A saw customer B's data". Agents make that easier to get
wrong: the model can name any id it has seen, and ids leak through shared documents,
logs, and earlier conversations.

## Check the tenant first, separately

Treat tenant isolation as its own check that runs before any role or policy logic:

- The **principal's tenant** comes from authentication.
- The **resource's tenant** comes from your database, looked up by the resource id.
- If they differ, deny with a distinct reason (`tenant_mismatch`), before any policy
  runs. A broad "managers can read employees" policy must never match across tenants.

```ts
resource: async (args) => ({
  type: "employee",
  id: args.employeeId,
  tenantId: await tenantOfEmployee(args.employeeId), // from the database, not the model
}),
```

Global resources (a shared handbook, a public price list) are the exception, and should
be declared explicitly (`globalResourceTypes: ["handbook"]`) rather than by leaving the
tenant empty.

## Where it usually breaks

- **The model supplies the tenant.** If a tool takes `tenantId` as an argument, the model
  can change it. Derive it.
- **Unknown ids fall through.** A lookup that returns nothing must not produce "no
  tenant, so allowed". Map it to a tenant nobody belongs to, or deny.
- **Side stores are not scoped.** Approvals, caches, and audit logs need the tenant too.
  An approval id from tenant A must not be found, let alone used, from tenant B. In
  agent-fence the approval store contract takes `tenantId` on every read and write
  (`get(id, tenantId)`, `transition(id, tenantId, ...)`), and `verifyApprovalStore`
  from `@prazzol/agent-fence/testing` checks that your implementation honors it.
- **Error messages leak.** "Employee 42 belongs to Globex" is a cross-tenant disclosure.
  Return the reason code only.

## Prove it with tests

Write one test per boundary, through the real entry point: a manager in tenant B asks the
agent for an employee in tenant A, and gets `tenant_mismatch`; the same manager cannot see
or approve tenant A's pending approvals. The [HR demo's e2e tests](../../examples/hr-demo/e2e.test.ts)
do this over HTTP, through the agent, so a regression anywhere in the stack fails a test.
