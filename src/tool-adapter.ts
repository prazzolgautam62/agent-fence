import type { DeepReadonly, Guard } from "./guard-types.js";
import { assertGuard, guardToolCall, type ToolCallOutcome } from "./tool-call.js";
import type { Principal, Resource } from "./types.js";
import { isNonEmptyString, isRecord, own } from "./util.js";

/**
 * How to turn a framework's tool call into an authorization request. `TArgs`
 * is the tool's parsed arguments and `TContext` the framework's per-call
 * context (MCP `extra`, AI SDK execute options).
 */
export interface ToolGuardOptions<TArgs, TContext, TInput> {
  readonly guard: Guard;
  /** The action this tool performs, for example `file.delete`. */
  readonly action: string;
  /**
   * Who is calling, from trusted server state only, never from the tool
   * arguments, which the model controls. Throw if the caller is not
   * authenticated: the tool then does not run.
   */
  readonly principal: (context: TContext, args: TArgs) => Principal | Promise<Principal>;
  /** What the call acts on. Look up the owning tenant from your data, not from the arguments. */
  readonly resource: (args: TArgs, context: TContext) => Resource | Promise<Resource>;
  /**
   * The input to authorize, bind approvals to, and pass to the handler.
   * Defaults to the arguments. Must be plain JSON data. Leave out fields such
   * as `approvalId` that are not part of the operation.
   */
  readonly input?: (args: TArgs) => TInput;
  /** The approval id the agent passes back once approved, usually an optional tool argument. */
  readonly approvalId?: (args: TArgs, context: TContext) => string | undefined;
}

type Fn = (...args: never[]) => unknown;

function optionalFunction(options: object, key: string, caller: string): Fn | undefined {
  const value = own(options, key);
  if (value === undefined) return undefined;
  if (typeof value !== "function") throw new TypeError(`agent-fence: ${caller} option "${key}" must be a function.`);
  return value as Fn;
}

function requiredFunction(options: object, key: string, caller: string): Fn {
  const value = optionalFunction(options, key, caller);
  if (value === undefined) throw new TypeError(`agent-fence: ${caller} requires a "${key}" function.`);
  return value;
}

/**
 * Validates adapter options once and returns a function that runs one tool
 * call through {@link guardToolCall}. Each option is read once, at wrap time.
 */
export function compileToolGuard<TArgs, TContext, TResult, TInput>(
  caller: string,
  options: ToolGuardOptions<TArgs, TContext, TInput>,
  handler: (input: DeepReadonly<TInput>, context: TContext) => TResult | Promise<TResult>,
): (args: TArgs, context: TContext) => Promise<ToolCallOutcome<TResult>> {
  if (!isRecord(options)) throw new TypeError(`agent-fence: ${caller} requires an options object.`);
  const guard = own(options, "guard");
  assertGuard(guard, caller);
  const action = own(options, "action");
  if (!isNonEmptyString(action)) throw new TypeError(`agent-fence: ${caller} requires an "action" string.`);
  const principal = requiredFunction(options, "principal", caller) as ToolGuardOptions<TArgs, TContext, TInput>["principal"];
  const resource = requiredFunction(options, "resource", caller) as ToolGuardOptions<TArgs, TContext, TInput>["resource"];
  const input = optionalFunction(options, "input", caller) as ToolGuardOptions<TArgs, TContext, TInput>["input"];
  const approvalId = optionalFunction(options, "approvalId", caller) as ToolGuardOptions<TArgs, TContext, TInput>["approvalId"];
  if (typeof handler !== "function") throw new TypeError(`agent-fence: ${caller} requires a handler function.`);

  return async (args, context) =>
    guardToolCall<TResult, TInput>(guard, {
      request: {
        action,
        principal: await principal(context, args),
        resource: await resource(args, context),
        input: input === undefined ? (args as unknown as TInput) : input(args),
      },
      approvalId: approvalId?.(args, context),
      run: (frozen) => handler(frozen, context),
    });
}
