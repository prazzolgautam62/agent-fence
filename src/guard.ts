import { canonicalize } from "./canonical-json.js";
import type { CompiledOptions, CompiledPolicy } from "./config.js";
import { compiledOptionsOf, evaluateRequest } from "./engine.js";
import { ConfigurationError } from "./errors.js";
import type {
  ApprovalActionResult,
  ApprovalRecord,
  ApprovalStatus,
  ApprovalStore,
  AuditEvent,
  AuditOperation,
  AuditSink,
  CancelApprovalOptions,
  DecideApprovalOptions,
  ExecuteOptions,
  ExecuteResult,
  Guard,
  GuardOptions,
  RequestApprovalResult,
} from "./guard-types.js";
import {
  parsePrincipal,
  parseRequest,
  type KnownFields,
  type ParsedPrincipal,
  type ParsedRequestData,
} from "./request.js";
import { randomId, sha256Hex } from "./runtime.js";
import { deepFreeze } from "./snapshot.js";
import type { AuthorizationRequest, Decision, ReasonCode } from "./types.js";
import { isNonEmptyString, isRecord, own } from "./util.js";

const GUARD_KEYS: ReadonlySet<string> = new Set(["engine", "approvals", "audit", "onAuditError", "now", "newId"]);
const STATUSES: ReadonlySet<string> = new Set<ApprovalStatus>([
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "expired",
  "consumed",
]);
/** Version of the binding-hash format. Bumping it invalidates every outstanding approval. */
const BINDING_VERSION = 1;

interface GuardContext {
  readonly options: CompiledOptions;
  readonly store: ApprovalStore | undefined;
  readonly sink: AuditSink | undefined;
  readonly onAuditError: GuardOptions["onAuditError"];
  readonly now: () => number;
  readonly newId: () => string;
}

function decision(effect: Decision["effect"], reason: ReasonCode, policyId?: string): Decision {
  return Object.freeze(policyId === undefined ? { effect, reason } : { effect, reason, policyId });
}

const deny = (reason: ReasonCode, policyId?: string): Decision => decision("deny", reason, policyId);
/** Not runnable yet, but a valid approval could make it runnable. */
const gate = (reason: ReasonCode, policyId?: string): Decision => decision("require_approval", reason, policyId);

/** Copies an object without its `undefined` fields. */
function defined<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

// ---------------------------------------------------------------------------
// Options

function optionalFunction(options: object, key: string): ((...args: never[]) => unknown) | undefined {
  const value = own(options, key);
  if (value === undefined) return undefined;
  if (typeof value !== "function") throw new ConfigurationError(`Guard option "${key}" must be a function.`);
  return value as (...args: never[]) => unknown;
}

function compileStore(value: unknown): ApprovalStore | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    typeof own(value, "create") !== "function" ||
    typeof own(value, "get") !== "function" ||
    typeof own(value, "transition") !== "function"
  ) {
    throw new ConfigurationError('Guard option "approvals" must have create, get, and transition functions.');
  }
  return value as ApprovalStore;
}

function compileSink(value: unknown): AuditSink | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof own(value, "write") !== "function") {
    throw new ConfigurationError('Guard option "audit" must have a write function.');
  }
  return value as AuditSink;
}

