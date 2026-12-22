// Property-based tests: compare the engine against a deliberately simple reference
// model, and check security invariants over many random policy sets, including
// priorities and sync/async conditions.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createPermissionEngine, type Condition, type Effect, type Policy } from "../../src/index.js";

const ROLES = ["hr", "admin", "finance", "viewer"] as const;
const TENANTS = ["t1", "t2"] as const;

type ConditionKind = "none" | "true" | "false" | "async-true" | "async-false";

const CONDITIONS: Record<Exclude<ConditionKind, "none">, Condition> = {
  true: () => true,
  false: () => false,
  "async-true": () => Promise.resolve(true),
  "async-false": () => Promise.resolve(false),
};

interface PolicySpec {
  action: string;
  effect: Effect;
  roles: readonly string[] | "*";
  priority: number | undefined;
  condition: ConditionKind;
}

const segment = fc.constantFrom("employee", "payroll", "read", "delete", "salary");
const action = fc.array(segment, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("."));
const pattern = fc.oneof(
  fc.constant("*"),
  action,
  action.map((value) => `${value}.*`),
);
const effect = fc.constantFrom<Effect>("allow", "deny", "require_approval");
const policyRoles = fc.oneof(
  fc.constant("*" as const),
  fc.uniqueArray(fc.constantFrom(...ROLES), { minLength: 1 }),
);
const spec: fc.Arbitrary<PolicySpec> = fc.record({
  action: pattern,
  effect,
  roles: policyRoles,
  priority: fc.option(fc.constantFrom(-1, 0, 1, 2), { nil: undefined }),
  condition: fc.constantFrom<ConditionKind>("none", "none", "true", "false", "async-true", "async-false"),
});
const specs = fc.array(spec, { maxLength: 8 });
const principalRoles = fc.subarray([...ROLES]);
const tenant = fc.constantFrom(...TENANTS);

function toPolicies(list: PolicySpec[]): Policy[] {
  return list.map((item, index) => ({
    id: `p${String(index)}`,
    action: item.action,
    effect: item.effect,
    roles: item.roles,
    ...(item.priority === undefined ? {} : { priority: item.priority }),
    ...(item.condition === "none" ? {} : { when: CONDITIONS[item.condition] }),
  }));
}

/** Reference model, written independently of the engine's implementation. */
function patternMatches(policyAction: string, requested: string): boolean {
  if (policyAction === "*") return true;
  const want = requested.split(".");
  const have = policyAction.split(".");
  if (have.at(-1) === "*") {
    const prefix = have.slice(0, -1);
    return want.length > prefix.length && prefix.every((part, index) => want[index] === part);
  }
  return policyAction === requested;
}

function expectedEffect(
  list: PolicySpec[],
  requested: string,
  roles: string[],
  principalTenant: string,
  resourceTenant: string,
): Effect {
  if (principalTenant !== resourceTenant) return "deny";
  const matching = list.filter(
    (item) =>
      patternMatches(item.action, requested) &&
      (item.roles === "*" || item.roles.some((role) => roles.includes(role))) &&
      (item.condition === "none" || item.condition === "true" || item.condition === "async-true"),
  );
  if (matching.length === 0) return "deny";
  const top = Math.max(...matching.map((item) => item.priority ?? 0));
  const winners = matching.filter((item) => (item.priority ?? 0) === top);
  if (winners.some((item) => item.effect === "deny")) return "deny";
  if (winners.some((item) => item.effect === "require_approval")) return "require_approval";
  return "allow";
}

const PERMISSIVENESS: Record<Effect, number> = { deny: 0, require_approval: 1, allow: 2 };

function authorize(list: PolicySpec[], requested: string, roles: string[], principalTenant: string, resourceTenant: string) {
  return createPermissionEngine({ policies: toPolicies(list) }).authorize({
    action: requested,
    principal: { id: "user", tenantId: principalTenant, roles },
    resource: { type: "thing", id: "1", tenantId: resourceTenant },
  });
}

const RUNS = { numRuns: 500 };

describe("invariants", () => {
  it("matches the reference model", async () => {
    await fc.assert(
      fc.property(specs, action, principalRoles, tenant, tenant, async (list, requested, roles, pt, rt) => {
        const decision = await authorize(list, requested, roles, pt, rt);
        expect(decision.effect).toBe(expectedEffect(list, requested, roles, pt, rt));
      }),
      RUNS,
    );
  });

  it("never allows without a matching allow policy whose condition passed", async () => {
    await fc.assert(
      fc.property(specs, action, principalRoles, async (list, requested, roles) => {
        const decision = await authorize(list, requested, roles, "t1", "t1");
        if (decision.effect !== "allow") return;
        const winner = list[Number(decision.policyId?.slice(1))];
        expect(winner?.effect).toBe("allow");
        expect(winner && patternMatches(winner.action, requested)).toBe(true);
        expect(winner?.condition).not.toMatch(/false/);
      }),
      RUNS,
    );
  });

  it("always denies across tenants, whatever the policies", async () => {
    await fc.assert(
      fc.property(specs, action, principalRoles, async (list, requested, roles) => {
        const decision = await authorize(list, requested, roles, "t1", "t2");
        expect(decision).toEqual({ effect: "deny", reason: "tenant_mismatch" });
      }),
      RUNS,
    );
  });

  it("never becomes more permissive when an unconditional deny at the top priority is added", async () => {
    await fc.assert(
      fc.property(specs, pattern, policyRoles, action, principalRoles, async (list, denyAction, denyRoles, requested, roles) => {
        const before = await authorize(list, requested, roles, "t1", "t1");
        const top = Math.max(0, ...list.map((item) => item.priority ?? 0));
        const withDeny: PolicySpec[] = [
          ...list,
          { action: denyAction, effect: "deny", roles: denyRoles, priority: top, condition: "none" },
        ];
        const after = await authorize(withDeny, requested, roles, "t1", "t1");
        expect(PERMISSIVENESS[after.effect]).toBeLessThanOrEqual(PERMISSIVENESS[before.effect]);
      }),
      RUNS,
    );
  });

  it("gives the same effect regardless of policy order", async () => {
    await fc.assert(
      fc.property(
        specs.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length }))),
        action,
        principalRoles,
        async ([list, shuffled], requested, roles) => {
          const original = await authorize(list, requested, roles, "t1", "t1");
          const reordered = await authorize(shuffled, requested, roles, "t1", "t1");
          expect(reordered.effect).toBe(original.effect);
          expect(reordered.reason).toBe(original.reason);
        },
      ),
      RUNS,
    );
  });
});
