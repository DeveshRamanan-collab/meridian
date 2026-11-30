/**
 * The page's Claude (PLAN.md 24.1): the artifact's `sample` capability, wrapped for the core
 * worker's bridge (src/workers/samplerpc.ts). This is the only code that calls
 * `claude.use("sample")`. It resolves null wherever this view has no Claude (a saved copy of the
 * page, a view that was not granted it, the published page served on its own), and every caller
 * designs for that: Meridian works fully without Claude.
 */
/// <reference path="./contract/claude.d.ts" />
/// <reference path="./contract/sample.d.ts" />
import type { PageSample } from "../workers/samplerpc";

/** The platform's cap when `limits()` cannot say (256 KiB). */
const DEFAULT_MAX_PROMPT_BYTES = 262_144;

export async function openPageSample(): Promise<PageSample | null> {
  const runtime = (globalThis as { claude?: Claude }).claude;
  if (!runtime || typeof runtime.use !== "function") return null;
  const sample = await runtime.use("sample").catch(() => null);
  if (!sample) return null;
  const limits = await sample.limits().catch(() => null);
  return {
    info: {
      tools: !!limits?.tools,
      maxTools: limits?.tools?.maxCount ?? 0,
      maxPromptBytes: limits?.maxPromptBytes ?? DEFAULT_MAX_PROMPT_BYTES,
    },
    call: (input, o) => sample(input, o),
  };
}