function compileGuardOptions(options: unknown): GuardContext {
  if (!isRecord(options)) throw new ConfigurationError("createGuard requires an options object.");
  for (const key of Object.keys(options)) {
    if (!GUARD_KEYS.has(key)) {
      throw new ConfigurationError(`Unknown guard option "${key}". Supported options: ${[...GUARD_KEYS].join(", ")}.`);
    }
  }
  const compiled = compiledOptionsOf(own(options, "engine"));
  if (compiled === undefined) {
    throw new ConfigurationError('Guard option "engine" must be an engine created by createPermissionEngine.');
  }
  const store = compileStore(own(options, "approvals"));
  for (const policy of compiled.policiesById.values()) {
    if (policy.effect !== "require_approval") continue;
    if (policy.approval === undefined) {
      throw new ConfigurationError(
        `Policy "${policy.id}" requires approval but has no "approval" settings. ` +
          "Add approval: { approverRoles: [...] } so the guard knows who may approve.",
        { policyId: policy.id },
      );
    }
    if (store === undefined) {
      throw new ConfigurationError(
        `Policy "${policy.id}" requires approval, so the guard needs an "approvals" store.`,
        { policyId: policy.id },
      );
    }
  }

  const now = optionalFunction(options, "now") as (() => number) | undefined;
  const newId = optionalFunction(options, "newId") as (() => string) | undefined;
  return Object.freeze({
    options: compiled,
    store,
    sink: compileSink(own(options, "audit")),
    onAuditError: optionalFunction(options, "onAuditError") as GuardOptions["onAuditError"],
    now: () => {
      const time = now === undefined ? Date.now() : now();
      if (typeof time !== "number" || !Number.isFinite(time)) {
        throw new TypeError('agent-fence: the guard\'s "now" option must return a finite number.');
      }
      return time;
    },
    newId: () => {
      const id = newId === undefined ? randomId() : newId();
      if (!isNonEmptyString(id)) {
        throw new TypeError('agent-fence: the guard\'s "newId" option must return a non-empty string.');
      }
      return id;
    },
  });
}

// ---------------------------------------------------------------------------
// Audit

type AuditFields = Omit<AuditEvent, "eventId" | "time" | "type" | "operation">;

/**
 * Writes an audit event. Returns `false` if the sink failed. Every failure is
 * also passed to `onAuditError`.
 */
async function emit(
  context: GuardContext,
  type: AuditEvent["type"],
  operation: AuditOperation,
  fields: AuditFields,
): Promise<boolean> {
  const sink = context.sink;
  if (sink === undefined) return true;
  const event = Object.freeze({
    eventId: context.newId(),
    type,
    operation,
    time: context.now(),
    ...defined(fields),
  }) as AuditEvent;
  try {
    await sink.write(event);
    return true;
  } catch (error) {
    try {
      const result = context.onAuditError?.(error, event);
      if (result instanceof Promise) result.catch(() => undefined);
    } catch {
      // A failing error handler must not change the outcome.
    }
    return false;
  }
}

function requestFields(prepared: Pick<Prepared, "data" | "known">): AuditFields {
  const { data, known } = prepared;
  if (data === undefined) {
    // A rejected request: record whatever was valid, such as who tried a cross-tenant access.
    return defined({
      tenantId: known.principalTenant,
      principalId: known.principalId,
      action: known.action,
      resource:
        known.resourceType === undefined || known.resourceId === undefined
          ? undefined
          : Object.freeze({ type: known.resourceType, id: known.resourceId }),
    });
  }
  return {
    tenantId: data.principalTenant,
    principalId: data.principalId,
    action: data.action,
    resource: Object.freeze({ type: data.resourceType, id: data.resourceId }),
  };
}

function recordFields(record: ApprovalRecord, actor: string): AuditFields {
  return {
    tenantId: record.tenantId,
    principalId: actor,
    action: record.action,
    resource: Object.freeze({ type: record.resource.type, id: record.resource.id }),
    policyId: record.policyId,
    approvalId: record.id,
  };
}

// ---------------------------------------------------------------------------
// Requests and binding

interface Prepared {
  readonly decision: Decision;
  readonly data: ParsedRequestData | undefined;
  readonly known: Readonly<KnownFields>;
  /** Frozen plain-JSON copy of the input, or `undefined` if there was none. */
  readonly input: unknown;
  /** Canonical JSON of the input (`"null"` if there was none); `undefined` if it was not JSON data. */
  readonly canonicalInput: string | undefined;
}

/**
 * Reads the request once, snapshots its input as canonical JSON, and
 * authorizes the snapshot. Conditions and `run` see the same frozen input.
 */
