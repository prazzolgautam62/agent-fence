// Installs the packed tarball into a clean project and runs it from ESM and CommonJS.
// Usage: node tests/pack/smoke.mjs   (after `pnpm build`)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPackedPackage, pkg, run } from "./pack.mjs";

const name = JSON.stringify(pkg.name);

const esm = `
import assert from "node:assert/strict";
import { ConfigurationError, createPermissionEngine, toPublicDecision } from ${name};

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
