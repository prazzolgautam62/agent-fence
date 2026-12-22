# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/prazzolgautam62/agent-fence/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/prazzolgautam62/agent-fence/compare/v0.0.1...v0.1.0
[0.0.1]: https://github.com/prazzolgautam62/agent-fence/releases/tag/v0.0.1
