# agent-fence: Implementation Plan

- **Date:** 2026-12-17
- **Author:** Prajwal Gautam · **npm user:** `prazzol` · **GitHub user:** `prazzolgautam62`
- **Package:** `@prazzol/agent-fence` (npm rejected unscoped `agent-fence` on 2026-12-22, see Finding 1)
- **Repo:** `https://github.com/prazzolgautam62/agent-fence` (does not exist yet)
- **Source of requirements:** `README.md` (the current README is a design doc; it moves to `docs/design.md` in Phase 0)

---

## 0. Findings that change the README plan

### Finding 1: Package name

| Name | Status |
|---|---|
| `agent-permission-kit` | **Taken.** Truta446, v0.2.0, Oct 2026, MIT. Same pitch as ours ("allow, deny, or require human approval for every tool call"). |
| `agentfence` | **Taken.** Dev-Atmos, v0.3.0. A security *scanner* for AI agents and MCP servers. Same space, different product. |
| `agent-fence` | Free on the registry. |
| `@prazzol/agent-fence` | Free. Always publishable under your user scope. |

**Risk:** npm rejects new package names that differ from an existing name only by
punctuation (`.`, `-`, `_`). `agent-fence` minus punctuation is `agentfence`, which
exists. Expect a publish error along the lines of "too similar to existing package".
`npm view` returning 404 does not prove a name is publishable.

**Outcome (2026-12-22):** confirmed. `npm publish` of `agent-fence` failed with
`403 Package name too similar to existing package agentfence`. The package is now
**`@prazzol/agent-fence`**. The project, repo, and brand stay "agent-fence".

**Original plan:** check this on day 1. Phase 0 publishes a real (deny-all) `0.0.1`. If npm
refuses the name, switch to `@prazzol/agent-fence` before any docs, badges, or examples
reference it. Scoped names are not checked against unscoped names. Keep the package
name in a single constant so a rename touches only a few files.

Also expect brand overlap on GitHub with `Dev-Atmos/AgentFence`. Add a one-line note
to the README: "not affiliated with the AgentFence scanner".

### Finding 2: Direct competitor (`agent-permission-kit`, Truta446)

From its README (checked 2026-12-17), it already ships:

- allow/deny/require_approval, deny-by-default, wildcard rules, fail-closed behavior
- a synchronous approval callback (`onApprovalRequired`) with a timeout and an abort signal
- audit events with redaction
- adapters for the MCP SDK, Vercel AI SDK, OpenAI Agents JS, and Claude Agent SDK
- zero runtime dependencies

Gaps we can target:

- **No tenant model.** It has no tenant concept at all.
- **No durable, out-of-band approvals.** In its model, approval happens inside one
  in-process call with a timeout. Real workflows need someone (a manager, finance) to
  approve hours later, from another process or UI. That needs a stored approval that
  is bound to a payload hash, expires, can be used only once, and is checked again at
  execution time.
- **No RBAC.** It uses rules keyed by tool name plus ad-hoc context checks. It has no
  principal, role, or resource model.

**Positioning:** a multi-tenant authorization core with durable approvals bound to the
exact payload. Do not race them on the number of adapters. Ship 2 adapters, done well.

The full review is in [docs/competitor-review-2026-12.md](docs/competitor-review-2026-12.md).
Two findings from it matter most:

- No project combines, for individual tool calls, a stored approval resolved later,
  binding to a payload hash, single use, expiry after approval, and approver ≠
  requester. CapFence (Python) stores approvals but, per its source, never consumes
  or expires them once approved.
- `@shieldaai/agent-guard` (Apache-2.0, TypeScript) already models `tenantId` and
  approvals for an exact call with an expiry. Its durable executor is labelled
  "Labs". It is the closest overlap with our positioning, so compare against it
  before each release.

### Finding 3: Toolchain as of Dec 2026

- **TypeScript:** `typescript@latest` is 7.0.2 (native compiler). `typescript-eslint`
  8.76 supports only TypeScript `>=4.8.4 <6.1.0`. **Develop on TS 6.0.x** and type-test
  consumers against TS 5.5, 6.0, and 7.0.
- **Node:** 20 is end-of-life. The live LTS lines are 22 (Jod), 24 (Krypton), and
  26 (Lithium). This machine runs 24.13.
