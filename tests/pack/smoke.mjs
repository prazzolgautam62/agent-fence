// Installs the packed tarball into a clean project and runs it from ESM and CommonJS.
// Usage: node tests/pack/smoke.mjs   (after `pnpm build`)
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPackedPackage, pkg, root, run } from "./pack.mjs";

const name = JSON.stringify(pkg.name);

const esm = `
import assert from "node:assert/strict";
import { ConditionError, ConfigurationError, createGuard, createPermissionEngine, isOwner, toPublicDecision } from ${name};
import { createMemoryApprovalStore, createMemoryAuditSink, verifyApprovalStore } from ${JSON.stringify(pkg.name + "/testing")};
import { guardMcpTool } from ${JSON.stringify(pkg.name + "/mcp")};
import { guardToolExecute } from ${JSON.stringify(pkg.name + "/ai-sdk")};

const engine = createPermissionEngine({
  policies: [
    { id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] },
    { id: "payroll", action: "payroll.process", effect: "require_approval", roles: ["finance"], approval: { approverRoles: ["cfo"] } },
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

// Guarded execution with a payload-bound, single-use approval.
const approvals = createMemoryApprovalStore();
const audit = createMemoryAuditSink();
const guard = createGuard({ engine, approvals, audit });
const finance = { ...hr, id: "fin_1", roles: ["finance"] };
const cfo = { ...hr, id: "cfo_1", roles: ["cfo"] };
const payroll = (input) => ({
  action: "payroll.process",
  principal: finance,
  resource: { type: "payroll", id: "2026_12", tenantId: "tenant_a" },
  input,
});
const created = await guard.requestApproval(payroll({ total: 100 }));
assert.equal(created.status, "pending");
assert.equal((await guard.decideApproval({ approvalId: created.approvalId, approver: finance, outcome: "approve" })).decision.reason, "approval_self_forbidden");
assert.equal((await guard.decideApproval({ approvalId: created.approvalId, approver: cfo, outcome: "approve" })).status, "approved");
let runs = 0;
const tampered = await guard.execute({ request: payroll({ total: 999 }), approvalId: created.approvalId, run: () => runs++ });
assert.equal(tampered.decision.reason, "approval_binding_mismatch");
const executed = await guard.execute({ request: payroll({ total: 100 }), approvalId: created.approvalId, run: (input) => input.total });
assert.equal(executed.status, "executed");
assert.equal(executed.value, 100);
const replay = await guard.execute({ request: payroll({ total: 100 }), approvalId: created.approvalId, run: () => runs++ });
assert.equal(replay.decision.reason, "approval_consumed");
assert.equal(runs, 0);
assert.ok(audit.events().length > 0 && !JSON.stringify(audit.events()).includes('"total"'));
await verifyApprovalStore(createMemoryApprovalStore);

// Adapters: an MCP tool and an AI SDK execute function over the same guard.
const toolOptions = {
  guard,
  action: "payroll.process",
  principal: (context) => context.user,
  resource: () => ({ type: "payroll", id: "2026_01", tenantId: "tenant_a" }),
  input: ({ approvalId, ...rest }) => rest,
  approvalId: (args) => args.approvalId,
};
const mcpTool = guardMcpTool(toolOptions, (input) => ({ content: [{ type: "text", text: String(input.total) }] }));
const pending = await mcpTool({ total: 7 }, { user: finance });
assert.equal(pending.isError, true);
const { status, approvalId } = JSON.parse(pending.content[0].text);
assert.equal(status, "approval_pending");
await guard.decideApproval({ approvalId, approver: cfo, outcome: "approve" });
assert.deepEqual(await mcpTool({ total: 7, approvalId }, { user: finance }), { content: [{ type: "text", text: "7" }] });
const execute = guardToolExecute(toolOptions, (input) => ({ paid: input.total }));
assert.equal((await execute({ total: 8 }, { toolCallId: "c1", user: finance })).status, "approval_pending");
console.log("ESM import: ok");
`;

const cjs = `
const assert = require("node:assert/strict");
const { createPermissionEngine, createGuard } = require(${name});
const { createMemoryApprovalStore } = require(${JSON.stringify(pkg.name + "/testing")});
assert.equal(typeof require(${JSON.stringify(pkg.name + "/mcp")}).guardMcpTool, "function");
assert.equal(typeof require(${JSON.stringify(pkg.name + "/ai-sdk")}).guardToolExecute, "function");
assert.equal(typeof createGuard, "function");
assert.equal(typeof createMemoryApprovalStore, "function");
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

  // The examples are TypeScript; run them with Node's type stripping where available.
  if (process.features.typescript) {
    for (const example of readdirSync(join(root, "examples"))) {
      // Only single-file examples that need nothing but this package; the others have their own tests.
      const manifest = JSON.parse(readFileSync(join(root, "examples", example, "package.json"), "utf8"));
      if (Object.keys(manifest.dependencies ?? {}).some((dependency) => dependency !== pkg.name)) continue;
      const file = `example-${example}.ts`;
      copyFileSync(join(root, "examples", example, "index.ts"), join(dir, file));
      run(process.execPath, [file], dir);
      console.log(`Example ${example}: ok`);
    }
  } else {
    console.log("Skipping examples: this Node.js version cannot run TypeScript directly.");
  }
  console.log(`Smoke test passed for ${pkg.name}@${pkg.version} on Node ${process.version}`);
} finally {
  cleanup();
}
