import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts", "tools/**/*.test.ts"],
    testTimeout: 60_000,
    pool: "forks",
    setupFiles: ["tests/setup/yield.ts"],
  },
});
