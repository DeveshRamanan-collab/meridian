import { describe, expect, it } from "vitest";
import { springs } from "@/design/tokens";
import { advance } from "@/ui/motion/frame";
import { spring } from "@/ui/motion/spring";
import {
  clampPitch,
  createVelocityTracker,
  DEG,
  facingYaw,
  fitDistance,
  MAX_THROW,
  nearestTurn,
  nearestView,
  orbitPosition,
  PITCH_MAX,
  PITCH_MIN,
  RELEASE_SECONDS,
  releaseTarget,
  snapYaw,
  stepYaw,
  viewName,
  wrapAngle,
} from "@/ui/atlas/orbit";

describe("atlas orbit maths", () => {
  it("snaps to front, left, back and right within 8 degrees and not beyond", () => {
    const views = [0, 90, 180, 270, -90, 360, 450];
    for (const base of views) {
      for (const off of [-8, -5, 0, 3, 7.9, 8]) expect(snapYaw((base + off) * DEG)).toBeCloseTo(base * DEG, 9);
      for (const off of [-20, -8.2, 8.2, 44]) expect(snapYaw((base + off) * DEG)).toBeCloseTo((base + off) * DEG, 9);
    }
    expect(nearestView(185 * DEG).view).toBe("back");
    expect(nearestView(-95 * DEG).view).toBe("right");
    expect(nearestView(95 * DEG).view).toBe("left");
    expect(nearestView(2 * Math.PI + 0.01).view).toBe("front");
  });

  it("lands a thrown rotation a fixed time ahead, snapped when it ends near a canonical view", () => {
    expect(releaseTarget(0.5, 0)).toBeCloseTo(0.5, 9);
    expect(releaseTarget(0.3, 1)).toBeCloseTo(0.3 + RELEASE_SECONDS, 9);
    const nearBack = Math.PI - 5 * DEG - 2 * RELEASE_SECONDS;
    expect(releaseTarget(nearBack, 2)).toBeCloseTo(Math.PI, 9);
    expect(releaseTarget(0.4, 1e6)).toBeCloseTo(snapYaw(0.4 + MAX_THROW * RELEASE_SECONDS), 9);
  });

  it("coasts to rest on the soft spring in about 900 ms without speeding up or overshooting", () => {
    const start = 20 * DEG;
    const speed = 3; // radians a second at release
    const target = releaseTarget(start, speed);
    const s = spring(start, springs.soft);
    s.set(target, speed);
    let last = speed;
    let previous = start;
    for (let t = 0; t < 900; t += 16) {
      advance(16);
      expect(s.velocity).toBeLessThanOrEqual(last + 1e-9);
      expect(s.value).toBeGreaterThanOrEqual(previous - 1e-9);
      expect(s.value).toBeLessThanOrEqual(target + 1e-6);
      last = s.velocity;
      previous = s.value;
    }
    expect(Math.abs(s.value - target)).toBeLessThan(0.2 * DEG);
    advance(400);
    expect(s.resting).toBe(true);
    expect(s.value).toBe(target);
    s.dispose();
  });

  it("steps 45 degrees at a time from any angle", () => {
    expect(stepYaw(0, 1)).toBeCloseTo(45 * DEG, 9);
    expect(stepYaw(0, -1)).toBeCloseTo(-45 * DEG, 9);
    expect(stepYaw(10 * DEG, 1)).toBeCloseTo(45 * DEG, 9);
    expect(stepYaw(10 * DEG, -1)).toBeCloseTo(0, 9);
    expect(stepYaw(90 * DEG, 1)).toBeCloseTo(135 * DEG, 9);
  });

  it("wraps angles, takes the short way round and names views", () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(-Math.PI, 9);
    expect(nearestTurn(350 * DEG, 0)).toBeCloseTo(360 * DEG, 9);
    expect(nearestTurn(10 * DEG, 350 * DEG)).toBeCloseTo(-10 * DEG, 9);
    expect(viewName(0)).toBe("Front");
    expect(viewName(Math.PI)).toBe("Back");
    expect(viewName(Math.PI / 2)).toBe("Left");
    expect(viewName(-Math.PI / 4)).toBe("Front right");
    expect(facingYaw(1, 0)).toBeCloseTo(Math.PI / 2, 9);
    expect(Math.abs(facingYaw(0, -1))).toBeCloseTo(Math.PI, 9);
  });

  it("keeps pitch inside its limits and places the camera on a sphere round the target", () => {
    expect(clampPitch(2)).toBe(PITCH_MAX);
    expect(clampPitch(-2)).toBe(PITCH_MIN);
    const out: [number, number, number] = [0, 0, 0];
    orbitPosition(out, [0, 1, 0], 0, 0, 4);
    expect(out).toEqual([0, 1, 4]);
    orbitPosition(out, [0, 1, 0], Math.PI / 2, 0, 4);
    expect(out[0]).toBeCloseTo(4, 9);
    expect(out[2]).toBeCloseTo(0, 9);
    orbitPosition(out, [1, 1, 1], 0.7, 0.3, 5);
    expect(Math.hypot(out[0] - 1, out[1] - 1, out[2] - 1)).toBeCloseTo(5, 9);
  });

  it("fits the body by height in a wide view and by width in a narrow one", () => {
    const wide = fitDistance(1, 2, 26, 1.5);
    const narrow = fitDistance(1, 2, 26, 0.3);
    expect(wide).toBeCloseTo(1 / Math.tan(13 * DEG), 9);
    expect(narrow).toBeGreaterThan(wide);
    expect(narrow).toBeCloseTo(0.5 / (Math.tan(13 * DEG) * 0.3), 9);
  });

  it("measures throw speed from recent samples only", () => {
    const tr = createVelocityTracker(90);
    expect(tr.velocity(0)).toBe(0);
    for (let t = 0; t <= 80; t += 16) tr.push(t, t * 0.002);
    expect(tr.velocity(80)).toBeCloseTo(2, 6);
    expect(tr.velocity(400)).toBe(0); // the pointer stopped before it was released
  });
});
