import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// The artifact runtime mock's own self-tests. vitest.e2e.config.ts does not include
// tests/harness, so run these with this config:
//   npx vitest run --config tests/harness/vitest.harness.config.ts
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: {
    include: ["tests/harness/**/*.e2e.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    pool: "forks",
    fileParallelism: false,
  },
});
