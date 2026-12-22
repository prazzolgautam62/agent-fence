/**
 * agent-fence for MCP servers: wraps a tool handler so every call is
 * authorized, approval-gated, and audited by a guard before it runs.
 *
 * Works with `McpServer.registerTool` from the MCP TypeScript SDK, in both
 * the v1 (`@modelcontextprotocol/sdk`) and v2 (`@modelcontextprotocol/server`)
 * lines. This module does not import the SDK.
 *
 * @module
 */
import type { DeepReadonly } from "../guard-types.js";
import { compileToolGuard, type ToolGuardOptions } from "../tool-adapter.js";

export type { ToolGuardOptions } from "../tool-adapter.js";
export type { ToolCallBlocked } from "../tool-call.js";

/**
 * The tool result returned when a call does not run. `isError` is `true`, so
 * the model sees that the call did not happen and the SDK skips output-schema
 * validation. The text is the JSON of a {@link ToolCallBlocked}.
 */
// A type alias, not an interface: the SDK's result type has an index signature.
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type McpBlockedResult = {
  content: [{ type: "text"; text: string }];
  isError: true;
};

/**
 * Wraps an MCP tool handler. The returned callback authorizes each call with
 * the guard, then runs `handler` with a frozen copy of the authorized input,
 * or returns an error result saying why it did not run. When the call needs
 * approval, it requests one and returns `{ "status": "approval_pending",
 * "approvalId": ... }`, so the model can report it but never approve it.
 *
 * `principal` receives the SDK's second callback argument: `extra` in v1
 * (`extra.authInfo`), `ctx` in v2 (`ctx.http?.authInfo`).
 *
 * ```ts
 * server.registerTool(
 *   "delete_file",
 *   { inputSchema: z.object({ path: z.string(), approvalId: z.string().optional() }) },
 *   guardMcpTool(
 *     {
 *       guard,
 *       action: "file.delete",
 *       principal: (extra) => principalFromAuth(extra.authInfo),
 *       resource: (args) => ({ type: "file", id: args.path, tenantId: tenantOf(args.path) }),
 *       input: ({ approvalId, ...rest }) => rest,
 *       approvalId: (args) => args.approvalId,
 *     },
 *     async (input) => ({ content: [{ type: "text", text: await deleteFile(input.path) }] }),
 *   ),
 * );
 * ```
 */
export function guardMcpTool<TArgs, TExtra, TResult, TInput = TArgs>(
  options: ToolGuardOptions<TArgs, TExtra, TInput>,
  handler: (input: DeepReadonly<TInput>, extra: TExtra) => TResult | Promise<TResult>,
): (args: TArgs, extra: TExtra) => Promise<TResult | McpBlockedResult> {
  const call = compileToolGuard("guardMcpTool()", options, handler);
  return async (args, extra) => {
    const outcome = await call(args, extra);
    if (outcome.status === "executed") return outcome.value;
    return { content: [{ type: "text", text: JSON.stringify(outcome) }], isError: true };
  };
}
