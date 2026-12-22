import { describe, expect, it, vi } from "vitest";
import type { AuditEvent, AuditSink } from "../../src/index.js";
import { createMemoryAuditSink } from "../../src/testing/index.js";
import { cfo, hr, payrollRequest, setup, START } from "../approval-fixtures.js";
import { request, TENANT_A } from "../fixtures.js";
import { trackUnhandledRejections } from "../unhandled.js";

const unhandled = trackUnhandledRejections();

const SECRET = "salary: 123456";

function sinkFailingOn(type: AuditEvent["type"]): AuditSink & { events: AuditEvent[] } {
  const events: AuditEvent[] = [];
  return {
    events,
    write(event) {
      if (event.type === type) throw new Error(`cannot write ${type}`);
      events.push(event);
    },
  };
}

describe("audit events", () => {
  it("records the full approval lifecycle", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved(payrollRequest({ note: SECRET }));
    await helpers.guard.execute({ request: payrollRequest({ note: SECRET }), approvalId, run: () => "done" });

    const events = helpers.audit.events();
    expect(events.map((event) => [event.operation, event.type])).toEqual([
      ["requestApproval", "decision"],
      ["requestApproval", "approval.requested"],
      ["decideApproval", "approval.decided"],
      ["execute", "decision"],
      ["execute", "execution.succeeded"],
    ]);
    const common = {
      tenantId: TENANT_A,
      action: "payroll.run",
      resource: { type: "payroll", id: "2026_12" },
      policyId: "payroll-approval",
    };
    expect(events[1]).toMatchObject({ ...common, principalId: "fin_1", approvalId });
    expect(events[2]).toMatchObject({ ...common, principalId: "cfo_1", approvalId, outcome: "approved" });
    expect(events[3]).toMatchObject({
      ...common,
      principalId: "fin_1",
      approvalId,
      effect: "allow",
      reason: "allowed_by_approval",
    });
    expect(events[4]).toEqual({
      ...common,
      eventId: expect.any(String) as string,
      type: "execution.succeeded",
      operation: "execute",
      time: START,
      principalId: "fin_1",
      approvalId,
      inputHash: events[3]?.inputHash,
    });
    // The same input gives the same hash in every event about it.
    expect(events[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([events[0], events[1], events[3]].map((event) => event?.inputHash)).size).toBe(1);
    for (const event of events) {
      expect(Object.isFrozen(event)).toBe(true);
      expect(event.time).toBe(START);
      expect(event.eventId).toMatch(/^id_\d+$/);
    }
  });

  it("never includes raw input, only its hash", async () => {
    const helpers = setup();
    await helpers.guard.execute({ request: { ...request({ principal: hr }), input: { note: SECRET } }, run: () => 1 });
    const text = JSON.stringify(helpers.audit.events());
    expect(text).not.toContain("123456");
    expect(helpers.audit.events()[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives identical inputs the same hash and different inputs different hashes", async () => {
    const helpers = setup();
    const run = () => 1;
    for (const input of [{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1, b: 3 }]) {
      await helpers.guard.execute({ request: { ...request({ principal: hr }), input }, run });
    }
    const hashes = helpers.audit
      .events()
      .filter((event) => event.type === "decision")
      .map((event) => event.inputHash);
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[2]).not.toBe(hashes[0]);
  });

  it("records refused approval decisions", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    await helpers.guard.decideApproval({ approvalId, approver: { ...cfo, roles: ["intern"] }, outcome: "approve" });
    expect(helpers.audit.events().at(-1)).toMatchObject({
      type: "decision",
      operation: "decideApproval",
      principalId: "cfo_1",
      effect: "deny",
      reason: "approver_not_authorized",
      approvalId,
    });
  });

  it("records refused cancellations with the actor and the approval", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    await helpers.guard.cancelApproval({ approvalId, principal: hr });
    expect(helpers.audit.events().at(-1)).toMatchObject({
      type: "decision",
      operation: "cancelApproval",
      principalId: "hr_1",
      approvalId,
      reason: "approver_not_authorized",
    });
  });

  it("records refusals for unknown requests with only what is known", async () => {
    const helpers = setup();
    await helpers.guard.decideApproval({ approvalId: "nope", approver: cfo, outcome: "approve" });
    expect(helpers.audit.events().at(-1)).toEqual({
      eventId: expect.any(String) as string,
      type: "decision",
      operation: "decideApproval",
      time: START,
      tenantId: TENANT_A,
      principalId: "cfo_1",
      approvalId: "nope",
      effect: "deny",
      reason: "approval_missing",
    });
  });

  it("attributes rejected requests to whoever was validated, such as a cross-tenant attempt", async () => {
    const helpers = setup();
    await helpers.guard.execute({
      request: request({ principal: hr, resource: { type: "employee", id: "emp_9", tenantId: "tenant_b" } }),
      run: vi.fn(),
    });
    await helpers.guard.execute({
      request: { action: "employee.read", principal: { id: "", tenantId: TENANT_A, roles: [] }, resource: { type: "employee", id: "e" } },
      run: vi.fn(),
    });
    await helpers.guard.requestApproval({
      action: "employee.read",
      principal: hr,
      resource: { type: "employee", id: "emp_9" },
    });
    const [crossTenant, noPrincipal, noTenant] = helpers.audit.events();
    expect(crossTenant).toMatchObject({
      reason: "tenant_mismatch",
      tenantId: TENANT_A,
      principalId: "hr_1",
      action: "employee.read",
      resource: { type: "employee", id: "emp_9" },
    });
    expect(noPrincipal).toMatchObject({ reason: "missing_principal", action: "employee.read" });
    expect(noPrincipal).not.toHaveProperty("principalId");
    expect(noPrincipal).not.toHaveProperty("resource");
    expect(noTenant).toMatchObject({ reason: "missing_tenant", operation: "requestApproval", principalId: "hr_1" });
  });

  it("attributes invalid input to the validated principal", async () => {
    const helpers = setup();
    await helpers.guard.execute({
      request: { action: "employee.read", principal: hr, resource: { type: "employee", id: "e" }, input: { at: new Date() } },
      run: vi.fn(),
    });
    expect(helpers.audit.events()[0]).toMatchObject({ reason: "missing_tenant", principalId: "hr_1" });
  });

  it("clears the memory sink", () => {
    const sink = createMemoryAuditSink();
    void sink.write({ eventId: "e", type: "decision", operation: "execute", time: 1 });
    sink.clear();
    expect(sink.events()).toEqual([]);
  });
});

