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
