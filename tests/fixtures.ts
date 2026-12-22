import type { AuthorizationRequest, Policy, Principal, Resource } from "../src/index.js";

export const TENANT_A = "tenant_a";
export const TENANT_B = "tenant_b";

export function principal(overrides: Partial<Principal> = {}): Principal {
  return { id: "user_1", tenantId: TENANT_A, roles: ["hr"], ...overrides };
}

export function resource(overrides: Partial<Resource> = {}): Resource {
  return { type: "employee", id: "emp_1", tenantId: TENANT_A, ...overrides };
}

export function request(overrides: Partial<AuthorizationRequest> = {}): AuthorizationRequest {
  return {
    action: "employee.read",
    principal: principal(),
    resource: resource(),
    ...overrides,
  };
}

/** Builds a request from raw, possibly malformed, data. */
export function rawRequest(value: unknown): AuthorizationRequest {
  return value as AuthorizationRequest;
}

export function policy(overrides: Partial<Policy> & Pick<Policy, "id">): Policy {
  return { action: "employee.read", effect: "allow", roles: ["hr"], ...overrides };
}
