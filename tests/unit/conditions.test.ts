import { describe, expect, it, vi } from "vitest";
import {
  ConditionError,
  createPermissionEngine,
  type Condition,
  type ConditionContext,
  type PermissionEngineOptions,
  type Policy,
} from "../../src/index.js";
import { principal, rawRequest, request, resource } from "../fixtures.js";
import { trackUnhandledRejections } from "../unhandled.js";

const unhandled = trackUnhandledRejections();

function engineWith(policies: Policy[], options: Partial<PermissionEngineOptions> = {}) {
  return createPermissionEngine({ policies, ...options });
}

const allowWhen = (when: Condition, id = "conditional"): Policy => ({
  id,
  action: "employee.read",
  effect: "allow",
  roles: ["hr"],
  when,
});

const never = () => new Promise<boolean>(() => undefined);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("condition results", () => {
  const results: [label: string, when: Condition, effect: "allow" | "deny"][] = [
    ["sync true", () => true, "allow"],
    ["sync false", () => false, "deny"],
    ["async true", () => Promise.resolve(true), "allow"],
    ["async false", () => Promise.resolve(false), "deny"],
  ];
  it.each(results)("%s", async (_label, when, effect) => {
    const decision = await engineWith([allowWhen(when)]).authorize(request());
    expect(decision.effect).toBe(effect);
    if (effect === "deny") expect(decision.reason).toBe("no_matching_policy");
  });

  it.each([
    ["undefined", () => undefined],
    ["a truthy string", () => "true"],
    ["1", () => 1],
    ["an object", () => ({})],
    ["a promise of a string", () => Promise.resolve("yes")],
    ["a promise of undefined", () => Promise.resolve(undefined)],
  ])("denies with policy_error when the condition returns %s", async (_label, when) => {
    const errors: ConditionError[] = [];
    const engine = engineWith([allowWhen(when as unknown as Condition)], {
      onConditionError: (error) => errors.push(error),
    });
    const decision = await engine.authorize(request());
    expect(decision).toEqual({ effect: "deny", reason: "policy_error", policyId: "conditional" });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ConditionError);
    expect(errors[0]?.failure).toBe("invalid_result");
    expect(errors[0]?.policyId).toBe("conditional");
  });

  it("denies with policy_error when the condition throws, and reports the cause", async () => {
    const cause = new Error("database down");
    const onConditionError = vi.fn();
    const engine = engineWith(
      [
        allowWhen(() => {
          throw cause;
        }),
      ],
      { onConditionError },
    );
    await expect(engine.authorize(request())).resolves.toEqual({
      effect: "deny",
      reason: "policy_error",
      policyId: "conditional",
    });
    const error = onConditionError.mock.calls[0]?.[0] as ConditionError;
    expect(error.failure).toBe("threw");
    expect(error.cause).toBe(cause);
    expect(error.message).toMatch(/"conditional" threw or rejected/);
  });

  it("denies with policy_error when the condition rejects", async () => {
    const onConditionError = vi.fn();
    const engine = engineWith([allowWhen(() => Promise.reject(new Error("nope")))], { onConditionError });
    await expect(engine.authorize(request())).resolves.toMatchObject({ reason: "policy_error" });
    expect((onConditionError.mock.calls[0]?.[0] as ConditionError).failure).toBe("threw");
  });

  it("reports a result whose then getter throws as a condition that threw", async () => {
    const onConditionError = vi.fn();
    const hostile = {
      get then(): unknown {
        throw new Error("gotcha");
      },
    };
    const engine = engineWith([allowWhen(() => hostile as unknown as boolean)], { onConditionError });
    await expect(engine.authorize(request())).resolves.toEqual({
      effect: "deny",
      reason: "policy_error",
      policyId: "conditional",
    });
    expect((onConditionError.mock.calls[0]?.[0] as ConditionError).failure).toBe("threw");
  });

  it("accepts a non-native thenable", async () => {
    const thenable = { then: (resolve: (value: boolean) => void) => { resolve(true); } };
    const decision = await engineWith([allowWhen(() => thenable as unknown as Promise<boolean>)]).authorize(
      request(),
    );
    expect(decision.effect).toBe("allow");
  });
});