describe("audit failures", () => {
  it("does not run when the decision cannot be recorded", async () => {
    const onAuditError = vi.fn();
    const { guard } = setup({ audit: sinkFailingOn("decision"), onAuditError });
    const run = vi.fn();
    const result = await guard.execute({ request: request({ principal: hr }), run });
    expect(result).toEqual({
      status: "blocked",
      decision: { effect: "deny", reason: "audit_failed", policyId: "hr-read" },
    });
    expect(run).not.toHaveBeenCalled();
    expect(onAuditError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ type: "decision" }));
  });

  it("does not run when an async sink rejects", async () => {
    const { guard } = setup({ audit: { write: () => Promise.reject(new Error("log service down")) } });
    const run = vi.fn();
    const result = await guard.execute({ request: request({ principal: hr }), run });
    expect(result.decision.reason).toBe("audit_failed");
    expect(run).not.toHaveBeenCalled();
  });

  it("burns the approval if the decision cannot be recorded (fail closed)", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const failing = setup({ approvals: helpers.store, audit: sinkFailingOn("decision") });
    const run = vi.fn();
    const result = await failing.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result.decision.reason).toBe("audit_failed");
    expect(run).not.toHaveBeenCalled();
    expect(helpers.store.records()[0]?.status).toBe("consumed");
  });

  it("still returns the result when recording success fails", async () => {
    const onAuditError = vi.fn();
    const { guard } = setup({ audit: sinkFailingOn("execution.succeeded"), onAuditError });
    const result = await guard.execute({ request: request({ principal: hr }), run: () => "value" });
    expect(result).toMatchObject({ status: "executed", value: "value" });
    expect(onAuditError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ type: "execution.succeeded" }),
    );
  });

  it("still rethrows run's error when recording the failure fails", async () => {
    const { guard } = setup({ audit: sinkFailingOn("execution.failed") });
    await expect(
      guard.execute({
        request: request({ principal: hr }),
        run: () => {
          throw new Error("original");
        },
      }),
    ).rejects.toThrow("original");
  });

  it("does not block approval requests or decisions", async () => {
    const helpers = setup({ audit: { write: () => Promise.reject(new Error("down")) } });
    const approvalId = await helpers.approved();
    expect(helpers.store.records()[0]?.status).toBe("approved");
    expect(approvalId).toBeTruthy();
  });

  it("ignores an onAuditError that throws or rejects", async () => {
    for (const onAuditError of [
      () => {
        throw new Error("handler broke");
      },
      () => Promise.reject(new Error("handler broke")),
    ]) {
      const { guard } = setup({ audit: sinkFailingOn("decision"), onAuditError });
      const result = await guard.execute({ request: request({ principal: hr }), run: vi.fn() });
      expect(result.decision.reason).toBe("audit_failed");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(unhandled()).toEqual([]);
  });
});
