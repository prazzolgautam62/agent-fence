import { describe, expect, it } from "vitest";
import { createPermissionEngine, type ConditionContext } from "../../src/index.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("concurrent requests", () => {
  it("keeps each request's context separate when async conditions interleave", async () => {
    const engine = createPermissionEngine({
      policies: [
        {
          id: "owner-can-edit",
          action: "document.update",
          effect: "allow",
          roles: ["member"],
          // Random delays force the conditions to finish out of order.
          when: async ({ principal, resource }: ConditionContext) => {
            await sleep(Math.floor(Math.random() * 15));
            return resource.attributes?.["ownerId"] === principal.id;
          },
        },
      ],
    });

    const cases = Array.from({ length: 200 }, (_, index) => {
      const user = `user_${String(index)}`;
      const ownsIt = index % 3 !== 0;
      return {
        expected: ownsIt ? "allow" : "deny",
        request: {
          action: "document.update",
          principal: { id: user, tenantId: `tenant_${String(index % 7)}`, roles: ["member"] },
          resource: {
            type: "document",
            id: `doc_${String(index)}`,
            tenantId: `tenant_${String(index % 7)}`,
            attributes: { ownerId: ownsIt ? user : `user_${String(index + 1)}` },
          },
        },
      };
    });

    const decisions = await Promise.all(cases.map(({ request }) => engine.authorize(request)));
    decisions.forEach((decision, index) => {
      expect(decision.effect).toBe(cases[index]?.expected);
    });
  });

  it("does not let a slow request block or affect a fast one", async () => {
    const engine = createPermissionEngine({
      policies: [
        {
          id: "slow-for-alice",
          action: "report.read",
          effect: "allow",
          roles: "*",
          when: async ({ principal }) => {
            if (principal.id === "alice") await sleep(50);
            return principal.id !== "mallory";
          },
        },
      ],
    });
    const base = { action: "report.read", resource: { type: "report", id: "r1", tenantId: "t" } };
    const order: string[] = [];
    const slow = engine
      .authorize({ ...base, principal: { id: "alice", tenantId: "t", roles: [] } })
      .then((decision) => (order.push("alice"), decision));
    const fast = engine
      .authorize({ ...base, principal: { id: "mallory", tenantId: "t", roles: [] } })
      .then((decision) => (order.push("mallory"), decision));
    const [aliceDecision, malloryDecision] = await Promise.all([slow, fast]);
    expect(order).toEqual(["mallory", "alice"]);
    expect(aliceDecision.effect).toBe("allow");
    expect(malloryDecision.effect).toBe("deny");
  });
});
