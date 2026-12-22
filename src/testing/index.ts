/**
 * Test helpers for agent-fence: an in-memory approval store, an in-memory
 * audit sink, a fake principal factory, and a conformance check for your own
 * approval store.
 *
 * These helpers keep everything in process memory. Do not use them in
 * production: approvals would be lost on restart and not shared between
 * server instances.
 *
 * @module
 */
import type {
  ApprovalRecord,
  ApprovalStatus,
  ApprovalStore,
  ApprovalUpdate,
  AuditEvent,
  AuditSink,
} from "../guard-types.js";
import { randomId } from "../runtime.js";
import type { Principal } from "../types.js";

function copyRecord(record: ApprovalRecord): ApprovalRecord {
  return Object.freeze({ ...record, resource: Object.freeze({ ...record.resource }) });
}

export interface MemoryApprovalStore extends ApprovalStore {
  /** Copies of every stored record, in creation order. For assertions in tests. */
  readonly records: () => readonly ApprovalRecord[];
}

/**
 * An in-memory {@link ApprovalStore}. Tenant-scoped, and `transition` is an
 * atomic compare-and-set (JavaScript runs it without interruption).
 */
export function createMemoryApprovalStore(): MemoryApprovalStore {
  // Keyed by tenant and id together; Map keeps creation order.
  const records = new Map<string, ApprovalRecord>();
  const keyOf = (tenantId: string, id: string): string => JSON.stringify([tenantId, id]);

  return Object.freeze({
    create(record: ApprovalRecord): Promise<void> {
      const key = keyOf(record.tenantId, record.id);
      if (records.has(key)) return Promise.reject(new Error(`approval ${record.id} already exists`));
      records.set(key, copyRecord(record));
      return Promise.resolve();
    },
    get(id: string, tenantId: string): Promise<ApprovalRecord | undefined> {
      const record = records.get(keyOf(tenantId, id));
      return Promise.resolve(record === undefined ? undefined : copyRecord(record));
    },
    transition(
      id: string,
      tenantId: string,
      from: ApprovalStatus,
      to: ApprovalStatus,
      update: ApprovalUpdate,
    ): Promise<boolean> {
      const key = keyOf(tenantId, id);
      const record = records.get(key);
      if (record?.status !== from) return Promise.resolve(false);
      records.set(key, copyRecord({ ...record, ...update, status: to }));
      return Promise.resolve(true);
    },
    records(): readonly ApprovalRecord[] {
      return [...records.values()].map(copyRecord);
    },
  });
}

export interface MemoryAuditSink extends AuditSink {
  /** Every event written so far, in order. */
  readonly events: () => readonly AuditEvent[];
  readonly clear: () => void;
}

/** An in-memory {@link AuditSink} that keeps every event. */
export function createMemoryAuditSink(): MemoryAuditSink {
  let events: AuditEvent[] = [];
  return Object.freeze({
    write(event: AuditEvent): void {
      events.push(event);
    },
    events: (): readonly AuditEvent[] => [...events],
    clear(): void {
      events = [];
    },
  });
}

/** A frozen principal for tests. Defaults: id `user_test`, tenant `tenant_test`, no roles. */
export function fakePrincipal(overrides: Partial<Principal> = {}): Principal {
  return Object.freeze({
    id: "user_test",
    tenantId: "tenant_test",
    ...overrides,
    roles: Object.freeze([...(overrides.roles ?? [])]),
  });
}

// ---------------------------------------------------------------------------
// Store conformance

