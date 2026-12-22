# Security Policy

agent-fence makes authorization decisions, so security reports are taken seriously.

## Supported versions

| Version | Supported |
|---|---|
| `0.x` (latest minor) | Yes |
| Older `0.x` minors | No. Upgrade to the latest minor. |

Before 1.0, fixes ship only in the latest minor release.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Report it privately through GitHub:
[Report a vulnerability](https://github.com/prazzolgautam62/agent-fence/security/advisories/new)

Please include:

- the affected version
- a minimal reproduction (policies, request, and the decision you got vs. the decision you expected)
- the impact you believe it has (for example: cross-tenant access, approval replay, executing a denied action)

## What to expect

This project has one maintainer, so these are targets, not guarantees:

- acknowledgement within 5 business days
- an initial assessment within 10 business days
- a fix and a GitHub security advisory for confirmed issues, with credit if you want it

Please give a reasonable window to release a fix before disclosing publicly.

## In scope

Bugs in this library that cause a wrong authorization outcome, for example:

- a request is allowed when no policy grants it, or when evaluation fails
- a principal reaches a resource in another tenant
- an approval is reused, outlives its expiry, or authorizes a different payload
- a denied or pending action reaches the protected executor
- untrusted tool input changes the trusted principal or resource
- a requester approves their own request, or an approver from another tenant or without
  an approver role succeeds
- a guarded `run` executes although the audit sink failed

## Out of scope

- Applications that pass untrusted identity or tenant data as the trusted `principal`.
  See the security model in [docs/design.md](docs/design.md).
- Vulnerabilities in your own authentication, data stores, or tool implementations,
  including an `ApprovalStore` that is not tenant-scoped or not atomic (check it with
  `verifyApprovalStore`).
- The `0.0.x` placeholder releases, which deny every request by design.
- Behavior documented as a known limitation in [docs/policy-model.md](docs/policy-model.md)
  (for example, that pattern specificity does not affect precedence; use `priority`), and
  conditions that themselves trust values from the untrusted `input`.
