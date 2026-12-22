// Vitest settings for mutation testing (`pnpm mutation`): runtime tests only,
// no type tests and no coverage, so each mutant runs fast.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/security/**/*.test.ts", "tests/property/**/*.test.ts", "tests/integration/**/*.test.ts"],
  },
});
