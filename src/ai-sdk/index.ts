/**
 * agent-fence for the Vercel AI SDK: wraps a tool's `execute` function so
 * every call is authorized, approval-gated, and audited by a guard before it
 * runs.
 *
 * Works with `tool()` from the `ai` package, v6 and v7. This module does not
 * import the SDK.
 *
 * @module
 */
import type { DeepReadonly } from "../guard-types.js";
import { compileToolGuard, type ToolGuardOptions } from "../tool-adapter.js";
import type { ToolCallBlocked } from "../tool-call.js";

export type { ToolGuardOptions } from "../tool-adapter.js";
export type { ToolCallBlocked } from "../tool-call.js";

/**
 * The parts of the AI SDK's execute options used to find the caller. The SDK
 * passes more, such as `abortSignal`; annotate `principal` with the SDK's own
 * `ToolExecutionOptions` type if you need them.
 */
export interface ToolExecuteOptions {
  readonly toolCallId: string;
  /** v7: the tool's context, typed by `contextSchema`. */
  readonly context?: unknown;
  /** v6: the context passed to `generateText` or `streamText`. */
  readonly experimental_context?: unknown;
}

/**
 * Wraps a tool's `execute` function. The returned function authorizes each
 * call with the guard, then runs `execute` with a frozen copy of the
 * authorized input, or returns a {@link ToolCallBlocked} as the tool's output
 * so the model learns why it did not run. When the call needs approval, it
 * requests one and returns `{ status: "approval_pending", approvalId, ... }`.
 *
 * Approvals stay in your approval store and are decided by an authorized
 * person through `guard.decideApproval`, never by the model and never by the
 * requester. This is why the adapter does not use the SDK's own tool approval
 * (`toolApproval` / `needsApproval`), where the chat user approves their own
 * call.
 *
 * ```ts
 * const deleteFile = tool({
 *   description: "Delete a file",
 *   inputSchema: z.object({ path: z.string(), approvalId: z.string().optional() }),
 *   contextSchema: z.object({ userId: z.string() }),
 *   execute: guardToolExecute(
 *     {
 *       guard,
 *       action: "file.delete",
 *       principal: (options) => loadPrincipal(options.context.userId),
 *       resource: (input) => ({ type: "file", id: input.path, tenantId: tenantOf(input.path) }),
 *       input: ({ approvalId, ...rest }) => rest,
 *       approvalId: (input) => input.approvalId,
 *     },
 *     async (input) => ({ deleted: await removeFile(input.path) }),
 *   ),
 * });
 * ```
 */
export function guardToolExecute<
  TArgs,
  TResult,
  TOptions = ToolExecuteOptions,
  TInput = TArgs,
>(
  options: ToolGuardOptions<TArgs, TOptions, TInput>,
  execute: (input: DeepReadonly<TInput>, options: TOptions) => TResult | Promise<TResult>,
): (args: TArgs, options: TOptions) => Promise<TResult | ToolCallBlocked> {
  const call = compileToolGuard("guardToolExecute()", options, execute);
  return async (args, executeOptions) => {
    const outcome = await call(args, executeOptions);
    return outcome.status === "executed" ? outcome.value : outcome;
  };
}