- **Tool versions:** pnpm 12.29, Vitest 5.1, ESLint 10, fast-check 5, AI SDK (`ai`)
  7.1, `@modelcontextprotocol/sdk` 1.32.
- **Local state:** pnpm is not installed (corepack 0.34 is available). npm is not
  logged in (`npm whoami` returns 401). `gh` is logged in as `prazzolgautam62`. The
  folder is not a git repo yet.

---

## 1. Decisions (answers to README §13 open questions)

| Question | Decision | Why |
|---|---|---|
| Package name | `@prazzol/agent-fence` | Finding 1: npm rejected `agent-fence`. |
| License | MIT, `Copyright (c) 2026 Prajwal Gautam` | Already planned. |
| Node support | `engines: ">=22.12"`. CI matrix: 22, 24, 26. | 22.12+ can `require()` ESM without a flag, so we can ship ESM only. |
| Module format | ESM only, built with plain `tsc` | Zero runtime deps. CJS users can still `require()` it on Node 22.12+. |
| Min TypeScript (consumers) | 5.5 | Type-tested in CI on 5.5, 6.0, and 7.0. |
| Runtime APIs | Web standards only in `src/` (`crypto.subtle`, `crypto.randomUUID`, `structuredClone`). No `node:*` imports. | Runs on Node, Bun, Deno, and edge runtimes. Enforced by a lint rule. |
| Precedence | Highest `priority` wins. Ties go deny > require_approval > allow. Default priority is 0. | Explicit and testable. In 0.1 every policy has priority 0, so deny always overrides. |
| Default | Deny (`no_matching_policy`) | README requirement. `allow` can never be the default. |
| Trusted context | `principal` comes only from server code (session or auth). Tool/model arguments go only into `input`. Adapters take a `getPrincipal(serverCtx)` callback and never read identity from arguments. | README requirement. |
| Approval expiry | Default TTL 24h, configurable per policy | Human approvals take hours, not seconds. |
| One-time use | Always on, not configurable | Prevents replay. |
| Self-approval | Always forbidden (approver id must differ from requester id) | HR example requirement. |
| Audit sink failure | Fail closed before execution (no audit record means no execution). After execution, report the error through `onAuditError` and still return the result. | We cannot undo an executed action. |
| First integration | MCP server adapter, then the AI SDK adapter | MCP is the widest tool protocol. |
| Versioning | Tag-driven releases with a hand-written `CHANGELOG.md` (Keep a Changelog format) | Smallest toolchain for one maintainer. |

---

## 2. Repository layout

The repo root is the publishable package. Examples live in a pnpm workspace. Adapters
are subpath exports with optional peer dependencies, not separate packages (README §6:
"do not create a package for every folder"). Split them into packages later only if
their dependencies conflict.

```text
agent-fence/
├── src/
│   ├── index.ts              # public API barrel (keep small)
│   ├── types.ts              # Principal, Resource, Policy, Decision, ReasonCode
│   ├── engine.ts             # createPermissionEngine
│   ├── validate.ts           # policy + request validation
│   ├── match.ts              # action matching (exact, trailing ".*")
│   ├── combine.ts            # precedence
│   ├── canonical-json.ts     # RFC 8785 subset, rejects non-JSON values
│   ├── hash.ts               # SHA-256 via crypto.subtle
│   ├── approvals/            # ApprovalStore interface, lifecycle (0.3)
│   ├── audit/                # AuditSink interface, events (0.3)
│   ├── execute.ts            # guarded execution (0.3)
│   ├── testing/              # in-memory store, memory sink, fake principals
│   └── adapters/
│       ├── mcp.ts            # 0.4, peer: @modelcontextprotocol/sdk
│       └── ai-sdk.ts         # 0.4, peer: ai
├── tests/
│   ├── unit/
│   ├── security/             # one file per README §7 regression bullet
│   ├── property/             # fast-check invariants
│   ├── types/                # *.test-d.ts + consumer.ts for the TS matrix
│   └── pack/smoke.mjs        # npm pack, then install into a temp dir, then run
├── examples/
│   ├── basic-typescript/
│   ├── multi-tenant-saas/
│   └── hr-agent/             # portfolio demo
├── docs/
│   ├── design.md             # the current README, moved
│   ├── getting-started.md
│   ├── concepts.md
│   ├── policy-model.md       # evaluation order + precedence table
│   ├── approvals.md          # lifecycle + store contract + reference SQL
│   ├── security.md           # threat model, limits, non-goals
│   ├── competitor-review-2026-12.md
│   └── integrations/
├── .github/
│   ├── workflows/ci.yml
│   ├── workflows/release.yml
│   ├── dependabot.yml
│   ├── ISSUE_TEMPLATE/
│   └── pull_request_template.md
├── README.md  CHANGELOG.md  CONTRIBUTING.md  SECURITY.md  LICENSE
├── package.json  pnpm-workspace.yaml  tsconfig.json  tsconfig.build.json
├── eslint.config.js  vitest.config.ts
```

