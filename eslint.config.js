// @ts-check
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const nodeScriptGlobals = {
  console: "readonly",
  process: "readonly",
  URL: "readonly",
};

export default defineConfig(
  // Examples import the built package, so they are type-checked by `pnpm examples` after the build.
  globalIgnores(["dist/", "coverage/", "reports/", ".stryker-tmp/", "**/node_modules/", "examples/"]),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // `const { approvalId, ...rest } = args` is the idiomatic way to drop a field.
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
    },
  },

  // Library source: web-standard APIs only, so it runs on Node, Bun, Deno and edge runtimes.
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^node:",
              message: "src/ must not import Node.js built-ins. Use web-standard APIs.",
            },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "process", message: "src/ must not use Node.js globals." },
        { name: "Buffer", message: "src/ must not use Node.js globals." },
        { name: "require", message: "src/ is ESM only." },
        { name: "__dirname", message: "src/ must not use Node.js globals." },
        { name: "__filename", message: "src/ must not use Node.js globals." },
      ],
    },
  },

  // Plain JS/MJS files (config, scripts) are not part of the TypeScript project.
  {
    files: ["**/*.js", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: nodeScriptGlobals },
  },
);
