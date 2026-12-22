import { describe, expect, it } from "vitest";
import {
  ConfigurationError,
  createGuard,
  createPermissionEngine,
  type GuardOptions,
  type PermissionEngine,
  type Policy,
} from "../../src/index.js";
import { createMemoryApprovalStore } from "../../src/testing/index.js";
import { approvalPolicies } from "../approval-fixtures.js";

const engine = createPermissionEngine({ policies: approvalPolicies });
const store = createMemoryApprovalStore();

function create(options: unknown) {
  return () => createGuard(options as GuardOptions);
}

describe("createGuard validation", () => {
  it("accepts a complete configuration", () => {
    expect(
      create({
        engine,
        approvals: store,
        audit: { write: () => undefined },
        onAuditError: () => undefined,
        now: () => 1,
        newId: () => "x",
      }),
    ).not.toThrow();
  });

  it("needs no store when no policy requires approval", () => {
    const plain = createPermissionEngine({
      policies: [{ id: "a", action: "x.y", effect: "allow", roles: "*" }],
    });
    expect(create({ engine: plain })).not.toThrow();
  });

  it.each([
    ["no options", undefined, /options object/],
    ["an array", [], /options object/],
    ["an unknown option", { engine, approvals: store, store }, /Unknown guard option "store"\. Supported options: engine, approvals, audit/],
    ["no engine", { approvals: store }, /createPermissionEngine/],
    ["a look-alike engine", { engine: { authorize: engine.authorize }, approvals: store }, /createPermissionEngine/],
    ["a store without transition", { engine, approvals: { create: () => Promise.resolve(), get: () => Promise.resolve(undefined) } }, /create, get, and transition/],
    ["a store without create", { engine, approvals: { get: () => Promise.resolve(undefined), transition: () => Promise.resolve(false) } }, /create, get, and transition/],
    ["a store without get", { engine, approvals: { create: () => Promise.resolve(), transition: () => Promise.resolve(false) } }, /create, get, and transition/],
    ["a store that is not an object", { engine, approvals: "postgres" }, /create, get, and transition/],
    ["an audit sink without write", { engine, approvals: store, audit: {} }, /write function/],
    ["an audit sink that is a function", { engine, approvals: store, audit: () => undefined }, /write function/],
    ["a non-function onAuditError", { engine, approvals: store, onAuditError: true }, /"onAuditError" must be a function/],
    ["a non-function now", { engine, approvals: store, now: 5 }, /"now" must be a function/],
    ["a non-function newId", { engine, approvals: store, newId: "id" }, /"newId" must be a function/],
  ])("rejects %s", (_label, options, message) => {
    expect(create(options)).toThrow(ConfigurationError);
    expect(create(options)).toThrow(message);
  });

  it("requires a store when a policy requires approval", () => {
    expect(create({ engine })).toThrow(/needs an "approvals" store/);
    expect(create({ engine })).toThrow(expect.objectContaining({ policyId: "payroll-approval" }) as Error);
  });

  it("requires approval settings on every require_approval policy", () => {
    const unconfigured = createPermissionEngine({
      policies: [{ id: "gated", action: "x.y", effect: "require_approval", roles: ["a"] }],
    });
    let error: unknown;
    try {
      createGuard({ engine: unconfigured, approvals: store });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).policyId).toBe("gated");
    expect((error as ConfigurationError).message).toMatch(/approverRoles/);
  });

  it("freezes the guard", () => {
    const guard = createGuard({ engine, approvals: store });
    expect(Object.isFrozen(guard)).toBe(true);
  });

  it("does not accept a plain object posing as an engine", () => {
    const fake: PermissionEngine = { authorize: () => Promise.resolve({ effect: "allow", reason: "allowed_by_policy" }) };
    expect(create({ engine: fake })).toThrow(/createPermissionEngine/);
  });
});

describe("approval settings on policies", () => {
  const base: Policy = { id: "p", action: "x.y", effect: "require_approval", roles: ["a"] };

  function compile(policy: unknown) {
    return () => createPermissionEngine({ policies: [policy as Policy] });
  }

  it("accepts approver roles and a ttl", () => {
    expect(compile({ ...base, approval: { approverRoles: ["m"], ttlMs: 5_000 } })).not.toThrow();
    expect(compile({ ...base, approval: { approverRoles: ["m", "n"] } })).not.toThrow();
  });

  it.each([
    ["on an allow policy", { ...base, effect: "allow", approval: { approverRoles: ["m"] } }, /only when effect is "require_approval"/],
    ["on a deny policy", { ...base, effect: "deny", approval: { approverRoles: ["m"] } }, /only when effect/],
    ["that is not an object", { ...base, approval: ["m"] }, /must be an object/],
    ["with an unknown key", { ...base, approval: { approverRoles: ["m"], quorum: 2 } }, /unknown approval key "quorum"/],
    ["with no approver roles", { ...base, approval: {} }, /approverRoles/],
    ["with empty approver roles", { ...base, approval: { approverRoles: [] } }, /approverRoles/],
    ["with a wildcard approver", { ...base, approval: { approverRoles: "*" } }, /"\*" is not allowed/],
    ["with a wildcard inside the list", { ...base, approval: { approverRoles: ["m", "*"] } }, /"\*" is not allowed/],
    ["with an empty role name", { ...base, approval: { approverRoles: [""] } }, /non-empty string/],
    ["with a zero ttl", { ...base, approval: { approverRoles: ["m"], ttlMs: 0 } }, /ttlMs/],
    ["with a fractional ttl", { ...base, approval: { approverRoles: ["m"], ttlMs: 1.5 } }, /ttlMs/],
    ["with a null ttl", { ...base, approval: { approverRoles: ["m"], ttlMs: null } }, /ttlMs/],
    ["with a string ttl", { ...base, approval: { approverRoles: ["m"], ttlMs: "1h" } }, /ttlMs/],
  ])("rejects approval settings %s", (_label, policy, message) => {
    expect(compile(policy)).toThrow(ConfigurationError);
    expect(compile(policy)).toThrow(message);
  });
});