Subpath exports: `@prazzol/agent-fence`, `@prazzol/agent-fence/testing`, `@prazzol/agent-fence/mcp`, `@prazzol/agent-fence/ai-sdk`.

---

## 3. Core design

### 3.1 Types (sketch)

```ts
export type Effect = "allow" | "deny" | "require_approval";

export interface Principal {
  readonly id: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface Resource {
  readonly type: string;
  readonly id: string;
  readonly tenantId?: string; // required unless the type is in globalResourceTypes
  readonly attributes?: Readonly<Record<string, unknown>>;
}

export interface AuthorizationRequest<I = unknown> {
  readonly action: string;
  readonly principal: Principal;  // trusted, from the server
  readonly resource: Resource;    // trusted, loaded by the server
  readonly input?: I;             // untrusted, from the model
}

export interface Policy {
  readonly id: string;                     // required: shows up in audit records
  readonly action: string;                 // "employee.read" | "employee.*"
  readonly effect: Effect;
  readonly roles: readonly string[] | "*"; // explicit; "*" = any authenticated principal
  readonly priority?: number;              // 0.2
  readonly when?: (ctx: ConditionContext) => boolean | Promise<boolean>; // 0.2
  readonly approval?: { approverRoles: readonly string[]; ttlMs?: number }; // 0.3
}

export type ReasonCode =
  | "allowed_by_policy" | "denied_by_policy" | "approval_required"
  | "no_matching_policy" | "invalid_request" | "missing_principal"
  | "missing_tenant" | "tenant_mismatch" | "invalid_input" | "policy_error"
  // 0.3
  | "approval_missing" | "approval_pending" | "approval_rejected"
  | "approval_expired" | "approval_consumed" | "approval_binding_mismatch"
  | "approval_self_forbidden" | "approver_not_authorized" | "audit_failed";

export interface Decision {
  readonly effect: Effect;
  readonly reason: ReasonCode;
  readonly policyId?: string; // internal only; strip it with toPublicDecision()
}
```

Policies and decisions are frozen. `toPublicDecision(d)` returns `{ effect, reason }`
only, so the result can go to untrusted callers or the model.

### 3.2 Evaluation order (fail closed at every step)

1. **Validate the request.** Check that `action` matches `^[a-z0-9_-]+(\.[a-z0-9_-]+)*$`,
   `principal.id` is non-empty, `roles` is an array of strings, and `tenantId` is
   non-empty. A failure denies with `invalid_request`, `missing_principal`, or
   `missing_tenant`.
2. **Check tenancy.** A resource with no `tenantId` denies with `missing_tenant`,
   unless `resource.type` is listed in the engine option `globalResourceTypes`. If
   `resource.tenantId !== principal.tenantId`, deny with `tenant_mismatch`. This step
   runs before any policy, so no policy can override it.
3. **Match policies.** A policy matches when its action matches and its roles intersect
   the principal's roles (or are `"*"`).
4. **Evaluate conditions (0.2).** A condition that throws, rejects, times out
   (`conditionTimeoutMs`), or returns a non-boolean denies the whole decision with
   `policy_error`. It does not just skip that policy.
5. **Default.** If nothing matched, deny with `no_matching_policy`.
6. **Combine.** Take the highest-priority group. Within it, deny > require_approval >
   allow.
7. Return a frozen `Decision`.

**Engine creation** validates every policy (duplicate ids, bad action patterns, empty
roles, unknown effect, `approval` config on a non-approval effect) and **throws** on
the first error. A bad config should fail loudly at startup, not silently at request
time.

### 3.3 Approvals (0.3)