async function prepare(context: GuardContext, request: unknown): Promise<Prepared> {
  const invalid: Prepared = {
    decision: deny("invalid_request"),
    data: undefined,
    known: {},
    input: undefined,
    canonicalInput: undefined,
  };
  if (!isRecord(request)) return invalid;
  let fields: { action: unknown; principal: unknown; resource: unknown };
  let rawInput: unknown;
  try {
    fields = { action: own(request, "action"), principal: own(request, "principal"), resource: own(request, "resource") };
    rawInput = own(request, "input");
  } catch {
    return invalid;
  }

  let canonicalInput: string | undefined;
  let input: unknown;
  try {
    canonicalInput = rawInput === undefined ? "null" : canonicalize(rawInput);
    input = rawInput === undefined ? undefined : deepFreeze(JSON.parse(canonicalInput));
  } catch {
    // Identity and tenant problems take precedence over bad input.
    let parsed;
    try {
      parsed = parseRequest(fields, context.options.globalResourceTypes);
    } catch {
      return invalid;
    }
    if (!parsed.ok) return { ...invalid, decision: deny(parsed.reason), known: parsed.known };
    return { ...invalid, decision: deny("invalid_input"), data: parsed };
  }

  const evaluation = await evaluateRequest(context.options, { ...fields, input });
  return { decision: evaluation.decision, data: evaluation.data, known: evaluation.known, input, canonicalInput };
}

function bindingHash(policyId: string, data: ParsedRequestData, input: unknown): Promise<string> {
  return sha256Hex(
    canonicalize({
      v: BINDING_VERSION,
      policyId,
      tenantId: data.principalTenant,
      principalId: data.principalId,
      action: data.action,
      resource: { type: data.resourceType, id: data.resourceId },
      input: input === undefined ? null : input,
    }),
  );
}

// ---------------------------------------------------------------------------
// Stored records

function invalidRecord(detail: string): TypeError {
  return new TypeError(`agent-fence: the approval store returned an invalid record (${detail}).`);
}

function readString(record: object, key: string): string {
  const value = own(record, key);
  if (!isNonEmptyString(value)) throw invalidRecord(key);
  return value;
}

function readTime(record: object, key: string): number {
  const value = own(record, key);
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidRecord(key);
  return value;
}

function readOptionalTime(record: object, key: string): number | undefined {
  return own(record, key) === undefined ? undefined : readTime(record, key);
}

function readOptionalString(record: object, key: string): string | undefined {
  return own(record, key) === undefined ? undefined : readString(record, key);
}

/** Validates a record from the store. Throws if it is malformed or belongs elsewhere. */
function readRecord(value: unknown, id: string, tenantId: string): ApprovalRecord {
  if (!isRecord(value)) throw invalidRecord("not an object");
  if (own(value, "id") !== id) throw invalidRecord("id does not match");
  if (own(value, "tenantId") !== tenantId) throw invalidRecord("tenantId does not match");
  const resource = own(value, "resource");
  if (!isRecord(resource)) throw invalidRecord("resource");
  const status = own(value, "status");
  if (typeof status !== "string" || !STATUSES.has(status)) throw invalidRecord("status");
  const input = own(value, "input");
  if (!isNonEmptyString(input)) throw invalidRecord("input");

  return Object.freeze({
    id,
    tenantId,
    policyId: readString(value, "policyId"),
    action: readString(value, "action"),
    resource: Object.freeze({ type: readString(resource, "type"), id: readString(resource, "id") }),
    requesterId: readString(value, "requesterId"),
    input,
    bindingHash: readString(value, "bindingHash"),
    status: status as ApprovalStatus,
    createdAt: readTime(value, "createdAt"),
    expiresAt: readTime(value, "expiresAt"),
    ...defined({
      decidedBy: readOptionalString(value, "decidedBy"),
      decidedAt: readOptionalTime(value, "decidedAt"),
      consumedAt: readOptionalTime(value, "consumedAt"),
    }),
  });
}

async function loadRecord(
  store: ApprovalStore,
  id: string,
  tenantId: string,
): Promise<ApprovalRecord | undefined> {
  const value: unknown = await store.get(id, tenantId);
  return value === undefined ? undefined : readRecord(value, id, tenantId);
}

