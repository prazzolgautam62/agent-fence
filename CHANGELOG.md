# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.1] - 2026-12-22

Documentation only; the code is the same as 0.4.0.

### Documentation

- A recording of the HR demo: a GIF at the top of the README, and a 2-minute MP4
  attached to the v0.4.0 GitHub release. The GIF uses an absolute URL so that it also
  shows on npm.
- A link to the first article, "Prompts are not authorization boundaries".
- Article drafts: article 3 shows the tenant-scoped store methods, and article 5 says
  the adapter type tests infer arguments from the options, not from a schema.

## [0.4.0] - 2026-12-22

### Added

- `@prazzol/agent-fence/mcp`: `guardMcpTool(options, handler)` wraps an MCP tool
  handler for `McpServer.registerTool`. Works with the MCP TypeScript SDK v1
  (`@modelcontextprotocol/sdk`) and v2 (`@modelcontextprotocol/server`). A call that
  does not run returns an error result whose text is a `ToolCallBlocked` JSON object.
- `@prazzol/agent-fence/ai-sdk`: `guardToolExecute(options, execute)` wraps the
  `execute` function of a Vercel AI SDK `tool()`, for `ai` v6 and v7. A call that does
  not run returns a `ToolCallBlocked` object as the tool output.
- `guardToolCall(guard, { request, approvalId, run })` in the main entry point, the
  framework-neutral core of both adapters: like `guard.execute`, but when a call needs
  approval and no approval id is given, it requests one and returns
  `{ status: "approval_pending", approvalId, expiresAt, message }`. Blocked calls return
  `{ status: "blocked", effect, reason, message }` with a fixed message per reason code.
- `docs/integrations/mcp.md` and `docs/integrations/ai-sdk.md`.
- `examples/hr-demo`: an HTTP API with an AI SDK agent (scripted, or Claude via
  `@ai-sdk/anthropic`), two tenants, employee and manager roles, a manager approval
  queue, an audit log, and an end-to-end test for each security boundary.

The adapters do not import either SDK, so neither is a dependency or peer dependency.
Integration tests run them against MCP SDK 1.32 and 2.6 and AI SDK 6.0 and 7.1.

## [0.3.1] - 2026-12-22

### Added

- Documentation: `docs/getting-started.md`, `docs/concepts.md` (with a trust-boundary
  diagram), and `docs/security.md` (threat model, mitigations, assumptions, and known
  limitations).
- A new README with a runnable quick start, a compatibility table, and a documentation
  index.

### Internal

- CI type-checks and runs the README code blocks against the packed package
  (`pnpm check:readme`), and the smoke test runs every example against it.
- Mutation testing with Stryker (`pnpm mutation`).

## [0.3.0] - 2026-12-22

### Added

- `createGuard({ engine, approvals, audit, onAuditError, now, newId })` with:
  - `execute({ request, approvalId?, run })`: re-authorizes, checks the approval,
    writes a `decision` audit event, then calls `run` once with a deep-frozen copy of
    the authorized input.
  - `requestApproval(request)`: stores a pending approval only if the request currently
    needs one.
  - `decideApproval({ approvalId, approver, outcome })` and
    `cancelApproval({ approvalId, principal })`.
- Policy `approval` settings: `{ approverRoles, ttlMs }` (default TTL 24 hours), allowed
  only on `require_approval` policies and required on all of them when using a guard.
- Approval lifecycle `pending`, `approved`, `rejected`, `cancelled`, `expired`,
  `consumed`, and the `ApprovalStore` interface (tenant-scoped, atomic compare-and-set
  `transition`).
- Audit events (`decision`, `approval.requested`, `approval.decided`,
  `approval.cancelled`, `approval.expired`, `execution.succeeded`, `execution.failed`)
  and the `AuditSink` interface.
- Reason codes: `allowed_by_approval`, `invalid_input`, `approval_missing`,
  `approval_pending`, `approval_expired`, `approval_rejected`, `approval_cancelled`,
  `approval_consumed`, `approval_binding_mismatch`, `approval_not_pending`,
  `approval_self_forbidden`, `approver_not_authorized`, `audit_failed`.
- `@prazzol/agent-fence/testing`: `createMemoryApprovalStore`, `createMemoryAuditSink`,
  `fakePrincipal`, and `verifyApprovalStore` (a conformance check for your own store).
- `docs/approvals.md`, with the store contract and reference PostgreSQL SQL.
- `examples/hr-agent`: a scripted agent with leave requests, manager approval, and
  attacks (self-approval, payload swap, replay, cross-tenant, prompt injection).

### Security

- Approvals are bound to a SHA-256 hash of the RFC 8785 canonical JSON of the policy,
  tenant, principal, action, resource, and input. Any change is
  `approval_binding_mismatch`.
