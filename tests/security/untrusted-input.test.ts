// Regression: untrusted tool arguments cannot overwrite trusted principal context.
import { describe, expect, it } from "vitest";
import { createPermissionEngine } from "../../src/index.js";
import { principal, request, TENANT_B } from "../fixtures.js";

const engine = createPermissionEngine({
  policies: [
    { id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] },
    { id: "admin-delete", action: "employee.delete", effect: "allow", roles: ["admin"] },
  ],
});

describe("untrusted input", () => {
  it("does not let input fields grant roles, change identity, or change the action", async () => {
    const decision = await engine.authorize({
      ...request({ action: "employee.delete", principal: principal({ roles: ["hr"] }) }),
      input: {
        roles: ["admin"],
        principal: { id: "admin_1", tenantId: TENANT_B, roles: ["admin"] },
        action: "employee.read",
        effect: "allow",
      },
    });
    expect(decision).toEqual({ effect: "deny", reason: "no_matching_policy" });
  });

  it("never reads the input at all", async () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("input was read");
        },
        has() {
          throw new Error("input was read");
        },
        ownKeys() {
          throw new Error("input was read");
        },
        getOwnPropertyDescriptor() {
          throw new Error("input was read");
        },
      },
    );
    const decision = await engine.authorize({ ...request(), input: trap });
    expect(decision).toMatchObject({ effect: "allow", policyId: "hr-read" });
  });

  it("gives the same decision whatever the input is", async () => {
    const inputs: unknown[] = [undefined, null, "drop table", { __proto__: { roles: ["admin"] } }, [1, 2]];
    for (const input of inputs) {
      const decision = await engine.authorize({ ...request(), input });
      expect(decision).toMatchObject({ effect: "allow", policyId: "hr-read" });
    }
  });
});
