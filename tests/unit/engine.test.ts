import { describe, expect, it } from "vitest";
import {
  createPermissionEngine,
  toPublicDecision,
  type Decision,
  type Policy,
} from "../../src/index.js";
import { policy, principal, request, resource, TENANT_A, TENANT_B } from "../fixtures.js";

function engineWith(...policies: Policy[]) {
  return createPermissionEngine({ policies });
}

describe("default behavior", () => {
  it("denies everything when there are no policies", async () => {
    await expect(engineWith().authorize(request())).resolves.toEqual({
      effect: "deny",
      reason: "no_matching_policy",
    });
  });

  it("denies an action no policy mentions", async () => {
    const engine = engineWith(policy({ id: "read" }));
    const decision = await engine.authorize(request({ action: "employee.delete" }));
    expect(decision).toEqual({ effect: "deny", reason: "no_matching_policy" });
  });

  it("returns frozen decisions and a frozen engine", async () => {
    const engine = engineWith(policy({ id: "read" }));
    expect(Object.isFrozen(engine)).toBe(true);
    expect(Object.isFrozen(await engine.authorize(request()))).toBe(true);
    expect(Object.isFrozen(await engine.authorize(request({ action: "x.y" })))).toBe(true);
  });

  it("works when authorize is detached from the engine", async () => {
    const { authorize } = engineWith(policy({ id: "read" }));
    await expect(authorize(request())).resolves.toMatchObject({ effect: "allow" });
  });
});