```ts
type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled" | "consumed";

interface ApprovalRecord {
  id: string; tenantId: string; action: string;
  resource: { type: string; id: string };
  requesterId: string; bindingHash: string;
  status: ApprovalStatus;
  createdAt: number; expiresAt: number;
  decidedBy?: string; decidedAt?: number; consumedAt?: number;
}

interface ApprovalStore {
  create(record: ApprovalRecord): Promise<void>;
  get(id: string, tenantId: string): Promise<ApprovalRecord | undefined>;
  /** Atomic compare-and-set. Resolves false if current status !== from. */
  transition(id: string, tenantId: string, from: ApprovalStatus, to: ApprovalStatus,
             patch: Partial<ApprovalRecord>): Promise<boolean>;
}
```

- **Binding hash:** SHA-256 of the canonical JSON of
  `{ v: 1, action, tenantId, resource: { type, id }, principalId, input }`.
  Canonical JSON sorts keys and rejects `undefined`, functions, symbols, `bigint`,
  `NaN`/`Infinity`, `Date`, `Map`, class instances, and cycles. Any of those makes the
  input `invalid_input`, which denies.
- **`requestApproval(req)`:** allowed only when `authorize(req)` returns
  `require_approval`. Stores a `pending` record. The id comes from `crypto.randomUUID()`.
- **`decideApproval({ approvalId, approver, outcome })`:** `approver` comes from trusted
  server context. It must belong to the same tenant, must not be the requester, and
  must hold a role in the policy's `approverRoles`, re-read from the *current* policy
  set. If the record has expired, move it to `expired` and deny. Otherwise apply the
  outcome with a CAS (compare-and-set) from `pending` to `approved` or `rejected`.
- **`execute({ request, approvalId?, run })`:**
  1. Re-authorize. If the result is `deny`, never call `run`.
  2. If the result is `allow`, call `run(frozenInputSnapshot)`.
  3. If the result is `require_approval`, load the record. Check the tenant, that the
     status is `approved`, that it has not expired, that the requester is this
     principal, and that the hash recomputed from the current request matches. Then
     apply the CAS from `approved` to `consumed`. Only if the CAS succeeds, call
     `run(frozenInputSnapshot)`.
  4. `run` receives the deep-frozen snapshot of the input that was authorized, never
     the caller's mutable object. This blocks changes between check and use.
- `now()` and `newId()` are injectable for deterministic tests.
- `docs/approvals.md` spells out the atomicity contract and gives reference Postgres
  SQL (`UPDATE … SET status='consumed' WHERE id=$1 AND tenant_id=$2 AND status='approved'`
  then check the affected row count). The core never ships a database driver.

### 3.4 Audit (0.3)

- `AuditSink { write(event: AuditEvent): void | Promise<void> }`
- Events: `decision`, `approval.requested`, `approval.decided`, `approval.expired`,
  `execution.started`, `execution.succeeded`, `execution.failed`.
- Every event carries: `eventId`, `time`, `tenantId`, `principalId`, `action`,
  `resource`, `effect`, `reason`, `policyId`, `approvalId?`, `inputHash`. **Raw input is
  never logged by default.**
- Failure handling follows the decision in §1: fail closed before execution, report
  through `onAuditError` after.

---

## 4. Phases

### Phase 0: Scaffold and confirm the name (days 1–2)

1. `git init -b main`, then `corepack enable pnpm` (or `npm i -g pnpm@12`) and set
   `packageManager: "pnpm@12.29.0"`.
2. Move `README.md` to `docs/design.md`. Write a short new README stub. Replace every
   `YOUR_GITHUB_USERNAME` with `prazzolgautam62`.
3. Create `package.json` (§6), plus `tsconfig.json` with: `strict`,
   `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`,
   `isolatedDeclarations`, `module: nodenext`, `target: es2023`.
4. Dev deps: `typescript@~6.0.3 vitest@^5 @vitest/coverage-v8@^5 eslint@^10
   @eslint/js typescript-eslint@^8 fast-check@^5 publint @arethetypeswrong/cli
   @types/node`.
5. ESLint flat config: type-aware rules, plus `no-restricted-imports` banning `node:*`
   in `src/`.
6. Vitest config: v8 coverage with thresholds of 90% statements and 90% branches on
   `src/**`, and typecheck enabled for `*.test-d.ts`.