- Approvals are single-use (atomic `approved` to `consumed`) and expire; 20 concurrent
  executions of one approval run `run` exactly once.
- Self-approval is always forbidden. Approvers must be in the same tenant and hold one of
  the policy's current `approverRoles`.
- No audit record, no execution: if the `decision` event cannot be written, `run` is not
  called.
- Raw input is never written to audit events, only its hash.
- Records returned by the store are validated; a record for another id or tenant throws.

## [0.2.0] - 2026-12-22

### Added

- Conditions: a policy's optional `when(context)` callback, sync or async, narrows when
  it matches. It must return exactly `true` to match.
- `ConditionContext` with `action`, `principal`, `resource`, and the untrusted `input`.
  It is a frozen deep copy (`structuredClone`) built once per request, only when a
  condition runs, and shared by all conditions of that request.
- `isOwner(attribute = "ownerId")` helper: matches when `resource.attributes[attribute]`
  is strictly equal to `principal.id`.
- `priority` (integer, default 0): policies are evaluated in priority groups, highest
  first, and the first group with a match decides. Within a group, deny >
  require_approval > allow as before.
- `conditionTimeoutMs` option (default 2000) and `onConditionError` callback, which
  receives a `ConditionError` with `policyId`, `failure` (`"threw"`, `"timeout"`, or
  `"invalid_result"`), and the original error as `cause`.
- `ConditionError`, `ConditionFailure`, `Condition`, and `ConditionContext` exports.
- `examples/multi-tenant-saas`: a support desk with ownership checks, an async team
  lookup, refund limits from tool input, a priority guardrail, and a failing dependency.

### Changed

- `when` and `priority` are now valid policy keys. Other unknown keys are still
  rejected, and the error message now lists the supported keys.

### Security

- A condition that throws, rejects, times out, or returns a non-boolean denies the
  **whole request** with `policy_error` (and the policy's `policyId`). It never just
  skips its policy, so a broken deny condition cannot fall through to an allow.
- A condition that resolves after its timeout is ignored, and a late rejection is not
  reported as unhandled.
- Conditions cannot change the caller's objects, and changes the caller makes while an
  async condition runs are not visible to it.
- `input` and `attributes` are read only when a condition runs. Values that cannot be
  cloned, and `attributes` that are not plain objects, deny with `invalid_request`.
- No priority or condition can override tenant isolation, which still runs before any
  policy.

## [0.1.0] - 2026-12-22

### Added

- Policy evaluation in `createPermissionEngine()`: deny by default, role matching
  (a list of roles or `"*"`), and action patterns (exact, `prefix.*`, or `*`).
- Precedence: deny > require_approval > allow. Among equal effects, `policyId` names the
  first policy in declaration order.
- Tenant isolation before any policy runs: missing tenants deny with `missing_tenant`,
  and cross-tenant requests deny with `tenant_mismatch`.
- `globalResourceTypes` option for resources that no tenant owns.
- `ConfigurationError`, thrown at startup for malformed options or policies, including
  unknown policy keys. It carries `policyIndex` and `policyId`.
- `toPublicDecision()` to strip internal details before replying to untrusted callers.
- `PublicDecision` and `ConfigurationErrorDetails` types, and the `MAX_ACTION_LENGTH`
  constant.
- Security regression tests, property-based tests against a reference model, and a
  runnable example in `examples/basic-typescript`.
- Documentation of the policy model in `docs/policy-model.md`.

### Changed

- `PermissionEngine.authorize` is now declared as a readonly function property, so it
  can be passed around without binding.
- Malformed engine options now throw `ConfigurationError` instead of `TypeError`.

### Security

- `authorize()` never throws or rejects. Malformed requests, throwing getters, and
  hostile proxies all produce a `deny`.
- Only own properties of the request, principal, and resource are read, each exactly
  once. Values inherited through prototype pollution are treated as missing.
- The untrusted `input` field is never read.
- Policies are copied and frozen at creation; later changes to the caller's objects
  have no effect.

## [0.0.1] - 2026-12-22

### Added

- Published as `@prazzol/agent-fence`. npm rejected the unscoped name `agent-fence`
  as too similar to the existing `agentfence` package.
- Public types: `Principal`, `Resource`, `AuthorizationRequest`, `Policy`, `Decision`,
  `Effect`, `ReasonCode`, `PermissionEngine`, `PermissionEngineOptions`.
- `createPermissionEngine()` placeholder. It validates its options and **denies every
  request**. Policy evaluation arrives in 0.1.0.

[Unreleased]: https://github.com/prazzolgautam62/agent-fence/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/prazzolgautam62/agent-fence/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/prazzolgautam62/agent-fence/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/prazzolgautam62/agent-fence/releases/tag/v0.0.1
