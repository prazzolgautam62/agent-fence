import { describe, expectTypeOf, it } from "vitest";
import {
  ConfigurationError,
  createPermissionEngine,
  toPublicDecision,
  type Decision,
  type Effect,
  type PermissionEngine,
  type Policy,
  type PublicDecision,
  type ReasonCode,
} from "../../src/index.js";

describe("public types", () => {
  it("createPermissionEngine returns a PermissionEngine", () => {
    expectTypeOf(createPermissionEngine).returns.toEqualTypeOf<PermissionEngine>();
  });

  it("authorize resolves to a Decision", () => {
    expectTypeOf<PermissionEngine["authorize"]>().returns.resolves.toEqualTypeOf<Decision>();
  });

  it("Decision exposes effect and reason as string-literal unions", () => {
    expectTypeOf<Decision["effect"]>().toEqualTypeOf<Effect>();
    expectTypeOf<Decision["reason"]>().toEqualTypeOf<ReasonCode>();
    expectTypeOf<Effect>().toEqualTypeOf<"allow" | "deny" | "require_approval">();
  });

  it("toPublicDecision drops policyId from the type", () => {
    expectTypeOf(toPublicDecision).returns.toEqualTypeOf<PublicDecision>();
    expectTypeOf<PublicDecision>().not.toHaveProperty("policyId");
  });

  it("ConfigurationError is an Error with policy details", () => {
    expectTypeOf<ConfigurationError>().toExtend<Error>();
    expectTypeOf<ConfigurationError["policyIndex"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ConfigurationError["policyId"]>().toEqualTypeOf<string | undefined>();
  });

  it("accepts '*' or a role list for roles", () => {
    expectTypeOf<Policy["roles"]>().toEqualTypeOf<readonly string[] | "*">();
  });

  it("rejects policies with an unknown effect", () => {
    createPermissionEngine({
      policies: [
        // @ts-expect-error "maybe" is not a valid effect
        { id: "p1", action: "a.b", effect: "maybe", roles: ["r"] },
      ],
    });
  });

  it("rejects unknown policy keys at compile time too", () => {
    createPermissionEngine({
      policies: [
        // @ts-expect-error conditions are not supported in this version
        { id: "p1", action: "a.b", effect: "allow", roles: ["r"], when: () => true },
      ],
    });
  });

  it("requires principal and resource on a request", () => {
    const engine = createPermissionEngine({ policies: [] });
    // @ts-expect-error principal and resource are required
    void engine.authorize({ action: "employee.read" });
  });
});
