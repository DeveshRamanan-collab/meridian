import { describe, expect, it } from "vitest";
import { springs } from "../../src/design/tokens";
import { activeFrameCount, advance } from "../../src/ui/motion/frame";
import { spring, tween } from "../../src/ui/motion/spring";

describe("spring", () => {
  it("arrives at its target and then stops using the frame loop", () => {
    const seen: number[] = [];
    const s = spring(0, springs.snappy, (v) => seen.push(v));
    s.set(100);
    expect(s.resting).toBe(false);
    expect(activeFrameCount()).toBe(1);
    advance(1500);
    expect(s.value).toBe(100);
    expect(s.velocity).toBe(0);
    expect(s.resting).toBe(true);
    expect(activeFrameCount()).toBe(0);
    expect(seen.at(-1)).toBe(100);
  });

  it("settles each preset within a second or so, with little overshoot", () => {
    for (const [name, cfg] of Object.entries(springs)) {
      let peak = 0;
      const s = spring(0, cfg, (v) => (peak = Math.max(peak, v)));
      s.set(1);
      advance(1600);
      expect(s.resting, `${name} at rest`).toBe(true);
      expect(peak, `${name} overshoot`).toBeLessThan(1.08);
    }
  });

  it("keeps its velocity when retargeted mid-flight", () => {
    const s = spring(0, springs.soft);
    s.set(100);
    advance(80);
    const v = s.velocity;
    expect(v).toBeGreaterThan(0);
    s.set(-50);
    expect(s.velocity).toBe(v);
    advance(3000);
    expect(s.value).toBe(-50);
  });

  it("accepts a throw velocity", () => {
    const s = spring(0, springs.heavy);
    s.set(0, 800);
    advance(48);
    expect(s.value).toBeGreaterThan(10);
    advance(4000);
    expect(s.value).toBe(0);
  });

  it("resolves settled() when it comes to rest, and at once when already resting", async () => {
    const s = spring(0, springs.snappy);
    await s.settled();
    s.set(5);
    let done = false;
    void s.settled().then(() => (done = true));
    advance(2000);
    await Promise.resolve();
    expect(done).toBe(true);
  });

  it("jumps without animating", () => {
    const s = spring(0, springs.snappy);
    s.set(10);
    s.jump(3);
    expect(s.value).toBe(3);
    expect(s.resting).toBe(true);
    expect(activeFrameCount()).toBe(0);
  });
});

describe("tween", () => {
  it("runs from 0 to 1 over its duration and reports completion once", () => {
    const seen: number[] = [];
    let done = 0;
    tween(240, (t) => seen.push(t), { onDone: () => done++ });
    advance(400);
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(1);
    expect(done).toBe(1);
    expect(activeFrameCount()).toBe(0);
  });
});
