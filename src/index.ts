export { createPermissionEngine } from "./engine.js";
export { toPublicDecision } from "./decision.js";
export { isOwner } from "./conditions.js";
export {
  ConditionError,
  ConfigurationError,
  type ConditionFailure,
  type ConfigurationErrorDetails,
} from "./errors.js";
export { MAX_ACTION_LENGTH } from "./action.js";
export type {
  AuthorizationRequest,
  Condition,
  ConditionContext,
  Decision,
  Effect,
  PermissionEngine,
  PermissionEngineOptions,
  Policy,
  Principal,
  PublicDecision,
  ReasonCode,
  Resource,
} from "./types.js";
