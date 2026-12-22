import type { Decision, PermissionEngine, PermissionEngineOptions } from "./types.js";

const DENY_ALL: Decision = Object.freeze({
  effect: "deny",
  reason: "no_matching_policy",
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Creates a permission engine from a list of policies.
 *
 * Throws a `TypeError` at creation time if the options are malformed, so
 * configuration mistakes fail loudly at startup instead of at request time.
 *
 * @remarks
 * Pre-release (0.0.x): policy evaluation is not implemented yet. The engine
 * denies every request. Do not use it in production.
 */
export function createPermissionEngine(options: PermissionEngineOptions): PermissionEngine {
  const raw: unknown = options;
  if (!isRecord(raw) || !Array.isArray(raw["policies"])) {
    throw new TypeError("agent-fence: createPermissionEngine requires options.policies to be an array");
  }

  return Object.freeze({
    authorize: (): Promise<Decision> => Promise.resolve(DENY_ALL),
  });
}
