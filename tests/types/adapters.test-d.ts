import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { describe, expectTypeOf, it } from "vitest";
import { guardToolExecute, type ToolExecuteOptions } from "../../src/ai-sdk/index.js";
import {
  guardToolCall,
  type Guard,
  type Principal,
  type ReasonCode,
  type ToolCallBlocked,
  type ToolCallOutcome,
} from "../../src/index.js";
import { guardMcpTool, type McpBlockedResult } from "../../src/mcp/index.js";

declare const guard: Guard;
declare const user: Principal;

describe("guardToolCall", () => {
  it("narrows the outcome by status", async () => {
    const outcome = await guardToolCall(guard, {
      request: { action: "a.b", principal: user, resource: { type: "t", id: "1" }, input: { n: 1 } },
      run: (input) => {
        expectTypeOf(input).toEqualTypeOf<{ readonly n: number }>();
        return input.n * 2;
      },
    });
    expectTypeOf(outcome).toEqualTypeOf<ToolCallOutcome<number>>();
    if (outcome.status === "executed") expectTypeOf(outcome.value).toEqualTypeOf<number>();
    if (outcome.status === "approval_pending") expectTypeOf(outcome.approvalId).toEqualTypeOf<string>();
    if (outcome.status === "blocked") expectTypeOf(outcome.reason).toEqualTypeOf<ReasonCode>();
  });
});

describe("guardMcpTool", () => {
  type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

  it("infers the arguments and the SDK's extra from the options", () => {
    const callback = guardMcpTool(
      {
        guard,
        action: "file.delete",
        principal: (extra: Extra) => {
          expectTypeOf(extra.authInfo?.clientId).toEqualTypeOf<string | undefined>();
          return user;
        },
        resource: (args: { path: string; approvalId?: string }) => ({ type: "file", id: args.path }),
        input: ({ approvalId, ...rest }) => rest,
        approvalId: (args) => args.approvalId,
      },
      (input) => {
        expectTypeOf(input).toEqualTypeOf<{ readonly path: string }>();
        return { content: [{ type: "text" as const, text: input.path }] };
      },
    );
    expectTypeOf(callback).parameters.toEqualTypeOf<[{ path: string; approvalId?: string }, Extra]>();
    expectTypeOf(callback).returns.resolves.toEqualTypeOf<
      { content: { type: "text"; text: string }[] } | McpBlockedResult
    >();
  });

  it("rejects options without a principal function", () => {
    // @ts-expect-error principal is required
    guardMcpTool({ guard, action: "a.b", resource: () => ({ type: "t", id: "1" }) }, () => undefined);
  });
});

describe("guardToolExecute", () => {
  it("defaults the execute options and returns the tool value or a blocked outcome", () => {
    const execute = guardToolExecute(
      { guard, action: "a.b", principal: () => user, resource: (args: { id: string }) => ({ type: "t", id: args.id }) },
      (input, options) => {
        expectTypeOf(options).toEqualTypeOf<ToolExecuteOptions>();
        return { id: input.id };
      },
    );
    expectTypeOf(execute).returns.resolves.toEqualTypeOf<{ id: string } | ToolCallBlocked>();
  });
});
