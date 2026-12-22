import { describe, expect, it } from "vitest";
import { createGuard, createPermissionEngine, type ApprovalStore, type Principal } from "../../src/index.js";
import { createMemoryApprovalStore } from "../../src/testing/index.js";
import {
  approvalPolicies,
  cfo,
  hr,
  otherRequester,
  payrollRequest,
  requester,
  setup,
  START,
  TTL_MS,
} from "../approval-fixtures.js";
import { rawRequest, request, TENANT_A } from "../fixtures.js";

async function pending(helpers: ReturnType<typeof setup>, req = payrollRequest()): Promise<string> {
  const created = await helpers.guard.requestApproval(req);
  if (created.status !== "pending") throw new Error(`expected pending, got ${created.status}`);
  return created.approvalId;
}

describe("requestApproval", () => {
  it("creates a pending record bound to the request", async () => {
    const helpers = setup();
    const result = await helpers.guard.requestApproval(payrollRequest({ total: 10, month: "2026-12" }));
    const [record] = helpers.store.records();
    expect(result).toEqual({
      status: "pending",
      approvalId: record?.id,
      expiresAt: START + TTL_MS,
      decision: { effect: "require_approval", reason: "approval_required", policyId: "payroll-approval" },
    });
    expect(record).toEqual({
      id: expect.stringMatching(/^id_\d+$/) as string,
      tenantId: TENANT_A,
      policyId: "payroll-approval",
      action: "payroll.run",
      resource: { type: "payroll", id: "2026_12" },
      requesterId: "fin_1",
      input: '{"month":"2026-12","total":10}',
      bindingHash: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      status: "pending",
      createdAt: START,
      expiresAt: START + TTL_MS,
    });
  });

  it("stores \"null\" as the input when there is none", async () => {
    const helpers = setup();
    const req = payrollRequest();
    await helpers.guard.requestApproval({ action: req.action, principal: req.principal, resource: req.resource });
    expect(helpers.store.records()[0]?.input).toBe("null");
  });

  it("does not create a record when no approval is needed", async () => {
    const helpers = setup();
    const result = await helpers.guard.requestApproval(request({ principal: hr }));
    expect(result).toEqual({
      status: "not_required",
      decision: { effect: "allow", reason: "allowed_by_policy", policyId: "hr-read" },
    });
    expect(helpers.store.records()).toHaveLength(0);
  });

  it.each([
    ["a denied action", request({ action: "employee.delete", principal: hr }), "denied_by_policy"],
    ["an action with no policy", request({ action: "employee.export", principal: hr }), "no_matching_policy"],
    ["a malformed request", rawRequest({ action: "payroll.run" }), "missing_principal"],
    ["input that is not JSON data", payrollRequest({ at: new Date() }), "invalid_input"],
  ])("refuses %s without creating a record", async (_label, req, reason) => {
    const helpers = setup();
    const result = await helpers.guard.requestApproval(req);
    expect(result.status).toBe("denied");
    expect(result.decision.reason).toBe(reason);
    expect(helpers.store.records()).toHaveLength(0);
  });

  it("uses a 24 hour ttl by default", async () => {
    const helpers = setup({
      policies: [
        {
          id: "default-ttl",
          action: "payroll.run",
          effect: "require_approval",
          roles: ["finance"],
          approval: { approverRoles: ["cfo"] },
        },
      ],
    });
    const result = await helpers.guard.requestApproval(payrollRequest());
    expect(result.status === "pending" && result.expiresAt).toBe(START + 24 * 60 * 60 * 1000);
  });

  it("propagates store errors", async () => {
    const failing: ApprovalStore = {
      ...createMemoryApprovalStore(),
      create: () => Promise.reject(new Error("database unavailable")),
    };
    const { guard } = setup({ approvals: failing });
    await expect(guard.requestApproval(payrollRequest())).rejects.toThrow("database unavailable");
  });
});