7. Add `LICENSE` (MIT, `Copyright (c) 2026 Prajwal Gautam`), `SECURITY.md` (private reporting through GitHub Security
   Advisories), `CONTRIBUTING.md`, `CHANGELOG.md`, and the issue/PR templates.
8. Add `ci.yml` (§5).
9. `gh repo create prazzolgautam62/agent-fence --public --source . --remote origin`.
   Enable private vulnerability reporting and branch protection on `main` (CI required).
10. **Confirm the name.** Write a minimal real `src/` that exports the types and a
    `createPermissionEngine` that denies everything. Run `npm login` as `prazzol`
    (2FA on), then `npm publish --access public`. If npm rejects the name, switch to
    `@prazzol/agent-fence` now.
11. On npmjs.com, add a trusted publisher for the package: GitHub Actions,
    `prazzolgautam62/agent-fence`, workflow `release.yml`, environment `npm`. Then set
    publishing access to "require 2FA, disallow tokens".
12. Write `docs/competitor-review-2026-12.md` covering agent-permission-kit, agentfence
    (scanner), CapFence, Matimo, and a short note on general-purpose authz engines
    (Cerbos, OpenFGA, Oso, CASL). For each: capabilities, license, extension points, and
    gaps, checked against their current docs. Do not copy code.

**Exit:** CI is green on `main`, the name is published under your account, and trusted
publishing is configured.

**Status: done (2026-12-22).** `@prazzol/agent-fence@0.0.1` is on npm, trusted publishing
is configured (publish allowed, dist-tag not allowed; 2FA required, tokens disallowed),
the `npm` GitHub environment requires approval, and the `v0.0.1` release ran end to end.

### Phase 1: v0.1.0 core (week 1)

- `types.ts`, `validate.ts`, `match.ts`, `combine.ts`, `engine.ts`, `toPublicDecision`
- RBAC, deny by default, tenant checks (§3.2 steps 1–3, 5–7), reason codes
- Tests:
  - **Defaults:** unknown action, no match, empty policy set
  - **RBAC:** allowed role, denied role, multiple roles, missing roles
  - **Effects:** all three
  - **Precedence:** deny beats approval beats allow
  - **Tenancy:** same tenant, cross-tenant, missing tenant, mismatched tenant, global type
  - **Validation:** malformed policies (each one throws at creation), malformed requests
- Security tests (`tests/security/`):
  - a missing principal never gets access
  - a missing tenant is never defaulted
  - tenant A cannot reach tenant B
  - extra fields in `input` cannot change `principal`
- `examples/basic-typescript`
- Release `v0.1.0`

**Exit:** coverage at or above 90%, all security tests pass, and the example runs from
the packed tarball.

**Status: done (2026-12-22), released as 0.1.0.** 190 tests at 100% statement and branch
coverage, including property tests against a reference model (planned for Phase 2, pulled
forward). A mutation spot check (6 hand-made bugs in precedence, tenant checks, wildcard
matching, role matching, and principal validation) was caught every time. The smoke test
runs the real engine from the packed tarball. Decisions made during the phase:

- Action names are lowercase only, so case variants cannot slip past a deny rule.
- Unknown policy keys (`when`, `priority`, ...) are rejected, so a 0.2-style condition
  never silently becomes an unconditional allow on 0.1.
- Only own properties are read, each once (prototype pollution and getter tricks deny).
- `ConfigurationError` replaces `TypeError` for bad options.
- `authorize` is a readonly function property, so it can be destructured safely.

### Phase 2: v0.2.0 conditions and ABAC (week 2)

- `when` conditions (sync and async), with `ConditionContext = { principal, resource, action, input }`
- Ownership helper `isOwner("ownerId")`. Keep built-in helpers few.
- `priority` field. Document the precedence table in `docs/policy-model.md`.
- Condition timeout. Throwing, rejecting, or non-boolean results map to `policy_error`.
- Property tests (fast-check):
  - With no matching allow policy, the result is never `allow`.
  - A tenant mismatch always denies, whatever the policies.
  - Adding a deny policy never turns a deny into an allow (monotonicity).
  - Evaluation is deterministic: same inputs, same decision.
- Concurrency test: many parallel `authorize` calls with async conditions give no
  cross-talk between requests.
- `examples/multi-tenant-saas`
- Release `v0.2.0`

