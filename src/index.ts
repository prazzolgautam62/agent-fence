export { createPermissionEngine } from "./engine.js";
export { createGuard } from "./guard.js";
export {
  guardToolCall,
  type ToolCallBlocked,
  type ToolCallOptions,
  type ToolCallOutcome,
} from "./tool-call.js";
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
  ApprovalActionResult,
  ApprovalRecord,
  ApprovalStatus,
  ApprovalStore,
  ApprovalUpdate,
  AuditEvent,
  AuditEventType,
  AuditOperation,
  AuditSink,
  CancelApprovalOptions,
  DecideApprovalOptions,
  DeepReadonly,
  ExecuteOptions,
  ExecuteResult,
  Guard,
  GuardOptions,
  RequestApprovalResult,
} from "./guard-types.js";
export type {
  ApprovalSettings,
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