describe("decideApproval", () => {
  it.each([
    ["approve", "approved"],
    ["reject", "rejected"],
  ] as const)("can %s a pending request", async (outcome, status) => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    helpers.advance(500);
    const result = await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome });
    expect(result).toEqual({ status, approvalId });
    expect(helpers.store.records()[0]).toMatchObject({ status, decidedBy: "cfo_1", decidedAt: START + 500 });
  });

  it.each([
    ["no approver", (id: string) => ({ approvalId: id, outcome: "approve" }), "missing_principal"],
    ["an approver without a tenant", (id: string) => ({ approvalId: id, approver: { id: "x", roles: ["cfo"] }, outcome: "approve" }), "missing_tenant"],
    ["an approver whose roles are not a list", (id: string) => ({ approvalId: id, approver: { ...cfo, roles: "cfo" }, outcome: "approve" }), "invalid_request"],
    ["a missing approval id", () => ({ approver: cfo, outcome: "approve" }), "invalid_request"],
    ["an unknown outcome", (id: string) => ({ approvalId: id, approver: cfo, outcome: "maybe" }), "invalid_request"],
    ["an unknown approval id", () => ({ approvalId: "id_404", approver: cfo, outcome: "approve" }), "approval_missing"],
  ])("refuses %s", async (_label, options, reason) => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    const result = await helpers.guard.decideApproval(options(approvalId) as never);
    expect(result.status).toBe("refused");
    expect(result.status === "refused" && result.decision.effect).toBe("deny");
    expect(result.status === "refused" && result.decision.reason).toBe(reason);
    expect(helpers.store.records()[0]?.status).toBe("pending");
  });

  it("refuses non-object options", async () => {
    const { guard } = setup();
    const result = await guard.decideApproval(undefined as never);
    expect(result.status === "refused" && result.decision.reason).toBe("missing_principal");
  });

  it("refuses an approver object with a throwing getter", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    const approver = Object.defineProperty({}, "id", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    }) as Principal;
    const result = await helpers.guard.decideApproval({ approvalId, approver, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("invalid_request");
  });

  it("refuses a second decision", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "reject" });
    const result = await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
    expect(result.status === "refused" && result.decision).toEqual({
      effect: "deny",
      reason: "approval_not_pending",
      policyId: "payroll-approval",
    });
    expect(helpers.store.records()[0]?.status).toBe("rejected");
  });

  it("refuses and expires a request decided after its expiry", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    helpers.advance(TTL_MS);
    const result = await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_expired");
    expect(helpers.store.records()[0]?.status).toBe("expired");
    const again = await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
    expect(again.status === "refused" && again.decision.reason).toBe("approval_expired");
  });

  it("lets exactly one of two concurrent decisions win", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    const otherCfo = { ...cfo, id: "cfo_2" };
    const results = await Promise.all([
      helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" }),
      helpers.guard.decideApproval({ approvalId, approver: otherCfo, outcome: "reject" }),
    ]);
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toHaveLength(2);
    expect(statuses.filter((status) => status === "refused")).toHaveLength(1);
  });

  it("uses the current policies: an approver role removed later no longer counts", async () => {
    const store = createMemoryApprovalStore();
    const before = createGuard({ engine: createPermissionEngine({ policies: approvalPolicies }), approvals: store, newId: () => "a1" });
    await before.requestApproval(payrollRequest());

    const changed = approvalPolicies.map((policy) =>
      policy.id === "payroll-approval" ? { ...policy, approval: { approverRoles: ["board"] } } : policy,
    );
    const after = createGuard({ engine: createPermissionEngine({ policies: changed }), approvals: store });
    const result = await after.decideApproval({ approvalId: "a1", approver: cfo, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approver_not_authorized");
  });

  it("refuses when the record's policy id now names a policy without approval settings", async () => {
    const store = createMemoryApprovalStore();
    const before = createGuard({ engine: createPermissionEngine({ policies: approvalPolicies }), approvals: store, newId: () => "a1" });
    await before.requestApproval(payrollRequest());
    const reused = createPermissionEngine({
      policies: [{ id: "payroll-approval", action: "payroll.run", effect: "allow", roles: ["finance"] }],
    });
    const after = createGuard({ engine: reused, approvals: store });
    const result = await after.decideApproval({ approvalId: "a1", approver: cfo, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approver_not_authorized");
  });

  it("refuses to decide an approved request again, even after it expired", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    helpers.advance(TTL_MS * 2);
    const result = await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "reject" });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_not_pending");
    expect(helpers.store.records()[0]?.status).toBe("approved");
  });

  it("refuses when the record's policy no longer exists", async () => {
    const store = createMemoryApprovalStore();
    const before = createGuard({ engine: createPermissionEngine({ policies: approvalPolicies }), approvals: store, newId: () => "a1" });
    await before.requestApproval(payrollRequest());
    const after = createGuard({ engine: createPermissionEngine({ policies: [] }), approvals: store });
    const result = await after.decideApproval({ approvalId: "a1", approver: cfo, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approver_not_authorized");
  });
});

describe("cancelApproval", () => {
  it("lets the requester cancel a pending request", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    const result = await helpers.guard.cancelApproval({ approvalId, principal: requester });
    expect(result).toEqual({ status: "cancelled", approvalId });
    expect(helpers.store.records()[0]).toMatchObject({ status: "cancelled", decidedBy: "fin_1" });
  });

  it("lets an approver cancel an approved, unused request", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const result = await helpers.guard.cancelApproval({ approvalId, principal: cfo });
    expect(result.status).toBe("cancelled");
  });

  it("refuses someone who is neither the requester nor an approver", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    const result = await helpers.guard.cancelApproval({ approvalId, principal: otherRequester });
    expect(result.status === "refused" && result.decision.reason).toBe("approver_not_authorized");
  });

  it("refuses a request that was already used", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    await helpers.guard.execute({ request: payrollRequest(), approvalId, run: () => undefined });
    const result = await helpers.guard.cancelApproval({ approvalId, principal: requester });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_not_pending");
  });

  it("refuses and expires a request past its expiry", async () => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    helpers.advance(TTL_MS);
    const result = await helpers.guard.cancelApproval({ approvalId, principal: requester });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_expired");
    const again = await helpers.guard.cancelApproval({ approvalId, principal: requester });
    expect(again.status === "refused" && again.decision.reason).toBe("approval_expired");
  });

  it("refuses when another change wins the race", async () => {
    const memory = createMemoryApprovalStore();
    const losing: ApprovalStore = { ...memory, transition: () => Promise.resolve(false) };
    const helpers = setup({ approvals: losing });
    const approvalId = await pending(helpers);
    const result = await helpers.guard.cancelApproval({ approvalId, principal: requester });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_not_pending");
  });

  it.each([
    ["an invalid principal", (id: string) => ({ approvalId: id, principal: { id: "" } }), "missing_principal"],
    ["no approval id", () => ({ principal: requester }), "invalid_request"],
    ["non-object options", () => undefined, "missing_principal"],
  ])("refuses %s", async (_label, options, reason) => {
    const helpers = setup();
    const approvalId = await pending(helpers);
    const result = await helpers.guard.cancelApproval(options(approvalId) as never);
    expect(result.status === "refused" && result.decision.reason).toBe(reason);
  });
});

describe("edge cases", () => {
  it("refuses approval actions on a guard that has no store", async () => {
    const guard = createGuard({
      engine: createPermissionEngine({ policies: [{ id: "a", action: "x.y", effect: "allow", roles: "*" }] }),
    });
    const decided = await guard.decideApproval({ approvalId: "a1", approver: cfo, outcome: "approve" });
    const cancelled = await guard.cancelApproval({ approvalId: "a1", principal: cfo });
    expect(decided.status === "refused" && decided.decision.reason).toBe("approval_missing");
    expect(cancelled.status === "refused" && cancelled.decision.reason).toBe("approval_missing");
  });

  it("does not record an expiry that another caller already made", async () => {
    const memory = createMemoryApprovalStore();
    const helpers = setup({ approvals: memory });
    const approvalId = await pending(helpers);
    const racing = setup({ approvals: { ...memory, transition: () => Promise.resolve(false) } });
    racing.advance(TTL_MS);
    const result = await racing.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_expired");
    expect(racing.audit.events().some((event) => event.type === "approval.expired")).toBe(false);
  });
});
