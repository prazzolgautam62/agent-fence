// Regression: a missing principal never receives access.
import { describe, expect, it } from "vitest";
import { createPermissionEngine } from "../../src/index.js";
import { rawRequest, resource, TENANT_A } from "../fixtures.js";

// The most permissive policy possible: any action, any principal.
const engine = createPermissionEngine({
  policies: [{ id: "allow-everything", action: "*", effect: "allow", roles: "*" }],
});

const base = { action: "employee.read", resource: resource() };

describe("missing principal", () => {
  it.each([
    ["absent", base],
    ["undefined", { ...base, principal: undefined }],
    ["null", { ...base, principal: null }],
    ["a string", { ...base, principal: "user_1" }],
    ["an array", { ...base, principal: ["user_1"] }],
    ["an empty object", { ...base, principal: {} }],
    ["missing an id", { ...base, principal: { tenantId: TENANT_A, roles: ["admin"] } }],
    ["with an empty id", { ...base, principal: { id: "", tenantId: TENANT_A, roles: ["admin"] } }],
    ["with a numeric id", { ...base, principal: { id: 1, tenantId: TENANT_A, roles: ["admin"] } }],
  ])("denies when the principal is %s, even under an allow-everything policy", async (_label, value) => {
    const decision = await engine.authorize(rawRequest(value));
    expect(decision).toEqual({ effect: "deny", reason: "missing_principal" });
  });

  it("ignores an id inherited from the prototype", async () => {
    const inherited: unknown = Object.assign(Object.create({ id: "user_1" }), {
      tenantId: TENANT_A,
      roles: ["admin"],
    });
    const decision = await engine.authorize(rawRequest({ ...base, principal: inherited }));
    expect(decision).toEqual({ effect: "deny", reason: "missing_principal" });
  });

  it.each([
    ["missing", { id: "user_1", tenantId: TENANT_A }],
    ["a string", { id: "user_1", tenantId: TENANT_A, roles: "admin" }],
    ["containing a non-string", { id: "user_1", tenantId: TENANT_A, roles: ["admin", 1] }],
    ["containing an empty string", { id: "user_1", tenantId: TENANT_A, roles: [""] }],
  ])("denies when roles are %s", async (_label, principal) => {
    const decision = await engine.authorize(rawRequest({ ...base, principal }));
    expect(decision).toEqual({ effect: "deny", reason: "invalid_request" });
  });

  it("denies when the whole request is missing or not an object", async () => {
    for (const value of [undefined, null, "employee.read", 42, []]) {
      await expect(engine.authorize(rawRequest(value))).resolves.toEqual({
        effect: "deny",
        reason: "invalid_request",
      });
    }
  });
});
