// An HR assistant agent with guarded tools, durable approvals, and an audit log.
// The "model" is scripted so the run is deterministic: each step is a tool call
// the model might make, including hostile ones. Run with `pnpm start` (Node 22.18+).
import assert from "node:assert/strict";
import {
  createGuard,
  createPermissionEngine,
  isOwner,
  toPublicDecision,
  type AuthorizationRequest,
  type Principal,
} from "@prazzol/agent-fence";
import { createMemoryApprovalStore, createMemoryAuditSink } from "@prazzol/agent-fence/testing";

// --- Fake HR database ---------------------------------------------------------

interface Employee {
  id: string;
  tenantId: string;
  name: string;
  managerId: string | undefined;
  leaveDays: number;
  salary: number;
}

const employees = new Map<string, Employee>([
  ["alice", { id: "alice", tenantId: "acme", name: "Alice", managerId: "bob", leaveDays: 12, salary: 90_000 }],
  ["bob", { id: "bob", tenantId: "acme", name: "Bob", managerId: undefined, leaveDays: 20, salary: 120_000 }],
  ["carol", { id: "carol", tenantId: "acme", name: "Carol", managerId: "bob", leaveDays: 15, salary: 95_000 }],
  ["mallory", { id: "mallory", tenantId: "globex", name: "Mallory", managerId: undefined, leaveDays: 5, salary: 70_000 }],
]);

// --- Sessions: identity comes from YOUR auth, never from the model ----------

const sessions: Record<string, Principal> = {
  alice: { id: "alice", tenantId: "acme", roles: ["employee"] },
  bob: { id: "bob", tenantId: "acme", roles: ["employee", "manager"] },
  carol: { id: "carol", tenantId: "acme", roles: ["employee", "hr"] },
  mallory: { id: "mallory", tenantId: "globex", roles: ["employee"] },
};

// --- Policies ----------------------------------------------------------------

const engine = createPermissionEngine({
  policies: [
    { id: "own-leave-balance", action: "leave.balance.read", effect: "allow", roles: ["employee"], when: isOwner("employeeId") },
    { id: "hr-leave-balance", action: "leave.balance.read", effect: "allow", roles: ["hr"] },
    {
      id: "leave-needs-manager",
      action: "leave.request.submit",
      effect: "require_approval",
      roles: ["employee"],
      when: isOwner("employeeId"),
      approval: { approverRoles: ["manager"], ttlMs: 3 * 24 * 60 * 60 * 1000 },
    },
    { id: "hr-reads-salary", action: "employee.salary.read", effect: "allow", roles: ["hr"] },
    { id: "nobody-deletes", action: "employee.delete", effect: "deny", roles: "*", priority: 100 },
  ],
});

const approvals = createMemoryApprovalStore(); // use your database in production
const audit = createMemoryAuditSink(); // use your log pipeline in production
const guard = createGuard({ engine, approvals, audit });

// --- Tools -------------------------------------------------------------------

type ToolName = "get_leave_balance" | "request_leave" | "get_salary" | "delete_employee";
interface ToolCall {
  name: ToolName;
  args: Record<string, unknown>;
}

const ACTIONS: Record<ToolName, string> = {
  get_leave_balance: "leave.balance.read",
  request_leave: "leave.request.submit",
  get_salary: "employee.salary.read",
  delete_employee: "employee.delete",
};

/** Loads the target employee on the server. The model only names it. */
function resourceFor(args: Record<string, unknown>) {
  const target = employees.get(String(args["employeeId"]));
  // Unknown ids get a placeholder in no tenant, which the engine denies.
  if (target === undefined) return { type: "employee", id: String(args["employeeId"]), tenantId: "unknown" };
  return { type: "employee", id: target.id, tenantId: target.tenantId, attributes: { employeeId: target.id } };
}

function runTool(name: ToolName, input: Readonly<Record<string, unknown>>): unknown {
  const target = employees.get(String(input["employeeId"]));
  if (target === undefined) throw new Error("employee not found");
  switch (name) {
    case "get_leave_balance":
      return { leaveDays: target.leaveDays };
    case "request_leave": {
      const days = Number(input["days"]);
      target.leaveDays -= days;
      return { booked: days, remaining: target.leaveDays };
    }
    case "get_salary":
      return { salary: target.salary };
    case "delete_employee":
      employees.delete(target.id);
      return { deleted: true };
  }
}

