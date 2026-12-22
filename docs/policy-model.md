# Policy model

This page describes exactly how agent-fence `0.1.x` reaches a decision. If the code
and this page ever disagree, that is a bug: please report it.

## Concepts

| Term | What it is | Who supplies it |
|---|---|---|
| **Principal** | The authenticated identity making the request: `id`, `tenantId`, `roles`. | Your server, from your session or auth system. **Never the model.** |
| **Resource** | The thing being acted on: `type`, `id`, `tenantId`. | Your server, loaded from your own data. |
| **Action** | What the principal wants to do, for example `employee.read`. | Your server, usually mapped from the tool being called. |
| **Input** | The tool arguments. | The model. **Untrusted.** The engine never reads it. |
| **Policy** | A rule: for this action and these roles, the effect is allow, deny, or require_approval. | You, at startup. |
| **Decision** | `{ effect, reason, policyId? }`. | The engine. |

## Policies

```ts
{
  id: "hr-read-employees",  // unique, non-empty
  action: "employee.read",  // exact action, "prefix.*", or "*"
  effect: "allow",          // "allow" | "deny" | "require_approval"
  roles: ["hr", "manager"], // non-empty list of role names, or "*" for any valid principal
}
```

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

## Configuration errors

`createPermissionEngine` validates everything up front and throws a
`ConfigurationError` on the first problem. The error carries `policyIndex` and
`policyId` when it is about a specific policy.

It rejects:

- options that are not an object, and unknown option keys
- `policies` that is not an array
- policies that are not objects, or that have a missing, empty, or duplicate `id`
- invalid action patterns, unknown effects, and invalid `roles`
- **unknown policy keys**, for example `when`, `priority`, or `approval`

Rejecting unknown keys is a security feature. Suppose you write
`when: (ctx) => ctx.principal.id === ctx.resource.attributes.ownerId` on a version
that does not support conditions. If the key were silently ignored, the policy would
allow every matching request. Instead, the engine refuses to start.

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
| 9 | Find policies whose action pattern matches and whose roles include one of the principal's roles | (none match) `deny` / `no_matching_policy` |
| 10 | The strongest matching effect wins | see below |

Tenant isolation (steps 7 and 8) runs **before** any policy, so no policy can grant
cross-tenant access, not even `{ action: "*", roles: "*", effect: "allow" }`. Tenant
ids are compared exactly: no trimming, no case folding.

### Precedence

Among matching policies, the strongest effect wins:

**deny > require_approval > allow**

- A deny for any one of the principal's roles wins over an allow for another role.
- Specificity does not matter in 0.1: a `employee.*` deny beats an `employee.read`
  allow. Explicit priorities arrive in 0.2.
- Policy order does not change the effect. Among policies with the same winning
  effect, `policyId` names the first one in declaration order.

| Matching effects | Decision |
|---|---|
| none | `deny` / `no_matching_policy` |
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
- `input` is never read.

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
| `policy_error` | deny (unexpected internal error; should never happen) |

Reason codes are safe to return to untrusted callers. `policyId` is not: it reveals your
policy structure. Use `toPublicDecision(decision)` to drop it before replying to the
model or an end user.

New reason codes may be added in minor releases. If you `switch` over them, keep a
`default` branch that treats unknown codes as a denial.