**Status: done (2026-12-22).** 266 runtime tests plus type tests, at 100% statement,
branch, function, and line coverage. The property tests' reference model now covers
priorities and sync/async conditions. A mutation spot check (8 hand-made bugs: truthy
results accepted, condition errors skipped, priority order reversed, allow before deny,
unfrozen context, uncopied attributes, loose `isOwner` equality, no timeout) was caught
every time; the `isOwner` one needed a new test. Decisions made during the phase:

- A failing condition denies the whole request (`policy_error` with the `policyId`)
  instead of skipping its policy, so a broken deny cannot fall through to an allow.
- Priority groups: the highest group with any match decides; deny > approval > allow
  only within a group.
- The condition context is a frozen `structuredClone` snapshot built lazily (once per
  request), so plain-policy requests still never read `input` or `attributes`.
- `onConditionError` may be async; its errors and rejections are swallowed.

### Phase 3: v0.3.0 approvals, audit, guarded execution (week 3)

- Canonical JSON and hashing, with test vectors
- `ApprovalStore`, the lifecycle, `requestApproval`, `decideApproval`, `execute`
- `AuditSink` and the events. Fail-closed behavior when the sink fails.
- `@prazzol/agent-fence/testing`: `createMemoryApprovalStore`, `createMemoryAuditSink`, `fakePrincipal`
- Security tests:
  - an approval for payload A cannot run payload B
  - action, resource, tenant, or principal changed after approval is rejected
  - an expired approval is rejected
  - a consumed approval is rejected on replay
  - two concurrent `execute` calls on one approval run `run` exactly once
  - a denied or pending action never reaches `run`
  - self-approval is rejected
  - a cross-tenant approver is rejected
  - an approver without the required role is rejected
  - an audit sink failure means no execution
- `examples/hr-agent` v1 (scripted agent, no LLM)
- Release `v0.3.0`

**Status: done (2026-12-22).** 100% statement, branch, function, and line coverage,
including RFC 8785 test vectors, a property test (an approval for payload A never runs
payload B), 20 concurrent executions of one approval running exactly once, and every
security bullet above. A mutation spot check (10 hand-made bugs: binding not checked,
consume result ignored, self-approval allowed, any approver accepted, expiry off by one,
audit gate removed, `run` given the caller's input, keys not sorted, record tenant not
checked, input left out of the binding) was caught every time. Decisions made during the
phase:

- The guard is a separate `createGuard({ engine, ... })`; the engine stays pure and
  side-effect free. The guard reads the engine's compiled policies through a private
  registry, so only real engines are accepted.
- Input must be plain JSON data (RFC 8785 canonical form), checked for every guarded
  call, so the same frozen snapshot is authorized, hashed, and passed to `run`.
- The binding hash also covers the policy id, so an approval granted under one policy
  cannot be used after the call starts matching another.
- Records store the canonical input, so approvers see exactly what will run.
- Audit gates only execution (`decision` event before `run`). Other audit failures go to
  `onAuditError`. Rejected requests still record the validated identity.
- Added `cancelApproval` (requester or approver), `approval_not_pending`, and
  `allowed_by_approval`. Effects for blocked calls: `require_approval` when a valid
  approval could still help (missing, pending, expired), otherwise `deny`.
- `verifyApprovalStore` ships in `/testing` as the conformance suite from the risk table.

### Phase 4: Hardening, docs, first "announce" release (week 4)

- Write all of `docs/*`. Write the new README: example in the first screen, install
  steps, compatibility, a "Security model" link, a "not affiliated" note.
- `tests/pack/smoke.mjs` in CI: `npm pack`, install into a fresh temp project, run
  `basic-typescript` against the tarball.
- Run `publint` and `attw --pack . --profile esm-only` clean.
- Run the TS type matrix (5.5, 6.0, 7.0) against `dist`.
- Optional: mutation testing with Stryker on `src/engine.ts` and `src/execute.ts`.
- Go through the release checklist from README §9. Release `v0.3.x` and announce it.

**Status: done (2026-12-22), released as 0.3.1.** New README (quick start first,
compatibility, documentation index, security link, "not affiliated" note) and
`docs/getting-started.md`, `docs/concepts.md`, `docs/security.md`. CI now type-checks and
runs the README's marked code blocks against the packed tarball (`pnpm check:readme`),
and the smoke test runs all three examples against it. Stryker mutation testing
(`pnpm mutation`, not in CI) covers the engine, guard, canonical JSON, request parsing,
config, conditions, actions, and snapshots: the first run scored 90.4%, and tests added
for the meaningful survivors (boundary values, error messages, audit fields, a store
returning a bad record, unhandled rejections from failing handlers) raised it to 94.3%.
The rest are equivalent mutants (redundant defensive checks, such as a `typeof` check
before `Number.isFinite`) or log-message wording.

