# Competitor review: authorization for AI agent tool calls

Checked on 2026-12-22.

## Method

- Sources: npm registry JSON (`https://registry.npmjs.org/<name>`), the PyPI JSON API, the GitHub REST API (repository metadata and recent commits), READMEs and docs on each default branch, and selected source files.
- Star counts, versions and dates are the values those APIs returned on 2026-12-22. Star counts are approximate and change often.
- Behaviour comes from the projects' own docs unless marked **per source**. That marker means the code on the default branch was read, which can differ from the latest published release.
- None of the packages was run. "Not verified" means the information was not found in the sources above.

## 1. agent-permission-kit (npm) / Truta446/agent-permission-kit

- **What it is:** an in-process TypeScript guard that returns `allow`, `deny` or `require_approval` for each tool call. It can also wrap the tool handler so the handler runs only after authorization.
- **Language / license:** TypeScript / MIT.
- **Latest version:** 0.2.0, published 2026-10-15. npm also lists 0.1.0 and 0.0.0-stage; CHANGELOG mentions a 0.1.1 that npm does not list.
- **Repository:** 0 stars. Created 2026-10-14; last commit 2026-10-20; 4 open issues.
- **Decision model:**
  - Allow, deny or require_approval.
  - Unknown tools are denied. `defaultDecision` is `deny` or `require_approval`; `allow` is rejected as a default.
  - Precedence: an exact name wins, then the longest `prefix.*` match, then the default.
  - Fail-closed: a policy that throws, times out (`policyTimeoutMs`, default 5 s) or returns something malformed denies. So does an approval that is missing, throws, times out or is invalid. Only an own-property `{ approved: true }` counts as approval.
- **RBAC / ABAC:** there is no built-in role or attribute model. A rule can be a typed sync or async function of the tool `input` and an application `context`, and role checks are written inside those functions (docs/recipes.md, recipe 1).
- **Multi-tenant:** no. There is no tenant concept and no cross-tenant check. A recipe passes `tenantId` in `context` for rule functions to use.
- **Approval model:**
  - In-process callback (`onApprovalRequired`) with a timeout (default 5 min) and an AbortSignal.
  - Not durable: there is no pending state. "Durable approvals for stateless servers" is open as issue #6 and listed on the roadmap.
  - Payload binding: the handler receives the deep-frozen input snapshot that was evaluated and approved. This binding is in-process; no hash is used.
  - Single use: every `execute()` call asks again. Replay protection rejects a `requestId` it has already seen, using the last 10,000 ids per guard in memory or a pluggable `replayStore`.
  - Expiry: only the timeout while waiting for an answer.
  - Self-approval: not prevented. `approvedBy` is recorded but not checked ("Your application authenticates the approver").
- **Audit:**
  - The `onAudit` callback receives these events: `policy.evaluated` (only when requested), `tool.allowed`, `tool.denied`, `approval.requested`, `approval.granted` / `approval.rejected`, `execution.succeeded` / `execution.failed`.
  - Inputs are not logged by default; logging them is opt-in and redacts sensitive keys.
  - With `requireAudit: true`, an allow or grant that cannot be recorded blocks execution.
  - There is no built-in audit store and no hash chain.
- **Integrations:** subpath exports for:
  - the MCP TypeScript SDK v1 and v2 (`guardMcpServer`, `guardToolHandler`, `guardTaskHandler`)
  - the Vercel AI SDK (`toolApproval`)
  - OpenAI Agents JS (`guardTool`, `needsApproval`)
  - the Claude Agent SDK (`preToolUseHook`, `canUseTool`)

  None of them imports its framework at runtime. LangChain: not found.
- **Dependencies / runtimes:** 0 runtime dependencies. Node ≥ 22; ships ESM and CJS. Bun, Deno, edge and browser runtimes: not verified.
- **Extension points:**
  - rule functions
  - `onApprovalRequired`
  - `onAudit` / `onAuditError`
  - an `auditInput` function
  - `replayStore` (`claim(requestId)`)
  - `generateRequestId`
  - for MCP: `onDenied` and the `context` mapper
  - testing: an `expectDecisions()` helper
- **Sources:** https://registry.npmjs.org/agent-permission-kit · https://github.com/Truta446/agent-permission-kit (README.md, CHANGELOG.md, ROADMAP.md, docs/recipes.md, docs/architecture.md, src/core/types.ts) · https://github.com/Truta446/agent-permission-kit/issues/6

## 2. agentfence (npm) / Dev-Atmos/AgentFence

