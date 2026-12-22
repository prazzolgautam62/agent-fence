# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.0.1] - 2026-12-22

### Added

- Published as `@prazzol/agent-fence`. npm rejected the unscoped name `agent-fence`
  as too similar to the existing `agentfence` package.
- Public types: `Principal`, `Resource`, `AuthorizationRequest`, `Policy`, `Decision`,
  `Effect`, `ReasonCode`, `PermissionEngine`, `PermissionEngineOptions`.
- `createPermissionEngine()` placeholder. It validates its options and **denies every
  request**. Policy evaluation arrives in 0.1.0.

[Unreleased]: https://github.com/prazzolgautam62/agent-fence/compare/v0.0.1...HEAD
[0.0.1]: https://github.com/prazzolgautam62/agent-fence/releases/tag/v0.0.1
