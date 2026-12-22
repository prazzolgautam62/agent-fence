# Approvals, guarded execution, and audit

`createGuard` adds three things on top of a permission engine:

- **Guarded execution.** `guard.execute({ request, approvalId?, run })` re-authorizes the
  request and calls `run` only if it may proceed.
- **Durable approvals.** A `require_approval` decision becomes a stored request that a
  trusted person approves or rejects. The approval is bound to the exact call, expires,
  and can be used once.
- **Audit events.** Every decision, approval step, and execution is recorded, with a
  hash instead of the raw tool input.

```ts
import { createGuard, createPermissionEngine, toPublicDecision } from "@prazzol/agent-fence";

const engine = createPermissionEngine({
  policies: [
    {
      id: "payroll-needs-cfo",
      action: "payroll.run",
      effect: "require_approval",
      roles: ["finance"],
      approval: { approverRoles: ["cfo"], ttlMs: 4 * 60 * 60 * 1000 },
    },
  ],
});
const guard = createGuard({ engine, approvals: myApprovalStore, audit: myAuditSink });

// In your tool handler:
const result = await guard.execute({ request, approvalId, run: (input) => payroll.run(input) });
if (result.status === "executed") return result.value;
if (result.decision.reason === "approval_missing") {
  const created = await guard.requestApproval(request);
  if (created.status === "pending") return { status: "approval_pending", approvalId: created.approvalId };
}
return toPublicDecision(result.decision);

// In your approval UI (the approver comes from YOUR session, never the model):
await guard.decideApproval({ approvalId, approver: session.principal, outcome: "approve" });
```

## Lifecycle

```text
pending ──approve──▶ approved ──execute──▶ consumed
   │                    │
   ├──reject──▶ rejected│
   ├──cancel──▶ cancelled◀──cancel──┤
   └──time────▶ expired ◀───time────┘
```

`rejected`, `cancelled`, `expired`, and `consumed` are final.

| Operation | Who | What it checks |
|---|---|---|
| `requestApproval(request)` | The requester's server code | The request must currently need approval (`require_approval`). Otherwise returns `not_required` or `denied` and stores nothing. |
| `decideApproval({ approvalId, approver, outcome })` | An approver, from your app's session | Same tenant (other tenants see `approval_missing`), status `pending`, not expired, approver is not the requester (`approval_self_forbidden`), approver has one of the policy's `approverRoles` as configured **now** (`approver_not_authorized`). |
| `cancelApproval({ approvalId, principal })` | The requester or an approver | Status `pending` or `approved`, not expired. |
| `execute({ request, approvalId, run })` | Your tool handler | Re-authorizes the request, then checks the approval (see below). |

### What `execute` checks

1. **Re-authorize** the request with the current policies. A `deny` stops here, whatever
   approval was given. An `allow` runs without consuming the approval.
2. For `require_approval`:
   - no `approvalId`, or an unknown one in this tenant: `approval_missing`
   - `pending`: `approval_pending`; `rejected`, `cancelled`, `consumed`: denied
   - expired (now ≥ `expiresAt`): the record moves to `expired`, `approval_expired`
   - **binding**: the SHA-256 of the canonical JSON of the policy id, tenant, principal
     id, action, resource type and id, and input must equal the stored `bindingHash`.
     Any difference is `approval_binding_mismatch` (the approval stays usable for the
     original call).
   - **single use**: an atomic compare-and-set from `approved` to `consumed`. If another
     call won the race: `approval_consumed`.
3. **Audit** the decision. If the audit sink fails, nothing runs (`audit_failed`).
4. **Run** `run(input)` once, with a deep-frozen copy of the input that was authorized
   and hashed. Changes the caller makes later cannot reach it.
5. Audit `execution.succeeded` or `execution.failed`. If `run` throws, `execute` rejects
   with that error.

| Blocked reason | Effect | Meaning for your app |
|---|---|---|
| `approval_missing` | require_approval | Call `requestApproval`. |
| `approval_pending` | require_approval | Wait for an approver. |
| `approval_expired` | require_approval | Request a new approval. |
| `approval_rejected`, `approval_cancelled`, `approval_consumed`, `approval_binding_mismatch` | deny | This approval will never run this call. |
| `invalid_input` | deny | The input is not plain JSON data (see below). |
| `audit_failed` | deny | Your audit sink failed; nothing ran. |

### Input must be plain JSON data

Approvals bind to the input, so the input must have one exact, canonical form. The guard
serializes it with [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JSON
Canonicalization Scheme) and rejects anything that is not plain JSON data with
`invalid_input`: `undefined` values, functions, symbols, bigints, `NaN`, `Infinity`,
dates, maps, sets, class instances, getters, sparse arrays, cycles, lone surrogates,
nesting deeper than 64, or more than 1,000,000 values. Tool arguments parsed from JSON
always pass.

Key order does not matter: `{ "a": 1, "b": 2 }` and `{ "b": 2, "a": 1 }` are the same call.

### Time

`expiresAt = createdAt + ttlMs` (default 24 hours). An approval is invalid **at** its
expiry time. Pass `now` to `createGuard` to control the clock in tests.

### What the approver sees

`ApprovalRecord.input` holds the canonical JSON of the input, so your approval UI can
show exactly what will run. Read records with your own store, scoped to the approver's
tenant.

