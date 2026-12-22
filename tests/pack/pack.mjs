// Shared helpers for testing the packed npm artifact (what users actually install).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "../..");
export const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const shell = process.platform === "win32";

export function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: "inherit", shell });
}

/**
 * Packs the already-built package, installs the tarball into a fresh temporary
 * project (plus any extra packages), and returns that project's directory.
 */
export function installPackedPackage(extraPackages = []) {
  const dir = mkdtempSync(join(tmpdir(), "agent-fence-pack-"));
  const output = execFileSync(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", dir],
    { cwd: root, encoding: "utf8", shell },
  );
  const [{ filename, files }] = JSON.parse(output);

  if (!files.some((file) => file.path === "dist/index.js")) {
    throw new Error("dist/index.js is missing from the tarball. Run the build first.");
  }

  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "pack-consumer", private: true, type: "module" }, null, 2),
  );
  run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "--no-package-lock",
      join(dir, filename),
      ...extraPackages,
    ],
    dir,
  );

  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
