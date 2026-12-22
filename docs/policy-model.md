# Policy model

This page describes exactly how agent-fence `0.3.x` reaches a decision. If the code
and this page ever disagree, that is a bug: please report it.

## Concepts

| Term | What it is | Who supplies it |
|---|---|---|
| **Principal** | The authenticated identity making the request: `id`, `tenantId`, `roles`, optional `attributes`. | Your server, from your session or auth system. **Never the model.** |
| **Resource** | The thing being acted on: `type`, `id`, `tenantId`, optional `attributes`. | Your server, loaded from your own data. |
| **Action** | What the principal wants to do, for example `employee.read`. | Your server, usually mapped from the tool being called. |
| **Input** | The tool arguments. | The model. **Untrusted.** Only conditions can see it. |
| **Policy** | A rule: for this action and these roles (and, optionally, when this condition holds), the effect is allow, deny, or require_approval. | You, at startup. |
| **Decision** | `{ effect, reason, policyId? }`. | The engine. |

## Policies

```ts
{
  id: "agents-small-refunds",  // unique, non-empty
  action: "refund.create",     // exact action, "prefix.*", or "*"
  effect: "allow",             // "allow" | "deny" | "require_approval"
  roles: ["agent"],            // non-empty list of role names, or "*" for any valid principal
  priority: 0,                 // optional integer, default 0
  when: ({ input }) => amountOf(input) <= 100, // optional condition (sync or async)
}
```

A `require_approval` policy can also say who may approve, and for how long an approval
stays valid. `createGuard` requires this on every `require_approval` policy:

```ts
{
  id: "payroll-needs-cfo",
  action: "payroll.run",
  effect: "require_approval",
  roles: ["finance"],
  approval: { approverRoles: ["cfo"], ttlMs: 4 * 60 * 60 * 1000 }, // ttlMs default: 24 hours
}
```

`approverRoles` must list roles explicitly (`"*"` is not allowed). See
[approvals.md](approvals.md) for the approval lifecycle.

### Action names

Actions are lowercase segments separated by dots. Each segment uses `a-z`, `0-9`, `_`,
and `-`. The maximum length is 256 characters.

Valid: `employee.read`, `payroll.run_monthly`, `crm.contact.export-csv`

Invalid: `Employee.read` (uppercase), `employee..read`, `employee.read ` (space), `sendEmail`

Uppercase is rejected on purpose. If actions were case-insensitive in your app but
case-sensitive here, `Employee.Delete` could slip past a deny rule for
`employee.delete`. Requiring one canonical spelling removes that class of bug.

### Action patterns in policies

| Pattern | Matches | Does not match |
|---|---|---|
| `employee.read` | `employee.read` | `employee.read.all`, `employee` |
| `employee.*` | `employee.read`, `employee.salary.read` | `employee`, `employees.read` |
| `*` | every action | (nothing) |

A wildcard may appear only as the whole pattern (`*`) or as the last segment
(`employee.*`). Requests may never contain wildcards.

### Roles

- `roles: ["hr", "manager"]`: the policy applies if the principal has **at least one**
  of these roles. Role names are compared exactly (case-sensitive).
- `roles: "*"`: the policy applies to any valid principal, including one with no roles.
- An empty list, empty role names, and `"*"` inside a list are all configuration errors.

### Conditions (`when`)

A condition narrows a policy. The policy matches only if its action and roles match
**and** its condition returns exactly `true`:

| The condition... | Result |
|---|---|
| returns `true` (or resolves to `true`) | the policy matches |
| returns `false` (or resolves to `false`) | the policy does not match; evaluation continues |
| returns anything else (`undefined`, `1`, `"true"`, ...) | **the whole request is denied** with `policy_error` |
| throws or rejects | **the whole request is denied** with `policy_error` |
| is async and takes longer than `conditionTimeoutMs` (default 2000 ms) | **the whole request is denied** with `policy_error` |