describe("condition timeout", () => {
  it("denies with policy_error when an async condition takes too long", async () => {
    const onConditionError = vi.fn();
    const engine = engineWith([allowWhen(never)], { conditionTimeoutMs: 20, onConditionError });
    const started = Date.now();
    await expect(engine.authorize(request())).resolves.toMatchObject({ reason: "policy_error" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect((onConditionError.mock.calls[0]?.[0] as ConditionError).failure).toBe("timeout");
  });

  it("ignores a condition that resolves true after the timeout", async () => {
    const engine = engineWith([allowWhen(() => sleep(60).then(() => true))], { conditionTimeoutMs: 10 });
    await expect(engine.authorize(request())).resolves.toMatchObject({ effect: "deny" });
  });

  it("does not leak an unhandled rejection when a condition rejects after the timeout", async () => {
    const engine = engineWith(
      [allowWhen(() => sleep(30).then(() => Promise.reject(new Error("late"))))],
      { conditionTimeoutMs: 5 },
    );
    await expect(engine.authorize(request())).resolves.toMatchObject({ reason: "policy_error" });
    await sleep(60);
    expect(unhandled()).toEqual([]);
  });

  it("does not apply the timeout to sync conditions", async () => {
    const engine = engineWith([allowWhen(() => true)], { conditionTimeoutMs: 1 });
    await expect(engine.authorize(request())).resolves.toMatchObject({ effect: "allow" });
  });
});

describe("onConditionError", () => {
  it("ignores a handler that throws", async () => {
    const engine = engineWith([allowWhen(() => "x" as unknown as boolean)], {
      onConditionError: () => {
        throw new Error("logger broke");
      },
    });
    await expect(engine.authorize(request())).resolves.toMatchObject({ reason: "policy_error" });
  });

  it("ignores an async handler that rejects", async () => {
    const engine = engineWith([allowWhen(() => "x" as unknown as boolean)], {
      onConditionError: () => Promise.reject(new Error("logger broke")),
    });
    await expect(engine.authorize(request())).resolves.toMatchObject({ reason: "policy_error" });
    await sleep(5);
    expect(unhandled()).toEqual([]);
  });
});

describe("which conditions run", () => {
  it("does not call a condition when the action or roles do not match", async () => {
    const when = vi.fn(() => true);
    const engine = engineWith([
      { id: "other-action", action: "employee.delete", effect: "allow", roles: ["hr"], when },
      { id: "other-role", action: "employee.read", effect: "allow", roles: ["admin"], when },
    ]);
    await engine.authorize(request());
    expect(when).not.toHaveBeenCalled();
  });

  it("does not call allow conditions once a deny has matched", async () => {
    const allowCondition = vi.fn(() => true);
    const engine = engineWith([
      allowWhen(allowCondition, "allow"),
      { id: "deny", action: "employee.read", effect: "deny", roles: ["hr"], when: () => true },
    ]);
    await expect(engine.authorize(request())).resolves.toMatchObject({ policyId: "deny" });
    expect(allowCondition).not.toHaveBeenCalled();
  });

  it("moves on to allow policies when a deny condition is false", async () => {
    const engine = engineWith([
      allowWhen(() => true, "allow"),
      { id: "deny", action: "employee.read", effect: "deny", roles: ["hr"], when: () => false },
    ]);
    await expect(engine.authorize(request())).resolves.toMatchObject({ effect: "allow", policyId: "allow" });
  });

  it("fails closed when a deny policy's condition errors", async () => {
    const engine = engineWith([
      { id: "allow", action: "employee.read", effect: "allow", roles: ["hr"] },
      {
        id: "deny-if-flagged",
        action: "employee.read",
        effect: "deny",
        roles: ["hr"],
        when: () => {
          throw new Error("flag service down");
        },
      },
    ]);
    await expect(engine.authorize(request())).resolves.toEqual({
      effect: "deny",
      reason: "policy_error",
      policyId: "deny-if-flagged",
    });
  });

  it("builds the context once per request and shares it between conditions", async () => {
    const seen: ConditionContext[] = [];
    const record = (context: ConditionContext) => {
      seen.push(context);
      return false;
    };
    const engine = engineWith([allowWhen(record, "a"), allowWhen(record, "b")]);
    await engine.authorize(request());
    await engine.authorize(request());
    expect(seen).toHaveLength(4);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).toBe(seen[3]);
    expect(seen[0]).not.toBe(seen[2]);
  });
});

describe("condition context", () => {
  it("contains trusted fields and the untrusted input", async () => {
    let captured: ConditionContext | undefined;
    const engine = engineWith([
      allowWhen((context) => {
        captured = context;
        return true;
      }),
    ]);
    await engine.authorize({
      action: "employee.read",
      principal: principal({ attributes: { department: "people" } }),
      resource: resource({ attributes: { ownerId: "user_9", tags: ["a"] } }),
      input: { reason: "audit" },
    });
    expect(captured).toEqual({
      action: "employee.read",
      principal: { id: "user_1", tenantId: "tenant_a", roles: ["hr"], attributes: { department: "people" } },
      resource: { type: "employee", id: "emp_1", tenantId: "tenant_a", attributes: { ownerId: "user_9", tags: ["a"] } },
      input: { reason: "audit" },
    });
  });

  it("omits optional fields that were not provided", async () => {
    let captured: ConditionContext | undefined;
    const engine = createPermissionEngine({
      policies: [{ id: "p", action: "catalog.read", effect: "allow", roles: "*", when: (c) => ((captured = c), true) }],
      globalResourceTypes: ["catalog"],
    });
    await engine.authorize({ action: "catalog.read", principal: principal(), resource: { type: "catalog", id: "1" } });
    expect(captured).toEqual({
      action: "catalog.read",
      principal: { id: "user_1", tenantId: "tenant_a", roles: ["hr"] },
      resource: { type: "catalog", id: "1" },
      input: undefined,
    });
    expect(captured && "attributes" in captured.principal).toBe(false);
    expect(captured && "tenantId" in captured.resource).toBe(false);
    expect(captured && "attributes" in captured.resource).toBe(false);
  });

  it("reports null and other non-thenable results as invalid", async () => {
    for (const value of [null, () => true, { then: "not a function" }]) {
      const onConditionError = vi.fn();
      const engine = engineWith([allowWhen(() => value as unknown as boolean)], { onConditionError });
      await expect(engine.authorize(request())).resolves.toMatchObject({ reason: "policy_error" });
      expect((onConditionError.mock.calls[0]?.[0] as ConditionError).failure).toBe("invalid_result");
    }
  });

  it("cancels the timeout timer once an async condition settles", async () => {
    vi.useFakeTimers();
    try {
      const engine = engineWith([allowWhen(() => Promise.resolve(true))], { conditionTimeoutMs: 60_000 });
      await expect(engine.authorize(request())).resolves.toMatchObject({ effect: "allow" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is a frozen deep copy", async () => {
    const attributes = { ownerId: "user_1", nested: { level: 1 } };
    const input = { items: [{ qty: 1 }] };
    let captured: ConditionContext | undefined;
    const engine = engineWith([allowWhen((context) => ((captured = context), true))]);
    await engine.authorize({ ...request({ resource: resource({ attributes }) }), input });

    if (captured === undefined) throw new Error("condition did not run");
    const context = captured;
    expect(context.resource.attributes).not.toBe(attributes);
    expect(context.input).not.toBe(input);
    for (const value of [
      context,
      context.principal,
      context.principal.roles,
      context.resource,
      context.resource.attributes,
      (context.resource.attributes as { nested: object }).nested,
      context.input,
      (context.input as { items: object[] }).items,
      (context.input as { items: object[] }).items[0],
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it("lets conditions read dates and maps in attributes", async () => {
    const engine = engineWith([
      allowWhen(({ resource: r }) => {
        const attributes = r.attributes as { createdAt: Date; limits: Map<string, number> };
        return attributes.createdAt.getUTCFullYear() === 2026 && attributes.limits.get("max") === 5;
      }),
    ]);
    const decision = await engine.authorize(
      request({
        resource: resource({ attributes: { createdAt: new Date("2026-01-01T00:00:00Z"), limits: new Map([["max", 5]]) } }),
      }),
    );
    expect(decision.effect).toBe("allow");
  });

  it("handles cyclic input", async () => {
    const input: Record<string, unknown> = { name: "loop" };
    input["self"] = input;
    const engine = engineWith([allowWhen(({ input: value }) => (value as { self: { name: string } }).self.name === "loop")]);
    await expect(engine.authorize({ ...request(), input })).resolves.toMatchObject({ effect: "allow" });
  });

  it.each([
    ["input containing a function", { input: { callback: () => true } }],
    ["a proxy as attributes", { resource: resource({ attributes: new Proxy({}, {}) }) }],
  ])("denies with invalid_request when the context cannot be copied (%s)", async (_label, overrides) => {
    const when = vi.fn(() => true);
    const decision = await engineWith([allowWhen(when)]).authorize(rawRequest({ ...request(), ...overrides }));
    expect(decision).toEqual({ effect: "deny", reason: "invalid_request" });
    expect(when).not.toHaveBeenCalled();
  });

  it.each([
    ["a string", "admin"],
    ["an array", ["admin"]],
    ["null", null],
  ])("denies with invalid_request when attributes are %s and a condition needs them", async (_label, attributes) => {
    const engine = engineWith([allowWhen(() => true)]);
    const decision = await engine.authorize(
      rawRequest({ ...request(), principal: { ...principal(), attributes } }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "invalid_request" });
  });

  it("does not read attributes or input when no condition runs", async () => {
    const engine = engineWith([{ id: "plain", action: "employee.read", effect: "allow", roles: ["hr"] }]);
    const decision = await engine.authorize(
      rawRequest({ ...request(), input: { callback: () => true }, principal: { ...principal(), attributes: "x" } }),
    );
    expect(decision.effect).toBe("allow");
  });
});
