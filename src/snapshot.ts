import type { ParsedRequestData } from "./request.js";
import { cloneData } from "./runtime.js";
import type { ConditionContext, Principal, Resource } from "./types.js";
import { isRecord, own } from "./util.js";

/** Freezes an object graph in place. Safe on cycles. Map and Set contents stay mutable. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return value;
}

/** Reads, validates, deep-copies, and freezes an optional `attributes` field. */
function snapshotAttributes(target: object): Readonly<Record<string, unknown>> | undefined {
  const attributes = own(target, "attributes");
  if (attributes === undefined) return undefined;
  if (!isRecord(attributes)) throw new TypeError("attributes must be an object");
  return deepFreeze(cloneData(attributes as Record<string, unknown>));
}

/**
 * Builds the frozen context passed to conditions. Throws if `attributes` is
 * not an object or if attributes or input cannot be structured-cloned; the
 * engine turns that into `invalid_request`.
 */
export function buildConditionContext(data: ParsedRequestData): ConditionContext {
  const principalAttributes = snapshotAttributes(data.principalRef);
  const principal: Principal = {
    id: data.principalId,
    tenantId: data.principalTenant,
    roles: Object.freeze([...data.roleList]),
    ...(principalAttributes === undefined ? {} : { attributes: principalAttributes }),
  };

  const resourceAttributes = snapshotAttributes(data.resourceRef);
  const resource: Resource = {
    type: data.resourceType,
    id: data.resourceId,
    ...(data.resourceTenant === undefined ? {} : { tenantId: data.resourceTenant }),
    ...(resourceAttributes === undefined ? {} : { attributes: resourceAttributes }),
  };

  const input: unknown = deepFreeze(cloneData(own(data.requestRef, "input")));

  return Object.freeze({
    action: data.action,
    principal: Object.freeze(principal),
    resource: Object.freeze(resource),
    input,
  });
}
