// Installs the packed tarball into a clean project and runs it from ESM and CommonJS.
// Usage: node tests/pack/smoke.mjs   (after `pnpm build`)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPackedPackage, pkg, run } from "./pack.mjs";

const name = JSON.stringify(pkg.name);

const esm = `
import assert from "node:assert/strict";
import { createPermissionEngine } from ${name};

const engine = createPermissionEngine({
  policies: [{ id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] }],
});
const decision = await engine.authorize({
  action: "employee.read",
  principal: { id: "user_1", tenantId: "tenant_a", roles: ["hr"] },
  resource: { type: "employee", id: "emp_1", tenantId: "tenant_a" },
});
assert.equal(typeof decision.effect, "string");
assert.equal(typeof decision.reason, "string");
assert.throws(() => createPermissionEngine({}), TypeError);
console.log("ESM import: ok");
`;

const cjs = `
const assert = require("node:assert/strict");
const { createPermissionEngine } = require(${name});
assert.equal(typeof createPermissionEngine, "function");
console.log("CommonJS require: ok");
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