## The store contract

agent-fence ships no database driver. Implement `ApprovalStore` on your database:

```ts
interface ApprovalStore {
  create(record: ApprovalRecord): Promise<void>;
  get(id: string, tenantId: string): Promise<ApprovalRecord | undefined>;
  transition(id, tenantId, from, to, update): Promise<boolean>;
}
```

Your store **must**:

1. Scope every method by `tenantId`. A record in another tenant must look exactly like a
   missing one.
2. Make `transition` an atomic compare-and-set on `status`: change the record only if its
   current status is `from`, and resolve `true` only if it changed. Single-use
   approvals depend on this.
3. Reject `create` for an id that already exists.
4. Store and return every field unchanged.

The guard validates every record it reads and throws if one is malformed or belongs to
another id or tenant. Errors from your store propagate; `run` is never called.

Check your store with the conformance helper in your own test suite:

```ts
import { verifyApprovalStore } from "@prazzol/agent-fence/testing";

it("meets the approval store contract", async () => {
  await verifyApprovalStore(() => new PostgresApprovalStore(testPool));
});
```

### Reference: PostgreSQL

```sql
CREATE TABLE agent_approvals (
  id            uuid PRIMARY KEY,
  tenant_id     text   NOT NULL,
  policy_id     text   NOT NULL,
  action        text   NOT NULL,
  resource_type text   NOT NULL,
  resource_id   text   NOT NULL,
  requester_id  text   NOT NULL,
  input         text   NOT NULL,     -- canonical JSON; keep it as text, not jsonb
  binding_hash  char(64) NOT NULL,
  status        text   NOT NULL,
  created_at    bigint NOT NULL,     -- milliseconds since the Unix epoch
  expires_at    bigint NOT NULL,
  decided_by    text,
  decided_at    bigint,
  consumed_at   bigint
);
CREATE INDEX agent_approvals_tenant ON agent_approvals (tenant_id, id);
```

Keep `input` as `text`: `jsonb` normalizes numbers and key order, which would change what
the approver sees (the hash check would still protect execution).

```ts
const store: ApprovalStore = {
  async create(r) {
    await sql`INSERT INTO agent_approvals VALUES (
      ${r.id}, ${r.tenantId}, ${r.policyId}, ${r.action}, ${r.resource.type}, ${r.resource.id},
      ${r.requesterId}, ${r.input}, ${r.bindingHash}, ${r.status}, ${r.createdAt}, ${r.expiresAt},
      ${r.decidedBy ?? null}, ${r.decidedAt ?? null}, ${r.consumedAt ?? null})`;
  },
  async get(id, tenantId) {
    const [row] = await sql`SELECT * FROM agent_approvals WHERE id = ${id} AND tenant_id = ${tenantId}`;
    return row === undefined ? undefined : toRecord(row); // map columns; omit NULL optional fields
  },
  async transition(id, tenantId, from, to, update) {
    const result = await sql`
      UPDATE agent_approvals
         SET status      = ${to},
             decided_by  = COALESCE(${update.decidedBy ?? null}, decided_by),
             decided_at  = COALESCE(${update.decidedAt ?? null}, decided_at),
             consumed_at = COALESCE(${update.consumedAt ?? null}, consumed_at)
       WHERE id = ${id} AND tenant_id = ${tenantId} AND status = ${from}`;
    return result.count === 1;
  },
};
```

The `WHERE … AND status = ${from}` clause is the compare-and-set. Under PostgreSQL's
default isolation, two concurrent updates of the same row serialize, and the second sees
the new status and updates nothing.

## Audit events

```ts
interface AuditSink {
  write(event: AuditEvent): void | Promise<void>;
}
```

| Event | Written by | When |
|---|---|---|
| `decision` | every operation | Every authorization decision and every refused approval action. |
| `approval.requested` | `requestApproval` | A pending record was created. |
| `approval.decided` | `decideApproval` | With `outcome: "approved"` or `"rejected"`. |
| `approval.cancelled` | `cancelApproval` | |
| `approval.expired` | any operation | When an outdated record is moved to `expired`. |
| `execution.succeeded`, `execution.failed` | `execute` | After `run`. |

Each event has `eventId`, `type`, `operation`, `time`, and, when known, `tenantId`,
`principalId` (who acted), `action`, `resource`, `effect`, `reason`, `policyId`,
`approvalId`, `inputHash` (SHA-256 of the canonical input), and `outcome`. A request
rejected during validation (for example `tenant_mismatch`) still records the fields
that were valid, so a cross-tenant attempt is attributed to its principal.

**Raw input is never written.** If you need it, log it yourself where you control
retention.

**Failure handling.** The `decision` event of `execute` is written before `run`; if it
fails, `run` is not called (`audit_failed`). For an approved call, the approval is
consumed first, so an audit failure at that point uses it up: request a new one. All
other audit failures are passed to `onAuditError(error, event)` and do not change the
outcome.

## Things the guard cannot do for you

- **Authenticate.** `principal` and `approver` must come from your session or auth
  system. The guard cannot tell a forged principal from a real one.
- **Show the right thing to the approver.** Display `record.input`, not a summary the
  model wrote.
- **Make your store atomic.** Run `verifyApprovalStore` against it.
- **Undo `run`.** If `run` has side effects and then fails, the approval is still
  consumed.
