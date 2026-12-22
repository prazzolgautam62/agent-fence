import type { ConditionError } from "./errors.js";

/**
 * The outcome of an authorization decision.
 *
 * - `allow`: the action may run now.
 * - `deny`: the action must not run.
 * - `require_approval`: the action must not run until a trusted person
 *   approves it. It never means approval has been granted.
 */
export type Effect = "allow" | "deny" | "require_approval";

/**
 * Stable, machine-readable reasons for a decision.
 *
 * These codes are safe to return to untrusted callers (including the model).
 * New codes may be added in minor releases; existing codes are not renamed
 * or removed outside a major release.
 *
 * | Code | Effect | Meaning |
 * |---|---|---|
 * | `allowed_by_policy` | allow | An allow policy matched and nothing stronger did. |
 * | `approval_required` | require_approval | A require_approval policy matched and no deny policy did. |
 * | `denied_by_policy` | deny | A deny policy matched. |
 * | `no_matching_policy` | deny | No policy matched the action and the principal's roles. |
 * | `invalid_request` | deny | The request is malformed (bad action, resource, or roles). |
 * | `missing_principal` | deny | The principal or its id is missing. |
 * | `missing_tenant` | deny | The principal's or the resource's tenant is missing. |
 * | `tenant_mismatch` | deny | The resource belongs to another tenant. |
 * | `policy_error` | deny | A condition failed, or evaluation failed unexpectedly. |
 *
 * Codes returned only by a guard (`createGuard`: approvals and guarded execution):
 *
 * | Code | Effect | Meaning |
 * |---|---|---|
 * | `allowed_by_approval` | allow | A valid approval for this exact call was used. |
 * | `invalid_input` | deny | `input` is not plain JSON data, so it cannot be bound to an approval. |
 * | `approval_missing` | require_approval | No approval id was given, or none exists in this tenant. |
 * | `approval_pending` | require_approval | The approval has not been decided yet. |
 * | `approval_expired` | require_approval | The approval expired. Request a new one. |
 * | `approval_rejected` | deny | An approver rejected the request. |
 * | `approval_cancelled` | deny | The approval was cancelled. |
 * | `approval_consumed` | deny | The approval was already used. Approvals are single-use. |
 * | `approval_binding_mismatch` | deny | The approval was granted for a different call (input, action, resource, principal, or policy). |
 * | `approval_not_pending` | deny | The approval was already decided, so it cannot be decided again. |
 * | `approval_self_forbidden` | deny | The requester cannot approve their own request. |
 * | `approver_not_authorized` | deny | The approver lacks every approver role of the policy. |
 * | `audit_failed` | deny | The audit sink failed, so nothing ran. |
 */
export type ReasonCode =
  | "allowed_by_policy"
  | "denied_by_policy"
  | "approval_required"
  | "no_matching_policy"
  | "invalid_request"
  | "missing_principal"
  | "missing_tenant"
  | "tenant_mismatch"
  | "policy_error"
  | "allowed_by_approval"
  | "invalid_input"
  | "approval_missing"
  | "approval_pending"
  | "approval_expired"
  | "approval_rejected"
  | "approval_cancelled"
  | "approval_consumed"
  | "approval_binding_mismatch"
  | "approval_not_pending"
  | "approval_self_forbidden"
  | "approver_not_authorized"
  | "audit_failed";

/**
 * The authenticated identity requesting an action.
 *
 * Build this on the server from your own session or auth system. Never take
 * it from model output or tool arguments. Only own properties of a plain
 * object are read; inherited or prototype getters are ignored.
 */
export interface Principal {
  readonly id: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly attributes?: Readonly<Record<string, unknown>>;
}

/**
 * The thing an action affects, as loaded by your server.
 */
