import { matchesAction } from "./action.js";
import { compileOptions, type CompiledPolicy } from "./config.js";
import { parseRequest, type ParsedRequest } from "./request.js";
import type {
  AuthorizationRequest,
  Decision,
  Effect,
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

/** Higher rank wins: deny > require_approval > allow. */
const RANK: Readonly<Record<Effect, number>> = {
  allow: 1,
  require_approval: 2,
  deny: 3,
};

function sharesRole(policyRoles: ReadonlySet<string>, principalRoles: ReadonlySet<string>): boolean {
  for (const role of principalRoles) {
    if (policyRoles.has(role)) return true;
  }
  return false;
}

function selectPolicy(
  policies: readonly CompiledPolicy[],
  action: string,
  roles: ReadonlySet<string>,
): CompiledPolicy | undefined {
  let winner: CompiledPolicy | undefined;
  for (const policy of policies) {
    // Only a strictly stronger effect replaces the current winner, so among
    // equal effects the first policy in declaration order wins.
    if (winner !== undefined && RANK[policy.effect] <= RANK[winner.effect]) continue;
    if (!matchesAction(policy.matcher, action)) continue;
    if (policy.roles !== undefined && !sharesRole(policy.roles, roles)) continue;
    winner = policy;
    if (winner.effect === "deny") break;
  }
  return winner;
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
 * 3. Collect policies whose action matches and whose roles include one of the
 *    principal's roles (or are `"*"`).
 * 4. No match denies with `no_matching_policy`.
 * 5. Otherwise the strongest effect wins: deny > require_approval > allow.
 *    Among equal effects, the first policy in declaration order is reported.
 *
 * @throws ConfigurationError if the options or any policy are malformed.
 */
export function createPermissionEngine(options: PermissionEngineOptions): PermissionEngine {
  const { policies, globalResourceTypes } = compileOptions(options);

  function evaluate(request: unknown): Decision {
    let parsed: ParsedRequest;
    try {
      parsed = parseRequest(request, globalResourceTypes);
    } catch {
      // Throwing getters or proxies in the request: fail closed.
      return DENY.invalid_request;
    }
    if (!parsed.ok) return DENY[parsed.reason];
    return selectPolicy(policies, parsed.action, parsed.roles)?.decision ?? DENY.no_matching_policy;
  }

  return Object.freeze({
    authorize(request: AuthorizationRequest): Promise<Decision> {
      try {
        return Promise.resolve(evaluate(request));
      } catch {
        /* v8 ignore next -- defense in depth; evaluate() is not expected to throw */
        return Promise.resolve(DENY.policy_error);
      }
    },
  });
}
