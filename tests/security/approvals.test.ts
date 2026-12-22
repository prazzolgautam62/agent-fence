// Security regressions for approvals and guarded execution (design §7):
// approvals are bound to the exact call, single-use, time-limited, tenant
// scoped, and cannot be granted by the requester or by the wrong people.
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { canonicalize } from "../../src/canonical-json.js";
import type { AuthorizationRequest } from "../../src/index.js";
import {
  cfo,
  cfoOfB,
  hr,
  otherRequester,
  payrollRequest,
  requester,
  setup,
  TTL_MS,
} from "../approval-fixtures.js";
import { TENANT_A } from "../fixtures.js";

describe("approvals are bound to the exact call", () => {
  const original = payrollRequest({ month: "2026-12", total: 1000 });

  it.each<[string, AuthorizationRequest]>([
    ["a different input value", payrollRequest({ month: "2026-12", total: 1_000_000 })],
    ["an extra input field", payrollRequest({ month: "2026-12", total: 1000, bonus: true })],
    ["a missing input field", payrollRequest({ month: "2026-12" })],
    ["no input at all", { ...original, input: undefined }],
    ["a different resource id", { ...original, resource: { type: "payroll", id: "2027_01", tenantId: TENANT_A } }],
    ["a different resource type", { ...original, resource: { type: "payroll_draft", id: "2026_12", tenantId: TENANT_A } }],
    ["a different principal in the same tenant", { ...original, principal: otherRequester }],
  ])("rejects %s", async (_label, changed) => {
    const helpers = setup();
    const approvalId = await helpers.approved(original);
    const run = vi.fn();
    const result = await helpers.guard.execute({ request: changed, approvalId, run });
    expect(result.decision).toEqual({
      effect: "deny",
      reason: "approval_binding_mismatch",
      policyId: "payroll-approval",
    });
    expect(run).not.toHaveBeenCalled();
    // The approval is not consumed, so the original call can still run.
    const retry = await helpers.guard.execute({ request: original, approvalId, run });
    expect(retry.status).toBe("executed");
  });

  it("treats inputs with the same data in a different key order as the same call", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved(payrollRequest({ total: 1000, month: "2026-12" }));
    const result = await helpers.guard.execute({
      request: payrollRequest({ month: "2026-12", total: 1000 }),
      approvalId,
      run: () => "ok",
    });
    expect(result.status).toBe("executed");
  });

  it("rejects an approval for another action", async () => {
    const helpers = setup({
      policies: [
        {
          id: "payroll-approval",
          action: "payroll.*",
          effect: "require_approval",
          roles: ["finance"],
          approval: { approverRoles: ["cfo"] },
        },
      ],
    });
    const approvalId = await helpers.approved(payrollRequest());
    const result = await helpers.guard.execute({
      request: { ...payrollRequest(), action: "payroll.cancel" },
      approvalId,
      run: vi.fn(),
    });
    expect(result.decision.reason).toBe("approval_binding_mismatch");
  });

  it("rejects an approval granted under a different policy", async () => {
    const helpers = setup({
      policies: [
        { id: "small", action: "payroll.run", effect: "require_approval", roles: ["finance"], approval: { approverRoles: ["cfo"] } },
      ],
    });
    const approvalId = await helpers.approved();
    // Same store, new policy set: the call is now gated by a different policy.
    const renamed = setup({
      approvals: helpers.store,
      policies: [
        { id: "large", action: "payroll.run", effect: "require_approval", roles: ["finance"], approval: { approverRoles: ["cfo"] } },
      ],
    });
    const result = await renamed.guard.execute({ request: payrollRequest(), approvalId, run: vi.fn() });
    expect(result.decision.reason).toBe("approval_binding_mismatch");
  });

  it("never runs a payload other than the approved one (property)", async () => {
    const json = fc.jsonValue({ maxDepth: 3, stringUnit: "grapheme" });
    await fc.assert(
      fc.property(json, json, async (approvedInput, executedInput) => {
        // Inputs that differ only in key order (or -0 vs 0) are the same JSON data.
        fc.pre(canonicalize(approvedInput) !== canonicalize(executedInput));
        const helpers = setup();
        const approvalId = await helpers.approved(payrollRequest(approvedInput));
        const run = vi.fn();
        const result = await helpers.guard.execute({ request: payrollRequest(executedInput), approvalId, run });
        expect(run).not.toHaveBeenCalled();
        expect(result.status === "blocked" && result.decision.reason).toBe("approval_binding_mismatch");
        const original = await helpers.guard.execute({ request: payrollRequest(approvedInput), approvalId, run });
        expect(original.status).toBe("executed");
      }),
      { numRuns: 200 },
    );
  });
});

