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
 * | `policy_error` | deny | Evaluation failed unexpectedly. |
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
}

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