describe("RBAC", () => {
  const engine = engineWith(
    policy({ id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr", "admin"] }),
    policy({ id: "admin-delete", action: "employee.delete", effect: "allow", roles: ["admin"] }),
  );

  it("allows a role the policy lists", async () => {
    await expect(engine.authorize(request())).resolves.toEqual({
      effect: "allow",
      reason: "allowed_by_policy",
      policyId: "hr-read",
    });
  });

  it("denies a role the policy does not list", async () => {
    const decision = await engine.authorize(
      request({ action: "employee.delete", principal: principal({ roles: ["hr"] }) }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "no_matching_policy" });
  });

  it("allows when any one of several roles matches", async () => {
    const decision = await engine.authorize(
      request({ action: "employee.delete", principal: principal({ roles: ["viewer", "admin"] }) }),
    );
    expect(decision.effect).toBe("allow");
  });

  it("denies a principal with no roles", async () => {
    const decision = await engine.authorize(request({ principal: principal({ roles: [] }) }));
    expect(decision).toEqual({ effect: "deny", reason: "no_matching_policy" });
  });

  it("matches role names exactly (case-sensitive)", async () => {
    const decision = await engine.authorize(request({ principal: principal({ roles: ["HR"] }) }));
    expect(decision.effect).toBe("deny");
  });

  it("lets roles: '*' match any valid principal, including one with no roles", async () => {
    const open = engineWith(policy({ id: "handbook", action: "handbook.read", roles: "*" }));
    const decision = await open.authorize(
      request({ action: "handbook.read", principal: principal({ roles: [] }) }),
    );
    expect(decision).toMatchObject({ effect: "allow", policyId: "handbook" });
  });
});

describe("effects", () => {
  it.each([
    ["allow", "allowed_by_policy"],
    ["deny", "denied_by_policy"],
    ["require_approval", "approval_required"],
  ] as const)("%s produces %s", async (effect, reason) => {
    const decision = await engineWith(policy({ id: "p", effect })).authorize(request());
    expect(decision).toEqual({ effect, reason, policyId: "p" });
  });
});

describe("wildcards", () => {
  const engine = engineWith(
    policy({ id: "hr-all", action: "employee.*", roles: ["hr"] }),
    policy({ id: "admin-all", action: "*", roles: ["admin"] }),
  );

  it("matches nested actions under a prefix", async () => {
    const decision = await engine.authorize(request({ action: "employee.salary.read" }));
    expect(decision).toMatchObject({ effect: "allow", policyId: "hr-all" });
  });

  it("does not match the bare prefix", async () => {
    const decision = await engine.authorize(request({ action: "employee" }));
    expect(decision.reason).toBe("no_matching_policy");
  });

  it("does not match a different resource with the same prefix text", async () => {
    const decision = await engine.authorize(request({ action: "employees.read" }));
    expect(decision.reason).toBe("no_matching_policy");
  });

  it("lets * match any action", async () => {
    const decision = await engine.authorize(
      request({ action: "payroll.process", principal: principal({ roles: ["admin"] }) }),
    );
    expect(decision).toMatchObject({ effect: "allow", policyId: "admin-all" });
  });
});

describe("precedence", () => {
  const allow = policy({ id: "allow", effect: "allow" });
  const approve = policy({ id: "approve", effect: "require_approval" });
  const deny = policy({ id: "deny", effect: "deny" });

  it.each([
    ["deny beats allow", [allow, deny], "deny"],
    ["deny beats allow (reversed order)", [deny, allow], "deny"],
    ["deny beats require_approval", [approve, deny], "deny"],
    ["require_approval beats allow", [allow, approve], "approve"],
    ["require_approval beats allow (reversed order)", [approve, allow], "approve"],
    ["deny beats both", [allow, approve, deny], "deny"],
  ] as const)("%s", async (_label, policies, winner) => {
    const decision = await engineWith(...policies).authorize(request());
    expect(decision.policyId).toBe(winner);
  });

  it("a deny for any one of the principal's roles wins", async () => {
    const engine = engineWith(
      policy({ id: "admin-allow", roles: ["admin"] }),
      policy({ id: "contractor-deny", effect: "deny", roles: ["contractor"] }),
    );
    const decision = await engine.authorize(
      request({ principal: principal({ roles: ["admin", "contractor"] }) }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "denied_by_policy", policyId: "contractor-deny" });
  });

  it("a wildcard deny beats a more specific allow", async () => {
    const engine = engineWith(
      policy({ id: "exact-allow", action: "employee.read" }),
      policy({ id: "wildcard-deny", action: "employee.*", effect: "deny" }),
    );
    const decision = await engine.authorize(request());
    expect(decision.policyId).toBe("wildcard-deny");
  });

  it("reports the first matching policy among equal effects", async () => {
    const engine = engineWith(
      policy({ id: "first", action: "employee.*" }),
      policy({ id: "second", action: "employee.read" }),
    );
    expect((await engine.authorize(request())).policyId).toBe("first");
  });

  it("ignores non-matching stronger policies", async () => {
    const engine = engineWith(
      policy({ id: "allow" }),
      policy({ id: "deny-other-role", effect: "deny", roles: ["contractor"] }),
      policy({ id: "deny-other-action", action: "employee.delete", effect: "deny" }),
    );
    expect((await engine.authorize(request())).policyId).toBe("allow");
  });
});

describe("tenancy", () => {
  const engine = createPermissionEngine({
    policies: [policy({ id: "read-any", action: "*", roles: "*" })],
    globalResourceTypes: ["catalog"],
  });

  it("allows a resource in the same tenant", async () => {
    await expect(engine.authorize(request())).resolves.toMatchObject({ effect: "allow" });
  });

  it("denies a resource in another tenant, even with a matching policy", async () => {
    const decision = await engine.authorize(request({ resource: resource({ tenantId: TENANT_B }) }));
    expect(decision).toEqual({ effect: "deny", reason: "tenant_mismatch" });
  });

  it("denies a resource with no tenant", async () => {
    const decision = await engine.authorize(request({ resource: { type: "employee", id: "emp_1" } }));
    expect(decision).toEqual({ effect: "deny", reason: "missing_tenant" });
  });

  it("allows a global resource type without a tenant", async () => {
    const decision = await engine.authorize(
      request({ resource: { type: "catalog", id: "item_1" } }),
    );
    expect(decision.effect).toBe("allow");
  });

  it("still enforces the tenant on a global resource type when one is given", async () => {
    const decision = await engine.authorize(
      request({ resource: { type: "catalog", id: "item_1", tenantId: TENANT_B } }),
    );
    expect(decision.reason).toBe("tenant_mismatch");
    const same = await engine.authorize(
      request({ resource: { type: "catalog", id: "item_1", tenantId: TENANT_A } }),
    );
    expect(same.effect).toBe("allow");
  });
});

describe("immutability", () => {
  it("is not affected by later changes to the policies passed in", async () => {
    const roles = ["hr"];
    const original: Policy[] = [{ id: "p", action: "employee.read", effect: "allow", roles }];
    const engine = createPermissionEngine({ policies: original });

    roles.push("contractor");
    (original[0] as { effect: string }).effect = "deny";
    original.push({ id: "deny-all", action: "*", effect: "deny", roles: "*" });

    await expect(engine.authorize(request())).resolves.toMatchObject({ effect: "allow" });
    const contractor = await engine.authorize(
      request({ principal: principal({ roles: ["contractor"] }) }),
    );
    expect(contractor.effect).toBe("deny");
    expect(contractor.reason).toBe("no_matching_policy");
  });
});

describe("toPublicDecision", () => {
  it("keeps only effect and reason", () => {
    const decision: Decision = { effect: "allow", reason: "allowed_by_policy", policyId: "secret-policy" };
    const result = toPublicDecision(decision);
    expect(result).toEqual({ effect: "allow", reason: "allowed_by_policy" });
    expect(Object.keys(result)).toEqual(["effect", "reason"]);
    expect(Object.isFrozen(result)).toBe(true);
  });
});
