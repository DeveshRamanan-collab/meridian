import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Browser-driven tests: each one launches headless Chromium through Playwright and drives the
// built page against the mock of the desktop API in tests/harness.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/e2e/**/*.e2e.ts", "spike/**/*.e2e.ts"],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    pool: "forks",
    fileParallelism: false,
  },
});
