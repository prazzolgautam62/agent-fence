import {
  createGuard,
  createPermissionEngine,
  type AuthorizationRequest,
  type GuardOptions,
  type Policy,
  type Principal,
} from "../src/index.js";
import { createMemoryApprovalStore, createMemoryAuditSink } from "../src/testing/index.js";
import { TENANT_A, TENANT_B } from "./fixtures.js";

export const TTL_MS = 60_000;
export const START = 1_000_000;

export const approvalPolicies: Policy[] = [
  { id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] },
  {
    id: "payroll-approval",
    action: "payroll.run",
    effect: "require_approval",
    roles: ["finance"],
    approval: { approverRoles: ["cfo"], ttlMs: TTL_MS },
  },
  { id: "no-delete", action: "employee.delete", effect: "deny", roles: "*" },
];

export const requester: Principal = { id: "fin_1", tenantId: TENANT_A, roles: ["finance"] };
export const otherRequester: Principal = { id: "fin_2", tenantId: TENANT_A, roles: ["finance"] };
export const cfo: Principal = { id: "cfo_1", tenantId: TENANT_A, roles: ["cfo"] };
export const cfoOfB: Principal = { id: "cfo_b", tenantId: TENANT_B, roles: ["cfo"] };
export const hr: Principal = { id: "hr_1", tenantId: TENANT_A, roles: ["hr"] };

export function payrollRequest(
  input: unknown = { month: "2026-12", total: 1000 },
  overrides: Partial<AuthorizationRequest> = {},
): AuthorizationRequest {
  return {
    action: "payroll.run",
    principal: requester,
    resource: { type: "payroll", id: "2026_12", tenantId: TENANT_A },
    input,
    ...overrides,
  };
}

/** A guard with an in-memory store and audit sink, a controllable clock, and predictable ids. */
export function setup(options: Partial<GuardOptions> & { policies?: Policy[] } = {}) {
  const { policies = approvalPolicies, ...guardOptions } = options;
  let time = START;
  let counter = 0;
  const store = createMemoryApprovalStore();
  const audit = createMemoryAuditSink();
  const engine = createPermissionEngine({ policies });
  const guard = createGuard({
    engine,
    approvals: store,
    audit,
    now: () => time,
    newId: () => `id_${String(++counter)}`,
    ...guardOptions,
  });
  return {
    guard,
    engine,
    store,
    audit,
    advance(milliseconds: number) {
      time += milliseconds;
    },
    /** Requests an approval for `request` and has the CFO approve it. Returns the approval id. */
    async approved(request: AuthorizationRequest = payrollRequest()): Promise<string> {
      const created = await guard.requestApproval(request);
      if (created.status !== "pending") throw new Error(`expected pending, got ${created.status}`);
      const decided = await guard.decideApproval({ approvalId: created.approvalId, approver: cfo, outcome: "approve" });
      if (decided.status !== "approved") throw new Error(`expected approved, got ${decided.status}`);
      return created.approvalId;
    },
  };
}
