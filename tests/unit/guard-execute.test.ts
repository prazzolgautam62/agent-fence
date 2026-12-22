import { describe, expect, it, vi } from "vitest";
import { createGuard, createPermissionEngine, type ConditionContext } from "../../src/index.js";
import { createMemoryAuditSink } from "../../src/testing/index.js";
import { cfo, hr, payrollRequest, requester, setup, START, TTL_MS } from "../approval-fixtures.js";
import { rawRequest, request, resource, TENANT_A } from "../fixtures.js";

describe("execute: allowed requests", () => {
  it("runs once with a frozen copy of the input and returns its value", async () => {
    const { guard } = setup();
    const input = { fields: ["name", "title"], options: { includeManager: true } };
    const run = vi.fn((value: unknown) => {
      expect(value).toEqual(input);
      expect(value).not.toBe(input);
      expect(Object.isFrozen(value)).toBe(true);
      expect(Object.isFrozen((value as typeof input).fields)).toBe(true);
      return "employee record";
    });
    const result = await guard.execute({ request: { ...request({ principal: hr }), input }, run });
    expect(result).toEqual({
      status: "executed",
      value: "employee record",
      decision: { effect: "allow", reason: "allowed_by_policy", policyId: "hr-read" },
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("supports async run functions", async () => {
    const { guard } = setup();
    const result = await guard.execute({
      request: request({ principal: hr }),
      run: async () => Promise.resolve(42),
    });
    expect(result.status === "executed" && result.value).toBe(42);
  });

  it("passes undefined when the request has no input", async () => {
    const { guard } = setup();
    const run = vi.fn();
    await guard.execute({ request: request({ principal: hr }), run });
    expect(run).toHaveBeenCalledWith(undefined);
  });

  it("is not affected by changes the caller makes after calling execute", async () => {
    const { guard } = setup();
    const input = { amount: 10 };
    const seen: unknown[] = [];
    const pending = guard.execute({
      request: { ...request({ principal: hr }), input },
      run: (value) => {
        seen.push(value);
      },
    });
    input.amount = 1_000_000;
    await pending;
    expect(seen).toEqual([{ amount: 10 }]);
  });

  it("gives conditions the same frozen input that run receives", async () => {
    let conditionInput: unknown;
    const engine = createPermissionEngine({
      policies: [
        {
          id: "small",
          action: "refund.create",
          effect: "allow",
          roles: "*",
          when: ({ input }: ConditionContext) => {
            conditionInput = input;
            return (input as { amount: number }).amount <= 100;
          },
        },
      ],
    });
    const guard = createGuard({ engine });
    let runInput: unknown;
    const result = await guard.execute({
      request: { action: "refund.create", principal: hr, resource: resource({ type: "order" }), input: { amount: 50 } },
      run: (value) => {
        runInput = value;
      },
    });
    expect(result.status).toBe("executed");
    expect(conditionInput).toEqual(runInput);
  });

  it("ignores an approval id when the request is allowed anyway, leaving it unused", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    const result = await helpers.guard.execute({ request: request({ principal: hr }), approvalId, run: () => "ok" });
    expect(result).toMatchObject({ status: "executed", decision: { reason: "allowed_by_policy" } });
    expect(result.status === "executed" && "approvalId" in result).toBe(false);
    expect(helpers.store.records()[0]?.status).toBe("approved");
  });

  it("rejects with run's error after recording the failure", async () => {
    const { guard, audit } = setup();
    const failure = new Error("payroll service down");
    await expect(
      guard.execute({
        request: request({ principal: hr }),
        run: () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(audit.events().map((event) => event.type)).toEqual(["decision", "execution.failed"]);
  });
});

describe("execute: blocked requests", () => {
  it("never runs a denied request", async () => {
    const { guard } = setup();
    const run = vi.fn();
    const result = await guard.execute({
      request: request({ action: "employee.delete", principal: hr }),
      run,
    });
    expect(result).toEqual({
      status: "blocked",
      decision: { effect: "deny", reason: "denied_by_policy", policyId: "no-delete" },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("asks for an approval when none is given", async () => {
    const { guard } = setup();
    const run = vi.fn();
    const result = await guard.execute({ request: payrollRequest(), run });
    expect(result).toEqual({
      status: "blocked",
      decision: { effect: "require_approval", reason: "approval_missing", policyId: "payroll-approval" },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty string", ""],
    ["a number", 7],
  ])("denies an approval id that is %s", async (_label, approvalId) => {
    const { guard } = setup();
    const result = await guard.execute({ request: payrollRequest(), approvalId: approvalId as string, run: vi.fn() });
    expect(result.decision).toEqual({ effect: "deny", reason: "invalid_request", policyId: "payroll-approval" });
  });

  it("treats an unknown approval id like a missing one", async () => {
    const { guard } = setup();
    const result = await guard.execute({ request: payrollRequest(), approvalId: "nope", run: vi.fn() });
    expect(result.decision.reason).toBe("approval_missing");
  });

  it("does not run a pending approval", async () => {
    const { guard } = setup();
    const created = await guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    const run = vi.fn();
    const result = await guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result.decision).toEqual({ effect: "require_approval", reason: "approval_pending", policyId: "payroll-approval" });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["a rejected", "reject", "approval_rejected"],
  ] as const)("does not run %s approval", async (_label, outcome, reason) => {
    const { guard } = setup();
    const created = await guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    await guard.decideApproval({ approvalId, approver: cfo, outcome });
    const result = await guard.execute({ request: payrollRequest(), approvalId, run: vi.fn() });
    expect(result.decision).toEqual({ effect: "deny", reason, policyId: "payroll-approval" });
  });

  it("does not run a cancelled approval", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    await helpers.guard.cancelApproval({ approvalId, principal: requester });
    const result = await helpers.guard.execute({ request: payrollRequest(), approvalId, run: vi.fn() });
    expect(result.decision.reason).toBe("approval_cancelled");
  });

  it.each([
    ["undefined inside an object", { amount: undefined }],
    ["a Date", { when: new Date(0) }],
    ["a function", { callback: () => true }],
    ["NaN", { amount: Number.NaN }],
  ])("denies with invalid_input when the input contains %s", async (_label, input) => {
    const { guard, audit } = setup();
    const run = vi.fn();
    const result = await guard.execute({ request: { ...request({ principal: hr }), input }, run });
    expect(result).toEqual({ status: "blocked", decision: { effect: "deny", reason: "invalid_input" } });
    expect(run).not.toHaveBeenCalled();
    expect(audit.events()[0]).toMatchObject({ type: "decision", reason: "invalid_input", principalId: "hr_1" });
    expect(audit.events()[0]).not.toHaveProperty("inputHash");
  });

  it("denies with invalid_request when identity cannot be read while input is also bad", async () => {
    const { guard } = setup();
    const principal = Object.defineProperty({}, "id", {
      enumerable: true,
      get() {
        throw new Error("boom");
      },
    });
    const result = await guard.execute({
      request: rawRequest({ action: "employee.read", principal, resource: resource(), input: { bad: () => 1 } }),
      run: vi.fn(),
    });
    expect(result.decision).toEqual({ effect: "deny", reason: "invalid_request" });
  });

  it("reports identity problems before input problems", async () => {
    const { guard } = setup();
    const result = await guard.execute({
      request: rawRequest({ action: "employee.read", resource: resource(), input: { bad: () => 1 } }),
      run: vi.fn(),
    });
    expect(result.decision.reason).toBe("missing_principal");
  });

  it.each([
    ["null", null],
    ["a string", "employee.read"],
    [
      "an object with a throwing getter",
      Object.defineProperty({}, "action", {
        enumerable: true,
        get() {
          throw new Error("boom");
        },
      }),
    ],
    [
      "an object whose principal getter throws",
      {
        action: "employee.read",
        resource: resource(),
        input: { bad: () => 1 },
        get principal() {
          throw new Error("boom");
        },
      },
    ],
  ])("denies a request that is %s", async (_label, value) => {
    const { guard } = setup();
    const run = vi.fn();
    const result = await guard.execute({ request: rawRequest(value), run });
    expect(result.decision).toEqual({ effect: "deny", reason: "invalid_request" });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["no options", undefined],
    ["no run function", { request: request() }],
    ["a run that is not a function", { request: request(), run: "go" }],
  ])("throws a TypeError for %s, before authorizing anything", async (_label, options) => {
    const { guard, audit } = setup();
    await expect(guard.execute(options as never)).rejects.toThrow(/requires an options object with a run function/);
    expect(audit.events()).toEqual([]);
  });

  it("leaves policyId out of decisions that no policy made", async () => {
    const { guard } = setup();
    const result = await guard.execute({ request: rawRequest(null), run: vi.fn() });
    expect(Object.keys(result.decision)).toEqual(["effect", "reason"]);
  });
});

describe("execute: approved requests", () => {
  it("runs once with a valid approval and consumes it", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    helpers.advance(1_000);
    const run = vi.fn(() => "paid");
    const result = await helpers.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result).toEqual({
      status: "executed",
      value: "paid",
      approvalId,
      decision: { effect: "allow", reason: "allowed_by_approval", policyId: "payroll-approval" },
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(helpers.store.records()[0]).toMatchObject({ status: "consumed", consumedAt: START + 1_000 });
  });

  it("expires an approved approval at its expiry time", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    helpers.advance(TTL_MS);
    const run = vi.fn();
    const result = await helpers.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(result.decision).toEqual({ effect: "require_approval", reason: "approval_expired", policyId: "payroll-approval" });
    expect(run).not.toHaveBeenCalled();
    expect(helpers.store.records()[0]?.status).toBe("expired");
    expect(helpers.audit.events().some((event) => event.type === "approval.expired")).toBe(true);

    const again = await helpers.guard.execute({ request: payrollRequest(), approvalId, run });
    expect(again.decision.reason).toBe("approval_expired");
  });

  it("expires a pending approval that is used after its expiry", async () => {
    const helpers = setup();
    const created = await helpers.guard.requestApproval(payrollRequest());
    const approvalId = created.status === "pending" ? created.approvalId : "";
    helpers.advance(TTL_MS + 1);
    const result = await helpers.guard.execute({ request: payrollRequest(), approvalId, run: vi.fn() });
    expect(result.decision.reason).toBe("approval_expired");
    expect(helpers.store.records()[0]?.status).toBe("expired");
  });

  it("still consumes the approval when run throws", async () => {
    const helpers = setup();
    const approvalId = await helpers.approved();
    await expect(
      helpers.guard.execute({
        request: payrollRequest(),
        approvalId,
        run: () => Promise.reject(new Error("bank offline")),
      }),
    ).rejects.toThrow("bank offline");
    expect(helpers.store.records()[0]?.status).toBe("consumed");
  });
});

describe("defaults", () => {
  it("uses random UUIDs and the system clock when none are injected", async () => {
    const audit = createMemoryAuditSink();
    const engine = createPermissionEngine({
      policies: [
        {
          id: "gated",
          action: "payroll.run",
          effect: "require_approval",
          roles: ["finance"],
          approval: { approverRoles: ["cfo"] },
        },
      ],
    });
    const { createMemoryApprovalStore } = await import("../../src/testing/index.js");
    const guard = createGuard({ engine, approvals: createMemoryApprovalStore(), audit });
    const before = Date.now();
    const created = await guard.requestApproval(payrollRequest());
    const after = Date.now();
    if (created.status !== "pending") throw new Error("expected pending");
    expect(created.approvalId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const DAY = 24 * 60 * 60 * 1000;
    expect(created.expiresAt).toBeGreaterThanOrEqual(before + DAY);
    expect(created.expiresAt).toBeLessThanOrEqual(after + DAY);
    for (const event of audit.events()) {
      expect(event.time).toBeGreaterThanOrEqual(before);
      expect(event.eventId).not.toBe(created.approvalId);
    }
  });

  it.each([
    ["now returns NaN", { now: () => Number.NaN }, /"now" option must return a finite number/],
    ["now returns a string", { now: () => "today" as unknown as number }, /"now" option/],
    ["newId returns an empty string", { newId: () => "" }, /"newId" option must return a non-empty string/],
  ])("fails loudly when %s", async (_label, options, message) => {
    const { guard } = setup(options);
    await expect(guard.requestApproval(payrollRequest())).rejects.toThrow(message);
  });

  it("works without an audit sink", async () => {
    const { guard } = setup({ audit: undefined as never });
    const result = await guard.execute({ request: request({ principal: hr }), run: () => 1 });
    expect(result.status).toBe("executed");
  });

  it("keeps tenant ids from the request in audit events", async () => {
    const { guard, audit } = setup();
    await guard.execute({ request: request({ principal: hr }), run: () => 1 });
    expect(audit.events()[0]).toMatchObject({ tenantId: TENANT_A, resource: { type: "employee", id: "emp_1" } });
  });
});
