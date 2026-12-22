/** Maximum length of an action name or action pattern. */
export const MAX_ACTION_LENGTH = 256;

const SEGMENT = "[a-z0-9_-]+";

/** `employee.read`, `payroll.run_monthly`: lowercase segments separated by dots. */
const ACTION = new RegExp(`^${SEGMENT}(?:\\.${SEGMENT})*$`);

/** An action, an action ending in `.*`, or `*` on its own. */
const ACTION_PATTERN = new RegExp(`^(?:\\*|${SEGMENT}(?:\\.${SEGMENT})*(?:\\.\\*)?)$`);

export function isValidAction(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_ACTION_LENGTH && ACTION.test(value);
}

export function isValidActionPattern(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= MAX_ACTION_LENGTH && ACTION_PATTERN.test(value)
  );
}

/** A compiled action pattern. */
export type ActionMatcher =
  | { readonly kind: "any" }
  | { readonly kind: "exact"; readonly action: string }
  | { readonly kind: "prefix"; readonly prefix: string };

/** Compiles a pattern that has already passed {@link isValidActionPattern}. */
export function compileActionPattern(pattern: string): ActionMatcher {
  if (pattern === "*") return { kind: "any" };
  if (pattern.endsWith(".*")) return { kind: "prefix", prefix: pattern.slice(0, -1) };
  return { kind: "exact", action: pattern };
}

/**
 * Checks a valid action against a compiled pattern. A prefix pattern
 * `employee.*` (stored as the prefix `employee.`) needs at least one more
 * segment after the dot, so it never matches `employee` itself.
 */
export function matchesAction(matcher: ActionMatcher, action: string): boolean {
  switch (matcher.kind) {
    case "any":
      return true;
    case "exact":
      return matcher.action === action;
    case "prefix":
      return action.length > matcher.prefix.length && action.startsWith(matcher.prefix);
  }
}
