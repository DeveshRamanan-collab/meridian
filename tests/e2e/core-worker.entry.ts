/**
 * Test page for tests/e2e/core-worker.e2e.ts: exposes the core factories so the test can drive
 * them from the page, exactly as the app does.
 */
import { MemoryFs } from "@/store/fs";
import { createCore, createDemoCore, stopCore } from "@/workers/start";

(globalThis as { __meridianTest?: unknown }).__meridianTest = { createCore, createDemoCore, stopCore, MemoryFs };
document.getElementById("app")!.textContent = "ready";
