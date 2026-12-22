// Regression: a principal from tenant A cannot access a resource in tenant B.
import { describe, expect, it } from "vitest";
import { createPermissionEngine } from "../../src/index.js";
import { principal, request, resource, TENANT_A, TENANT_B } from "../fixtures.js";

describe("cross-tenant access", () => {
  const engine = createPermissionEngine({
    policies: [
      { id: "superadmin", action: "*", effect: "allow", roles: ["superadmin"] },
      { id: "anyone", action: "*", effect: "allow", roles: "*" },
    ],
    globalResourceTypes: ["catalog"],
  });

  it("denies before any policy is consulted, even for a superadmin", async () => {
    const decision = await engine.authorize(
      request({
        principal: principal({ tenantId: TENANT_A, roles: ["superadmin"] }),
        resource: resource({ tenantId: TENANT_B }),
      }),
    );
    expect(decision).toEqual({ effect: "deny", reason: "tenant_mismatch" });
  });

  it.each([
    ["different case", "TENANT_A"],
    ["trailing space", `${TENANT_A} `],
    ["leading space", ` ${TENANT_A}`],
    ["prefix", "tenant_"],
    ["extension", `${TENANT_A}_extra`],
  ])("compares tenant ids exactly (%s)", async (_label, tenantId) => {
    const decision = await engine.authorize(request({ resource: resource({ tenantId }) }));
    expect(decision.reason).toBe("tenant_mismatch");
  });

  it("enforces the tenant on global resource types that carry one", async () => {
    const decision = await engine.authorize(
      request({ action: "catalog.read", resource: { type: "catalog", id: "item_1", tenantId: TENANT_B } }),
    );
    expect(decision.reason).toBe("tenant_mismatch");
  });

  it("cannot be bypassed by a tenant id inside the untrusted input", async () => {
    const decision = await engine.authorize({
      ...request({ resource: resource({ tenantId: TENANT_B }) }),
      input: { tenantId: TENANT_B, principal: { tenantId: TENANT_B } },
    });
    expect(decision.reason).toBe("tenant_mismatch");
  });
});
