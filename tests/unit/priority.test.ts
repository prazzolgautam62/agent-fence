import { describe, expect, it, vi } from "vitest";
import { createPermissionEngine, type Policy } from "../../src/index.js";
import { principal, request, resource, TENANT_B } from "../fixtures.js";

function engineWith(...policies: Policy[]) {
  return createPermissionEngine({ policies });
}

const base = { action: "employee.read", roles: ["hr"] } as const;

describe("priority", () => {
  it("lets a higher-priority allow override a lower-priority deny", async () => {
    const decision = await engineWith(
      { ...base, id: "deny-all", action: "employee.*", effect: "deny" },
      { ...base, id: "exception", effect: "allow", priority: 10 },
    ).authorize(request());
    expect(decision).toEqual({ effect: "allow", reason: "allowed_by_policy", policyId: "exception" });
  });

  it("lets a higher-priority deny override a lower-priority allow", async () => {
    const decision = await engineWith(
      { ...base, id: "allow", effect: "allow" },
      { ...base, id: "guardrail", effect: "deny", priority: 100 },
    ).authorize(request());
    expect(decision.policyId).toBe("guardrail");
  });

  it("keeps deny > require_approval > allow within the same priority", async () => {
    const decision = await engineWith(
      { ...base, id: "allow", effect: "allow", priority: 5 },
      { ...base, id: "approve", effect: "require_approval", priority: 5 },
      { ...base, id: "low-deny", effect: "deny", priority: 1 },
    ).authorize(request());
    expect(decision.policyId).toBe("approve");
  });

  it("falls through to lower priorities when nothing matches higher up", async () => {
    const decision = await engineWith(
      { ...base, id: "high-other-role", effect: "deny", roles: ["contractor"], priority: 100 },
      { ...base, id: "high-false", effect: "deny", priority: 50, when: () => false },
      { ...base, id: "default-allow", effect: "allow" },
    ).authorize(request());
    expect(decision.policyId).toBe("default-allow");
  });

  it("does not evaluate lower priorities once a higher one matches", async () => {
    const lower = vi.fn(() => true);
    await engineWith(
      { ...base, id: "high", effect: "allow", priority: 1 },
      { ...base, id: "low", effect: "deny", when: lower },
    ).authorize(request());
    expect(lower).not.toHaveBeenCalled();
  });

  it("fails closed on a higher-priority condition error even if a lower priority would allow", async () => {
    const decision = await engineWith(
      {
        ...base,
        id: "high-broken",
        effect: "allow",
        priority: 1,
        when: () => {
          throw new Error("boom");
        },
      },
      { ...base, id: "low-allow", effect: "allow" },
    ).authorize(request());
    expect(decision).toEqual({ effect: "deny", reason: "policy_error", policyId: "high-broken" });
  });

  it("supports negative priorities below the default", async () => {
    const decision = await engineWith(
      { ...base, id: "fallback-deny", effect: "deny", priority: -1 },
      { ...base, id: "allow", effect: "allow" },
    ).authorize(request());
    expect(decision.policyId).toBe("allow");
  });

  it("treats -0 as 0", async () => {
    const decision = await engineWith(
      { ...base, id: "allow", effect: "allow", priority: -0 },
      { ...base, id: "deny", effect: "deny" },
    ).authorize(request());
    expect(decision.policyId).toBe("deny");
  });

  it("reports the first policy in declaration order within the winning group and effect", async () => {
    const decision = await engineWith(
      { ...base, id: "first", effect: "allow", priority: 2 },
      { ...base, id: "second", effect: "allow", priority: 2 },
    ).authorize(request());
    expect(decision.policyId).toBe("first");
  });

  it("cannot override tenant isolation, whatever the priority", async () => {
    const decision = await engineWith({
      id: "anything-goes",
      action: "*",
      effect: "allow",
      roles: "*",
      priority: Number.MAX_SAFE_INTEGER,
      when: () => true,
    }).authorize(request({ principal: principal(), resource: resource({ tenantId: TENANT_B }) }));
    expect(decision).toEqual({ effect: "deny", reason: "tenant_mismatch" });
  });
});
