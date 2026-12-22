# Security model

This page says what agent-fence protects against, what it assumes, and what it does not
do. Read it before relying on agent-fence in production.

## What it protects

agent-fence decides, on your server, whether a tool call proposed by an AI model may
run. Its job is to make that decision **explicit, deterministic, and fail-closed**, and
to make an approved call run **exactly once, exactly as approved**.

## Trust boundaries

| Input | Trusted | Why |
|---|---|---|
| `principal`, `approver` | **Yes** | Built by your server from your authentication. agent-fence cannot verify them. |
| `resource` | **Yes** | Loaded by your server. Its `tenantId` and `attributes` drive isolation and conditions. |
| `action` | **Yes** | Chosen by your tool mapping, not the model. |
| Policies and options | **Yes** | Written by you, validated at startup. |
| `input` (tool arguments) | **No** | Written by the model, which may be manipulated by prompt injection. |
| Approval store, audit sink | Partly | Your code. The guard validates records it reads, but cannot make a store atomic. |

## Threats and mitigations

| Threat | Mitigation |
|---|---|
| The model calls a tool it should not | Deny by default; every allow must come from a matching policy. |
| Prompt injection puts "role: admin" or another user id in the arguments | Identity is never read from `input`. Conditions get `input` only as a separate, clearly untrusted field. |
| A user reaches another tenant's data | Tenant check before any policy; no policy, priority, or condition can override it. Approvals are looked up per tenant. |
| A missing or malformed identity is treated as anonymous access | Missing principal, tenant, or roles deny with a specific reason. Tenants are never defaulted. |
| Prototype pollution supplies a tenant or role (`Object.prototype.tenantId = ...`) | Only own properties are read. |
| A getter or proxy returns one value for the check and another for use | Each field is read once; conditions and `run` get frozen copies. |
| A policy condition throws, hangs, or returns a truthy non-boolean | The whole request is denied with `policy_error`; a broken deny rule cannot fall through to an allow. |
| A misspelled policy key silently disables a restriction | Unknown keys throw a `ConfigurationError` at startup. |
| The model or user swaps the payload after approval | The approval is bound to a SHA-256 hash of the canonical policy, tenant, principal, action, resource, and input. |
| An approval is replayed | `approved` to `consumed` is an atomic compare-and-set; the call runs once even under concurrency. |
| An old approval is used much later | Approvals expire (default 24 hours, per policy). |
| The requester approves their own request | Always refused, even if they hold an approver role. |
| An approver from another tenant, or without the role, approves | Refused; the record is invisible from other tenants, and approver roles are read from the current policies. |
| The input changes between approval check and execution | `run` gets a deep-frozen copy of the exact input that was hashed and authorized. |
| An action runs without an audit trail | The decision event is written before `run`; if it fails, nothing runs. |
| Sensitive tool input leaks into audit logs | Events carry only an input hash. |
| Decisions reveal policy structure to the model | `toPublicDecision` strips `policyId`. |
| Very large or deeply nested input exhausts the server | Canonicalization stops at 64 levels and 1,000,000 values. |

## Assumptions

agent-fence is only as strong as these:

1. **Your authentication is correct**, and `principal` and `approver` come from it.
2. **Resources are loaded by your code**, with the right `tenantId`.
3. **Every tool goes through agent-fence.** A tool reachable another way is not protected.
4. **Your approval store** is tenant-scoped and its `transition` is atomic. Check it with
   `verifyApprovalStore`.
5. **Your approval UI** shows approvers the real payload (`record.input`).
6. **Your policies** say what you mean. Test them.

## Non-goals and known limitations

- **No authentication.** agent-fence does not verify identities, sessions, or tokens.
- **No content filtering.** It does not inspect prompts or outputs for harmful content,
  secrets, or prompt injection. It limits what injected instructions can *do*.
- **No rate limiting or quotas.** Use your API gateway.
- **Specificity does not affect precedence.** `employee.*` deny beats `employee.read`
  allow at the same priority. Use `priority` for exceptions.
- **Conditions are your code.** A condition that trusts `input` for identity or tenant
  decisions defeats the model. Use `input` only for limits such as amounts.
- **Timed-out conditions keep running.** JavaScript cannot cancel them; their results
  are ignored.
- **`run` cannot be undone.** If it has side effects and then throws, the approval is
  still consumed. If the audit sink fails after an approval is consumed, the approval
  is used up and nothing runs.
- **Clock trust.** Expiry uses the guard's `now()` (default `Date.now()`); a server with
  a wrong clock accepts or rejects approvals at the wrong time.
- **In-memory helpers are for tests.** `@prazzol/agent-fence/testing` keeps state in
  process memory: nothing is durable or shared between instances.
- **Audit events are not tamper-proof.** Integrity and retention are your log
  pipeline's job.
- **`policyId` is internal.** Do not show full decisions to untrusted callers.

## Reporting a vulnerability

See [SECURITY.md](../SECURITY.md). Please report privately through GitHub security
advisories, not public issues.