- **What it is:** a static scanner (CLI and GitHub Action) that reads MCP and agent configuration files and reports risky permissions. It makes no runtime decisions on tool calls.
- **Language / license:** JavaScript / MIT.
- **Latest version:** 0.3.0, published 2026-06-21 (npm lists 0.2.0 and 0.3.0).
- **Repository:** 0 stars. Created 2026-06-03; last commit 2026-07-07; homepage agentfence.pages.dev.
- **Decision model:** not applicable. The scan produces findings and a risk score, and `--fail-on <low|medium|high|critical>` exits with code 2 to gate CI.
- **RBAC / ABAC:** not applicable. The scan rules cover:
  - secret or credential exposure
  - destructive commands an agent can reach
  - broad filesystem access
  - broad agent scope
  - prompt-injection-related text
  - unsafe runtime or network settings
- **Multi-tenant:** not applicable.
- **Approval model:** none. "Approved tool registry" is on the roadmap under "Later".
- **Audit:** no runtime audit. Reports come out as JSON, HTML and SARIF. The README roadmap lists Markdown output for v0.3; whether the published 0.3.0 includes it is not verified.
- **Integrations:** a GitHub Action, and GitHub code scanning through SARIF. It scans MCP config files but has no MCP or AI SDK runtime adapter.
- **Dependencies / runtimes:** 0 runtime dependencies; Node ≥ 18.
- **Extension points:** the `agentfence.yml` policy file (`ignore`, `allowedPaths`, `allowedSecrets`).
- **Name note:** this project holds the unscoped npm name `agentfence`. On the check date the registry returned "Not found" for `agent-fence`.
- **Sources:** https://registry.npmjs.org/agentfence · https://github.com/Dev-Atmos/AgentFence (README.md)

## 3. CapFence / capfencelabs/capfence

- **Identification:** the repository is capfencelabs/capfence, the package is `capfence` on PyPI and the homepage is https://capfence.dev. There is no `capfence` package on npm.
- **What it is:** a Python authorization gateway. An agent proposes an action, and CapFence evaluates it against capability policies (YAML) before a gated executor runs the tool.
- **Language / license:** Python / MIT.
- **Latest version:** 0.9.0, uploaded to PyPI on 2026-05-27. It is labelled "Development Status :: 4 - Beta" and described as "pre-1.0 public beta".
- **Repository:** 8 stars. Created 2026-05-07; last commit 2026-07-29, a Dependabot bump. The last non-dependency change was on 2026-06-08 (docs).
- **Decision model:**
  - `allow`, `deny` and `require_approval`. A `warn` verdict is treated as allow.
  - Unmatched capabilities are denied (`policy_default_deny`).
  - The docs describe fail-closed behaviour when the policy file is missing or malformed, a condition key is unknown, or the runtime raises an error.
  - `observe` mode authorizes every call and logs the verdict it would have returned (per source).
- **RBAC / ABAC:**
  - Capabilities are strings of the form `resource.action.scope`.
  - Rule conditions include `contains`, `amount_gt/gte/lt/lte`, `path_prefix`, `environment`, `user_role`, `tenant`, `table`, `tool_name`, `risk_level`, `caller_depth_*`, `match_keywords` and `match_regex`.
  - An OPA HTTP backend exists and is marked experimental.
- **Multi-tenant:** partial. `tenant` exists only as a rule condition key. No tenant isolation model or built-in cross-tenant check was found, and approval lookups are keyed by actor, not tenant (per source).
- **Approval model:**
  - Durable and out-of-band. A `require_approval` verdict stores a pending request in SQLite (`ApprovalEngine`). Operators resolve it later with `capfence approve|reject <id> --by <name>` or the Python API.
  - A retried call is allowed when an approved request exists for the same actor, action and payload. The payload must match exactly after canonical JSON serialization; no hash is used (per source).
  - Requests have an `expires_at` (default 3600 s), but expiry is applied only when pending requests are listed. `has_approved_request()` does not check `expires_at` and does not mark an approval as used, and `approve()` does not check the request's current status (per source). No one-time use and no expiry after approval were found.
  - Separately, there are temporary or session-bound capability grants scoped to actor, capability and environment. These are reusable until they expire, are not bound to a payload, and can carry an HMAC signature that is checked on lookup (per source).
  - Self-approval: no check found. `--by`, `resolved_by` and `granted_by` are free-form strings.
- **Audit:**
  - An append-only SQLite audit trail, hash-chained with `prev_hash` and `entry_hash`.
  - Optional Ed25519 signatures through the `capfence[crypto]` extra.
  - `capfence replay` re-evaluates recorded decisions against a policy.
