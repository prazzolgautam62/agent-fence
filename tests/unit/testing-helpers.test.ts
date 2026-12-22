import { describe, expect, it } from "vitest";
import type { ApprovalRecord, ApprovalStore } from "../../src/index.js";
import {
  createMemoryApprovalStore,
  fakePrincipal,
  verifyApprovalStore,
} from "../../src/testing/index.js";

const record: ApprovalRecord = {
  id: "a1",
  tenantId: "t1",
  policyId: "p",
  action: "x.y",
  resource: { type: "r", id: "1" },
  requesterId: "u1",
  input: "null",
  bindingHash: "h",
  status: "pending",
  createdAt: 1,
  expiresAt: 2,
};

describe("createMemoryApprovalStore", () => {
  it("stores copies, so later changes to the caller's object do not leak in", async () => {
    const store = createMemoryApprovalStore();
    const mine = { ...record, resource: { ...record.resource } };
    await store.create(mine);
    mine.resource.id = "changed";
    expect((await store.get("a1", "t1"))?.resource.id).toBe("1");
  });

  it("returns frozen copies", async () => {
    const store = createMemoryApprovalStore();
    await store.create(record);
    const loaded = await store.get("a1", "t1");
    expect(Object.isFrozen(loaded)).toBe(true);
    expect(store.records()).toEqual([record]);
  });

  it("passes its own conformance checks", async () => {
    await expect(verifyApprovalStore(createMemoryApprovalStore)).resolves.toBeUndefined();
  });
});

describe("verifyApprovalStore", () => {
  it("reports every broken rule of a store that ignores tenants and is not atomic", async () => {
    const broken = (): ApprovalStore => {
      const records = new Map<string, ApprovalRecord>();
      return {
        create: (value) => {
          records.set(value.id, value);
          return Promise.resolve();
        },
        get: (id) => Promise.resolve(records.get(id)),
        transition: async (id, _tenantId, _from, to, update) => {
          const current = records.get(id);
          if (current === undefined) return false;
          await Promise.resolve(); // yields, so concurrent calls all succeed
          records.set(id, { ...current, ...update, status: to });
          return true;
        },
      };
    };
    const error = await verifyApprovalStore(broken).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/failed 5 check\(s\)/);
    expect(message).toMatch(/get is scoped by tenant: record visible from another tenant/);
    expect(message).toMatch(/create rejects a duplicate id: duplicate create did not reject/);
    expect(message).toMatch(/from the wrong status changes nothing/);
    expect(message).toMatch(/transition is scoped by tenant/);
    expect(message).toMatch(/concurrent transitions succeed exactly once: 25 transitions succeeded/);
  });

  it("reports a store that loses data or throws", async () => {
    const lossy = (): ApprovalStore => ({
      create: () => Promise.resolve(),
      get: () => Promise.resolve(undefined),
      // A non-Error rejection, as some database clients produce.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      transition: () => Promise.reject("not implemented"),
    });
    const error = (await verifyApprovalStore(lossy).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/get returns a created record: record not found/);
    expect(error.message).toMatch(/not implemented/);
  });

  it("reports a store that changes fields", async () => {
    const mangling = (): ApprovalStore => {
      const store = createMemoryApprovalStore();
      return {
        ...store,
        get: async (id, tenantId) => {
          const value = await store.get(id, tenantId);
          return value === undefined ? undefined : { ...value, input: "{}" , bindingHash: "x" };
        },
      };
    };
    const error = (await verifyApprovalStore(mangling).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/field input changed/);
    expect(error.message).toMatch(/bindingHash changed/);
  });

  it("reports a store whose transition does not apply updates", async () => {
    const forgetful = (): ApprovalStore => {
      const store = createMemoryApprovalStore();
      return { ...store, transition: (id, tenantId, from, to) => store.transition(id, tenantId, from, to, {}) };
    };
    const error = (await verifyApprovalStore(forgetful).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/update not applied/);
  });

  it("reports a store whose transition does nothing", async () => {
    const inert = (): ApprovalStore => ({ ...createMemoryApprovalStore(), transition: () => Promise.resolve(true) });
    const error = (await verifyApprovalStore(inert).catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(/status not changed/);
  });
});

describe("fakePrincipal", () => {
  it("returns a frozen principal with defaults", () => {
    const principal = fakePrincipal();
    expect(principal).toEqual({ id: "user_test", tenantId: "tenant_test", roles: [] });
    expect(Object.isFrozen(principal)).toBe(true);
    expect(Object.isFrozen(principal.roles)).toBe(true);
  });

  it("applies overrides and copies the roles", () => {
    const roles = ["admin"];
    const principal = fakePrincipal({ id: "u9", roles, attributes: { team: "a" } });
    roles.push("root");
    expect(principal).toEqual({ id: "u9", tenantId: "tenant_test", roles: ["admin"], attributes: { team: "a" } });
  });
});