/** Marks an outdated record as expired and records that. */
async function expire(
  context: GuardContext,
  store: ApprovalStore,
  record: ApprovalRecord,
  operation: AuditOperation,
  actor: string,
): Promise<void> {
  if (await store.transition(record.id, record.tenantId, record.status, "expired", {})) {
    await emit(context, "approval.expired", operation, recordFields(record, actor));
  }
}

function canApprove(policy: CompiledPolicy | undefined, principal: ParsedPrincipal): boolean {
  const approverRoles = policy?.approval?.approverRoles;
  if (approverRoles === undefined) return false;
  for (const role of principal.roleList) {
    if (approverRoles.has(role)) return true;
  }
  return false;
}

function closedReason(status: "rejected" | "cancelled" | "consumed"): ReasonCode {
  return status === "rejected" ? "approval_rejected" : status === "cancelled" ? "approval_cancelled" : "approval_consumed";
}

// ---------------------------------------------------------------------------
// execute

interface ApprovalUse {
  readonly decision: Decision;
  readonly approvalId?: string;
}

async function useApproval(
  context: GuardContext,
  prepared: Prepared,
  data: ParsedRequestData,
  policyId: string,
  approvalId: unknown,
): Promise<ApprovalUse> {
  if (approvalId === undefined) return { decision: gate("approval_missing", policyId) };
  if (!isNonEmptyString(approvalId)) return { decision: deny("invalid_request", policyId) };
  const store = context.store;
  /* v8 ignore next -- createGuard requires a store whenever a policy needs approval */
  if (store === undefined) return { decision: gate("approval_missing", policyId) };

  const record = await loadRecord(store, approvalId, data.principalTenant);
  if (record === undefined) return { decision: gate("approval_missing", policyId) };
  const used = (result: Decision): ApprovalUse => ({ decision: result, approvalId: record.id });

  const now = context.now();
  if (record.status === "pending" || record.status === "approved") {
    if (now >= record.expiresAt) {
      await expire(context, store, record, "execute", data.principalId);
      return used(gate("approval_expired", policyId));
    }
    if (record.status === "pending") return used(gate("approval_pending", policyId));
  } else {
    if (record.status === "expired") return used(gate("approval_expired", policyId));
    return used(deny(closedReason(record.status), policyId));
  }

  if ((await bindingHash(policyId, data, prepared.input)) !== record.bindingHash) {
    return used(deny("approval_binding_mismatch", policyId));
  }
  // Single use: only one caller can move the record from approved to consumed.
  if (!(await store.transition(record.id, record.tenantId, "approved", "consumed", { consumedAt: now }))) {
    return used(deny("approval_consumed", policyId));
  }
  return used(decision("allow", "allowed_by_approval", policyId));
}

async function execute<TResult, TInput>(
  context: GuardContext,
  options: ExecuteOptions<TInput, TResult>,
): Promise<ExecuteResult<TResult>> {
  if (!isRecord(options) || typeof own(options, "run") !== "function") {
    throw new TypeError("agent-fence: execute() requires an options object with a run function.");
  }
  const run = own(options, "run") as ExecuteOptions<TInput, TResult>["run"];
  const approvalId = own(options, "approvalId");
  const prepared = await prepare(context, own(options, "request"));
  const data = prepared.data;

  let use: ApprovalUse = { decision: prepared.decision };
  const policyId = prepared.decision.policyId;
  if (prepared.decision.effect === "require_approval" && data !== undefined && policyId !== undefined) {
    use = await useApproval(context, prepared, data, policyId, approvalId);
  }
  const result = use.decision;

  const inputHash = prepared.canonicalInput === undefined ? undefined : await sha256Hex(prepared.canonicalInput);
  const fields: AuditFields = {
    ...requestFields(prepared),
    ...defined({ effect: result.effect, reason: result.reason, policyId: result.policyId }),
    ...defined({ approvalId: use.approvalId, inputHash }),
  };
  const logged = await emit(context, "decision", "execute", fields);
  if (result.effect !== "allow") return Object.freeze({ status: "blocked", decision: result });
  // No audit record, no execution.
  if (!logged) return Object.freeze({ status: "blocked", decision: deny("audit_failed", result.policyId) });

  const outcome = { ...requestFields(prepared), ...defined({ policyId: result.policyId, approvalId: use.approvalId, inputHash }) };
  let value: TResult;
  try {
    value = await run(prepared.input as Parameters<typeof run>[0]);
  } catch (error) {
    await emit(context, "execution.failed", "execute", outcome);
    throw error;
  }
  await emit(context, "execution.succeeded", "execute", outcome);
  return Object.freeze({
    status: "executed",
    value,
    decision: result,
    ...defined({ approvalId: use.approvalId }),
  });
}

