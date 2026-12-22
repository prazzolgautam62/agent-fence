import { matchesAction } from "./action.js";
import { runCondition } from "./conditions.js";
import { compileOptions, type CompiledOptions, type CompiledPolicy } from "./config.js";
import { ConditionError } from "./errors.js";
import { parseRequest, type KnownFields, type ParsedRequest, type ParsedRequestData } from "./request.js";
import { buildConditionContext } from "./snapshot.js";
import type {
  AuthorizationRequest,
  ConditionContext,
  Decision,
  PermissionEngine,
  PermissionEngineOptions,
  ReasonCode,
} from "./types.js";

type DenyReason = Extract<
  ReasonCode,
  | "no_matching_policy"
  | "invalid_request"
  | "missing_principal"
  | "missing_tenant"
  | "tenant_mismatch"
  | "policy_error"
>;

function denyDecision(reason: DenyReason): Decision {
  return Object.freeze({ effect: "deny", reason });
}

const DENY: Readonly<Record<DenyReason, Decision>> = Object.freeze({
  no_matching_policy: denyDecision("no_matching_policy"),
  invalid_request: denyDecision("invalid_request"),
  missing_principal: denyDecision("missing_principal"),
  missing_tenant: denyDecision("missing_tenant"),
  tenant_mismatch: denyDecision("tenant_mismatch"),
  policy_error: denyDecision("policy_error"),
});

function sharesRole(policyRoles: ReadonlySet<string>, principalRoles: ReadonlySet<string>): boolean {
  for (const role of principalRoles) {
    if (policyRoles.has(role)) return true;
  }
  return false;
}

function appliesTo(policy: CompiledPolicy, request: ParsedRequestData): boolean {
  return (
    matchesAction(policy.matcher, request.action) &&
    (policy.roles === undefined || sharesRole(policy.roles, request.roles))
  );
}

function report(options: CompiledOptions, error: ConditionError): void {
  const handler = options.onConditionError;
  if (handler === undefined) return;
  try {
    const result = handler(error);
    // An async handler that rejects must not become an unhandled rejection.
    if (result instanceof Promise) result.catch(() => undefined);
  } catch {
    // A failing logger must not change the decision.
  }
}

/** Thrown internally when the condition context cannot be built. */
class InvalidContextError extends Error {}

/** A decision plus the validated request fields, when the request was valid. */
export interface Evaluation {
  readonly decision: Decision;
  readonly data: ParsedRequestData | undefined;
  /** For rejected requests: the fields that were valid, for audit records. */
  readonly known: Readonly<KnownFields>;
}

/**
 * Validates and evaluates a request. The request is parsed synchronously,
 * before the first `await`, so later changes by the caller have no effect.
 */
export function evaluateRequest(options: CompiledOptions, request: unknown): Promise<Evaluation> {
  let parsed: ParsedRequest;
  try {
    parsed = parseRequest(request, options.globalResourceTypes);
  } catch {
    // Throwing getters or proxies in the request: fail closed.
    return Promise.resolve({ decision: DENY.invalid_request, data: undefined, known: {} });
  }
  if (!parsed.ok) return Promise.resolve({ decision: DENY[parsed.reason], data: undefined, known: parsed.known });
  const data = parsed;
  return evaluatePolicies(options, data).then(
    (decision) => ({ decision, data, known: {} }),
    /* v8 ignore next -- defense in depth; evaluatePolicies() is not expected to reject */
    () => ({ decision: DENY.policy_error, data, known: {} }),
  );
}

async function evaluatePolicies(options: CompiledOptions, parsed: ParsedRequestData): Promise<Decision> {
  // Built at most once, and only if a condition needs it. The first build
  // happens before the first await, so the caller cannot change the request
  // in between.
  let context: ConditionContext | undefined;
  const getContext = (): ConditionContext => {
    if (context === undefined) {
      try {
        context = buildConditionContext(parsed);
      } catch {
        throw new InvalidContextError();
      }
    }
    return context;
  };

  for (const group of options.groups) {
    // Buckets are [deny, require_approval, allow]: the first policy that
    // matches is the strongest one in this priority group.
    for (const bucket of group.buckets) {
      for (const policy of bucket) {
        if (!appliesTo(policy, parsed)) continue;
        if (policy.when !== undefined) {
          let matched: boolean;
          try {
            matched = await runCondition(
              policy.id,
              policy.when,
              getContext(),
              options.conditionTimeoutMs,
            );
          } catch (error) {
            if (error instanceof InvalidContextError) return DENY.invalid_request;
            /* v8 ignore next -- runCondition only throws ConditionError */
            if (error instanceof ConditionError) report(options, error);
            return policy.errorDecision;
          }
          if (!matched) continue;
        }
        return policy.decision;
      }
    }
  }
  return DENY.no_matching_policy;
}

/**
 * Creates a permission engine from a list of policies.
 *
 * Evaluation order for each request:
 *
 * 1. Validate the request (action, principal, resource). Problems deny with
 *    `invalid_request`, `missing_principal`, or `missing_tenant`.
 * 2. Check tenant isolation before any policy: a resource in another tenant
 *    denies with `tenant_mismatch`.
 * 3. Go through priority groups, highest first. In each group, try deny
 *    policies, then require_approval, then allow, each in declaration order.
 *    A policy matches if its action and roles match and its condition (if
 *    any) returns `true`. The first match decides.
 * 4. A condition that throws, rejects, times out, or returns a non-boolean
 *    denies with `policy_error`.
 * 5. No match denies with `no_matching_policy`.
 *
 * @throws ConfigurationError if the options or any policy are malformed.
 */
export function createPermissionEngine(options: PermissionEngineOptions): PermissionEngine {
  const compiled = compileOptions(options);

  const engine: PermissionEngine = Object.freeze({
    authorize(request: AuthorizationRequest): Promise<Decision> {
      return evaluateRequest(compiled, request).then((evaluation) => evaluation.decision);
    },
  });
  engines.set(engine, compiled);
  return engine;
}

const engines = new WeakMap<object, CompiledOptions>();

/** The compiled options of an engine made by {@link createPermissionEngine}. */
export function compiledOptionsOf(engine: unknown): CompiledOptions | undefined {
  // WeakMap#get returns undefined for keys that are not objects.
  return engines.get(engine as object);
}
