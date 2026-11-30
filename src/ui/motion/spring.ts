/**
 * Springs and timed tweens on the shared frame loop.
 *
 *   const x = spring(0, springs.snappy, (v) => (el.style.transform = `translateX(${v}px)`));
 *   x.set(120);          // animate towards 120, keeping the current velocity
 *   x.jump(0);           // move at once
 *
 * With reduced motion on, `set` arrives at once: position changes become cuts, and the
 * 120 ms cross-fade of PLAN.md 12.1 is done by CSS opacity on the element concerned.
 */
import { reducedMotion } from "@/design/tokens";
import { onFrame } from "./frame";

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
}

export interface Spring {
  readonly value: number;
  readonly velocity: number;
  readonly target: number;
  readonly resting: boolean;
  /** Animate to `target`. `velocity` replaces the current velocity (units per second), for throws. */
  set(target: number, velocity?: number): void;
  /** Move to `value` at once and stop. */
  jump(value: number): void;
  /** Resolves the next time the spring comes to rest. */
  settled(): Promise<void>;
  /** Stops where it is and drops the update callback. */
  dispose(): void;
}

const STEP_S = 1 / 240; // fixed integration step: stable for every spring in tokens.ts

export function spring(
  initial: number,
  config: SpringConfig,
  onUpdate?: (value: number, velocity: number) => void,
  opts: { restDelta?: number; restSpeed?: number; respectReducedMotion?: boolean } = {},
): Spring {
  const restDelta = opts.restDelta ?? 0.001;
  const restSpeed = opts.restSpeed ?? 0.01;
  const respectReduced = opts.respectReducedMotion ?? true;
  const mass = config.mass ?? 1;
  let value = initial;
  let velocity = 0;
  let target = initial;
  let stop: (() => void) | null = null;
  let waiters: (() => void)[] = [];
  let carry = 0;
  let disposed = false;

  function rest(): void {
    if (stop) {
      stop();
      stop = null;
    }
    carry = 0;
    const w = waiters;
    waiters = [];
    for (const f of w) f();
  }

  function step(dtMs: number): void {
    carry += dtMs / 1000;
    while (carry >= STEP_S) {
      carry -= STEP_S;
      const force = -config.stiffness * (value - target) - config.damping * velocity;
      velocity += (force / mass) * STEP_S;
      value += velocity * STEP_S;
    }
    if (Math.abs(value - target) < restDelta && Math.abs(velocity) < restSpeed) {
      value = target;
      velocity = 0;
      onUpdate?.(value, 0);
      rest();
      return;
    }
    onUpdate?.(value, velocity);
  }

  return {
    get value() {
      return value;
    },
    get velocity() {
      return velocity;
    },
    get target() {
      return target;
    },
    get resting() {
      return stop === null;
    },
    set(next, v) {
      if (disposed) return;
      target = next;
      if (v !== undefined) velocity = v;
      if (respectReduced && reducedMotion.peek()) {
        value = next;
        velocity = 0;
        onUpdate?.(value, 0);
        rest();
        return;
      }
      if (value === target && velocity === 0) {
        rest();
        return;
      }
      if (!stop) stop = onFrame(step);
    },
    jump(v) {
      value = v;
      target = v;
      velocity = 0;
      onUpdate?.(value, 0);
      rest();
    },
    settled() {
      if (stop === null) return Promise.resolve();
      return new Promise<void>((resolve) => waiters.push(resolve));
    },
    dispose() {
      disposed = true;
      onUpdate = undefined;
      rest();
    },
  };
}

/** A spring per component of a point or colour, updated together. */
export function springVec(
  initial: readonly number[],
  config: SpringConfig,
  onUpdate?: (value: number[]) => void,
): { set(target: readonly number[]): void; jump(value: readonly number[]): void; readonly value: number[]; dispose(): void } {
  const out = initial.slice();
  let queued = false;
  const flush = () => {
    queued = false;
    onUpdate?.(out);
  };
  const parts = initial.map((v, i) =>
    spring(v, config, (x) => {
      out[i] = x;
      if (!queued) {
        queued = true;
        queueMicrotask(flush);
      }
    }),
  );
  return {
    set(t) {
      parts.forEach((p, i) => p.set(t[i] ?? p.target));
    },
    jump(v) {
      parts.forEach((p, i) => p.jump(v[i] ?? p.value));
    },
    get value() {
      return out;
    },
    dispose() {
      parts.forEach((p) => p.dispose());
    },
  };
}

/**
 * A timed tween from 0 to 1 over `durationMs`, eased. Returns a cancel function. With
 * reduced motion on it reports 1 at once.
 */
export function tween(
  durationMs: number,
  onUpdate: (t: number) => void,
  opts: { ease?: (t: number) => number; onDone?: () => void } = {},
): () => void {
  if (reducedMotion.peek() || durationMs <= 0) {
    onUpdate(1);
    opts.onDone?.();
    return () => {};
  }
  let elapsed = 0;
  const ease = opts.ease ?? ((t: number) => t);
  const stop = onFrame((dt) => {
    elapsed += dt;
    const t = Math.min(1, elapsed / durationMs);
    onUpdate(ease(t));
    if (t >= 1) {
      stop();
      opts.onDone?.();
    }
  });
  return stop;
}