// ---------------------------------------------------------------------------
// requestApproval

async function requestApproval(context: GuardContext, request: unknown): Promise<RequestApprovalResult> {
  const prepared = await prepare(context, request);
  const { decision: result, data } = prepared;
  const inputHash = prepared.canonicalInput === undefined ? undefined : await sha256Hex(prepared.canonicalInput);
  await emit(context, "decision", "requestApproval", {
    ...requestFields(prepared),
    ...defined({ effect: result.effect, reason: result.reason, policyId: result.policyId, inputHash }),
  });

  if (result.effect === "allow") return Object.freeze({ status: "not_required", decision: result });
  const policy = result.policyId === undefined ? undefined : context.options.policiesById.get(result.policyId);
  const store = context.store;
  const canonicalInput = prepared.canonicalInput;
  if (
    result.effect === "deny" ||
    data === undefined ||
    policy?.approval === undefined ||
    store === undefined ||
    canonicalInput === undefined
  ) {
    return Object.freeze({ status: "denied", decision: result });
  }

  const now = context.now();
  const record: ApprovalRecord = Object.freeze({
    id: context.newId(),
    tenantId: data.principalTenant,
    policyId: policy.id,
    action: data.action,
    resource: Object.freeze({ type: data.resourceType, id: data.resourceId }),
    requesterId: data.principalId,
    input: canonicalInput,
    bindingHash: await bindingHash(policy.id, data, prepared.input),
    status: "pending",
    createdAt: now,
    expiresAt: now + policy.approval.ttlMs,
  });
  await store.create(record);
  await emit(context, "approval.requested", "requestApproval", {
    ...recordFields(record, data.principalId),
    ...defined({ inputHash }),
  });
  return Object.freeze({
    status: "pending",
    approvalId: record.id,
    expiresAt: record.expiresAt,
    decision: result,
  });
}

// ---------------------------------------------------------------------------
// decideApproval and cancelApproval

interface ApprovalAction {
  readonly approvalId: string;
  readonly principal: ParsedPrincipal;
  readonly store: ApprovalStore;
}

/** Validates the caller and loads the record, or returns the refusal. */
async function beginAction(
  context: GuardContext,
  operation: AuditOperation,
  approvalId: unknown,
  principalValue: unknown,
): Promise<{ refused: ApprovalActionResult } | (ApprovalAction & { record: ApprovalRecord })> {
  const refuse = async (reason: ReasonCode, fields: AuditFields = {}) => {
    await emit(context, "decision", operation, { ...fields, effect: "deny", reason });
    return { refused: Object.freeze({ status: "refused", decision: deny(reason, fields.policyId) }) } as const;
  };

  let principal;
  try {
    principal = parsePrincipal(principalValue);
  } catch {
    return refuse("invalid_request");
  }
  if (!principal.ok) return refuse(principal.reason);
  const actor = { tenantId: principal.tenantId, principalId: principal.id };
  if (!isNonEmptyString(approvalId)) return refuse("invalid_request", actor);
  const store = context.store;
  if (store === undefined) return refuse("approval_missing", actor);

  const record = await loadRecord(store, approvalId, principal.tenantId);
  if (record === undefined) return refuse("approval_missing", { ...actor, approvalId });
  return { approvalId, principal, store, record };
}

