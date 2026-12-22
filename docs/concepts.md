# Concepts

agent-fence sits between an AI agent and the tools it calls. The model proposes a tool
call; your server decides whether it runs.

```mermaid
flowchart LR
    M["Model<br/>(untrusted)"] -- "tool name + arguments" --> S
    subgraph S["Your server (trusted)"]
        A["Auth / session"] -- principal --> G
        D["Your database"] -- resource --> G
        T["Tool handler"] -- "action + input" --> G
        G["agent-fence<br/>engine + guard"] -- "allow" --> R["run(tool)"]
        G -- "deny / approval needed" --> X["structured refusal"]
        G -- events --> L["Audit sink"]
        G <-- approvals --> P["Approval store"]
    end
    H["Approver (human)"] -- "approve / reject<br/>(their own session)" --> G
```

The model can choose **which** tool to call and **what arguments** to pass. It can never
choose **who** is asking, **which tenant** they are in, or **what roles** they have.

## The request

```ts
{
  action: "payroll.run",                                          // what
  principal: { id: "u_1", tenantId: "acme", roles: ["finance"] },  // who: from your auth
  resource: { type: "payroll", id: "2026_12", tenantId: "acme" },  // to what: from your DB
  input: { month: "2026-12", total: 120000 },                      // tool arguments: from the model
}
```

| Part | Trusted? | Comes from | Notes |
|---|---|---|---|
| `principal` | yes | your session or auth system | `id`, `tenantId`, `roles`, optional `attributes` |
| `resource` | yes | your database, looked up by your code | `type`, `id`, `tenantId` (unless global), optional `attributes` |
| `action` | yes | your tool-to-action mapping | lowercase dotted name, for example `leave.request.submit` |
| `input` | **no** | the model | Seen only by conditions and by `run`, as a frozen copy |

Getting this split right is the most important part of using agent-fence. If your code
ever builds `principal` from tool arguments, no policy can save you.

## Policies

A policy says: for this **action**, for principals with one of these **roles**
(optionally, **when** a condition holds), the effect is **allow**, **deny**, or
**require_approval**.

```ts
{ id: "hr-read", action: "employee.*", effect: "allow", roles: ["hr"] }
```

- **Deny by default.** If no policy matches, the answer is `deny`.
- **Deny wins** over approval, which wins over allow, within the same `priority`.
- **Priority** lets a guardrail (high-priority deny) or a narrow exception
  (higher-priority allow) win over everything below it.
- **Conditions** (`when`) add attribute checks such as ownership or limits. A condition
  that fails or errors never grants access.

Policies are validated when the engine is created. A typo throws a `ConfigurationError`
at startup instead of silently changing decisions.

## Tenants

Every request is checked for tenant isolation **before** any policy runs: the
resource's `tenantId` must equal the principal's. Resource types that belong to no tenant
(a public catalog, a shared knowledge base) are listed in `globalResourceTypes`.

## Decisions

```ts
{ effect: "deny", reason: "tenant_mismatch" }
{ effect: "allow", reason: "allowed_by_policy", policyId: "hr-read" }
```

`effect` is what to do; `reason` is a stable code you can log, test, and show to the
model. `policyId` is for your logs only: `toPublicDecision()` removes it.

## Approvals

`require_approval` means "not yet". With a guard, it becomes a stored approval request:

1. The tool handler calls `guard.requestApproval(request)` and tells the model the call
   is pending.
2. A person with an approver role, in the same tenant, who is not the requester,
   approves it in **your** app.
3. The tool handler calls `guard.execute({ request, approvalId, run })`. The guard
   re-authorizes, checks that the call is **exactly** the one approved (by hash), and
   that the approval is still valid and unused, then runs it once.

The model never sees a way to approve anything.

## Audit

Every guarded decision, approval step, and execution produces an audit event with who,
what, which tenant, the decision, and a hash of the input (never the raw input). If the
decision cannot be recorded, the tool does not run.

## Where to go next

- [Getting started](getting-started.md): from install to a guarded tool
- [Policy model](policy-model.md): the exact evaluation rules
- [Approvals](approvals.md): lifecycle, store contract, audit events
- [Security model](security.md): what agent-fence protects against, and what it does not
