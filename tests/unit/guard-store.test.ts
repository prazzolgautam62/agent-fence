// The guard validates every record it reads from the store, so a buggy or
// tampered store fails loudly instead of authorizing something by accident.
import { describe, expect, it, vi } from "vitest";
import type { ApprovalRecord, ApprovalStore } from "../../src/index.js";
import { createMemoryApprovalStore } from "../../src/testing/index.js";
import { cfo, payrollRequest, setup } from "../approval-fixtures.js";

async function storedRecord(): Promise<ApprovalRecord> {
  const helpers = setup();
  await helpers.approved();
  const record = helpers.store.records()[0];
  if (record === undefined) throw new Error("no record");
  return record;
}

function storeReturning(value: unknown): ApprovalStore {
  return { ...createMemoryApprovalStore(), get: () => Promise.resolve(value as ApprovalRecord) };
}

describe("records from the store", () => {
  it.each([
    ["not an object", () => "record", /not an object/],
    ["for another id", (r: ApprovalRecord) => ({ ...r, id: "other" }), /id does not match/],
    ["for another tenant", (r: ApprovalRecord) => ({ ...r, tenantId: "tenant_b" }), /tenantId does not match/],
    ["without a resource", (r: ApprovalRecord) => ({ ...r, resource: null }), /resource/],
    ["with an unknown status", (r: ApprovalRecord) => ({ ...r, status: "granted" }), /status/],
    ["with an empty policy id", (r: ApprovalRecord) => ({ ...r, policyId: "" }), /policyId/],
    ["without a binding hash", (r: ApprovalRecord) => ({ ...r, bindingHash: undefined }), /bindingHash/],
    ["without input", (r: ApprovalRecord) => ({ ...r, input: "" }), /input/],
    ["with a resource missing its id", (r: ApprovalRecord) => ({ ...r, resource: { type: "payroll" } }), /id/],
    ["with a string expiry", (r: ApprovalRecord) => ({ ...r, expiresAt: "tomorrow" }), /expiresAt/],
    ["with an infinite creation time", (r: ApprovalRecord) => ({ ...r, createdAt: Number.POSITIVE_INFINITY }), /createdAt/],
    ["with a non-string decidedBy", (r: ApprovalRecord) => ({ ...r, decidedBy: 5 }), /decidedBy/],
    ["with a non-number decidedAt", (r: ApprovalRecord) => ({ ...r, decidedAt: "now" }), /decidedAt/],
  ])("rejects a record that is %s and never runs", async (_label, change, message) => {
    const record = await storedRecord();
    const { guard } = setup({ approvals: storeReturning(change(record)) });
    const run = vi.fn();
    // Check the error object itself: rejects.toThrow() also passes for `undefined`.
    const error: unknown = await guard.execute({ request: payrollRequest(), approvalId: record.id, run }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toMatch(/^agent-fence: the approval store returned an invalid record/);
    expect((error as TypeError).message).toMatch(message);
    expect(run).not.toHaveBeenCalled();
  });

  it("accepts optional fields that are absent or valid", async () => {
    const record = await storedRecord();
    const undecided = Object.fromEntries(
      Object.entries(record).filter(([key]) => key !== "decidedBy" && key !== "decidedAt"),
    );
    for (const value of [undecided, { ...record, consumedAt: undefined }]) {
      const { guard } = setup({ approvals: storeReturning(value) });
      const result = await guard.decideApproval({ approvalId: record.id, approver: cfo, outcome: "approve" });
      expect(result.status).toBe("refused"); // the record is already approved
    }
  });

  it("propagates errors from store.get and never runs", async () => {
    const failing: ApprovalStore = { ...createMemoryApprovalStore(), get: () => Promise.reject(new Error("timeout")) };
    const { guard } = setup({ approvals: failing });
    const run = vi.fn();
    await expect(guard.execute({ request: payrollRequest(), approvalId: "a", run })).rejects.toThrow("timeout");
    expect(run).not.toHaveBeenCalled();
  });

  it("propagates errors from store.transition and never runs", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const failing: ApprovalStore = { ...helpers.store, transition: () => Promise.reject(new Error("deadlock")) };
    const { guard } = setup({ approvals: failing });
    const run = vi.fn();
    await expect(guard.execute({ request: payrollRequest(), approvalId, run })).rejects.toThrow("deadlock");
    expect(run).not.toHaveBeenCalled();
  });

  it("does not run when the store reports that the approval was consumed concurrently", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const racing: ApprovalStore = { ...helpers.store, transition: () => Promise.resolve(false) };
    const { guard } = setup({ approvals: racing });
    const run = vi.fn();
    const result = await guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result.decision).toEqual({ effect: "deny", reason: "approval_consumed", policyId: "payroll-approval" });
    expect(run).not.toHaveBeenCalled();
  });
});
