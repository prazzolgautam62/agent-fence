export { createPermissionEngine } from "./engine.js";
export { toPublicDecision } from "./decision.js";
export { ConfigurationError, type ConfigurationErrorDetails } from "./errors.js";
export { MAX_ACTION_LENGTH } from "./action.js";
export type {
  AuthorizationRequest,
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
