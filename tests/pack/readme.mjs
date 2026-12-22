// Verifies the README: every TypeScript block preceded by a `<!-- verified ... -->`
// comment is type-checked and run against the packed package, and each
// `console.log(...); // expected` comment must match what the block prints.
// Usage: node tests/pack/readme.mjs   (after `pnpm build`)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPackedPackage, pkg, root, run } from "./pack.mjs";

const readme = readFileSync(join(root, "README.md"), "utf8");
const blocks = [...readme.matchAll(/<!-- verified[^>]*-->\s*```ts\n([\s\S]*?)```/g)].map((match) => match[1]);
if (blocks.length === 0) throw new Error("No verified blocks found in README.md");

/** Removes whitespace and normalizes quotes, so util.inspect output compares with JSON-ish comments. */
const normalize = (text) => text.replace(/'/g, '"').replace(/\s+/g, "");

const { dir, cleanup } = installPackedPackage([
  "typescript@~6.0.3",
  "@types/node@22",
  // For the MCP example.
  "@modelcontextprotocol/server@2.6.0",
  "zod@4.6.7",
]);
try {
  const files = blocks.map((code, index) => {
    const file = `block${String(index + 1)}.ts`;
    writeFileSync(join(dir, file), code);
    return file;
  });
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        target: "es2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        types: ["node"],
        outDir: "out",
        skipLibCheck: false,
      },
      files,
    }),
  );
  run(process.execPath, [join(dir, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"], dir);

  blocks.forEach((code, index) => {
    const output = normalize(
      execFileSync(process.execPath, [join("out", `block${String(index + 1)}.js`)], { cwd: dir, encoding: "utf8" }),
    );
    const expectations = [...code.matchAll(/console\.log\(.*\);\s*\/\/\s*(.+)$/gm)].map((match) => {
      const comment = match[1].trim();
      return /^".*"$/.test(comment) ? comment.slice(1, -1) : comment;
    });
    for (const expected of expectations) {
      if (!output.includes(normalize(expected))) {
        throw new Error(`README block ${String(index + 1)}: expected output to contain ${expected}\nGot: ${output}`);
      }
    }
    console.log(`README block ${String(index + 1)}: ok (${String(expectations.length)} expected outputs)`);
  });
  console.log(`README verified against ${pkg.name}@${pkg.version}`);
} finally {
  cleanup();
}