A failing condition never just "skips" its policy. If a deny policy's condition
crashed and was skipped, the request could fall through to an allow. Failing the
whole request closed avoids that.

`policy_error` decisions include the `policyId` of the failing policy. The
`onConditionError` option receives a `ConditionError` with `policyId`, `failure`
(`"threw"`, `"timeout"`, or `"invalid_result"`), and the original error as `cause`.
Use it for logging; anything it throws is ignored.

A timed-out condition keeps running in the background (JavaScript cannot cancel it),
but its result is ignored and a late rejection is not reported as unhandled.

#### What a condition sees

```ts
interface ConditionContext {
  action: string;
  principal: Principal; // trusted
  resource: Resource;   // trusted
  input: unknown;       // UNTRUSTED: the model's tool arguments
}
```

- The context is a **frozen deep copy**, made with `structuredClone` when the first
  condition of a request runs. A condition cannot change your objects, and changes you
  make while an async condition runs are not visible to it.
- All conditions of one request share the same context object.
- Dates, maps, sets, and cyclic data are fine. Values that cannot be cloned (functions,
  proxies, class instances with private state) deny the request with `invalid_request`,
  but only when a condition actually needs the context.
- `attributes` must be a plain object when present. Anything else denies with
  `invalid_request` when a condition runs.
- `input` is untrusted. Use it for limits ("refund amount is at most 100"), never to
  decide who someone is or which tenant they belong to.

#### Ownership helper

`isOwner(attribute = "ownerId")` matches when `resource.attributes[attribute]` is
strictly equal to `principal.id`. A missing attribute, or an owner inherited from a
prototype, does not match.

```ts
{ id: "customers-read-own-tickets", action: "ticket.read", effect: "allow", roles: ["customer"], when: isOwner("customerId") }
```

### Priority

`priority` is an integer, `0` by default. Policies are evaluated in priority groups,
highest first. **The first group that contains a matching policy decides**; lower
groups are not consulted, and their conditions never run.

Typical use:

- **Guardrails:** a high-priority deny that nothing can override, for example
  `{ action: "*", effect: "deny", roles: "*", priority: 100, when: isSuspended }`.
- **Exceptions:** a higher-priority allow that overrides a broader deny. This is
  powerful: a priority-10 allow beats every default-priority deny. Keep exceptions few,
  narrow, and conditional.

No priority can override tenant isolation, which runs before any policy.

## Configuration errors

`createPermissionEngine` validates everything up front and throws a
`ConfigurationError` on the first problem. The error carries `policyIndex` and
`policyId` when it is about a specific policy.

It rejects:

- options that are not an object, and unknown option keys
- `policies` that is not an array
- policies that are not objects, or that have a missing, empty, or duplicate `id`
- invalid action patterns, unknown effects, and invalid `roles`
- a `priority` that is not an integer, and a `when` that is not a function
- `approval` on a policy whose effect is not `require_approval`, unknown approval keys,
  missing, empty, or wildcard `approverRoles`, and a `ttlMs` that is not a positive
  integer
- a `conditionTimeoutMs` that is not a number greater than 0 (and at most 2^31 − 1),
  and an `onConditionError` that is not a function
- **unknown policy keys**, for example a misspelled `priorty`

Rejecting unknown keys is a security feature. Suppose you write a key that a future
version will support, on a version that does not. If the key were silently ignored, the
policy could grant more than you intended. Instead, the engine refuses to start.

The engine copies and freezes the policies when it is created. Changing the objects
you passed in afterwards has no effect.

## Evaluation order

`authorize(request)` never throws and never rejects. Every failure is a `deny`.