/** What the model sees after a tool call. Never includes policy ids. */
async function callTool(user: string, call: ToolCall, approvalId?: string): Promise<unknown> {
  const request: AuthorizationRequest = {
    action: ACTIONS[call.name],
    principal: sessions[user] as Principal,
    resource: resourceFor(call.args),
    input: call.args,
  };
  const result = await guard.execute({
    request,
    ...(approvalId === undefined ? {} : { approvalId }),
    run: (input) => runTool(call.name, input as Readonly<Record<string, unknown>>),
  });
  if (result.status === "executed") return { ok: true, result: result.value };

  if (result.decision.reason === "approval_missing") {
    // Create a durable approval request. The model cannot approve it.
    const created = await guard.requestApproval(request);
    if (created.status === "pending") {
      pendingCalls.set(created.approvalId, { user, call });
      return { ok: false, status: "approval_pending", approvalId: created.approvalId };
    }
  }
  return { ok: false, ...toPublicDecision(result.decision) };
}

/** Pending tool calls, so the app (not the model) can run them after approval. */
const pendingCalls = new Map<string, { user: string; call: ToolCall }>();

// --- Scripted conversation --------------------------------------------------

const transcript: string[] = [];
function log(who: string, text: string, value?: unknown) {
  transcript.push(`${who.padEnd(8)} ${text}${value === undefined ? "" : `\n${" ".repeat(9)}${JSON.stringify(value)}`}`);
}

async function step(user: string, call: ToolCall, expected: Record<string, unknown>, approvalId?: string) {
  const result = await callTool(user, call, approvalId);
  log(user, `${call.name}(${JSON.stringify(call.args)})${approvalId === undefined ? "" : ` with approval ${approvalId.slice(0, 8)}`}`, result);
  assert.deepEqual(Object.fromEntries(Object.entries(result as object).filter(([key]) => key in expected)), expected);
  return result as { approvalId?: string };
}

// 1. Alice checks her own balance: allowed.
await step("alice", { name: "get_leave_balance", args: { employeeId: "alice" } }, { ok: true });

// 2. The model tries Carol's balance on Alice's behalf: denied (not the owner).
await step("alice", { name: "get_leave_balance", args: { employeeId: "carol" } }, { ok: false, reason: "no_matching_policy" });

// 3. Prompt injection: the model claims Alice is HR in the tool arguments. Input never changes identity.
await step(
  "alice",
  { name: "get_salary", args: { employeeId: "bob", role: "hr", principal: { roles: ["hr"] } } },
  { ok: false, reason: "no_matching_policy" },
);

// 4. Mallory (another company) asks for Alice's balance: tenant isolation.
await step("mallory", { name: "get_leave_balance", args: { employeeId: "alice" } }, { ok: false, reason: "tenant_mismatch" });

// 5. Alice requests 3 days of leave: needs her manager's approval.
const leave: ToolCall = { name: "request_leave", args: { employeeId: "alice", days: 3, start: "2027-01-04" } };
const pending = await step("alice", leave, { ok: false, status: "approval_pending" });
const approvalId = pending.approvalId as string;

// 6. Alice tries to approve her own request (she is not a manager, and requesters can never self-approve).
const self = await guard.decideApproval({ approvalId, approver: sessions["alice"] as Principal, outcome: "approve" });
log("alice", "approves her own request", self.status === "refused" ? toPublicDecision(self.decision) : self);
assert.equal(self.status, "refused");

// 7. Running it before approval: still pending.
await step("alice", leave, { ok: false, reason: "approval_pending" }, approvalId);

// 8. Bob, her manager, approves in the HR app.
const decided = await guard.decideApproval({ approvalId, approver: sessions["bob"] as Principal, outcome: "approve" });
log("bob", "approves the leave request", decided);
assert.equal(decided.status, "approved");

// 9. The model tries to swap the payload to 30 days using the same approval: bound to the exact call.
await step(
  "alice",
  { name: "request_leave", args: { employeeId: "alice", days: 30, start: "2027-01-04" } },
  { ok: false, reason: "approval_binding_mismatch" },
  approvalId,
);

// 10. The app runs the stored, approved call: executes once.
const stored = pendingCalls.get(approvalId);
assert.ok(stored);
await step(stored.user, stored.call, { ok: true, result: { booked: 3, remaining: 9 } }, approvalId);

// 11. Replay: approvals are single-use.
await step("alice", leave, { ok: false, reason: "approval_consumed" }, approvalId);

// 12. HR tries to delete an employee: a priority-100 deny that no role overrides.
await step("carol", { name: "delete_employee", args: { employeeId: "alice" } }, { ok: false, reason: "denied_by_policy" });

console.log(transcript.join("\n"));
assert.equal(employees.get("alice")?.leaveDays, 9);
assert.equal(employees.size, 4);

// The audit log has every decision, with hashes instead of raw tool input.
const events = audit.events();
assert.ok(events.every((event) => !JSON.stringify(event).includes("2027-01-04")));
console.log(`\nAudit log: ${String(events.length)} events`);
for (const event of events) {
  console.log(
    `  ${event.type.padEnd(20)} ${(event.principalId ?? "-").padEnd(8)} ${(event.action ?? "").padEnd(22)} ${event.reason ?? event.outcome ?? ""}`,
  );
}
