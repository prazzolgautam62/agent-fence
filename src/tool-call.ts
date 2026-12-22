import type { DeepReadonly, Guard } from "./guard-types.js";
import type { AuthorizationRequest, Effect, ReasonCode } from "./types.js";
import { isRecord, own } from "./util.js";

/** Options for {@link guardToolCall}. */
export interface ToolCallOptions<TInput, TResult> {
  /** `principal` and `resource` are trusted; `input` is the untrusted tool arguments. */
  readonly request: AuthorizationRequest<TInput>;
  /**
   * The approval this call claims to use, usually passed back by the agent.
   * Untrusted: the guard checks it is approved, unused, unexpired, in the
   * principal's tenant, and bound to this exact call.
   */
  readonly approvalId?: string | undefined;
  /** The protected operation. Called at most once, as with `guard.execute`. */
  readonly run: (input: DeepReadonly<TInput>) => TResult | Promise<TResult>;
}

/**
 * What to tell the agent when a tool call did not run. Safe to show to a
 * model: it holds no policy ids, roles, or input, and `message` is fixed text
 * chosen by the reason code.
 */
export type ToolCallBlocked =
  | {
      /** An approval was requested; an authorized person must approve it. */
      readonly status: "approval_pending";
      readonly approvalId: string;
      /** When the approval expires, in epoch milliseconds. */
      readonly expiresAt: number;
      readonly message: string;
    }
  | {
      readonly status: "blocked";
      /**
       * `require_approval` when a valid approval for this exact call could
       * still let it run; `deny` when nothing will.
       */
      readonly effect: Effect;
      readonly reason: ReasonCode;
      readonly message: string;
    };

/** The result of {@link guardToolCall}. */
export type ToolCallOutcome<TResult> =
  | {
      readonly status: "executed";
      readonly value: TResult;
      /** The approval that was used, if the call needed one. */
      readonly approvalId?: string;
    }
  | ToolCallBlocked;

const MESSAGES: Partial<Record<ReasonCode, string>> = {
  approval_missing:
    "No approval with that id exists for this call. To request approval, call the tool again without an approval id.",
  approval_pending: "The approval for this call has not been granted yet. Do not retry until it is approved.",
  approval_expired: "The approval for this call expired. Ask the user whether to request a new one.",
  approval_rejected: "The approval for this call was rejected. Do not retry this call.",
  approval_cancelled: "The approval for this call was cancelled. Do not retry this call.",
  approval_consumed: "The approval for this call was already used. Each approval covers one call.",
  approval_binding_mismatch:
    "The approval is for a different call. An approval covers one exact call: the same user, action, resource, and arguments.",
  audit_failed: "The call was not run because it could not be recorded. Try again later.",
};

const EFFECT_MESSAGES: Record<Effect, string> = {
  allow: "The call was not run because its authorization changed while it was checked. Call the tool again.",
  deny: "This call is not allowed. Do not retry it.",
  require_approval: "This call needs approval.",
};

function blocked(effect: Effect, reason: ReasonCode): ToolCallBlocked {
  return Object.freeze({ status: "blocked", effect, reason, message: MESSAGES[reason] ?? EFFECT_MESSAGES[effect] });
}

/** @internal Throws unless `value` looks like a guard from `createGuard`. */
export function assertGuard(value: unknown, caller: string): asserts value is Guard {
  if (!isRecord(value) || typeof own(value, "execute") !== "function" || typeof own(value, "requestApproval") !== "function") {
    throw new TypeError(`agent-fence: ${caller} requires a guard from createGuard().`);
  }
}

/**
 * Runs an agent's tool call through the guard. Like `guard.execute`, but when
 * the call needs approval and no approval id is given, it requests an approval
 * and returns its id, so the agent can tell the user and call again with the
 * id once an authorized person (never the requester) has approved it.
 *
 * Use it to build an adapter for any agent framework; the `/mcp` and
 * `/ai-sdk` entry points are built on it.
 *
 * Rejects only if `run` throws (with its error), the approval store fails, or
 * the arguments are not a guard and an options object.
 */
export async function guardToolCall<TResult, TInput = unknown>(
  guard: Guard,
  options: ToolCallOptions<TInput, TResult>,
): Promise<ToolCallOutcome<TResult>> {
  assertGuard(guard, "guardToolCall()");
  if (!isRecord(options)) {
    throw new TypeError("agent-fence: guardToolCall() requires an options object with a request and a run function.");
  }
  const request = own(options, "request") as AuthorizationRequest<TInput>;
  const approvalId = own(options, "approvalId") as string | undefined;
  const result = await guard.execute<TResult, TInput>({
    request,
    run: own(options, "run") as ToolCallOptions<TInput, TResult>["run"],
    ...(approvalId === undefined ? {} : { approvalId }),
  });
  if (result.status === "executed") {
    const used = result.approvalId;
    return Object.freeze({ status: "executed", value: result.value, ...(used === undefined ? {} : { approvalId: used }) });
  }
  if (approvalId !== undefined || result.decision.reason !== "approval_missing") {
    return blocked(result.decision.effect, result.decision.reason);
  }

  const requested = await guard.requestApproval(request);
  if (requested.status !== "pending") return blocked(requested.decision.effect, requested.decision.reason);
  return Object.freeze({
    status: "approval_pending",
    approvalId: requested.approvalId,
    expiresAt: requested.expiresAt,
    message:
      "This call needs approval from an authorized person. Tell the user it is waiting for approval. " +
      `Once it is approved, call the tool again with the same arguments and approval id ${requested.approvalId}.`,
  });
}
