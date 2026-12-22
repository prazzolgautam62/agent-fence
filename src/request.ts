import { isValidAction } from "./action.js";
import type { ReasonCode } from "./types.js";
import { isNonEmptyString, isRecord, own } from "./util.js";

/** Reasons a request can be rejected before any policy is consulted. */
export type RequestRejection = Extract<
  ReasonCode,
  "invalid_request" | "missing_principal" | "missing_tenant" | "tenant_mismatch"
>;

/** The validated fields of a request, each read exactly once. */
export interface ParsedRequestData {
  readonly action: string;
  readonly roles: ReadonlySet<string>;
  readonly roleList: readonly string[];
  readonly principalId: string;
  readonly principalTenant: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceTenant: string | undefined;
  /** Kept only to read `attributes` and `input` lazily, if a condition needs them. */
  readonly requestRef: object;
  readonly principalRef: object;
  readonly resourceRef: object;
}

export type ParsedRequest =
  | ({ readonly ok: true } & ParsedRequestData)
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
 * `input` and `attributes` are not read here. They are read later, and only
 * if a policy condition needs them.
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
  const principalId = own(principal, "id");
  if (!isNonEmptyString(principalId)) return reject("missing_principal");
  const principalTenant = own(principal, "tenantId");
  if (!isNonEmptyString(principalTenant)) return reject("missing_tenant");
  const rawRoles = own(principal, "roles");
  if (!Array.isArray(rawRoles)) return reject("invalid_request");
  const rawRoleList: readonly unknown[] = rawRoles;
  const roleList: string[] = [];
  for (const role of rawRoleList) {
    if (!isNonEmptyString(role)) return reject("invalid_request");
    roleList.push(role);
  }

  const resource = own(request, "resource");
  if (!isRecord(resource)) return reject("invalid_request");
  const resourceType = own(resource, "type");
  if (!isNonEmptyString(resourceType)) return reject("invalid_request");
  const resourceId = own(resource, "id");
  if (!isNonEmptyString(resourceId)) return reject("invalid_request");

  const rawResourceTenant = own(resource, "tenantId");
  let resourceTenant: string | undefined;
  if (rawResourceTenant === undefined || rawResourceTenant === "") {
    if (!globalResourceTypes.has(resourceType)) return reject("missing_tenant");
  } else if (typeof rawResourceTenant !== "string") {
    return reject("invalid_request");
  } else if (rawResourceTenant !== principalTenant) {
    return reject("tenant_mismatch");
  } else {
    resourceTenant = rawResourceTenant;
  }

  return {
    ok: true,
    action,
    roles: new Set(roleList),
    roleList,
    principalId,
    principalTenant,
    resourceType,
    resourceId,
    resourceTenant,
    requestRef: request,
    principalRef: principal,
    resourceRef: resource,
  };
}