function sampleRecord(tenantId: string, status: ApprovalStatus = "pending"): ApprovalRecord {
  return {
    id: randomId(),
    tenantId,
    policyId: "conformance",
    action: "conformance.check",
    resource: { type: "conformance", id: "r1" },
    requesterId: "requester",
    input: '{"amount":1}',
    bindingHash: "0".repeat(64),
    status,
    createdAt: 1_000,
    expiresAt: 2_000,
  };
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const CHECKS: readonly { name: string; run: (store: ApprovalStore) => Promise<void> }[] = [
  {
    name: "get returns a created record",
    run: async (store) => {
      const record = sampleRecord("tenant_a");
      await store.create(record);
      const loaded = await store.get(record.id, "tenant_a");
      assert(loaded !== undefined, "record not found");
      for (const key of Object.keys(record) as (keyof ApprovalRecord)[]) {
        assert(JSON.stringify(loaded?.[key]) === JSON.stringify(record[key]), `field ${key} changed`);
      }
    },
  },
  {
    name: "get returns undefined for an unknown id",
    run: async (store) => {
      assert((await store.get(randomId(), "tenant_a")) === undefined, "expected undefined");
    },
  },
  {
    name: "get is scoped by tenant",
    run: async (store) => {
      const record = sampleRecord("tenant_a");
      await store.create(record);
      assert((await store.get(record.id, "tenant_b")) === undefined, "record visible from another tenant");
    },
  },
  {
    name: "create rejects a duplicate id",
    run: async (store) => {
      const record = sampleRecord("tenant_a");
      await store.create(record);
      let rejected = false;
      try {
        await store.create({ ...record, requesterId: "someone_else" });
      } catch {
        rejected = true;
      }
      assert(rejected, "duplicate create did not reject");
      assert((await store.get(record.id, "tenant_a"))?.requesterId === "requester", "duplicate create overwrote the record");
    },
  },
  {
    name: "transition applies the new status and update",
    run: async (store) => {
      const record = sampleRecord("tenant_a");
      await store.create(record);
      const changed = await store.transition(record.id, "tenant_a", "pending", "approved", {
        decidedBy: "approver",
        decidedAt: 1_500,
      });
      assert(changed, "transition resolved false");
      const loaded = await store.get(record.id, "tenant_a");
      assert(loaded?.status === "approved", "status not changed");
      assert(loaded?.decidedBy === "approver" && loaded.decidedAt === 1_500, "update not applied");
      assert(loaded?.bindingHash === record.bindingHash, "bindingHash changed");
    },
  },
  {
    name: "transition from the wrong status changes nothing",
    run: async (store) => {
      const record = sampleRecord("tenant_a");
      await store.create(record);
      assert(!(await store.transition(record.id, "tenant_a", "approved", "consumed", { consumedAt: 1 })), "resolved true");
      assert((await store.get(record.id, "tenant_a"))?.status === "pending", "status changed");
    },
  },
  {
    name: "transition is scoped by tenant",
    run: async (store) => {
      const record = sampleRecord("tenant_a");
      await store.create(record);
      assert(!(await store.transition(record.id, "tenant_b", "pending", "approved", {})), "resolved true");
      assert((await store.get(record.id, "tenant_a"))?.status === "pending", "status changed");
    },
  },
  {
    name: "concurrent transitions succeed exactly once",
    run: async (store) => {
      const record = sampleRecord("tenant_a", "approved");
      await store.create(record);
      const results = await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          store.transition(record.id, "tenant_a", "approved", "consumed", { consumedAt: index }),
        ),
      );
      assert(results.filter(Boolean).length === 1, `${String(results.filter(Boolean).length)} transitions succeeded`);
    },
  },
];

/**
 * Checks that an {@link ApprovalStore} meets the contract the guard relies
 * on: tenant scoping, duplicate rejection, and atomic compare-and-set
 * transitions. Each check gets a fresh store from `createStore`. Resolves if
 * every check passes; otherwise rejects with an error listing the failures.
 *
 * ```ts
 * it("meets the approval store contract", async () => {
 *   await verifyApprovalStore(() => new PostgresApprovalStore(testPool));
 * });
 * ```
 *
 * Passing these checks does not prove a store is correct under every
 * concurrency pattern; it catches the common mistakes.
 */
export async function verifyApprovalStore(createStore: () => ApprovalStore | Promise<ApprovalStore>): Promise<void> {
  const failures: string[] = [];
  for (const check of CHECKS) {
    try {
      await check.run(await createStore());
    } catch (error) {
      failures.push(`- ${check.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`agent-fence: the approval store failed ${String(failures.length)} check(s):\n${failures.join("\n")}`);
  }
}
