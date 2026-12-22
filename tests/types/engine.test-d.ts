import { describe, expectTypeOf, it } from "vitest";
import {
  createPermissionEngine,
  type Decision,
  type Effect,
  type PermissionEngine,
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

  it("rejects policies with an unknown effect", () => {
    createPermissionEngine({
      policies: [
        // @ts-expect-error "maybe" is not a valid effect
        { id: "p1", action: "a.b", effect: "maybe", roles: ["r"] },
      ],
    });
  });

  it("requires principal and resource on a request", () => {
    const engine = createPermissionEngine({ policies: [] });
    // @ts-expect-error principal and resource are required
    void engine.authorize({ action: "employee.read" });
  });
});
