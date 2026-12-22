import { describe, expect, it } from "vitest";
import { ConfigurationError, createPermissionEngine, isOwner, type Resource } from "../../src/index.js";
import { principal, request, resource } from "../fixtures.js";

async function decide(target: Resource, attribute?: string) {
  const engine = createPermissionEngine({
    policies: [
      {
        id: "own-record",
        action: "employee.read",
        effect: "allow",
        roles: ["employee"],
        when: attribute === undefined ? isOwner() : isOwner(attribute),
      },
    ],
  });
  return engine.authorize(request({ principal: principal({ id: "user_7", roles: ["employee"] }), resource: target }));
}

describe("isOwner", () => {
  it("matches when resource.attributes.ownerId equals the principal id", async () => {
    await expect(decide(resource({ attributes: { ownerId: "user_7" } }))).resolves.toMatchObject({
      effect: "allow",
      policyId: "own-record",
    });
  });

  it("uses a custom attribute name", async () => {
    await expect(decide(resource({ attributes: { employeeUserId: "user_7" } }), "employeeUserId")).resolves.toMatchObject({
      effect: "allow",
    });
  });

  it.each([
    ["another owner", { ownerId: "user_8" }],
    ["a missing attribute", { createdBy: "user_7" }],
    ["a number that looks the same", { ownerId: 7 }],
    ["an undefined owner", { ownerId: undefined }],
  ])("does not match %s", async (_label, attributes) => {
    await expect(decide(resource({ attributes }))).resolves.toEqual({
      effect: "deny",
      reason: "no_matching_policy",
    });
  });

  it("does not match a resource without attributes", async () => {
    await expect(decide(resource())).resolves.toMatchObject({ effect: "deny", reason: "no_matching_policy" });
  });

  it("does not match an owner inherited from a prototype", async () => {
    const attributes: Record<string, unknown> = Object.create({ ownerId: "user_7" }) as Record<string, unknown>;
    await expect(decide(resource({ attributes }))).resolves.toMatchObject({ effect: "deny" });
  });

  it("compares with strict equality, so a numeric owner never matches a string id", async () => {
    const engine = createPermissionEngine({
      policies: [{ id: "own", action: "employee.read", effect: "allow", roles: "*", when: isOwner() }],
    });
    const decision = await engine.authorize(
      request({ principal: principal({ id: "7" }), resource: resource({ attributes: { ownerId: 7 } }) }),
    );
    expect(decision.effect).toBe("deny");
  });

  it("rejects an empty attribute name at startup", () => {
    expect(() => isOwner("")).toThrow(ConfigurationError);
  });
});
