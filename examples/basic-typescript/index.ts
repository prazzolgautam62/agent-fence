// A small HR app with two tenants. Run it with `pnpm start` (Node 22.18+).
//
// It shows how an app decides, on the server, whether an AI agent's tool call
// may run, and what to tell the model when it may not.
import assert from "node:assert/strict";
import {
  ConfigurationError,
  createPermissionEngine,
  toPublicDecision,
  type AuthorizationRequest,
  type Decision,
  type Principal,
} from "@prazzol/agent-fence";

// 1. Policies. Deny by default: anything not granted here is refused.
const permissions = createPermissionEngine({
  policies: [
    { id: "hr-read-employees", action: "employee.read", effect: "allow", roles: ["hr", "manager"] },
    { id: "hr-update-employees", action: "employee.update", effect: "allow", roles: ["hr"] },
    { id: "payroll-needs-approval", action: "payroll.run", effect: "require_approval", roles: ["finance"] },
    { id: "no-payroll-for-contractors", action: "payroll.*", effect: "deny", roles: ["contractor"] },
    { id: "everyone-reads-handbook", action: "handbook.read", effect: "allow", roles: "*" },
  ],
  // The handbook belongs to no tenant.
  globalResourceTypes: ["handbook"],
});

// 2. Principals come from YOUR session or auth system, never from the model.
const alice: Principal = { id: "alice", tenantId: "acme", roles: ["hr"] };
const bob: Principal = { id: "bob", tenantId: "acme", roles: ["finance", "contractor"] };
const carol: Principal = { id: "carol", tenantId: "acme", roles: ["finance"] };

// 3. What the app does with a decision before running a tool.
async function runTool(request: AuthorizationRequest): Promise<string> {
  const decision: Decision = await permissions.authorize(request);
  switch (decision.effect) {
    case "allow":
      return `ran ${request.action}`;
    case "require_approval":
      // Do NOT run the tool. Create an approval request for a trusted person.
      return `queued ${request.action} for approval`;
    case "deny":
      // Tell the model only the effect and reason code, never policy details.
      return `refused: ${JSON.stringify(toPublicDecision(decision))}`;
  }
}

const employeeInAcme = { type: "employee", id: "emp_42", tenantId: "acme" };
const employeeInGlobex = { type: "employee", id: "emp_7", tenantId: "globex" };

const scenarios: { label: string; request: AuthorizationRequest; expected: Decision["effect"] }[] = [
  {
    label: "HR reads an employee in their own tenant",
    request: { action: "employee.read", principal: alice, resource: employeeInAcme },
    expected: "allow",
  },
  {
    label: "HR reads an employee in another tenant",
    request: { action: "employee.read", principal: alice, resource: employeeInGlobex },
    expected: "deny",
  },
  {
    label: "Model tries to grant itself admin through tool arguments",
    request: {
      action: "employee.delete",
      principal: alice,
      resource: employeeInAcme,
      input: { roles: ["admin"], principal: { roles: ["admin"] } },
    },
    expected: "deny",
  },
  {
    label: "Finance runs payroll",
    request: {
      action: "payroll.run",
      principal: carol,
      resource: { type: "payroll", id: "2026_12", tenantId: "acme" },
    },
    expected: "require_approval",
  },
  {
    label: "Finance contractor runs payroll (deny wins over approval)",
    request: {
      action: "payroll.run",
      principal: bob,
      resource: { type: "payroll", id: "2026_12", tenantId: "acme" },
    },
    expected: "deny",
  },
  {
    label: "Anyone reads the global handbook",
    request: { action: "handbook.read", principal: bob, resource: { type: "handbook", id: "v3" } },
    expected: "allow",
  },
];

for (const { label, request, expected } of scenarios) {
  const outcome = await runTool(request);
  const decision = await permissions.authorize(request);
  assert.equal(decision.effect, expected, label);
  console.log(`${decision.effect.padEnd(16)} ${label}\n${" ".repeat(17)}-> ${outcome}`);
}

// 4. Configuration mistakes fail at startup, not silently at request time.
try {
  createPermissionEngine({
    policies: [
      // @ts-expect-error `approval` settings arrive in 0.3; unknown keys are rejected.
      { id: "payroll-approvers", action: "payroll.run", effect: "require_approval", roles: ["finance"], approval: { approverRoles: ["cfo"] } },
    ],
  });
  assert.fail("expected a ConfigurationError");
} catch (error) {
  assert.ok(error instanceof ConfigurationError);
  console.log(`\nConfigurationError at startup: ${error.message}`);
}