- **Integrations (all Python):**
  - Beta: LangChain, LangGraph, CrewAI, OpenAI Agents SDK.
  - Experimental: MCP (adapter and gateway), PydanticAI, LlamaIndex, AutoGen.
  - None for the Vercel AI SDK or any other JS/TS framework.
- **Dependencies / runtimes:** 3 required runtime dependencies (`click`, `jinja2`, `pyyaml`) plus optional extras. Python ≥ 3.10.
- **Extension points:**
  - a `PolicyBackend` protocol (YAML and OPA implementations)
  - a `PluginRegistry` for risk evaluators, policy evaluators, capability providers, audit sinks and approval providers. Whether the runtime uses plugins registered there is not verified.
- **Sources:** https://pypi.org/project/capfence/ · https://github.com/capfencelabs/capfence (README.md, CHANGELOG.md, docs-dev/approvals.md, docs/architecture/approval-lifecycle.md, docs/concepts/fail-closed-enforcement.md, capfence/core/runtime.py, approvals.py, policy.py, audit.py, plugins.py, policy_backends.py) · https://capfencelabs.github.io/capfence/

## 4. Matimo / tallclub/matimo

- **Identification:** the repository is tallclub/matimo. Packages: `matimo` on npm (a meta package that pulls in `@matimo/core` and `@matimo/cli`), provider packages under `@matimo/*`, and `matimo` on PyPI. The copyright holder is ROAIQ Technologies; docs are at https://matimo.dev and the hosted product is at matimo.ai. It is unrelated to Matomo, the analytics product.
- **What it is:** a tool SDK and tool catalog for agents. Tools are defined in YAML, and every `execute()` passes a policy engine that classifies risk, applies rules, asks a human when required and emits audit events.
- **Language / license:** TypeScript and Python SDKs / MIT.
- **Latest version:** `matimo` 0.5.0 on npm, published 2026-12-09 (CHANGELOG date 2026-12-07). PyPI is also at 0.5.0.
- **Repository:** about 25 stars and 13 forks. Created 2026-01-29; last commit on main 2026-12-14 (last push 2026-12-18).
- **Decision model:**
  - Calls are classified by risk. Low (HTTP GET) runs; medium (POST/PUT/PATCH) runs, or asks first when HITL is on; high (DELETE, shell, `requires_approval: true`) asks every time; critical is blocked for agent-created tools.
  - It is not deny-by-default for registered tools, but only defined tools can be called.
  - With no reviewer configured, a call that needs approval or HITL is rejected.
  - `MATIMO_AUTO_APPROVE=true` approves almost everything and is documented as test-only.
  - A failing audit sink is logged but does not fail the call.
- **RBAC / ABAC:**
  - `PolicyContext` has `agentId`, `environment`, `roles` and `metadata`.
  - Built-in gates use the `admin` and `operator` roles for draft tools and `requires_approval` tools in production.
  - A destructive-keyword scan of `sql`/`command` arguments (optionally all string arguments) triggers approval.
  - A custom `PolicyEngine` implements `canCreate`, `canExecute(context, tool)` and `filterForAgent`. The documented signature does not include call arguments.
- **Multi-tenant:** no explicit tenant concept and no cross-tenant check. The docs only note that each instance has its own reviewer, "so two tenants in one process never share one".
- **Approval model:**
  - Per call: a synchronous callback (`onApproval(request) → boolean`) at the per-call, per-instance or global level. The request carries `toolName`, `description` and `params`.
  - Per-call approvals are not stored. There is no payload hash, no expiry and no replay state. `execute(..., { approved: true })` lets a host that has already confirmed the call skip the prompt.
  - Over MCP, approval is requested through MCP elicitation.
  - Durable, out-of-band approval exists only for agent-created tool definitions. These go into an HMAC-signed manifest (`.matimo-approvals.json`), are bound to the definition's content hash, are managed with `matimo review approve|reject`, and must be re-approved when the YAML changes.
  - Self-approval: when a context with an `agentId` is supplied, an agent cannot approve a tool it created. There is no equivalent rule for per-call approvals.
- **Audit:**
  - `onEvent` plus an `AuditSink`.
  - `JsonlFileSink` writes a SHA-256 hash-chained JSONL log that `verifyAuditLog` checks. Values under secret-named keys are redacted.
  - Events include `tool:approval_granted`, `tool:approval_denied` and `tool:quarantined`. `tool:created`, `tool:approved` and `tool:revoked` are declared in the types but not yet emitted.
