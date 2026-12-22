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
  | "policy_error";

/**
 * The authenticated identity requesting an action.
 *
 * Build this on the server from your own session or auth system. Never take
 * it from model output or tool arguments.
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
  /** Required unless the resource type is explicitly configured as global. */
  readonly tenantId?: string;
  readonly attributes?: Readonly<Record<string, unknown>>;
}

/**
 * A request to perform an action.
 *
 * `principal` and `resource` are trusted (they come from your server).
 * `input` is untrusted (it usually comes from the model's tool arguments).
 */
export interface AuthorizationRequest<TInput = unknown> {
  readonly action: string;
  readonly principal: Principal;
  readonly resource: Resource;
  readonly input?: TInput;
}

/**
 * A rule that grants, denies, or gates an action for a set of roles.
 */
export interface Policy {
  /** Unique, stable identifier. Appears in audit records. */
  readonly id: string;
  /** An exact action name such as `employee.read`, or a prefix wildcard such as `employee.*`. */
  readonly action: string;
  readonly effect: Effect;
  /** Roles this policy applies to. Use `"*"` to match any authenticated principal. */
  readonly roles: readonly string[] | "*";
}

/**
 * The result of an authorization check.
 */
export interface Decision {
  readonly effect: Effect;
  readonly reason: ReasonCode;
  /** The policy that produced this decision, if any. Internal: do not show to untrusted callers. */
  readonly policyId?: string;
}

export interface PermissionEngineOptions {
  readonly policies: readonly Policy[];
}

export interface PermissionEngine {
  /**
   * Decides whether a request may proceed. Never throws for a malformed
   * request: it resolves to a `deny` decision instead (fail closed).
   */
  authorize(request: AuthorizationRequest): Promise<Decision>;
}