export interface Resource {
  readonly type: string;
  readonly id: string;
  /**
   * The tenant that owns the resource. Required unless `type` is listed in
   * {@link PermissionEngineOptions.globalResourceTypes}.
   */
  readonly tenantId?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

/**
 * A request to perform an action.
 *
 * `principal` and `resource` are trusted: they come from your server.
 * `input` is untrusted: it usually comes from the model's tool arguments, and
 * the engine never reads it when making a decision.
 */
export interface AuthorizationRequest<TInput = unknown> {
  /** Lowercase, dot-separated action name, for example `employee.read`. */
  readonly action: string;
  readonly principal: Principal;
  readonly resource: Resource;
  readonly input?: TInput;
}

/**
 * A rule that grants, denies, or gates an action for a set of roles.
 */
export interface Policy {
  /** Unique, stable identifier. Appears in decisions and audit records. */
  readonly id: string;
  /**
   * The action this policy covers:
   * - an exact action such as `employee.read`
   * - a prefix wildcard such as `employee.*`, which matches `employee.read`
   *   and `employee.salary.read` but not `employee`
   * - `*`, which matches every action
   */
  readonly action: string;
  readonly effect: Effect;
  /** Roles this policy applies to. Use `"*"` to match any valid principal. */
  readonly roles: readonly string[] | "*";
  /**
   * Integer priority (default `0`). The highest-priority group that has a
   * matching policy decides; within that group, deny > require_approval >
   * allow. Tenant isolation is checked before any policy, whatever its priority.
   */
  readonly priority?: number;
  /**
   * Optional condition. The policy matches only if the action and roles match
   * **and** the condition returns `true` (or a promise of `true`).
   *
   * - `false` means the policy does not match.
   * - Any other value, a thrown error, a rejected promise, or a timeout
   *   denies the whole request with `policy_error`.
   */
  readonly when?: Condition;
  /**
   * Who may approve requests gated by this policy, and for how long an
   * approval stays valid. Allowed only on `require_approval` policies, and
   * required on every one of them when the engine is used with `createGuard`.
   */
  readonly approval?: ApprovalSettings;
}

export interface ApprovalSettings {
  /**
   * Roles allowed to approve or reject. An approver needs at least one of
   * them, must be in the same tenant, and can never be the requester.
   */
  readonly approverRoles: readonly string[];
  /** How long a request stays valid, in milliseconds, from when it is created. Default: 24 hours. */
  readonly ttlMs?: number;
}

/**
 * The data a {@link Condition} can inspect. Every object in it is a frozen
 * deep copy made for this request, so a condition can neither change your
 * objects nor see them change while it runs.
 */
export interface ConditionContext {
  readonly action: string;
  /** Trusted: built by your server. */
  readonly principal: Principal;
  /** Trusted: loaded by your server. */
  readonly resource: Resource;
  /**
   * **Untrusted**: usually the model's tool arguments. Safe for limits such as
   * "amount is at most 500"; never use it to decide who someone is.
   */
  readonly input: unknown;
}

/**
 * A policy condition. Return exactly `true` to match. May be async; async
 * conditions are subject to {@link PermissionEngineOptions.conditionTimeoutMs}.
 */
export type Condition = (context: ConditionContext) => boolean | Promise<boolean>;

/**
 * The result of an authorization check.
 */
export interface Decision {
  readonly effect: Effect;
  readonly reason: ReasonCode;
  /**
   * The policy that produced this decision, if any. Internal: use
   * {@link toPublicDecision} before showing a decision to untrusted callers.
   */
  readonly policyId?: string;
}

/**
 * The part of a decision that is safe to show to untrusted callers,
 * including the model.
 */
export interface PublicDecision {
  readonly effect: Effect;
  readonly reason: ReasonCode;
}

export interface PermissionEngineOptions {
  readonly policies: readonly Policy[];
  /**
   * Resource types that no tenant owns (for example, a public product
   * catalog). Resources of these types may omit `tenantId`. If they do
   * include one, it must still match the principal's tenant.
   */
  readonly globalResourceTypes?: readonly string[];
  /**
   * How long an async condition may run before the request is denied with
   * `policy_error`. Default: 2000 ms. A timed-out condition keeps running in
   * the background, but its result is ignored.
   */
  readonly conditionTimeoutMs?: number;
  /**
   * Called when a condition throws, rejects, times out, or returns a
   * non-boolean. The request is denied either way; use this to log the
   * problem. It may be async. Errors it throws or rejects with are ignored.
   */
  readonly onConditionError?: (error: ConditionError) => unknown;
}

export interface PermissionEngine {
  /**
   * Decides whether a request may proceed. Never throws and never rejects:
   * a malformed request resolves to a `deny` decision (fail closed).
   *
   * Does not use `this`, so it is safe to pass around on its own.
   */
  readonly authorize: (request: AuthorizationRequest) => Promise<Decision>;
}
