import { describe, expect, it, vi } from "vitest";
import { createGuard, createPermissionEngine, guardToolCall, type Guard } from "../../src/index.js";
import { createMemoryApprovalStore } from "../../src/testing/index.js";
import { cfo, hr, otherRequester, payrollRequest, setup, TTL_MS, START } from "../approval-fixtures.js";
import { request } from "../fixtures.js";

describe("guardToolCall", () => {
  it("runs an allowed call and returns its value", async () => {
    const { guard } = setup();
    const run = vi.fn(() => "done");
    const outcome = await guardToolCall(guard, { request: request({ principal: hr, input: { id: 1 } }), run });
    expect(outcome).toStrictEqual({ status: "executed", value: "done" });
    expect(run).toHaveBeenCalledWith({ id: 1 });
    expect(Object.isFrozen(outcome)).toBe(true);
  });

  it("blocks a denied call with a fixed message and no policy id", async () => {
    const { guard } = setup();
    const run = vi.fn();
    const outcome = await guardToolCall(guard, {
      request: request({ action: "employee.delete", principal: hr }),
      run,
    });
    expect(outcome).toEqual({
      status: "blocked",
      effect: "deny",
      reason: "denied_by_policy",
      message: "This call is not allowed. Do not retry it.",
    });
    expect(run).not.toHaveBeenCalled();
    expect(Object.isFrozen(outcome)).toBe(true);
  });

  it("requests an approval when the call needs one and no id is given", async () => {
    const { guard, store } = setup();
    const run = vi.fn();
    const outcome = await guardToolCall(guard, { request: payrollRequest(), run });
    expect(run).not.toHaveBeenCalled();
    const record = store.records()[0];
    expect(record?.status).toBe("pending");
    expect(outcome).toEqual({
      status: "approval_pending",
      approvalId: record?.id,
      expiresAt: START + TTL_MS,
      message:
        "This call needs approval from an authorized person. Tell the user it is waiting for approval. " +
        `Once it is approved, call the tool again with the same arguments and approval id ${String(record?.id)}.`,
    });
    expect(Object.isFrozen(outcome)).toBe(true);
  });

  it("runs the call once with the approved id, then refuses to reuse it", async () => {
    const helpers = setup();
    const first = await guardToolCall(helpers.guard, { request: payrollRequest(), run: vi.fn() });
    const approvalId = first.status === "approval_pending" ? first.approvalId : "";
    await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });

    const run = vi.fn(() => 42);
    const second = await guardToolCall(helpers.guard, { request: payrollRequest(), approvalId, run });
    expect(second).toEqual({ status: "executed", value: 42, approvalId });

    const third = await guardToolCall(helpers.guard, { request: payrollRequest(), approvalId, run });
    expect(third).toEqual({
      status: "blocked",
      effect: "deny",
      reason: "approval_consumed",
      message: "The approval for this call was already used. Each approval covers one call.",
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(helpers.store.records()).toHaveLength(1);
  });

  it.each([
    ["pending", "approval_pending", "require_approval", /not been granted yet/],
    ["unknown", "approval_missing", "require_approval", /No approval with that id exists/],
  ] as const)("does not request another approval for a %s id", async (kind, reason, effect, message) => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = kind === "pending" && created.status === "pending" ? created.approvalId : "nope";
    const outcome = await guardToolCall(helpers.guard, { request: payrollRequest(), approvalId, run: vi.fn() });
    expect(outcome).toEqual({ status: "blocked", effect, reason, message: expect.stringMatching(message) as string });
    expect(helpers.store.records()).toHaveLength(1);
  });

  it.each([
    ["expired", "approval_expired", /expired/],
    ["rejected", "approval_rejected", /rejected/],
    ["cancelled", "approval_cancelled", /cancelled/],
    ["for other arguments", "approval_binding_mismatch", /different call/],
    ["for another requester", "approval_binding_mismatch", /different call/],
  ])("explains an approval that is %s", async (kind, reason, message) => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    let call = payrollRequest();
    if (kind === "expired") helpers.advance(TTL_MS);
    if (kind === "rejected") await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "reject" });
    if (kind === "cancelled") await helpers.guard.cancelApproval({ approvalId, principal: cfo });
    if (kind.startsWith("for")) await helpers.guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
    if (kind === "for other arguments") call = payrollRequest({ month: "2026-12", total: 999_999 });
    if (kind === "for another requester") call = payrollRequest(undefined, { principal: otherRequester });
    const outcome = await guardToolCall(helpers.guard, { request: call, approvalId, run: vi.fn() });
    expect(outcome).toMatchObject({ status: "blocked", reason, message: expect.stringMatching(message) as string });
  });

  it("explains an audit failure", async () => {
    const { guard } = setup({ audit: { write: () => Promise.reject(new Error("down")) } });
    const outcome = await guardToolCall(guard, { request: request({ principal: hr }), run: vi.fn() });
    expect(outcome).toEqual({
      status: "blocked",
      effect: "deny",
      reason: "audit_failed",
      message: "The call was not run because it could not be recorded. Try again later.",
    });
  });

  it("uses the generic approval message for other approval reasons", async () => {
    const { guard } = setup();
    const outcome = await guardToolCall(guard, { request: payrollRequest(), approvalId: "", run: vi.fn() });
    expect(outcome).toEqual({ status: "blocked", effect: "deny", reason: "invalid_request", message: "This call is not allowed. Do not retry it." });
  });

  it("reports a decision that changed between execute and requestApproval", async () => {
    let calls = 0;
    const engine = createPermissionEngine({
      policies: [
        {
          id: "flaky",
          action: "payroll.run",
          effect: "require_approval",
          roles: ["finance"],
          approval: { approverRoles: ["cfo"] },
          // Needs approval on the first evaluation only.
          when: () => ++calls === 1,
        },
        { id: "fallback", action: "payroll.run", effect: "allow", roles: ["finance"], priority: -1 },
      ],
    });
    const guard = createGuard({ engine, approvals: createMemoryApprovalStore() });
    const run = vi.fn();
    const outcome = await guardToolCall(guard, { request: payrollRequest(), run });
    expect(outcome).toEqual({
      status: "blocked",
      effect: "allow",
      reason: "allowed_by_policy",
      message: expect.stringMatching(/authorization changed/) as string,
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("uses the generic message for an approval reason without its own", async () => {
    const real = setup().guard;
    const guard: Guard = {
      ...real,
      execute: () =>
        Promise.resolve({ status: "blocked", decision: { effect: "require_approval", reason: "approval_required" } }),
    };
    const outcome = await guardToolCall(guard, { request: payrollRequest(), approvalId: "a1", run: vi.fn() });
    expect(outcome).toEqual({ status: "blocked", effect: "require_approval", reason: "approval_required", message: "This call needs approval." });
  });

  it("returns a denial from requestApproval as blocked", async () => {
    const real = setup().guard;
    const guard: Guard = {
      ...real,
      requestApproval: () =>
        Promise.resolve({ status: "denied", decision: { effect: "deny", reason: "tenant_mismatch" } }),
    };
    const outcome = await guardToolCall(guard, { request: payrollRequest(), run: vi.fn() });
    expect(outcome).toMatchObject({ status: "blocked", effect: "deny", reason: "tenant_mismatch" });
  });

  it("rejects with the error thrown by run", async () => {
    const { guard } = setup();
    const run = () => {
      throw new Error("tool failed");
    };
    await expect(guardToolCall(guard, { request: request({ principal: hr }), run })).rejects.toThrow("tool failed");
  });

  it.each([
    ["no guard", undefined],
    ["an engine instead of a guard", createPermissionEngine({ policies: [] })],
    ["a guard without requestApproval", { execute: () => undefined }],
    ["a guard without execute", { requestApproval: () => undefined }],
  ])("throws a TypeError for %s", async (_label, guard) => {
    await expect(guardToolCall(guard as unknown as Guard, { request: request(), run: vi.fn() })).rejects.toThrow(
      "agent-fence: guardToolCall() requires a guard from createGuard().",
    );
  });

  it("throws a TypeError without an options object", async () => {
    const { guard } = setup();
    await expect(guardToolCall(guard, null as never)).rejects.toThrow(/requires an options object/);
  });

  it("keeps a cross-tenant call blocked without creating an approval", async () => {
    const { guard, store } = setup();
    const outcome = await guardToolCall(guard, {
      request: payrollRequest(undefined, { resource: { type: "payroll", id: "x", tenantId: "tenant_b" } }),
      run: vi.fn(),
    });
    expect(outcome).toMatchObject({ status: "blocked", effect: "deny", reason: "tenant_mismatch" });
    expect(store.records()).toEqual([]);
  });
});