describe("approvals are single-use and time-limited", () => {
  it("rejects replaying a consumed approval", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const run = vi.fn();
    await helpers.guard.execute({ request: payrollRequest(), approvalId, run });
    const replay = await helpers.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(replay.decision).toEqual({ effect: "deny", reason: "approval_consumed", policyId: "payroll-approval" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs exactly once when many executions race for one approval", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return "paid";
    });
    const results = await Promise.all(
      Array.from({ length: 20 }, () => helpers.guard.execute({ request: payrollRequest(), approvalId, run })),
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(results.filter((result) => result.status === "executed")).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "blocked" && result.decision.reason === "approval_consumed"),
    ).toHaveLength(19);
  });

  it("rejects an expired approval, even one already approved", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    helpers.advance(TTL_MS + 1);
    const run = vi.fn();
    const result = await helpers.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result.decision.reason).toBe("approval_expired");
    expect(run).not.toHaveBeenCalled();
  });

  it("accepts an approval one millisecond before it expires", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    helpers.advance(TTL_MS - 1);
    const result = await helpers.guard.execute({ request: payrollRequest(), approvalId, run: () => 1 });
    expect(result.status).toBe("executed");
  });
});

describe("only the right people can approve", () => {
  it("forbids self-approval, even for a requester who holds an approver role", async () => {
    const helpers = setup();
    const both = { ...requester, roles: ["finance", "cfo"] };
    const created = await helpers.guard.requestApproval(payrollRequest(undefined, { principal: both }));
    const approvalId = created.status === "pending" ? created.approvalId : "";
    const result = await helpers.guard.decideApproval({ approvalId, approver: both, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_self_forbidden");
    expect(helpers.store.records()[0]?.status).toBe("pending");
  });

  it("forbids self-approval by id even if the approver object differs", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    const disguised = { id: requester.id, tenantId: TENANT_A, roles: ["cfo"] };
    const result = await helpers.guard.decideApproval({ approvalId, approver: disguised, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_self_forbidden");
  });

  it("cannot be approved from another tenant: it looks like it does not exist", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    const result = await helpers.guard.decideApproval({ approvalId, approver: cfoOfB, outcome: "approve" });
    expect(result.status === "refused" && result.decision.reason).toBe("approval_missing");
    expect(helpers.store.records()[0]?.status).toBe("pending");
  });

  it("cannot be approved by someone without an approver role", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    for (const approver of [hr, otherRequester, { ...cfo, roles: [] }]) {
      const result = await helpers.guard.decideApproval({ approvalId, approver, outcome: "approve" });
      expect(result.status === "refused" && result.decision.reason).toBe("approver_not_authorized");
    }
    expect(helpers.store.records()[0]?.status).toBe("pending");
  });

  it("cannot be used from another tenant", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const otherTenant = { ...requester, tenantId: "tenant_b" };
    const run = vi.fn();
    const result = await helpers.guard.execute({
      request: payrollRequest(undefined, {
        principal: otherTenant,
        resource: { type: "payroll", id: "2026_12", tenantId: "tenant_b" },
      }),
      approvalId,
      run,
    });
    expect(result.decision.reason).toBe("approval_missing");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("denied or unapproved actions never reach run", () => {
  it("re-authorizes at execution: a role removed after approval blocks the run", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const demoted = { ...requester, roles: ["viewer"] };
    const run = vi.fn();
    const result = await helpers.guard.execute({
      request: payrollRequest(undefined, { principal: demoted }),
      approvalId,
      run,
    });
    expect(result.decision).toEqual({ effect: "deny", reason: "no_matching_policy" });
    expect(run).not.toHaveBeenCalled();
    expect(helpers.store.records()[0]?.status).toBe("approved");
  });

  it("re-authorizes at execution: a deny added after approval blocks the run", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const frozen = setup({
      approvals: helpers.store,
      policies: [
        {
          id: "payroll-approval",
          action: "payroll.run",
          effect: "require_approval",
          roles: ["finance"],
          approval: { approverRoles: ["cfo"], ttlMs: TTL_MS },
        },
        { id: "payroll-freeze", action: "payroll.*", effect: "deny", roles: "*", priority: 10 },
      ],
    });
    const run = vi.fn();
    const result = await frozen.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result.decision.policyId).toBe("payroll-freeze");
    expect(run).not.toHaveBeenCalled();
  });

  it("does not let input impersonate the approver or the requester", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(
      payrollRequest({ month: "2026-12", approver: cfo, principal: cfo, approved: true }),
    );
    const approvalId = created.status === "pending" ? created.approvalId : "";
    const run = vi.fn();
    const result = await helpers.guard.execute({
      request: payrollRequest({ month: "2026-12", approver: cfo, principal: cfo, approved: true }),
      approvalId,
      run,
    });
    expect(result.decision.reason).toBe("approval_pending");
    expect(run).not.toHaveBeenCalled();
  });
});