- **Integrations:**
  - an MCP server (`npx matimo mcp`, stdio or Streamable HTTP)
  - LangChain (TypeScript and Python)
  - CrewAI and Agno (Python)
  - a Composio catalog (TypeScript)

  Vercel AI SDK: only a documented workaround. Adapters for the OpenAI, Anthropic and Vercel AI SDKs are listed as open roadmap items.
- **Dependencies / runtimes:** `@matimo/core` has 17 direct runtime dependencies (including `@modelcontextprotocol/sdk`, `axios`, `jsdom`, `winston`, `mathjs` and `pdfkit`) and 2 optional peers (`node-vault`, `@aws-sdk/client-secrets-manager`). Node ≥ 22.19; Python ≥ 3.11.5.
- **Extension points:** a custom `PolicyEngine`, `AuditSink` (`write(event)`), `onEvent`, the `onApproval` and `onHITL` callbacks, YAML tool definitions and provider packages.
- **Sources:** https://registry.npmjs.org/matimo · https://registry.npmjs.org/@matimo/core · https://pypi.org/project/matimo/ · https://github.com/tallclub/matimo (README.md, CHANGELOG.md, docs/ROADMAP.md, docs/api-reference/APPROVAL-SYSTEM.md, docs/api-reference/POLICY_AND_LIFECYCLE.md)

## 5. General-purpose authorization systems

- **Cerbos** (Apache-2.0, about 4.7k stars, active):
  - A policy decision point with JS clients (`@cerbos/http`, `@cerbos/grpc`).
  - Its MCP page describes a pattern, not a package: the agent or server sends the user, tool and resource to the decision point before acting. There are also Claude Agent SDK and agent-gateway pages and a demo repository (`cerbos/cerbos-mcp-authorization-demo`).
  - Decisions are logged. The MCP page does not mention human approval.
  - Sources: https://www.cerbos.dev/ecosystem/mcp, https://github.com/cerbos/cerbos
- **OpenFGA** (Apache-2.0, about 6.3k stars, active):
  - Relationship-based authorization (ReBAC) with a JS SDK (`@openfga/sdk`).
  - Its "Authorization for Agents" docs are modelling guidance: agents as principals, filtering MCP tools per user with `ListObjects`, RAG filtering, and task-based grants with expiry.
  - The docs describe no approval workflow.
  - Source: https://openfga.dev/docs/modeling/agents
- **Oso:**
  - The open-source library repository `osohq/oso` is archived and labelled "no longer maintained".
  - Current products are commercial: Oso Cloud, with a Node client `oso-cloud`, and "Oso for Agents", which covers discovering, monitoring and controlling agents and includes an edge proxy and session monitoring.
  - MCP material exists in docs and articles, but no TS library for per-tool-call approval was found.
  - Sources: https://github.com/osohq/oso, https://www.osohq.com/llms.txt
- **CASL** (MIT, about 7.1k stars; `@casl/ability` 7.1.4 published 2026-12-01):
  - An isomorphic JS ability library.
  - The README has no AI-agent or MCP features. It could serve as a rule engine inside another guard.
  - Source: https://github.com/stalniy/casl
- **Permit.io** (commercial SaaS; Node SDK `permitio`):
  - The Permit MCP Gateway is a proxy between MCP clients and servers. It applies per-tool trust levels and approval rules, with an approvals queue and email or Slack notifications, plus an optional LLM judge ("Guardian") and audit logs. Self-hosting it requires an Enterprise plan; the plan tier for approvals is not verified.
  - The open-source Access Request MCP server (`permitio/permit-mcp`, MIT) lets an agent request access. Approval assigns a role, which is not one-time unless the tool removes the role afterwards.
  - Sources: https://docs.permit.io/permit-mcp-gateway/overview, https://docs.permit.io/ai-security/access-request-mcp/overview

## 6. Other TS/JS projects in this space (2026)

- **`@shieldaai/agent-guard`** (ShieldaAI/agent-guard; Apache-2.0; 1.9.0 published 2026-12-03; last push 2026-12-19; about 5 stars):
  - A task-scoped tool guard with grants per tool and resource, `tenantId`, budgets, and approvals for an exact prepared call (`approverId`, `expiresAt`).
  - Adapters for model APIs, the Vercel AI SDK, OpenAI Agents and LangChain.js, plus an MCP server example.
  - The durable SQLite executor is labelled "Labs", and the README states it has no known production users.
