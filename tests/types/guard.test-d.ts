import { describe, expectTypeOf, it } from "vitest";
import {
  createGuard,
  createPermissionEngine,
  type ApprovalActionResult,
  type ApprovalStore,
  type AuditEvent,
  type Decision,
  type ExecuteResult,
  type Guard,
  type RequestApprovalResult,
} from "../../src/index.js";
import {
  createMemoryApprovalStore,
  createMemoryAuditSink,
  fakePrincipal,
  verifyApprovalStore,
  type MemoryApprovalStore,
} from "../../src/testing/index.js";

const engine = createPermissionEngine({
  policies: [
    { id: "p", action: "a.b", effect: "require_approval", roles: ["r"], approval: { approverRoles: ["m"], ttlMs: 1 } },
  ],
});
const guard = createGuard({ engine, approvals: createMemoryApprovalStore(), audit: createMemoryAuditSink() });
const principal = fakePrincipal({ roles: ["r"] });
const resource = { type: "t", id: "1", tenantId: "tenant_test" };

describe("guard types", () => {
  it("createGuard returns a Guard", () => {
    expectTypeOf(createGuard).returns.toEqualTypeOf<Guard>();
  });

  it("infers the result type and gives run a deeply readonly input", async () => {
    const result = await guard.execute({
      request: { action: "a.b", principal, resource, input: { items: [{ qty: 1 }] } },
      run: (input) => {
        expectTypeOf(input).toEqualTypeOf<{ readonly items: readonly { readonly qty: number }[] }>();
        // @ts-expect-error the input passed to run is read-only
        input.items[0].qty = 2;
        return input.items.length;
      },
    });
    expectTypeOf(result).toEqualTypeOf<ExecuteResult<number>>();
    if (result.status === "executed") {
      expectTypeOf(result.value).toEqualTypeOf<number>();
    } else {
      expectTypeOf(result.decision).toEqualTypeOf<Decision>();
      // @ts-expect-error blocked results have no value
      expectTypeOf(result.value).toBeUnknown();
    }
  });

  it("unwraps async run results", async () => {
    const result = await guard.execute({ request: { action: "a.b", principal, resource }, run: () => Promise.resolve("x") });
    expectTypeOf(result).toEqualTypeOf<ExecuteResult<string>>();
  });

  it("types the approval operations", () => {
    expectTypeOf(guard.requestApproval).returns.resolves.toEqualTypeOf<RequestApprovalResult>();
    expectTypeOf(guard.decideApproval).returns.resolves.toEqualTypeOf<ApprovalActionResult>();
    expectTypeOf(guard.cancelApproval).returns.resolves.toEqualTypeOf<ApprovalActionResult>();
  });

  it("restricts outcomes to approve or reject", () => {
    // @ts-expect-error "maybe" is not an outcome
    void guard.decideApproval({ approvalId: "a", approver: principal, outcome: "maybe" });
  });

  it("requires an engine", () => {
    // @ts-expect-error engine is required
    createGuard({ approvals: createMemoryApprovalStore() });
  });

  it("checks approval settings at compile time", () => {
    createPermissionEngine({
      policies: [
        // @ts-expect-error approverRoles is required
        { id: "p", action: "a.b", effect: "require_approval", roles: ["r"], approval: { ttlMs: 5 } },
      ],
    });
  });

  it("exposes testing helpers with useful types", () => {
    expectTypeOf(createMemoryApprovalStore()).toEqualTypeOf<MemoryApprovalStore>();
    expectTypeOf(createMemoryApprovalStore()).toExtend<ApprovalStore>();
    expectTypeOf(createMemoryAuditSink().events()).toEqualTypeOf<readonly AuditEvent[]>();
    expectTypeOf(verifyApprovalStore).returns.resolves.toBeVoid();
  });
});
