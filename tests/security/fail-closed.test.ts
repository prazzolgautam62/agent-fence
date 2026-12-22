// Regression: malformed requests and evaluation errors fail closed and never throw.
import { describe, expect, it } from "vitest";
import { createPermissionEngine, MAX_ACTION_LENGTH } from "../../src/index.js";
import { principal, rawRequest, request, resource } from "../fixtures.js";

const engine = createPermissionEngine({
  policies: [{ id: "allow-everything", action: "*", effect: "allow", roles: "*" }],
});

describe("fail closed", () => {
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["uppercase", "Employee.read"],
    ["a wildcard", "*"],
    ["a prefix wildcard", "employee.*"],
    ["padded with spaces", " employee.read "],
    ["too long", "a".repeat(MAX_ACTION_LENGTH + 1)],
    ["not a string", ["employee.read"]],
  ])("denies when the action is %s", async (_label, action) => {
    const decision = await engine.authorize(rawRequest({ ...request(), action }));
    expect(decision).toEqual({ effect: "deny", reason: "invalid_request" });
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["missing a type", { id: "emp_1", tenantId: "tenant_a" }],
    ["missing an id", { type: "employee", tenantId: "tenant_a" }],
    ["with an empty type", { type: "", id: "emp_1", tenantId: "tenant_a" }],
  ])("denies when the resource is %s", async (_label, value) => {
    const decision = await engine.authorize(rawRequest({ ...request(), resource: value }));
    expect(decision).toEqual({ effect: "deny", reason: "invalid_request" });
  });

  it("denies instead of throwing when a getter throws", async () => {
    const hostile = {
      action: "employee.read",
      resource: resource(),
      get principal(): never {
        throw new Error("boom");
      },
    };
    await expect(engine.authorize(rawRequest(hostile))).resolves.toEqual({
      effect: "deny",
      reason: "invalid_request",
    });
  });

  it("denies instead of throwing when the request is a hostile proxy", async () => {
    const hostile = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error("boom");
        },
      },
    );
    await expect(engine.authorize(rawRequest(hostile))).resolves.toEqual({
      effect: "deny",
      reason: "invalid_request",
    });
  });

  it("reads each principal field once, so a getter cannot change its answer mid-check", async () => {
    let reads = 0;
    const shifty = {
      id: "user_1",
      roles: ["hr"],
      get tenantId(): string {
        reads += 1;
        return reads === 1 ? "tenant_a" : "tenant_b";
      },
    };
    const decision = await engine.authorize(rawRequest({ ...request(), principal: shifty }));
    expect(reads).toBe(1);
    expect(decision.effect).toBe("allow");
  });

  it("rejects instead of crashing on a principal given as a class instance with prototype getters", async () => {
    // Prototype getters are the point of this test.
    /* eslint-disable @typescript-eslint/class-literal-property-style */
    class SessionUser {
      get id(): string {
        return "user_1";
      }
      get tenantId(): string {
        return "tenant_a";
      }
      get roles(): string[] {
        return ["hr"];
      }
    }
    /* eslint-enable @typescript-eslint/class-literal-property-style */
    const decision = await engine.authorize(rawRequest({ ...request(), principal: new SessionUser() }));
    expect(decision).toEqual({ effect: "deny", reason: "missing_principal" });
  });

  it("does not let the result depend on unrelated principal attributes", async () => {
    const decision = await engine.authorize(
      request({ principal: { ...principal(), attributes: { isAdmin: true, tenantId: "other" } } }),
    );
    expect(decision.effect).toBe("allow");
  });
});
