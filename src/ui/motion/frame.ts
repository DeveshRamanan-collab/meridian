/**
 * One animation loop for the whole app (PLAN.md 12.1: "one spring integrator on rAF").
 *
 * Everything that moves subscribes here instead of calling requestAnimationFrame itself, so
 * there is one callback per display frame, work stops completely when nothing is subscribed,
 * and tests can drive time by hand with `advance`.
 */

export type FrameCallback = (dtMs: number, nowMs: number) => void;

const subscribers = new Set<FrameCallback>();
let rafId: number | null = null;
let last = 0;
let manualNow = 0;

const hasRaf = typeof requestAnimationFrame === "function";

function tick(now: number): void {
  rafId = null;
  // A tab that was hidden, or a breakpoint, would otherwise produce one enormous step.
  const dt = Math.min(64, Math.max(0, now - last));
  last = now;
  run(dt, now);
  if (subscribers.size > 0) schedule();
}

function run(dt: number, now: number): void {
  for (const cb of [...subscribers]) {
    if (subscribers.has(cb)) cb(dt, now);
  }
}

function schedule(): void {
  if (rafId !== null || !hasRaf) return;
  rafId = requestAnimationFrame(tick);
}

/** Calls `cb` once per display frame until the returned function is called. */
export function onFrame(cb: FrameCallback): () => void {
  if (subscribers.size === 0 && hasRaf) last = performance.now();
  subscribers.add(cb);
  schedule();
  return () => {
    subscribers.delete(cb);
  };
}

/** Number of active subscribers: zero means the loop is asleep. */
export function activeFrameCount(): number {
  return subscribers.size;
}

/**
 * Advances time by hand, in steps of at most 16 ms. For tests and for rendering a
 * deterministic frame for a screenshot; never call it from app code.
 */
export function advance(ms: number): void {
  let left = ms;
  while (left > 0) {
    const dt = Math.min(16, left);
    left -= dt;
    manualNow += dt;
    run(dt, manualNow);
  }
}
