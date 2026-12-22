import { describe, expect, it } from "vitest";
import { ConfigurationError, createPermissionEngine, type PermissionEngineOptions } from "../../src/index.js";
import { policy } from "../fixtures.js";

function create(options: unknown) {
  return () => createPermissionEngine(options as PermissionEngineOptions);
}

function expectConfigError(options: unknown, message: RegExp) {
  let caught: unknown;
  try {
    create(options)();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConfigurationError);
  expect((caught as Error).message).toMatch(message);
  return caught as ConfigurationError;
}

describe("engine options", () => {
  it("accepts an empty policy list", () => {
    expect(create({ policies: [] })).not.toThrow();
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "policies"],
    ["an array", []],
  ])("rejects options that are %s", (_label, options) => {
    expectConfigError(options, /options object/);
  });

  it("rejects missing or non-array policies", () => {
    expectConfigError({}, /"policies" must be an array/);
    expectConfigError({ policies: "allow-all" }, /"policies" must be an array/);
    expectConfigError({ policies: { length: 0 } }, /"policies" must be an array/);
  });

  it("rejects unknown options", () => {
    expectConfigError({ policies: [], defaultEffect: "allow" }, /Unknown option "defaultEffect"/);
  });

  it("validates globalResourceTypes", () => {
    expect(create({ policies: [], globalResourceTypes: ["catalog"] })).not.toThrow();
    expect(create({ policies: [], globalResourceTypes: undefined })).not.toThrow();
    expectConfigError({ policies: [], globalResourceTypes: "catalog" }, /globalResourceTypes/);
    expectConfigError({ policies: [], globalResourceTypes: [""] }, /non-empty strings/);
    expectConfigError({ policies: [], globalResourceTypes: [1] }, /non-empty strings/);
  });

  it("ignores inherited options", () => {
    const options: unknown = Object.create({ policies: [] });
    expectConfigError(options, /"policies" must be an array/);
  });
});

describe("policy validation", () => {
  it("reports the index and id of the bad policy", () => {
    const error = expectConfigError(
      { policies: [policy({ id: "ok" }), policy({ id: "bad", effect: "maybe" as never })] },
      /Policy "bad" \(index 1\)/,
    );
    expect(error.policyIndex).toBe(1);
    expect(error.policyId).toBe("bad");
    expect(error.name).toBe("ConfigurationError");
    expect(error.message.startsWith("agent-fence: ")).toBe(true);
  });

  it.each([
    ["null", null],
    ["a string", "employee.read"],
    ["an array", ["employee.read"]],
  ])("rejects a policy that is %s", (_label, value) => {
    const error = expectConfigError({ policies: [value] }, /index 0 must be an object/);
    expect(error.policyIndex).toBe(0);
    expect(error.policyId).toBeUndefined();
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["a number", 7],
  ])("rejects an id that is %s", (_label, id) => {
    expectConfigError(
      { policies: [{ id, action: "a.b", effect: "allow", roles: ["r"] }] },
      /needs a non-empty string "id"/,
    );
  });

  it("rejects duplicate ids", () => {
    expectConfigError(
      { policies: [policy({ id: "same" }), policy({ id: "same", action: "employee.update" })] },
      /duplicate id/,
    );
  });

  it.each(["rateLimit", "condition", "conditions", "description", "effects", "Priority", "approvals"])(
    "rejects the unknown key %s so a restriction never silently does nothing",
    (key) => {
      expectConfigError({ policies: [{ ...policy({ id: "p" }), [key]: () => false }] }, /unknown key/);
    },
  );

  it.each([
    ["missing", undefined],
    ["uppercase", "Employee.read"],
    ["mid wildcard", "employee.*.read"],
    ["a number", 1],
    ["null", null],
  ])("rejects an action that is %s", (_label, action) => {
    expectConfigError(
      { policies: [{ id: "p", action, effect: "allow", roles: ["r"] }] },
      /invalid action/,
    );
  });

  it.each(["", "Allow", "permit", undefined, true])("rejects the effect %j", (effect) => {
    expectConfigError(
      { policies: [{ id: "p", action: "a.b", effect, roles: ["r"] }] },
      /"effect" must be/,
    );
  });

  it.each([
    ["missing", undefined, /"roles" must be/],
    ["an empty array", [], /"roles" must be/],
    ["a string other than *", "admin", /"roles" must be/],
    ["an array with an empty role", ["hr", ""], /non-empty string/],
    ["an array with a non-string", ["hr", 1], /non-empty string/],
    ["an array containing *", ["*"], /not inside an array/],
  ])("rejects roles that are %s", (_label, roles, message) => {
    expectConfigError({ policies: [{ id: "p", action: "a.b", effect: "allow", roles }] }, message);
  });

  it("accepts roles: '*'", () => {
    expect(create({ policies: [policy({ id: "p", roles: "*" })] })).not.toThrow();
  });
});

