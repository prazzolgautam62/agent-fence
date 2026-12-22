// The HTTP API. Authentication is fake (a bearer token looked up in USERS),
// but it plays the same role as real auth: it is the only source of identity.
//
//   GET  /me                        who the token belongs to
//   POST /chat        { message }   one agent turn as the signed-in user
//   GET  /approvals                 pending approvals in the user's tenant (managers)
//   POST /approvals/:id/approve     decide as the signed-in user
//   POST /approvals/:id/reject
//   GET  /audit                     the tenant's audit events (managers)
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { LanguageModel } from "ai";
import { runAgent } from "./agent.ts";
import { createHrApp, USERS, type HrApp, type User } from "./hr.ts";

export interface HrServerOptions {
  /** The model for a turn, chosen per user so the scripted model can default to them. */
  readonly modelFor: (user: User) => LanguageModel;
  readonly app?: HrApp;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function authenticate(request: IncomingMessage): User {
  const token = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];
  const user = token === undefined ? undefined : USERS[token];
  if (user === undefined) throw new HttpError(401, "Sign in with a demo token, for example: Authorization: Bearer demo-alice");
  return user;
}

function requireManager(user: User): void {
  if (!user.roles.includes("manager")) throw new HttpError(403, "Managers only");
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 10_000) throw new HttpError(413, "Body too large");
  }
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Fall through.
  }
  throw new HttpError(400, "Send a JSON object");
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function route(app: HrApp, options: HrServerOptions, request: IncomingMessage): Promise<[number, unknown]> {
  const user = authenticate(request);
  const url = new URL(request.url ?? "/", "http://localhost");
  const method = request.method ?? "GET";

  if (method === "GET" && url.pathname === "/me") {
    return [200, { id: user.id, name: user.name, tenantId: user.tenantId, roles: user.roles }];
  }

  if (method === "POST" && url.pathname === "/chat") {
    const { message } = await readJson(request);
    if (typeof message !== "string" || message.length === 0) throw new HttpError(400, "Send { message: string }");
    return [200, await runAgent(app, options.modelFor(user), user, message)];
  }

  if (method === "GET" && url.pathname === "/approvals") {
    requireManager(user);
    // A real app would query its approvals table by tenant and status.
    const pending = app.approvals
      .records()
      .filter((record) => record.tenantId === user.tenantId && record.status === "pending")
      .map(({ id, action, resource, requesterId, input, expiresAt }) => ({
        id,
        action,
        resource,
        requesterId,
        // Approvers see exactly the input that will run.
        input: JSON.parse(input) as unknown,
        expiresAt: new Date(expiresAt).toISOString(),
      }));
    return [200, pending];
  }

  const decision = /^\/approvals\/([^/]+)\/(approve|reject)$/.exec(url.pathname);
  if (method === "POST" && decision !== null) {
    const [, approvalId = "", verb] = decision;
    // The approver is whoever is signed in. The guard checks their role, tenant, and that they are not the requester.
    const result = await app.guard.decideApproval({
      approvalId: decodeURIComponent(approvalId),
      approver: user,
      outcome: verb === "approve" ? "approve" : "reject",
    });
    return result.status === "refused" ? [403, { status: result.status, reason: result.decision.reason }] : [200, { status: result.status }];
  }

  if (method === "GET" && url.pathname === "/audit") {
    requireManager(user);
    return [200, app.audit.events().filter((event) => event.tenantId === user.tenantId)];
  }

  throw new HttpError(404, "Not found");
}

export function createHrServer(options: HrServerOptions): { server: Server; app: HrApp } {
  const app = options.app ?? createHrApp();
  const server = createServer((request, response) => {
    route(app, options, request).then(
      ([status, body]) => {
        send(response, status, body);
      },
      (error: unknown) => {
        if (error instanceof HttpError) {
          send(response, error.status, { error: error.message });
          return;
        }
        console.error(error);
        send(response, 500, { error: "Internal error" });
      },
    );
  });
  return { server, app };
}
