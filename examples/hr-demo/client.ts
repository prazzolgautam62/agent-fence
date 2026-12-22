// A tiny client for the demo API, used by the walkthrough and the e2e tests.
import type { AddressInfo } from "node:net";
import { scriptedModel, type AgentTurn } from "./agent.ts";
import { createHrServer } from "./app.ts";
import type { HrApp } from "./hr.ts";

export interface Response<T = unknown> {
  readonly status: number;
  readonly body: T;
}

export interface Session {
  readonly app: HrApp;
  readonly get: <T = unknown>(token: string | undefined, path: string) => Promise<Response<T>>;
  readonly post: <T = unknown>(token: string | undefined, path: string, body?: unknown) => Promise<Response<T>>;
  /** One agent turn as the user with `token`. */
  readonly chat: (token: string, message: string) => Promise<AgentTurn>;
  readonly close: () => Promise<void>;
}

/** Starts the API with the scripted agent on a free port. */
export async function startDemo(): Promise<Session> {
  const { server, app } = createHrServer({ modelFor: (user) => scriptedModel(user) });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  async function request<T>(method: string, token: string | undefined, path: string, body?: unknown): Promise<Response<T>> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, init);
    return { status: response.status, body: (await response.json()) as T };
  }

  return {
    app,
    get: (token, path) => request("GET", token, path),
    post: (token, path, body) => request("POST", token, path, body ?? {}),
    chat: async (token, message) => {
      const response = await request<AgentTurn>("POST", token, "/chat", { message });
      if (response.status !== 200) throw new Error(`chat failed: ${String(response.status)} ${JSON.stringify(response.body)}`);
      return response.body;
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) resolve();
          else reject(error);
        });
      }),
  };
}

/** The output of the first tool call in a turn. */
export function toolOutput(turn: AgentTurn): Record<string, unknown> {
  const call = turn.toolCalls[0];
  if (call === undefined) throw new Error(`no tool call in turn: ${turn.reply}`);
  return call.output as Record<string, unknown>;
}
