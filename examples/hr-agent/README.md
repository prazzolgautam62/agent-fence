# Example: HR agent with approvals

An HR assistant agent whose tools are guarded by agent-fence. The "model" is scripted,
so the run is deterministic and needs no API key. Each step is a tool call a model
might make, including hostile ones.

It shows:

- **ownership**: employees read only their own leave balance
- **prompt injection**: tool arguments that claim an HR role change nothing
- **tenant isolation**: a user from another company is refused, and the audit log
  names them
- **durable approval**: a leave request waits for the employee's manager
- **self-approval**: refused, always
- **payload swap**: the approved 3 days cannot become 30 (`approval_binding_mismatch`)
- **single use**: replaying the approved call is refused (`approval_consumed`)
- **guardrail**: a priority-100 deny on deleting employees
- **audit log**: every decision, with input hashes instead of raw input

The approval store and audit sink are the in-memory versions from
`@prazzol/agent-fence/testing`. Use your database and log pipeline in production
(see [docs/approvals.md](../../docs/approvals.md)).

## Run

From the repository root (Node.js 22.18+):

```bash
pnpm install
pnpm build
pnpm examples
```
