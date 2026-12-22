// Regressions for conditions: evaluation errors fail closed, conditions see a
// stable snapshot, and untrusted input cannot impersonate trusted context.
import { describe, expect, it } from "vitest";
import { createPermissionEngine, type ConditionContext } from "../../src/index.js";
import { principal, request, resource } from "../fixtures.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("conditions: fail closed", () => {
  it.each([
    ["throws", () => { throw new Error("x"); }],
    ["rejects", () => Promise.reject(new Error("x"))],
    ["returns a truthy non-boolean", () => 1],
    ["returns nothing", () => undefined],
  ])("never allows when an allow condition %s", async (_label, when) => {
    const engine = createPermissionEngine({
      policies: [{ id: "p", action: "*", effect: "allow", roles: "*", when: when as never }],
    });
    const decision = await engine.authorize(request());
    expect(decision.effect).toBe("deny");
    expect(decision.reason).toBe("policy_error");
  });
});

describe("conditions: stable snapshot", () => {
  it("is not affected by changes the caller makes while an async condition runs", async () => {
    const attributes = { ownerId: "user_1" };
    const roles = ["hr"];
    const caller = {
      action: "employee.update",
      principal: { id: "user_1", tenantId: "tenant_a", roles },
      resource: { type: "employee", id: "emp_1", tenantId: "tenant_a", attributes },
    };
    let seenOwner: unknown;
    const engine = createPermissionEngine({
      policies: [
        {
          id: "owner-slow-check",
          action: "employee.update",
          effect: "allow",
          roles: ["hr"],
          when: async ({ principal: p, resource: r }) => {
            await sleep(20);
            seenOwner = r.attributes?.["ownerId"];
            return r.attributes?.["ownerId"] !== p.id; // false for the original data
          },
        },
        // Would match only if the caller's later role change leaked in.
        { id: "admin-update", action: "employee.update", effect: "allow", roles: ["admin"] },
      ],
    });

    const pending = engine.authorize(caller);
    // Mutate everything after the call started.
    attributes.ownerId = "someone_else";
    roles.push("admin");
    caller.action = "employee.read";

    const decision = await pending;
    expect(seenOwner).toBe("user_1");
    expect(decision).toEqual({ effect: "deny", reason: "no_matching_policy" });
  });

  it("does not let a condition change the caller's objects", async () => {
    const attributes = { ownerId: "user_1" };
    const input = { amount: 10 };
    const engine = createPermissionEngine({
      policies: [
        {
          id: "tamper",
          action: "employee.read",
          effect: "allow",
          roles: ["hr"],
          when: (context: ConditionContext) => {
            const attempts = [
              () => ((context.resource.attributes as Record<string, unknown>)["ownerId"] = "x"),
              () => ((context.input as Record<string, unknown>)["amount"] = 1_000_000),
              () => (context.principal.roles as string[]).push("admin"),
            ];
            return attempts.every((attempt) => {
              try {
                attempt();
                return false;
              } catch {
                return true;
              }
            });
          },
        },
      ],
    });
    const decision = await engine.authorize({ ...request({ resource: resource({ attributes }) }), input });
    expect(decision.effect).toBe("allow"); // every tampering attempt threw
    expect(attributes).toEqual({ ownerId: "user_1" });
    expect(input).toEqual({ amount: 10 });
  });
});

describe("conditions: untrusted input", () => {
  it("cannot replace the trusted principal or resource seen by a condition", async () => {
    let captured: ConditionContext | undefined;
    const engine = createPermissionEngine({
      policies: [
        {
          id: "owner",
          action: "employee.read",
          effect: "allow",
          roles: ["hr"],
          when: (context) => {
            captured = context;
            return context.resource.attributes?.["ownerId"] === context.principal.id;
          },
        },
      ],
    });
    const decision = await engine.authorize({
      ...request({ principal: principal({ id: "user_1" }), resource: resource({ attributes: { ownerId: "user_2" } }) }),
      input: {
        principal: { id: "user_2" },
        resource: { attributes: { ownerId: "user_1" } },
        attributes: { ownerId: "user_1" },
      },
    });
    expect(captured?.principal.id).toBe("user_1");
    expect(captured?.resource.attributes?.["ownerId"]).toBe("user_2");
    expect(decision.effect).toBe("deny");
  });
});