| Step | Check | Failure decision |
|---|---|---|
| 1 | `request` is an object | `deny` / `invalid_request` |
| 2 | `action` is a valid action name | `deny` / `invalid_request` |
| 3 | `principal` is an object with a non-empty string `id` | `deny` / `missing_principal` |
| 4 | `principal.tenantId` is a non-empty string | `deny` / `missing_tenant` |
| 5 | `principal.roles` is an array of non-empty strings | `deny` / `invalid_request` |
| 6 | `resource` is an object with non-empty string `type` and `id` | `deny` / `invalid_request` |
| 7 | `resource.tenantId` is present (not required for `globalResourceTypes`) | `deny` / `missing_tenant` |
| 8 | `resource.tenantId`, if present, is a string equal to `principal.tenantId` | `deny` / `invalid_request` or `tenant_mismatch` |
| 9 | For each priority group, highest first: try deny policies, then require_approval, then allow, each in declaration order. A policy matches if its action pattern and roles match and its condition (if any) returns `true`. | condition failure: `deny` / `policy_error` |
| 10 | The first matching policy decides | see below |
| 11 | Nothing matched in any group | `deny` / `no_matching_policy` |

Tenant isolation (steps 7 and 8) runs **before** any policy, so no policy can grant
cross-tenant access, not even `{ action: "*", roles: "*", effect: "allow", priority: 1e9 }`.
Tenant ids are compared exactly: no trimming, no case folding.

### Precedence

1. **Higher priority wins.** The highest priority group with a match decides.
2. **Within a group: deny > require_approval > allow.** A deny for any one of the
   principal's roles wins over an allow for another role.
3. **Specificity does not matter.** An `employee.*` deny beats an `employee.read` allow
   at the same priority. Use `priority` to express exceptions.
4. **Policy order does not change the effect.** Among policies with the same winning
   effect in the winning group, `policyId` names the first one in declaration order.

Because deny policies are tried first, an allow policy's condition is never called
once a deny in the same group has matched.

| Matching effects in the winning group | Decision |
|---|---|
| (no group has a match) | `deny` / `no_matching_policy` |
| allow | `allow` / `allowed_by_policy` |
| require_approval (with or without allow) | `require_approval` / `approval_required` |
| deny (with anything) | `deny` / `denied_by_policy` |

## Reading the request safely

- Only **own properties** are read. A value inherited from a prototype, including one
  planted by prototype pollution such as `Object.prototype.tenantId = "x"`, counts as
  missing. Pass plain data objects. A class instance whose fields are prototype getters
  is treated as missing data and denied.
- Each field is read **once**, so a getter cannot return one value for a check and
  another for a later use.
- A getter or proxy that throws produces `deny` / `invalid_request`, not an exception.
- `input` and `attributes` are read **only** when a condition runs, and then exactly
  once, into the frozen condition context. Without conditions, the engine never reads
  them.

## Reason codes

| Code | Effect |
|---|---|
| `allowed_by_policy` | allow |
| `approval_required` | require_approval |
| `denied_by_policy` | deny |
| `no_matching_policy` | deny |
| `invalid_request` | deny |
| `missing_principal` | deny |
| `missing_tenant` | deny |
| `tenant_mismatch` | deny |
| `policy_error` | deny (a condition failed; `policyId` names its policy) |

Returned only by a guard (`createGuard`); see [approvals.md](approvals.md):

| Code | Effect |
|---|---|
| `allowed_by_approval` | allow |
| `invalid_input` | deny |
| `approval_missing` | require_approval |
| `approval_pending` | require_approval |
| `approval_expired` | require_approval |
| `approval_rejected` | deny |
| `approval_cancelled` | deny |
| `approval_consumed` | deny |
| `approval_binding_mismatch` | deny |
| `approval_not_pending` | deny |
| `approval_self_forbidden` | deny |
| `approver_not_authorized` | deny |
| `audit_failed` | deny |

Reason codes are safe to return to untrusted callers. `policyId` is not: it reveals your
policy structure. Use `toPublicDecision(decision)` to drop it before replying to the
model or an end user.

New reason codes may be added in minor releases. If you `switch` over them, keep a
`default` branch that treats unknown codes as a denial.
