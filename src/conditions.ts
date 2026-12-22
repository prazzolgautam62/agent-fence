import { ConditionError, ConfigurationError } from "./errors.js";
import { startTimer } from "./runtime.js";
import type { Condition, ConditionContext } from "./types.js";
import { isNonEmptyString } from "./util.js";

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function checkResult(policyId: string, result: unknown): boolean {
  if (typeof result !== "boolean") throw new ConditionError(policyId, "invalid_result");
  return result;
}

/**
 * Runs a condition. Resolves to `true` or `false`; rejects with a
 * {@link ConditionError} if the condition throws, rejects, times out, or
 * returns anything other than a boolean.
 */
export async function runCondition(
  policyId: string,
  condition: Condition,
  context: ConditionContext,
  timeoutMs: number,
): Promise<boolean> {
  let result: unknown;
  let thenable: boolean;
  try {
    result = condition(context);
    // Reading `then` runs code the condition controls (a getter), so it is
    // inside the try too.
    thenable = isThenable(result);
  } catch (error) {
    throw new ConditionError(policyId, "threw", error);
  }
  if (!thenable) return checkResult(policyId, result);

  const pending = Promise.resolve(result);
  // A condition that rejects after we stopped waiting must not become an
  // unhandled rejection.
  pending.catch(() => undefined);

  let cancelTimer: (() => void) | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    cancelTimer = startTimer(timeoutMs, () => {
      reject(new ConditionError(policyId, "timeout"));
    });
  });
  try {
    const settled = await Promise.race([
      pending.then(
        (value) => value,
        (error: unknown) => {
          throw new ConditionError(policyId, "threw", error);
        },
      ),
      timeout,
    ]);
    return checkResult(policyId, settled);
  } finally {
    cancelTimer?.();
  }
}

/**
 * A condition that matches when the resource's `attribute` (default
 * `ownerId`) equals the principal's id. A missing attribute does not match.
 *
 * ```ts
 * { id: "edit-own-ticket", action: "ticket.update", effect: "allow", roles: ["customer"], when: isOwner("customerId") }
 * ```
 */
export function isOwner(attribute = "ownerId"): Condition {
  if (!isNonEmptyString(attribute)) {
    throw new ConfigurationError("isOwner() requires a non-empty attribute name.");
  }
  return ({ principal, resource }) => {
    const attributes = resource.attributes;
    return (
      attributes !== undefined &&
      Object.hasOwn(attributes, attribute) &&
      attributes[attribute] === principal.id
    );
  };
}
