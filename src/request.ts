import { isValidAction } from "./action.js";
import type { ReasonCode } from "./types.js";
import { isNonEmptyString, isRecord, own } from "./util.js";

/** Reasons a request can be rejected before any policy is consulted. */
export type RequestRejection = Extract<
  ReasonCode,
  "invalid_request" | "missing_principal" | "missing_tenant" | "tenant_mismatch"
>;

export type ParsedRequest =
  | { readonly ok: true; readonly action: string; readonly roles: ReadonlySet<string> }
  | { readonly ok: false; readonly reason: RequestRejection };

function reject(reason: RequestRejection): ParsedRequest {
  return { ok: false, reason };
}

/**
 * Validates a request and checks tenant isolation. Each field is read once,
 * from own properties only. Checks run in a fixed order:
 *
 * 1. request shape and action
 * 2. principal (id, then tenant, then roles)
 * 3. resource (type and id, then tenant)
 * 4. tenant match
 *
 * The untrusted `input` field is never read.
 *
 * May throw if the caller passes objects with throwing getters or proxies;
 * the engine turns that into a deny.
 */
export function parseRequest(request: unknown, globalResourceTypes: ReadonlySet<string>): ParsedRequest {
  if (!isRecord(request)) return reject("invalid_request");

  const action = own(request, "action");
  if (!isValidAction(action)) return reject("invalid_request");

  const principal = own(request, "principal");
  if (!isRecord(principal)) return reject("missing_principal");
  if (!isNonEmptyString(own(principal, "id"))) return reject("missing_principal");
  const principalTenant = own(principal, "tenantId");
  if (!isNonEmptyString(principalTenant)) return reject("missing_tenant");
  const rawRoles = own(principal, "roles");
  if (!Array.isArray(rawRoles)) return reject("invalid_request");
  const roleList: readonly unknown[] = rawRoles;
  const roles = new Set<string>();
  for (const role of roleList) {
    if (!isNonEmptyString(role)) return reject("invalid_request");
    roles.add(role);
  }

  const resource = own(request, "resource");
  if (!isRecord(resource)) return reject("invalid_request");
  const resourceType = own(resource, "type");
  if (!isNonEmptyString(resourceType)) return reject("invalid_request");
  if (!isNonEmptyString(own(resource, "id"))) return reject("invalid_request");

  const resourceTenant = own(resource, "tenantId");
  if (resourceTenant === undefined || resourceTenant === "") {
    if (!globalResourceTypes.has(resourceType)) return reject("missing_tenant");
  } else if (typeof resourceTenant !== "string") {
    return reject("invalid_request");
  } else if (resourceTenant !== principalTenant) {
    return reject("tenant_mismatch");
  }

  return { ok: true, action, roles };
}
