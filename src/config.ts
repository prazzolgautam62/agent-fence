import { compileActionPattern, isValidActionPattern, type ActionMatcher } from "./action.js";
import { ConfigurationError, type ConfigurationErrorDetails } from "./errors.js";
import type { Condition, Decision, Effect, PermissionEngineOptions, ReasonCode } from "./types.js";
import { isNonEmptyString, isRecord, own } from "./util.js";

/** A validated, frozen policy ready for evaluation. */
export interface CompiledPolicy {
  readonly id: string;
  readonly effect: Effect;
  readonly matcher: ActionMatcher;
  /** `undefined` means the policy applies to any valid principal (`roles: "*"`). */
  readonly roles: ReadonlySet<string> | undefined;
  readonly priority: number;
  readonly when: Condition | undefined;
  /** The decision returned when this policy wins. */
  readonly decision: Decision;
  /** The decision returned when this policy's condition fails. */
  readonly errorDecision: Decision;
}

/** Policies that share a priority, split by effect in evaluation order. */
export interface PriorityGroup {
  readonly priority: number;
  /** `[deny, require_approval, allow]`, each in declaration order. */
  readonly buckets: readonly (readonly CompiledPolicy[])[];
}

export interface CompiledOptions {
  /** Highest priority first. */
  readonly groups: readonly PriorityGroup[];
  readonly globalResourceTypes: ReadonlySet<string>;
  readonly conditionTimeoutMs: number;
  readonly onConditionError: NonNullable<PermissionEngineOptions["onConditionError"]> | undefined;
}

export const DEFAULT_CONDITION_TIMEOUT_MS = 2000;
/** The largest delay timers accept in every supported runtime. */
const MAX_TIMEOUT_MS = 2_147_483_647;

const OPTION_KEYS: ReadonlySet<string> = new Set([
  "policies",
  "globalResourceTypes",
  "conditionTimeoutMs",
  "onConditionError",
]);
const POLICY_KEYS: ReadonlySet<string> = new Set(["id", "action", "effect", "roles", "priority", "when"]);
const EFFECT_ORDER: readonly Effect[] = ["deny", "require_approval", "allow"];
const EFFECTS: ReadonlySet<string> = new Set<Effect>(["allow", "deny", "require_approval"]);

const REASON_FOR_EFFECT: Readonly<Record<Effect, ReasonCode>> = {
  allow: "allowed_by_policy",
  deny: "denied_by_policy",
  require_approval: "approval_required",
};

function describeValue(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : `(${value === null ? "null" : typeof value})`;
}

function isEffect(value: unknown): value is Effect {
  return typeof value === "string" && EFFECTS.has(value);
}

/**
 * Validates engine options and compiles them into an immutable snapshot.
 * Later changes to the caller's objects do not affect the engine.
 *
 * @throws ConfigurationError on the first problem found.
 */
export function compileOptions(options: unknown): CompiledOptions {
  if (!isRecord(options)) {
    throw new ConfigurationError("createPermissionEngine requires an options object.");
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.has(key)) {
      throw new ConfigurationError(
        `Unknown option "${key}". Supported options: ${[...OPTION_KEYS].join(", ")}.`,
      );
    }
  }

  const policies = own(options, "policies");
  if (!Array.isArray(policies)) {
    throw new ConfigurationError('Option "policies" must be an array (it may be empty).');
  }
  const list: readonly unknown[] = policies;
  const seenIds = new Set<string>();
  const compiled: CompiledPolicy[] = [];
  for (let index = 0; index < list.length; index++) {
    compiled.push(compilePolicy(list[index], index, seenIds));
  }

  return Object.freeze({
    groups: groupByPriority(compiled),
    globalResourceTypes: compileGlobalResourceTypes(own(options, "globalResourceTypes")),
    conditionTimeoutMs: compileTimeout(own(options, "conditionTimeoutMs")),
    onConditionError: compileErrorHandler(own(options, "onConditionError")),
  });
}

function groupByPriority(policies: readonly CompiledPolicy[]): readonly PriorityGroup[] {
  const priorities = [...new Set(policies.map((policy) => policy.priority))].sort((a, b) => b - a);
  return Object.freeze(
    priorities.map((priority) =>
      Object.freeze({
        priority,
        buckets: Object.freeze(
          EFFECT_ORDER.map((effect) =>
            Object.freeze(
              policies.filter((policy) => policy.priority === priority && policy.effect === effect),
            ),
          ),
        ),
      }),
    ),
  );
}

