import type { AuthorizationRequest, Decision, Effect, PermissionEngine, Principal, ReasonCode } from "./types.js";

/**
 * The lifecycle of an approval:
 *
 * ```text
 * pending ──approve──▶ approved ──execute──▶ consumed
 *    │                    │
 *    ├──reject──▶ rejected│
 *    ├──cancel──▶ cancelled◀──cancel──┤
 *    └──time────▶ expired ◀───time────┘
 * ```
 *
 * `rejected`, `cancelled`, `expired`, and `consumed` are final.
 */
export type ApprovalStatus = "pending" | "approved" | "rejected" | "cancelled" | "expired" | "consumed";

/**
 * A stored approval request. The guard creates it; your {@link ApprovalStore}
 * persists it. Treat every field except `status` and the decision fields as
 * immutable.
 */
export interface ApprovalRecord {
  /** Random UUID. */
  readonly id: string;
  readonly tenantId: string;
  /** The `require_approval` policy that gated the request. */
  readonly policyId: string;
  readonly action: string;
  readonly resource: { readonly type: string; readonly id: string };
  /** The principal who asked. They can never approve it themselves. */
  readonly requesterId: string;
  /**
   * The request's input as canonical JSON (`"null"` when there was none), so
   * an approver can see exactly what they approve.
   */
  readonly input: string;
  /**
   * SHA-256 (hex) of the canonical JSON of the policy, tenant, principal,
   * action, resource, and input. Execution recomputes it from the request
   * being executed; any difference is `approval_binding_mismatch`.
   */
  readonly bindingHash: string;
  readonly status: ApprovalStatus;
  /** Milliseconds since the Unix epoch, from the guard's `now()`. */
  readonly createdAt: number;
  /** The approval is invalid at and after this time. */
  readonly expiresAt: number;
  /** Who approved, rejected, or cancelled it. */
  readonly decidedBy?: string;
  readonly decidedAt?: number;
  readonly consumedAt?: number;
}

/** Fields a status transition may set. */
export interface ApprovalUpdate {
  readonly decidedBy?: string;
  readonly decidedAt?: number;
  readonly consumedAt?: number;
}

/**
 * Durable storage for approvals. agent-fence ships no database driver: you
 * implement this on top of your own database. `createMemoryApprovalStore()`
 * from `@prazzol/agent-fence/testing` is a reference for tests.
 *
 * **Security contract.** Every method is scoped by `tenantId`: a record in
 * another tenant must look exactly like a missing one. `transition` must be
 * an atomic compare-and-set on `status`. Single-use approvals depend on it.
 * In SQL:
 *
 * ```sql
 * UPDATE approvals SET status = $to, consumed_at = $consumedAt
 *  WHERE id = $id AND tenant_id = $tenantId AND status = $from;
 * -- resolve true only if exactly one row changed
 * ```
 */
export interface ApprovalStore {
  /** Stores a new record. Reject if the id already exists. */
  readonly create: (record: ApprovalRecord) => Promise<void>;
  /** Returns the record with this id in this tenant, or `undefined`. */
  readonly get: (id: string, tenantId: string) => Promise<ApprovalRecord | undefined>;
  /**
   * Atomically changes the status from `from` to `to` and applies `update`.
   * Resolves `true` if it did, and `false` (changing nothing) if the record
   * does not exist in this tenant or its status is not `from`.
   */
  readonly transition: (
    id: string,
    tenantId: string,
    from: ApprovalStatus,
    to: ApprovalStatus,
    update: ApprovalUpdate,
  ) => Promise<boolean>;
}

export type AuditEventType =
  | "decision"
  | "approval.requested"
  | "approval.decided"
  | "approval.cancelled"
  | "approval.expired"
  | "execution.succeeded"
  | "execution.failed";

/** The guard operation that produced an audit event. */
export type AuditOperation = "execute" | "requestApproval" | "decideApproval" | "cancelApproval";

/**
 * A structured audit record. Raw input is never included: `inputHash` is the
 * SHA-256 of its canonical JSON. Fields that were unknown (for example, the
 * principal of a malformed request) are omitted.
 */
