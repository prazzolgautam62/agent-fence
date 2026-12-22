// Installs the packed tarball into a clean project and runs it from ESM and CommonJS.
// Usage: node tests/pack/smoke.mjs   (after `pnpm build`)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPackedPackage, pkg, run } from "./pack.mjs";

const name = JSON.stringify(pkg.name);

const esm = `
import assert from "node:assert/strict";
import { ConditionError, ConfigurationError, createPermissionEngine, isOwner, toPublicDecision } from ${name};

const engine = createPermissionEngine({
  policies: [
    { id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] },
    { id: "payroll", action: "payroll.process", effect: "require_approval", roles: ["finance"] },
  ],
});
const hr = { id: "user_1", tenantId: "tenant_a", roles: ["hr"] };
const employee = { type: "employee", id: "emp_1", tenantId: "tenant_a" };

assert.deepEqual(
  await engine.authorize({ action: "employee.read", principal: hr, resource: employee }),
  { effect: "allow", reason: "allowed_by_policy", policyId: "hr-read" },
);
assert.deepEqual(
  await engine.authorize({
    action: "employee.read",
    principal: hr,
    resource: { ...employee, tenantId: "tenant_b" },
  }),
  { effect: "deny", reason: "tenant_mismatch" },
);
assert.deepEqual(
  toPublicDecision(
    await engine.authorize({
      action: "payroll.process",
      principal: { ...hr, roles: ["finance"] },
      resource: { type: "payroll", id: "2026_12", tenantId: "tenant_a" },
    }),
  ),
  { effect: "require_approval", reason: "approval_required" },
);
assert.throws(() => createPermissionEngine({ policies: [{ id: "p" }] }), ConfigurationError);

const errors = [];
const conditional = createPermissionEngine({
  policies: [
    { id: "own", action: "doc.read", effect: "allow", roles: "*", when: isOwner() },
    { id: "slow", action: "doc.update", effect: "allow", roles: "*", when: () => new Promise(() => {}) },
    { id: "guard", action: "*", effect: "deny", roles: "*", priority: 10, when: async ({ input }) => input?.dangerous === true },
  ],
  conditionTimeoutMs: 50,
  onConditionError: (error) => errors.push(error),
});
const doc = (ownerId) => ({ type: "doc", id: "d1", tenantId: "tenant_a", attributes: { ownerId } });
assert.equal((await conditional.authorize({ action: "doc.read", principal: hr, resource: doc("user_1") })).effect, "allow");
assert.equal((await conditional.authorize({ action: "doc.read", principal: hr, resource: doc("user_2") })).effect, "deny");
assert.equal(
  (await conditional.authorize({ action: "doc.read", principal: hr, resource: doc("user_1"), input: { dangerous: true } })).policyId,
  "guard",
);
assert.deepEqual(await conditional.authorize({ action: "doc.update", principal: hr, resource: doc("user_1") }), {
  effect: "deny",
  reason: "policy_error",
  policyId: "slow",
});
assert.ok(errors[0] instanceof ConditionError && errors[0].failure === "timeout");
console.log("ESM import: ok");
`;

const cjs = `
const assert = require("node:assert/strict");
const { createPermissionEngine } = require(${name});
const engine = createPermissionEngine({
  policies: [{ id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] }],
});
engine
  .authorize({
    action: "employee.read",
    principal: { id: "user_1", tenantId: "tenant_a", roles: ["hr"] },
    resource: { type: "employee", id: "emp_1", tenantId: "tenant_a" },
  })
  .then((decision) => {
    assert.equal(decision.effect, "allow");
    console.log("CommonJS require: ok");
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
`;

const { dir, cleanup } = installPackedPackage();
try {
  writeFileSync(join(dir, "esm.mjs"), esm);
  writeFileSync(join(dir, "cjs.cjs"), cjs);
  run(process.execPath, ["esm.mjs"], dir);
  run(process.execPath, ["cjs.cjs"], dir);
  console.log(`Smoke test passed for ${pkg.name}@${pkg.version} on Node ${process.version}`);
} finally {
  cleanup();
}
