// Regression: a missing tenant never silently becomes a default tenant.
import { afterEach, describe, expect, it } from "vitest";
import { createPermissionEngine } from "../../src/index.js";
import { principal, rawRequest, TENANT_A } from "../fixtures.js";

const engine = createPermissionEngine({
  policies: [{ id: "allow-everything", action: "*", effect: "allow", roles: "*" }],
  globalResourceTypes: ["catalog"],
});

const employee = { type: "employee", id: "emp_1" };

describe("missing tenant", () => {
  it.each([
    ["absent", { id: "user_1", roles: ["admin"] }],
    ["empty", { id: "user_1", tenantId: "", roles: ["admin"] }],
    ["null", { id: "user_1", tenantId: null, roles: ["admin"] }],
    ["a number", { id: "user_1", tenantId: 1, roles: ["admin"] }],
  ])("denies when the principal's tenant is %s", async (_label, value) => {
    const decision = await engine.authorize(
      rawRequest({ action: "employee.read", principal: value, resource: { ...employee, tenantId: TENANT_A } }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "missing_tenant" });
  });

  it.each([
    ["absent", employee],
    ["undefined", { ...employee, tenantId: undefined }],
    ["empty", { ...employee, tenantId: "" }],
  ])("denies when the resource's tenant is %s", async (_label, value) => {
    const decision = await engine.authorize(
      rawRequest({ action: "employee.read", principal: principal(), resource: value }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "missing_tenant" });
  });

  it("rejects a non-string resource tenant instead of coercing it", async () => {
    const decision = await engine.authorize(
      rawRequest({
        action: "employee.read",
        principal: principal({ tenantId: "1" }),
        resource: { ...employee, tenantId: 1 },
      }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "invalid_request" });
  });

  it("does not treat a resource type as global unless it is configured", async () => {
    const strict = createPermissionEngine({
      policies: [{ id: "allow-everything", action: "*", effect: "allow", roles: "*" }],
    });
    const decision = await strict.authorize(
      rawRequest({ action: "catalog.read", principal: principal(), resource: { type: "catalog", id: "1" } }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "missing_tenant" });
  });

  describe("with a polluted Object.prototype", () => {
    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>)["tenantId"];
    });

    it("does not pick up a tenant from the prototype chain", async () => {
      (Object.prototype as Record<string, unknown>)["tenantId"] = TENANT_A;

      const principalWithoutTenant = await engine.authorize(
        rawRequest({
          action: "employee.read",
          principal: { id: "user_1", roles: ["admin"] },
          resource: { ...employee, tenantId: TENANT_A },
        }),
      );
      expect(principalWithoutTenant).toEqual({ effect: "deny", reason: "missing_tenant" });

      const resourceWithoutTenant = await engine.authorize(
        rawRequest({ action: "employee.read", principal: principal(), resource: employee }),
      );
      expect(resourceWithoutTenant).toEqual({ effect: "deny", reason: "missing_tenant" });
    });
  });
});