export interface AuditEvent {
  readonly eventId: string;
  readonly type: AuditEventType;
  readonly operation: AuditOperation;
  /** Milliseconds since the Unix epoch, from the guard's `now()`. */
  readonly time: number;
  readonly tenantId?: string;
  /** Who acted: the requester, or the approver for `approval.decided` and `approval.cancelled`. */
  readonly principalId?: string;
  readonly action?: string;
  readonly resource?: { readonly type: string; readonly id: string };
  /** For `decision` events. */
  readonly effect?: Effect;
  /** For `decision` events. */
  readonly reason?: ReasonCode;
  readonly policyId?: string;
  readonly approvalId?: string;
  readonly inputHash?: string;
  /** For `approval.decided` events. */
  readonly outcome?: "approved" | "rejected";
}

export interface AuditSink {
  /**
   * Records an event. If it throws or rejects before execution, the action
   * does not run (`audit_failed`). Failures of other events are passed to
   * `onAuditError`.
   */
  readonly write: (event: AuditEvent) => void | Promise<void>;
}

export interface GuardOptions {
  /** An engine created by `createPermissionEngine`. */
  readonly engine: PermissionEngine;
  /** Required when any policy has `effect: "require_approval"`. */
  readonly approvals?: ApprovalStore;
  readonly audit?: AuditSink;
  /** Receives audit failures that do not block anything. Errors it throws are ignored. */
  readonly onAuditError?: (error: unknown, event: AuditEvent) => unknown;
  /** Clock in milliseconds since the Unix epoch. Default: `Date.now`. */
  readonly now?: () => number;
  /** Id generator for approvals and audit events. Default: `crypto.randomUUID`. */
  readonly newId?: () => string;
}

/** Recursively readonly view of plain data. */
export type DeepReadonly<T> = T extends (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

export interface ExecuteOptions<TInput, TResult> {
  /** `principal` and `resource` are trusted; `input` is the untrusted tool arguments. */
  readonly request: AuthorizationRequest<TInput>;
  /** Required when the request needs approval. */
  readonly approvalId?: string;
  /**
   * The protected operation. Called at most once, only after authorization
   * (and, if needed, a valid approval) and a successful audit write. It
   * receives a deep-frozen copy of the input that was authorized, never the
   * caller's object.
   */
  readonly run: (input: DeepReadonly<TInput>) => TResult | Promise<TResult>;
}

export type ExecuteResult<TResult> =
  | {
      readonly status: "executed";
      readonly value: TResult;
      readonly decision: Decision;
      readonly approvalId?: string;
    }
  | { readonly status: "blocked"; readonly decision: Decision };

export type RequestApprovalResult =
  | {
      readonly status: "pending";
      readonly approvalId: string;
      readonly expiresAt: number;
      readonly decision: Decision;
    }
  /** The request is allowed without approval: call `execute` directly. */
  | { readonly status: "not_required"; readonly decision: Decision }
  | { readonly status: "denied"; readonly decision: Decision };

export interface DecideApprovalOptions {
  readonly approvalId: string;
  /** Trusted: from your server's session, never from the model. */
  readonly approver: Principal;
  readonly outcome: "approve" | "reject";
}

export interface CancelApprovalOptions {
  readonly approvalId: string;
  /** The requester, or anyone allowed to approve the request. */
  readonly principal: Principal;
}

export type ApprovalActionResult =
  | { readonly status: "approved" | "rejected" | "cancelled"; readonly approvalId: string }
  | { readonly status: "refused"; readonly decision: Decision };

/**
 * Guarded execution with durable, payload-bound approvals and audit events.
 * Every method reads trusted identity only from its arguments' `principal`
 * or `approver`, never from `input`.
 */
export interface Guard {
  /**
   * Re-authorizes the request and runs `run` only if it is allowed, or if it
   * needs approval and `approvalId` names a valid, unused approval for this
   * exact call. A `decision` audit event is written before `run`; if that
   * fails, `run` is not called. Rejects only if `run` throws (with its error)
   * or if the approval store fails.
   */
  readonly execute: <TResult, TInput = unknown>(
    options: ExecuteOptions<TInput, TResult>,
  ) => Promise<ExecuteResult<TResult>>;
  /** Creates a pending approval if, and only if, the request needs one. */
  readonly requestApproval: (request: AuthorizationRequest) => Promise<RequestApprovalResult>;
  /** Approves or rejects a pending request. */
  readonly decideApproval: (options: DecideApprovalOptions) => Promise<ApprovalActionResult>;
  /** Cancels a pending or approved, unused request. */
  readonly cancelApproval: (options: CancelApprovalOptions) => Promise<ApprovalActionResult>;
}
