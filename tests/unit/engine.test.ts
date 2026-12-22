import { describe, expect, it } from "vitest";
import { createPermissionEngine, type AuthorizationRequest, type Policy } from "../../src/index.js";

const request: AuthorizationRequest = {
  action: "employee.read",
  principal: { id: "user_1", tenantId: "tenant_a", roles: ["hr"] },
  resource: { type: "employee", id: "emp_1", tenantId: "tenant_a" },
};

const allowHr: Policy = { id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] };

describe("createPermissionEngine (0.0.x placeholder)", () => {
  it("denies when there are no policies", async () => {
    const engine = createPermissionEngine({ policies: [] });
    await expect(engine.authorize(request)).resolves.toEqual({
      effect: "deny",
      reason: "no_matching_policy",
    });
  });

  it("denies every request, even one an allow policy would match", async () => {
    const engine = createPermissionEngine({ policies: [allowHr] });
    const decision = await engine.authorize(request);
    expect(decision.effect).toBe("deny");
  });

  it("returns a frozen decision", async () => {
    const engine = createPermissionEngine({ policies: [allowHr] });
    const decision = await engine.authorize(request);
    expect(Object.isFrozen(decision)).toBe(true);
  });

  it("returns a frozen engine", () => {
    const engine = createPermissionEngine({ policies: [] });
    expect(Object.isFrozen(engine)).toBe(true);
  });

  it.each([
    ["undefined options", undefined],
    ["null options", null],
    ["missing policies", {}],
    ["non-array policies", { policies: "allow-all" }],
  ])("throws a TypeError for %s", (_label, options) => {
    expect(() => createPermissionEngine(options as never)).toThrow(TypeError);
  });
});
