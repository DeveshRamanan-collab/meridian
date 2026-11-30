/**
 * Seeded randomness for the synthetic export generator.
 *
 * Every stream is derived from (seed, day, purpose) by hashing, so changing one option never
 * reshuffles unrelated data and any day can be generated on its own. Only integer and basic
 * floating point arithmetic is used (no Math.random, no transcendental functions), so the same
 * inputs give the same numbers on every machine and JavaScript engine.
 */

/** 32-bit avalanche (the MurmurHash3 finaliser). */
export function mix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Hash of up to four integers to an unsigned 32-bit integer. */
export function hash4(a: number, b = 0, c = 0, d = 0): number {
  let h = mix32((a | 0) ^ 0x9e3779b9);
  h = mix32(h ^ Math.imul(b | 0, 0x85ebca6b) ^ 0x7f4a7c15);
  h = mix32(h ^ Math.imul(c | 0, 0xc2b2ae35) ^ 0x165667b1);
  h = mix32(h ^ Math.imul(d | 0, 0x27d4eb2f) ^ 0xd3a2646c);
  return h;
}

/** A stable integer for a purpose name (FNV-1a). Call once at module scope. */
export function purpose(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** One uniform number in [0, 1) for (seed, day, purpose, k). */
export function u01(seed: number, day: number, purp: number, k = 0): number {
  return hash4(seed, day, purp, k) / 4294967296;
}

/** A small fast generator (sfc32) seeded from (seed, day, purpose, k). */
export class Rng {
  private a = 0;
  private b = 0;
  private c = 0;
  private d = 1;

  constructor(seed: number, day: number, purp: number, k = 0) {
    this.reseed(seed, day, purp, k);
  }

  reseed(seed: number, day: number, purp: number, k = 0): this {
    const h = hash4(seed, day, purp, k);
    this.a = h | 0;
    this.b = mix32(h ^ 0x68bc21eb) | 0;
    this.c = mix32(h + 0x02e5be93) | 0;
    this.d = 1;
    for (let i = 0; i < 10; i++) this.u32();
    return this;
  }

  u32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }

  /** Uniform in [0, 1). */
  u(): number {
    return this.u32() / 4294967296;
  }

  /** Uniform in [lo, hi). */
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.u();
  }

  /** Integer in [lo, hi] inclusive. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.u() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.u() < p;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.u() * items.length)]!;
  }

  /** Roughly normal(0, 1): four uniforms, tails end at 3.46. Cheap, for jitter. */
  n4(): number {
    return (this.u() + this.u() + this.u() + this.u() - 2) * 1.7320508075688772;
  }

  /** Close to normal(0, 1): twelve uniforms (Irwin-Hall), tails end at 6. For day-level values. */
  n12(): number {
    let s = -6;
    for (let i = 0; i < 12; i++) s += this.u();
    return s;
  }
}

const scratch = new Rng(0, 0, 0);

/** One close-to-normal(0, 1) number for (seed, day, purpose, k). */
export function z01(seed: number, day: number, purp: number, k = 0): number {
  return scratch.reseed(seed, day, purp, k).n12();
}

/**
 * Smooth slow noise in roughly [-1, 1]: values at knots every `period` days, joined by a
 * smoothstep. A pure function of (seed, day), used for slow drifts such as body mass.
 */
export function slowNoise(seed: number, day: number, purp: number, period: number): number {
  const x = day / period;
  const i = Math.floor(x);
  const f = x - i;
  const a = u01(seed, i, purp) * 2 - 1;
  const b = u01(seed, i + 1, purp) * 2 - 1;
  const s = f * f * (3 - 2 * f);
  return a + (b - a) * s;
}

/** sin(2*pi*x) from a polynomial, so that results do not depend on the engine's Math.sin. */
export function sinTurn(x: number): number {
  let t = x - Math.floor(x); // [0, 1)
  let sign = 1;
  if (t >= 0.5) {
    t -= 0.5;
    sign = -1;
  }
  if (t > 0.25) t = 0.5 - t; // [0, 0.25]
  const a = t * 6.283185307179586;
  const a2 = a * a;
  return sign * a * (1 - (a2 / 6) * (1 - (a2 / 20) * (1 - (a2 / 42) * (1 - a2 / 72))));
}

/** cos(2*pi*x) from the same polynomial. */
export function cosTurn(x: number): number {
  return sinTurn(x + 0.25);
}

/** atan2 in degrees clockwise from north (a compass course) for an east/north step, by polynomial. */
export function courseDeg(east: number, north: number): number {
  const ax = Math.abs(east);
  const ay = Math.abs(north);
  if (ax === 0 && ay === 0) return 0;
  const lo = Math.min(ax, ay);
  const hi = Math.max(ax, ay);
  const r = lo / hi;
  const r2 = r * r;
  // atan(r) for r in [0, 1], maximum error about 0.0001 rad.
  let a = r * (0.9998660 + r2 * (-0.3302995 + r2 * (0.1801410 + r2 * (-0.0851330 + r2 * 0.0208351))));
  if (ax > ay) a = 1.5707963267948966 - a; // angle from north
  let deg = (a * 180) / 3.141592653589793;
  if (east >= 0 && north < 0) deg = 180 - deg;
  else if (east < 0 && north < 0) deg = 180 + deg;
  else if (east < 0 && north >= 0) deg = 360 - deg;
  return deg >= 360 ? deg - 360 : deg;
}