### Phase 5: v0.4.0 integrations (weeks 5–6)

- `@prazzol/agent-fence/mcp`: wraps `McpServer` tool registration. Takes
  `getPrincipal(extra)` from the server's auth/session info. A `require_approval`
  decision returns a structured `{ status: "approval_pending", approvalId }` tool
  result, so the model can never approve. Optional peer: `@modelcontextprotocol/sdk@^1.32`.
- `@prazzol/agent-fence/ai-sdk`: wraps AI SDK `tool()` definitions. The SDK has native
  `toolApproval` (`tool-approval-request` parts with an `approvalId`). Build on it:
  map our durable approval id to theirs rather than adding a parallel flow.
  Optional peer: `ai@^7`.
- Integration tests against the pinned supported SDK versions, run in a CI matrix
- `docs/integrations/*`. Release `v0.4.0`.

**Status: done (2026-12-22), released as 0.4.0.** Research on 2026-12-22 found that MCP
SDK v2 (`@modelcontextprotocol/server` 2.6) is now the recommended line, with v1 (1.32)
in maintenance until about 2027-01, and that AI SDK v7 moved tool approval from
`tool({ needsApproval })` to `generateText({ toolApproval })`. Decisions:

- Both adapters are structural: they import neither SDK, so they work with MCP SDK v1
  and v2 and AI SDK v6 and v7 with no dependency or peer dependency. Integration tests
  run the full approval loop against all four, in one test run instead of a CI matrix.
- The shared core is `guardToolCall` in the main entry point, so other frameworks can be
  adapted the same way.
- The AI SDK adapter does **not** map onto the SDK's native tool approval. There the
  person in the chat approves, who is usually the requester, which the guard forbids.
  Policy approvals stay in the approval store and are decided by an approver through
  `guard.decideApproval`. The SDK's approval can still be used as a separate user
  confirmation; the docs say so.
- The agent passes the approval id back as an optional tool argument, which `input`
  leaves out so the approved input and the retried input match. The id is untrusted and
  checked like any other.
- MCP results for calls that did not run set `isError: true`, so tools with an
  `outputSchema` do not fail validation on a pending result.

### Phase 6: Portfolio (in parallel with Phases 4–5)

- **HR demo:** a small HTTP server with fake auth (2 tenants; employee and manager
  users), leave balance read, leave request submit (needs approval), and a manager
  approval endpoint. It has two modes: a scripted agent (deterministic, used in e2e
  tests) and a real-model agent (optional, through the AI SDK adapter, with the API key
  from env).
- Add an architecture diagram, a 2-minute screen recording, and e2e tests that prove
  each boundary.
- Articles, one per release: (1) Prompts are not authorization boundaries, then (2)
  Deny-by-default for agent tools, then (3) Cross-tenant isolation in AI SaaS, then (4)
  Binding approval to the exact payload, then (5) Testing security-critical TS libraries.

**Status: done (2026-12-22).** `examples/hr-demo` is an
HTTP API (`node:http`, fake bearer tokens) with an AI SDK v7 agent whose three tools are
wrapped with `guardToolExecute`. The scripted model maps fixed phrases to tool calls
through the real `generateText` loop, so `demo.ts` and 15 end-to-end tests (one per
boundary: authentication, ownership, roles, guardrail, tenant isolation, approval
binding, single use, self-approval, approver role, prompt injection, audit) are
deterministic and run in CI through `pnpm examples`. `AGENT_MODEL=claude` uses
`claude-opus-5-6` through `@ai-sdk/anthropic`; it is type-checked but not run in CI.
The sequence diagram is in the example's README, next to the trust-boundary diagram in
`docs/concepts.md`. The recording of `demo.ts` (real output, captioned, about two
minutes) is `docs/media/hr-demo.gif` in the README, and an MP4 attached to the v0.4.0
GitHub release. The five articles are in `docs/articles/` and posted to dev.to as
drafts in the series "Securing AI agent tools"; article 1 was published on 2026-12-22.
0.4.1 republished the README to npm with the recording.

