# Example: basic TypeScript

A two-tenant HR app that decides whether an AI agent's tool calls may run.

It shows:

- deny by default, with role-based allow, deny, and require_approval policies
- a cross-tenant request denied before any policy runs
- tool arguments from the model that try to grant roles, and fail
- deny winning over require_approval
- a global resource type (the employee handbook) that has no tenant
- `toPublicDecision` for what you tell the model
- a `ConfigurationError` at startup for an unsupported policy key

Each scenario asserts its expected decision, so the example fails loudly if behavior changes.

## Run

From the repository root (requires Node.js 22.18+ for built-in TypeScript support):

```bash
pnpm install
pnpm build
pnpm examples
```

In your own project, install the package instead:

```bash
npm install @prazzol/agent-fence
```
