import { describe, expectTypeOf, it } from "vitest";
import {
  ConditionError,
  ConfigurationError,
  isOwner,
  createPermissionEngine,
  toPublicDecision,
  type Condition,
  type ConditionContext,
  type Decision,
  type Effect,
  type PermissionEngine,
  type Policy,
  type Principal,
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
        // @ts-expect-error approvals are not supported in this version
        { id: "p1", action: "a.b", effect: "allow", roles: ["r"], approval: { approverRoles: ["m"] } },
      ],
    });
  });

  it("accepts sync and async conditions and integer priorities", () => {
    const sync: Condition = ({ principal, resource }) => resource.attributes?.["ownerId"] === principal.id;
    const async: Condition = ({ input }) => Promise.resolve(input !== undefined);
    createPermissionEngine({
      policies: [
        { id: "a", action: "a.b", effect: "allow", roles: "*", when: sync, priority: 1 },
        { id: "b", action: "a.b", effect: "deny", roles: "*", when: async },
        { id: "c", action: "a.b", effect: "allow", roles: "*", when: isOwner("ownerId") },
      ],
      conditionTimeoutMs: 500,
      onConditionError: (error) => {
        expectTypeOf(error).toEqualTypeOf<ConditionError>();
        expectTypeOf(error.failure).toEqualTypeOf<"threw" | "timeout" | "invalid_result">();
      },
    });
  });

  it("gives conditions a readonly context with untrusted input typed as unknown", () => {
    expectTypeOf<ConditionContext["input"]>().toEqualTypeOf<unknown>();
    expectTypeOf<ConditionContext["principal"]>().toEqualTypeOf<Principal>();
  });

  it("rejects a condition that returns a non-boolean", () => {
    createPermissionEngine({
      policies: [
        // @ts-expect-error conditions must return boolean or Promise<boolean>
        { id: "p", action: "a.b", effect: "allow", roles: "*", when: () => "yes" },
      ],
    });
  });

  it("requires principal and resource on a request", () => {
    const engine = createPermissionEngine({ policies: [] });
    // @ts-expect-error principal and resource are required
    void engine.authorize({ action: "employee.read" });
  });
});