- **`foxgate`** (itsryanarmani/foxgate, redirected from pooriaarab/foxgate; MIT; 0.1.6 published 2026-10-14; last push 2026-10-28):
  - Returns `allow`, `deny` or `ask` from domain grants, exact-action approvals and spend caps.
  - Zero dependencies; Node ≥ 24 and Firefox extensions.
- **Cedar for Agents** (cedar-policy/cedar-for-agents; Apache-2.0; `@cedar-policy/mcp-schema-generator-wasm` 0.9.0 published 2026-12-17):
  - Generates Cedar schemas and authorization requests from MCP tool descriptions so that Cedar policies can authorize MCP calls.
  - Has no approval workflow.

**Context, framework-native hooks:**
- The Vercel AI SDK has `toolApproval` with `approved`, `denied` or `user-approval` per tool, and returns `tool-approval-request` parts that carry an `approvalId`.
- OpenAI Agents JS has `needsApproval`. Paused runs can be serialized with `RunState.toString()` and resumed with `fromString()`, which is a durable mechanism that already exists inside that framework.
- Sources: https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling, https://openai.github.io/openai-agents-js/guides/human-in-the-loop/

## Comparison (projects 1–4)

| | agent-permission-kit | agentfence | CapFence | Matimo |
|---|---|---|---|---|
| Deny-by-default | Yes | n/a (scanner) | Yes | No (risk-based; low risk runs) |
| RBAC | Via custom rule functions | n/a | Partial (`user_role` condition) | Partial (`admin`/`operator` gates) |
| ABAC / conditions | Yes (typed functions of input + context) | n/a | Yes (YAML condition keys; OPA experimental) | Limited (environment, risk class, keyword scan) |
| Tenant isolation | No | n/a | Condition key only | No (separate instances) |
| Durable approvals | No (roadmap #6) | No | Yes (SQLite + CLI) | Tool definitions only |
| Payload-bound approval | In-process frozen snapshot (no hash) | n/a | Exact canonical-JSON match (no hash) | Per call: no; definitions: content hash |
| One-time-use approval | Yes (per `execute()`; requestId replay check) | n/a | No (not found in source) | Per-call prompt; nothing stored |
| Audit | Event callback; `requireAudit` option | Reports (JSON/HTML/SARIF) | Hash-chained SQLite, optional signatures, replay | Hash-chained JSONL sink |
| MCP adapter | Yes (TS SDK v1/v2) | Scans MCP configs | Yes (Python, experimental) | Yes (MCP server) |
| AI SDK adapter | Yes (`toolApproval`) | No | No | No (workaround doc; roadmap) |
| License | MIT | MIT | MIT | MIT |

## Observed gaps

- **Durable approvals with strong binding.** No project in items 1–4 combines all of the following for individual tool calls: an approval stored for out-of-band resolution, binding to a payload hash, a single consumption, expiry after approval, and a check that the approver is not the requester. CapFence stores approvals and matches the exact payload but, per source, neither consumes nor expires them. agent-permission-kit binds approvals and uses each once, but only in-process. Matimo stores approvals only for tool definitions.
- **Tenant isolation.** None of items 1–4 has a first-class tenant concept with a built-in cross-tenant check. In item 6, `@shieldaai/agent-guard` does model `tenantId`.
- **Approver identity.** All of them leave approver authentication to the host application. Only Matimo prevents self-approval, and only for agent-created tool definitions.
- **Stateless and serverless deployments in TS.** In-process approval callbacks do not survive across requests. Among items 1–4, no TS library offers a storage interface for pending per-call approvals; agent-permission-kit documents this as a limitation.
- **Audit durability in TS.** agent-permission-kit emits events but has no tamper-evident store. Matimo has a hash-chained file sink, but a sink failure does not fail the call. Audit failure semantics also differ: agent-permission-kit has an explicit `requireAudit` (fail-closed), CapFence's docs list a failed audit write as a fail-closed trigger "depending on configuration", and Matimo fails open.
- **Framework coverage in TS.** Only agent-permission-kit covers MCP, the Vercel AI SDK, OpenAI Agents JS and the Claude Agent SDK. Matimo covers MCP and LangChain. CapFence is Python-only.
- **Maturity.** All four are pre-1.0 and have fewer than about 30 GitHub stars each.

## Caveats

- CapFence's approval behaviour comes from its code on the default branch (mainly `capfence/core/approvals.py` and `runtime.py`), not from the released 0.9.0 package. Re-check against the release before relying on those points.
- Sections 5 and 6 are lighter: each entry is based on one or two pages, or on registry data and the README only.
- Re-run this review before each minor release; this space changes monthly.
