# Binding approval to the exact payload

*Draft.*

"Human in the loop" usually means a confirmation step: the agent proposes an action, a
person clicks Approve, the action runs. The interesting question is what the click
approved.

If the approval is a flag ("payroll run approved"), it approves whatever runs next. The
agent, or someone controlling it, can change the amount between the click and the call.

## Approve a call, not a topic

An approval should name one exact call:

- the **policy** that required approval,
- the **tenant** and the **requester**,
- the **action** and the **resource**,
- the **input**, in a canonical form.

Hash those together (agent-fence uses SHA-256 over RFC 8785 canonical JSON) and store the
hash with the approval. At execution time, recompute the hash from the call being made.
If anything changed, the approval does not apply. Canonical JSON means that only real
changes count: the same object with its keys in another order hashes the same.

```ts
const pending = await guard.requestApproval(request);
// ...an approver with the right role, in the same tenant, approves...
await guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });

await guard.execute({ request, approvalId, run });                 // runs once
await guard.execute({ request: { ...request, input: { total: 999_999 } }, approvalId, run });
// -> { status: "blocked", decision: { reason: "approval_binding_mismatch" } }
```

## The rest of the checklist

Binding is necessary, not sufficient. An approval also needs to be:

- **Single use.** Consume it with an atomic compare-and-set (`approved` to `consumed`),
  so twenty concurrent retries run once.
- **Time limited.** An approval from last month should not authorize today's call.
- **Not self-granted.** The requester can never approve their own call, whatever their
  roles.
- **Decided by an authorized approver.** Approver roles come from the policy, and the
  approver's identity from their own session.
- **Re-authorized at execution.** If the requester lost the role after approval, the
  call is denied.
- **Shown as it will run.** Store the canonical input, so the approver reviews exactly
  what will execute.

## Agents and approval ids

With an agent, the natural flow is: the tool returns `approval_pending` with an id, the
agent tells the user, a manager approves elsewhere, and the agent calls again with the
id. The id is untrusted input like any other argument, and that is fine, because
everything above is checked against it. The model can carry the id; it cannot approve,
and it cannot reuse an approval for a different payload.