function compileTimeout(value: unknown): number {
  if (value === undefined) return DEFAULT_CONDITION_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new ConfigurationError(
      `Option "conditionTimeoutMs" must be a number greater than 0 and at most ${String(MAX_TIMEOUT_MS)}.`,
    );
  }
  return value;
}

function compileErrorHandler(value: unknown): CompiledOptions["onConditionError"] {
  if (value === undefined) return undefined;
  if (typeof value !== "function") {
    throw new ConfigurationError('Option "onConditionError" must be a function.');
  }
  return value as NonNullable<CompiledOptions["onConditionError"]>;
}

function compilePolicy(value: unknown, index: number, seenIds: Set<string>): CompiledPolicy {
  if (!isRecord(value)) {
    throw new ConfigurationError(`Policy at index ${String(index)} must be an object.`, {
      policyIndex: index,
    });
  }

  const id = own(value, "id");
  if (!isNonEmptyString(id)) {
    throw new ConfigurationError(
      `Policy at index ${String(index)} needs a non-empty string "id".`,
      { policyIndex: index },
    );
  }
  const details: ConfigurationErrorDetails = { policyIndex: index, policyId: id };
  const label = `Policy "${id}" (index ${String(index)})`;

  for (const key of Object.keys(value)) {
    if (!POLICY_KEYS.has(key)) {
      throw new ConfigurationError(
        `${label}: unknown key "${key}". This version supports only ${[...POLICY_KEYS].join(", ")}. ` +
          "Unknown keys are rejected so that a restriction you expect never silently does nothing.",
        details,
      );
    }
  }

  if (seenIds.has(id)) {
    throw new ConfigurationError(`${label}: duplicate id. Policy ids must be unique.`, details);
  }
  seenIds.add(id);

  const action = own(value, "action");
  if (!isValidActionPattern(action)) {
    throw new ConfigurationError(
      `${label}: invalid action ${describeValue(action)}. ` +
        'Use lowercase dot-separated segments (a-z, 0-9, "_", "-"), optionally ending in ".*", or "*" alone.',
      details,
    );
  }

  const effect = own(value, "effect");
  if (!isEffect(effect)) {
    throw new ConfigurationError(
      `${label}: "effect" must be "allow", "deny", or "require_approval".`,
      details,
    );
  }

  const roles = compileRoles(own(value, "roles"), label, details);

  const rawPriority = own(value, "priority");
  const priority = rawPriority === undefined ? 0 : rawPriority;
  if (typeof priority !== "number" || !Number.isSafeInteger(priority)) {
    throw new ConfigurationError(`${label}: "priority" must be an integer.`, details);
  }

  const when = own(value, "when");
  if (when !== undefined && typeof when !== "function") {
    throw new ConfigurationError(`${label}: "when" must be a function.`, details);
  }

  return Object.freeze({
    id,
    effect,
    matcher: Object.freeze(compileActionPattern(action)),
    roles,
    // Normalize -0 so it groups with 0.
    priority: priority === 0 ? 0 : priority,
    when: when as Condition | undefined,
    decision: Object.freeze({ effect, reason: REASON_FOR_EFFECT[effect], policyId: id }),
    errorDecision: Object.freeze({ effect: "deny", reason: "policy_error", policyId: id }),
  });
}

function compileRoles(
  value: unknown,
  label: string,
  details: ConfigurationErrorDetails,
): ReadonlySet<string> | undefined {
  if (value === "*") return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new ConfigurationError(
      `${label}: "roles" must be "*" or a non-empty array of role names.`,
      details,
    );
  }
  const list: readonly unknown[] = value;
  const roles = new Set<string>();
  for (const role of list) {
    if (!isNonEmptyString(role)) {
      throw new ConfigurationError(`${label}: every role must be a non-empty string.`, details);
    }
    if (role === "*") {
      throw new ConfigurationError(
        `${label}: use roles: "*" (not inside an array) to match any principal.`,
        details,
      );
    }
    roles.add(role);
  }
  return roles;
}

function compileGlobalResourceTypes(value: unknown): ReadonlySet<string> {
  if (value === undefined) return new Set();
  if (!Array.isArray(value)) {
    throw new ConfigurationError('Option "globalResourceTypes" must be an array of strings.');
  }
  const list: readonly unknown[] = value;
  const types = new Set<string>();
  for (const type of list) {
    if (!isNonEmptyString(type)) {
      throw new ConfigurationError(
        'Option "globalResourceTypes" must contain only non-empty strings.',
      );
    }
    types.add(type);
  }
  return types;
}
