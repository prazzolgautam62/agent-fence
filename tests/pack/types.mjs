// Type-checks a consumer project against the packed tarball with several TypeScript versions
// and module resolution modes.
// Usage: node tests/pack/types.mjs [typescript-version ...]   (after `pnpm build`)
// Example: node tests/pack/types.mjs 5.5 6.0 7.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPackedPackage, pkg, run } from "./pack.mjs";

const versions = process.argv.length > 2 ? process.argv.slice(2) : ["5.5", "6.0", "7.0"];

const consumer = `
import {
  ConditionError,
  ConfigurationError,
  createPermissionEngine,
  isOwner,
  toPublicDecision,
  type Condition,
  type Decision,
  createGuard,
  type ExecuteResult,
  type Effect,
  type Policy,
  type ReasonCode,
} from ${JSON.stringify(pkg.name)};
import { createMemoryApprovalStore, createMemoryAuditSink, fakePrincipal } from ${JSON.stringify(pkg.name + "/testing")};

const policies: Policy[] = [
  { id: "hr-read", action: "employee.read", effect: "allow", roles: ["hr"] },
  { id: "any-read", action: "handbook.*", effect: "allow", roles: "*" },
  { id: "own", action: "doc.read", effect: "allow", roles: "*", when: isOwner("authorId"), priority: 1 },
];

const underLimit: Condition = async ({ input }) =>
  typeof input === "object" && input !== null && (input as { amount?: unknown }).amount === 1;

export const withConditions = createPermissionEngine({
  policies: [...policies, { id: "small", action: "refund.create", effect: "allow", roles: "*", when: underLimit }],
  conditionTimeoutMs: 100,
  onConditionError: (error: ConditionError) => error.failure satisfies "threw" | "timeout" | "invalid_result",
});

export async function check(): Promise<[Effect, ReasonCode]> {
  const engine = createPermissionEngine({ policies });
  const decision: Decision = await engine.authorize({
    action: "employee.read",
    principal: { id: "user_1", tenantId: "tenant_a", roles: ["hr"] },
    resource: { type: "employee", id: "emp_1", tenantId: "tenant_a" },
    input: { reason: "audit" },
  });
  const safe: { readonly effect: Effect; readonly reason: ReasonCode } = toPublicDecision(decision);
  return [safe.effect, safe.reason];
}

export async function guarded(): Promise<ExecuteResult<number>> {
  const engine = createPermissionEngine({
    policies: [
      { id: "pay", action: "payroll.run", effect: "require_approval", roles: ["finance"], approval: { approverRoles: ["cfo"], ttlMs: 60_000 } },
    ],
  });
  const guard = createGuard({ engine, approvals: createMemoryApprovalStore(), audit: createMemoryAuditSink() });
  return guard.execute({
    request: {
      action: "payroll.run",
      principal: fakePrincipal({ roles: ["finance"] }),
      resource: { type: "payroll", id: "1", tenantId: "tenant_test" },
      input: { total: 5 },
    },
    run: (input) => input.total,
  });
}

export function isConfigError(error: unknown): number | undefined {
  return error instanceof ConfigurationError ? error.policyIndex : undefined;
}

// @ts-expect-error "maybe" is not a valid effect
export const invalid: Policy = { id: "x", action: "a.b", effect: "maybe", roles: [] };
`;

const base = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noEmit: true,
  skipLibCheck: false,
  target: "es2022",
  types: [],
};

const configs = {
  "tsconfig.nodenext.json": { ...base, module: "nodenext", moduleResolution: "nodenext" },
  "tsconfig.bundler.json": { ...base, module: "esnext", moduleResolution: "bundler" },
};

for (const version of versions) {
  console.log(`\n== TypeScript ${version}`);
  const { dir, cleanup } = installPackedPackage([`typescript@${version}`]);
  try {
    writeFileSync(join(dir, "consumer.ts"), consumer);
    for (const [file, compilerOptions] of Object.entries(configs)) {
      writeFileSync(join(dir, file), JSON.stringify({ compilerOptions, files: ["consumer.ts"] }, null, 2));
      console.log(`-- ${file}`);
      run(join(dir, "node_modules", ".bin", "tsc"), ["-p", file], dir);
    }
  } finally {
    cleanup();
  }
}
console.log(`\nType check passed for ${pkg.name}@${pkg.version} with TypeScript ${versions.join(", ")}`);