### v1.0.0 gate

The public API has been unchanged for 2+ minor releases. The security model,
precedence, approval semantics, and store contract are documented. Support policy:
Node LTS lines and TS 5.5+. No open security issues. At least one external user or
contributor has given feedback.

---

## 5. CI/CD

**`ci.yml`** runs on PRs and on pushes to `main`. Permissions: `contents: read`.
Actions are pinned by commit SHA.

- **`check` (Node 24):** `pnpm install --frozen-lockfile`, then `pnpm lint`, then
  `pnpm typecheck`, then `pnpm test --coverage`, then `pnpm build`, then `publint`,
  then `attw`, then the pack smoke test.
- **`node-matrix`:** `pnpm test` on Node 22, 24, and 26.
- **`types-matrix`:** compile `tests/types/consumer.ts` against `dist` with TS 5.5,
  6.0, and 7.0.
- **`dependabot.yml`:** weekly, grouped dev-dependency and GitHub Actions updates.

**`release.yml`** runs on tags matching `v*.*.*`. It uses environment `npm` (with you as
required reviewer). Permissions: `id-token: write`, `contents: write`.

1. Re-run the full `check` job.
2. Check that the tag equals `package.json` `version`.
3. Publish: `npm publish --access public` (trusted publishing over OIDC, which adds
   provenance automatically). Prerelease versions (`-alpha`, `-rc`) use `--tag next`.
4. Run `gh release create` with that version's section from `CHANGELOG.md`.

**Release steps for a maintainer:** update `CHANGELOG.md`, run `npm version <x>` (which
commits and tags), `git push --follow-tags`, and approve the `npm` environment.

**Never:** commit npm tokens, keep a long-lived `NPM_TOKEN` secret, or publish from a
dirty tree.

---

## 6. `package.json` essentials

```json
{
  "name": "@prazzol/agent-fence",
  "version": "0.0.1",
  "description": "Typed, deny-by-default authorization, tenant isolation, and payload-bound human approval for AI agent tool calls.",
  "type": "module",
  "exports": {
    ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
    "./testing": { "types": "./dist/testing/index.d.ts", "default": "./dist/testing/index.js" },
    "./package.json": "./package.json"
  },
  "files": ["dist", "README.md", "LICENSE", "CHANGELOG.md"],
  "sideEffects": false,
  "engines": { "node": ">=22.12" },
  "license": "MIT",
  "author": "Prajwal Gautam (https://github.com/prazzolgautam62)",
  "repository": { "type": "git", "url": "git+https://github.com/prazzolgautam62/agent-fence.git" },
  "homepage": "https://github.com/prazzolgautam62/agent-fence#readme",
  "bugs": "https://github.com/prazzolgautam62/agent-fence/issues",
  "keywords": ["ai", "agent", "authorization", "rbac", "abac", "multi-tenant", "approval", "mcp", "tool-calling", "security"],
  "packageManager": "pnpm@12.29.0",
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "typecheck": "tsc --noEmit",
    "lint": "eslint .",
    "test": "vitest run",
    "check:pack": "publint && attw --pack . --profile esm-only && node tests/pack/smoke.mjs",
    "prepublishOnly": "pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm check:pack"
  }
}
```

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| npm rejects `agent-fence` (too similar to `agentfence`) | Happened 2026-12-22. Resolved: published as `@prazzol/agent-fence`. |
| Confusion with the Dev-Atmos AgentFence scanner | "Not affiliated" note. Distinct description and keywords. |
| `agent-permission-kit` already has more adapters | Compete on tenancy and durable bound approvals. Two adapters, done well. |
| User-supplied `ApprovalStore` is not atomic, which allows replay | Document the CAS contract and provide reference SQL. Ship a conformance test suite (`runApprovalStoreConformance(store)`) in `@prazzol/agent-fence/testing`. |
| `typescript-eslint` lags behind TS 7 | Develop on TS 6.0.x. Type-test against 7.0 in CI. |
| Scope creep before 1.0 | Every feature needs tests, docs, and an example before it merges. |

---

## 8. Needed from you

1. Run `npm login` as `prazzol` with 2FA enabled (interactive; type `! npm login` in
   Claude Code).
2. Approve creating the public GitHub repo `prazzolgautam62/agent-fence`.
