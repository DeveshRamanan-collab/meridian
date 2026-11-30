/**
 * Starts a Web Worker from bundled source text (imported with `?worker`, see scripts/build.mjs).
 * The artifact is one page, so workers come from Blob URLs (PLAN.md 15.2, F0 test 1). Under
 * Node (tests) the same modules run directly in-process instead; this file is browser-only.
 */
export function spawnWorker(source: string, name?: string): Worker {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    return new Worker(url, { name });
  } finally {
    // The worker has fetched its script once construction returns; the URL is no longer needed.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
