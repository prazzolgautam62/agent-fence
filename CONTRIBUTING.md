# Contributing

Thanks for your interest in agent-fence. This is a security-sensitive library, so
changes need tests and a clear explanation of their effect on authorization outcomes.

## Setup

Requirements: Node.js 22.12 or newer, and pnpm (the version is pinned in `package.json`).

```bash
corepack enable pnpm   # or: npm install -g pnpm
pnpm install
```

## Checks

Run the full check before opening a pull request. CI runs the same steps.

```bash
pnpm check
```

That runs, in order:

| Script | What it does |
|---|---|
| `pnpm lint` | ESLint with type-aware rules |
| `pnpm typecheck` | `tsc --noEmit` over source and tests |
| `pnpm test:coverage` | Vitest unit, security, property, integration (MCP SDK v1 and v2, AI SDK v6 and v7), and type tests, with coverage thresholds |
| `pnpm build` | Compiles `src/` to `dist/` |
| `pnpm examples` | Type-checks and runs every example in `examples/` against the build, then runs their tests (the HR demo's end-to-end tests) |
| `pnpm check:package` | `publint` and `attw` on the packed package |
| `pnpm check:smoke` | Installs the packed tarball in a clean project, imports it from ESM and CommonJS, and runs the examples against it |
| `pnpm check:readme` | Type-checks and runs the README code blocks marked `<!-- verified -->` against the packed tarball |

`pnpm check:types` type-checks a consumer project against the packed package with
TypeScript 5.5, 6.0, and 7.0. CI runs it on every pull request.

`pnpm mutation` runs [Stryker](https://stryker-mutator.io/) mutation testing on the
core modules and writes a report to `reports/mutation/`. It takes several minutes, so CI
does not run it; run it when you change evaluation, approval, or canonicalization code.
A surviving mutant usually means a missing test.

## Rules for changes

- **Fail closed.** Any error, missing value, or unexpected input must produce `deny`,
  never `allow`.
- **Tests first for security behavior.** A change to policy evaluation, tenant checks,
  approvals, or execution needs a test that fails without the change. Regression tests
  for security bugs go in `tests/security/`.
- **No Node.js-only APIs in `src/`.** The core uses web-standard APIs so it runs on
  Node, Bun, Deno, and edge runtimes. ESLint enforces this.
- **No runtime dependencies** in the core package.
- **Stable reason codes.** Do not rename or remove a `ReasonCode` outside a major release.
- **Never use real credentials or customer data** in tests or examples.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`,
`docs:`, `test:`, `chore:`, ...). Add a line to the `Unreleased` section of
`CHANGELOG.md` for any user-visible change.

## Reporting security issues

Do not open a public issue. See [SECURITY.md](SECURITY.md).
