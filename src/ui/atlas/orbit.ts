/**
 * The pure maths of the Atlas camera (PLAN.md 12.7 "Atlas orbit"): angles, the snap to the
 * four canonical views, where a thrown rotation comes to rest, and how far the camera sits
 * from the body. No DOM, no WebGL: tested under Node.
 *
 * Yaw is the camera's angle around the body in radians. 0 looks at the front, a quarter turn
 * looks at the person's left side, half a turn at the back. Pitch is the camera's height
 * angle (positive looks down on the body).
 */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

/** A release within this many degrees of front, back, left or right lands exactly on it. */
export const SNAP_DEGREES = 8;

/**
 * Seconds of travel a thrown rotation is given: it comes to rest `velocity * RELEASE_SECONDS`
 * further on. With the `soft` spring (critically damped, natural frequency about 13 rad/s)
 * anything below 2 / 13 s keeps the body slowing down from the first frame, and the spring
 * is at rest about 900 ms after release.
 */
export const RELEASE_SECONDS = 0.13;

/** The fastest throw accepted, in radians per second (about two turns a second). */
export const MAX_THROW = 4 * Math.PI;

export const PITCH_MIN = -6 * DEG;
export const PITCH_MAX = 38 * DEG;
export const PITCH_HOME = 5 * DEG;
export const ZOOM_MIN = 0.3;
export const ZOOM_MAX = 1.35;

export type CanonicalView = "front" | "left" | "back" | "right";
const VIEW_ORDER: readonly CanonicalView[] = ["front", "left", "back", "right"];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Wraps an angle into [-pi, pi). */
export function wrapAngle(a: number): number {
  const w = (((a + Math.PI) % TAU) + TAU) % TAU;
  return w - Math.PI;
}

/** The angle equal to `to` (mod a full turn) that is nearest to `from`, so a spring takes the short way round. */
export function nearestTurn(from: number, to: number): number {
  return from + wrapAngle(to - from);
}

/** The canonical view nearest to `yaw` and how far away it is, in radians (signed). */
export function nearestView(yaw: number): { view: CanonicalView; yaw: number; offset: number } {
  const quarter = Math.round(yaw / (Math.PI / 2));
  const target = quarter * (Math.PI / 2);
  const view = VIEW_ORDER[((quarter % 4) + 4) % 4]!;
  return { view, yaw: target, offset: yaw - target };
}

/** Snaps to front, back, left or right when within `thresholdDeg`; otherwise returns `yaw` unchanged. */
export function snapYaw(yaw: number, thresholdDeg: number = SNAP_DEGREES): number {
  const n = nearestView(yaw);
  return Math.abs(n.offset) <= thresholdDeg * DEG + 1e-9 ? n.yaw : yaw;
}

/** Where a rotation released at `yaw` with `velocity` (radians per second) comes to rest. */
export function releaseTarget(yaw: number, velocity: number): number {
  const v = clamp(velocity, -MAX_THROW, MAX_THROW);
  return snapYaw(yaw + v * RELEASE_SECONDS);
}

/** The next 45 degree stop in `direction` (+1 or -1) from `yaw`, for the arrow keys. */
export function stepYaw(yaw: number, direction: 1 | -1): number {
  const step = Math.PI / 4;
  const at = yaw / step;
  const rounded = Math.round(at);
  const onStop = Math.abs(at - rounded) < 1e-3;
  if (onStop) return (rounded + direction) * step;
  return (direction > 0 ? Math.ceil(at) : Math.floor(at)) * step;
}

/** A short name for the view at `yaw`: "Front", "Back left" and so on. */
export function viewName(yaw: number): string {
  const names = ["Front", "Front left", "Left", "Back left", "Back", "Back right", "Right", "Front right"];
  const i = ((Math.round(wrapAngle(yaw) / (Math.PI / 4)) % 8) + 8) % 8;
  return names[i]!;
}

/** Pitch stays inside its limits; past them the drag is resisted rather than stopped dead. */
export function clampPitch(pitch: number): number {
  return clamp(pitch, PITCH_MIN, PITCH_MAX);
}

/**
 * Tracks pointer velocity over the last few samples so a release has a sensible throw speed
 * even when the last pointer event arrives late.
 */
export function createVelocityTracker(windowMs = 90) {
  const samples: { t: number; v: number }[] = [];
  return {
    reset(): void {
      samples.length = 0;
    },
    push(tMs: number, value: number): void {
      samples.push({ t: tMs, v: value });
      while (samples.length > 2 && tMs - samples[0]!.t > windowMs) samples.shift();
    },
    /** Units per second at `nowMs`; zero when the pointer has been still for longer than the window. */
    velocity(nowMs: number): number {
      if (samples.length < 2) return 0;
      const first = samples[0]!;
      const last = samples[samples.length - 1]!;
      if (nowMs - last.t > windowMs || last.t <= first.t) return 0;
      return ((last.v - first.v) / (last.t - first.t)) * 1000;
    },
  };
}

/** Camera position for a yaw, pitch and distance around `target`. Writes into `out`. */
export function orbitPosition(
  out: [number, number, number],
  target: readonly [number, number, number],
  yaw: number,
  pitch: number,
  distance: number,
): [number, number, number] {
  const c = Math.cos(pitch);
  out[0] = target[0] + distance * Math.sin(yaw) * c;
  out[1] = target[1] + distance * Math.sin(pitch);
  out[2] = target[2] + distance * Math.cos(yaw) * c;
  return out;
}

/** Distance at which a box of `width` by `height` fills a view with vertical field of view `fovDeg`. */
export function fitDistance(width: number, height: number, fovDeg: number, aspect: number): number {
  const t = Math.tan((fovDeg * DEG) / 2);
  return Math.max(height / 2 / t, width / 2 / (t * Math.max(aspect, 1e-3)));
}

/** The yaw from which a surface with outward normal (nx, nz) is seen face on. */
export function facingYaw(nx: number, nz: number): number {
  return Math.atan2(nx, nz);
}