describe("priority and condition validation", () => {
  it("accepts integer priorities and function conditions", () => {
    expect(
      create({
        policies: [
          policy({ id: "a", priority: -5 }),
          policy({ id: "b", priority: Number.MAX_SAFE_INTEGER }),
          policy({ id: "c", when: () => true }),
          policy({ id: "d", when: async () => Promise.resolve(false) }),
        ],
      }),
    ).not.toThrow();
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, "1", null, 2 ** 60])(
    "rejects the priority %s",
    (priority) => {
      expectConfigError({ policies: [{ ...policy({ id: "p" }), priority }] }, /"priority" must be an integer/);
    },
  );

  it.each([true, "() => true", { call: () => true }, null])("rejects the condition %j", (when) => {
    expectConfigError({ policies: [{ ...policy({ id: "p" }), when }] }, /"when" must be a function/);
  });
});

describe("condition options", () => {
  it("accepts a positive timeout and a handler function", () => {
    expect(create({ policies: [], conditionTimeoutMs: 1, onConditionError: () => undefined })).not.toThrow();
    expect(create({ policies: [], conditionTimeoutMs: 0.5 })).not.toThrow();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "100", 2 ** 31])(
    "rejects the timeout %s",
    (conditionTimeoutMs) => {
      expectConfigError({ policies: [], conditionTimeoutMs }, /conditionTimeoutMs/);
    },
  );

  it("rejects a non-function error handler", () => {
    expectConfigError({ policies: [], onConditionError: "console.error" }, /onConditionError/);
  });
});

describe("error messages and boundaries", () => {
  function messageOf(options: unknown): string {
    try {
      createPermissionEngine(options as PermissionEngineOptions);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected a ConfigurationError");
  }

  it("lists the supported options and keys", () => {
    expect(messageOf({ policies: [], extra: 1 })).toMatch(/Supported options: policies, globalResourceTypes/);
    expect(messageOf({ policies: [{ ...policy({ id: "p" }), extra: 1 }] })).toMatch(/supports only id, action, effect/);
    expect(
      messageOf({
        policies: [{ id: "p", action: "a.b", effect: "require_approval", roles: ["r"], approval: { approverRoles: ["m"], x: 1 } }],
      }),
    ).toMatch(/Supported: approverRoles, ttlMs/);
  });

  it("quotes an invalid action string and names the type of anything else", () => {
    expect(messageOf({ policies: [policy({ id: "p", action: "Bad.Action" })] })).toMatch(/invalid action "Bad\.Action"/);
    expect(messageOf({ policies: [{ ...policy({ id: "p" }), action: 42 }] })).toMatch(/invalid action \(number\)/);
    expect(messageOf({ policies: [{ ...policy({ id: "p" }), action: null }] })).toMatch(/invalid action \(null\)/);
  });

  it("accepts the largest timer delay and rejects one more", () => {
    expect(() => createPermissionEngine({ policies: [], conditionTimeoutMs: 2_147_483_647 })).not.toThrow();
    expect(() => createPermissionEngine({ policies: [], conditionTimeoutMs: 2_147_483_648 })).toThrow(ConfigurationError);
  });
});
