# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/prazzolgautam62/agent-fence/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/prazzolgautam62/agent-fence/releases/tag/v0.0.1
