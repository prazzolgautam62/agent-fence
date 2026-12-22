import type { Decision, PublicDecision } from "./types.js";

/**
 * Returns only the parts of a decision that are safe to show to untrusted
 * callers, including the model: the effect and the reason code. Internal
 * details such as the matching policy id are dropped.
 */
export function toPublicDecision(decision: Decision): PublicDecision {
  return Object.freeze({ effect: decision.effect, reason: decision.reason });
}