async function decideApproval(context: GuardContext, options: DecideApprovalOptions): Promise<ApprovalActionResult> {
  const settings: object = isRecord(options) ? options : {};
  const outcome = own(settings, "outcome");
  const begun = await beginAction(context, "decideApproval", own(settings, "approvalId"), own(settings, "approver"));
  if ("refused" in begun) return begun.refused;
  const { principal, store, record } = begun;
  const fields = recordFields(record, principal.id);
  const refuse = async (reason: ReasonCode): Promise<ApprovalActionResult> => {
    await emit(context, "decision", "decideApproval", { ...fields, effect: "deny", reason });
    return Object.freeze({ status: "refused", decision: deny(reason, record.policyId) });
  };

  if (outcome !== "approve" && outcome !== "reject") return refuse("invalid_request");
  const now = context.now();
  if (record.status === "pending" && now >= record.expiresAt) {
    await expire(context, store, record, "decideApproval", principal.id);
    return refuse("approval_expired");
  }
  if (record.status !== "pending") {
    return refuse(record.status === "expired" ? "approval_expired" : "approval_not_pending");
  }
  if (principal.id === record.requesterId) return refuse("approval_self_forbidden");
  if (!canApprove(context.options.policiesById.get(record.policyId), principal)) {
    return refuse("approver_not_authorized");
  }

  const to = outcome === "approve" ? "approved" : "rejected";
  if (!(await store.transition(record.id, record.tenantId, "pending", to, { decidedBy: principal.id, decidedAt: now }))) {
    return refuse("approval_not_pending");
  }
  await emit(context, "approval.decided", "decideApproval", { ...fields, outcome: to });
  return Object.freeze({ status: to, approvalId: record.id });
}

async function cancelApproval(context: GuardContext, options: CancelApprovalOptions): Promise<ApprovalActionResult> {
  const settings: object = isRecord(options) ? options : {};
  const begun = await beginAction(context, "cancelApproval", own(settings, "approvalId"), own(settings, "principal"));
  if ("refused" in begun) return begun.refused;
  const { principal, store, record } = begun;
  const fields = recordFields(record, principal.id);
  const refuse = async (reason: ReasonCode): Promise<ApprovalActionResult> => {
    await emit(context, "decision", "cancelApproval", { ...fields, effect: "deny", reason });
    return Object.freeze({ status: "refused", decision: deny(reason, record.policyId) });
  };

  if (record.status !== "pending" && record.status !== "approved") {
    return refuse(record.status === "expired" ? "approval_expired" : "approval_not_pending");
  }
  const now = context.now();
  if (now >= record.expiresAt) {
    await expire(context, store, record, "cancelApproval", principal.id);
    return refuse("approval_expired");
  }
  if (principal.id !== record.requesterId && !canApprove(context.options.policiesById.get(record.policyId), principal)) {
    return refuse("approver_not_authorized");
  }
  if (
    !(await store.transition(record.id, record.tenantId, record.status, "cancelled", {
      decidedBy: principal.id,
      decidedAt: now,
    }))
  ) {
    return refuse("approval_not_pending");
  }
  await emit(context, "approval.cancelled", "cancelApproval", fields);
  return Object.freeze({ status: "cancelled", approvalId: record.id });
}

// ---------------------------------------------------------------------------

/**
 * Creates a guard: guarded execution with durable, payload-bound, single-use
 * approvals and audit events, on top of an engine.
 *
 * ```ts
 * const guard = createGuard({ engine, approvals: myStore, audit: myAuditSink });
 *
 * const result = await guard.execute({ request, approvalId, run: (input) => payroll.run(input) });
 * if (result.status === "blocked") return toPublicDecision(result.decision);
 * ```
 *
 * @throws ConfigurationError if the options are malformed, the engine was not
 * made by `createPermissionEngine`, or a `require_approval` policy has no
 * `approval` settings or no store to keep approvals in.
 */
export function createGuard(options: GuardOptions): Guard {
  const context = compileGuardOptions(options);
  return Object.freeze({
    execute: <TResult, TInput = unknown>(executeOptions: ExecuteOptions<TInput, TResult>) =>
      execute(context, executeOptions),
    requestApproval: (request: AuthorizationRequest) => requestApproval(context, request),
    decideApproval: (decideOptions: DecideApprovalOptions) => decideApproval(context, decideOptions),
    cancelApproval: (cancelOptions: CancelApprovalOptions) => cancelApproval(context, cancelOptions),
  });
}
