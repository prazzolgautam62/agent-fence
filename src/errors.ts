export interface ConfigurationErrorDetails {
  /** Zero-based index of the offending policy, if the error is about a policy. */
  readonly policyIndex?: number;
  /** Id of the offending policy, if it has a valid one. */
  readonly policyId?: string;
}

/**
 * Thrown by `createPermissionEngine` when its options or policies are
 * malformed. Configuration mistakes fail loudly at startup instead of
 * silently changing decisions at request time.
 */
export class ConfigurationError extends Error {
  override readonly name: string = "ConfigurationError";
  readonly policyIndex: number | undefined;
  readonly policyId: string | undefined;

  constructor(message: string, details: ConfigurationErrorDetails = {}) {
    super(`agent-fence: ${message}`);
    this.policyIndex = details.policyIndex;
    this.policyId = details.policyId;
  }
}

/** Why a condition failed. */
export type ConditionFailure = "threw" | "timeout" | "invalid_result";

/**
 * Describes a failed policy condition. Passed to
 * `PermissionEngineOptions.onConditionError`; never thrown to callers of
 * `authorize`, which deny with `policy_error` instead.
 */
export class ConditionError extends Error {
  override readonly name: string = "ConditionError";
  readonly policyId: string;
  readonly failure: ConditionFailure;

  constructor(policyId: string, failure: ConditionFailure, cause?: unknown) {
    const what =
      failure === "threw"
        ? "threw or rejected"
        : failure === "timeout"
          ? "timed out"
          : "returned a value other than true or false";
    super(`agent-fence: condition of policy "${policyId}" ${what}.`, { cause });
    this.policyId = policyId;
    this.failure = failure;
  }
}
