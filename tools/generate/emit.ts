/**
 * Turns one day's Plan into the Record elements of one type.
 *
 * Every emitter is a function of (world, day): it reads the plan and draws from its own random
 * streams keyed by (seed, day, purpose), so one type on one day can be produced on its own.
 * Emitters describe the world, not an export: they emit every record that ever exists, with
 * the interval during which it exists (`visFrom`, `visTo`). A sink decides what an export at a
 * given instant contains and how it is written.
 */
import { offsetAt } from "../../src/util/tz";
import { T, TYPES, type Src, type TypeDef } from "./catalog";
import { fmt6, hex8 } from "./format";
import { Rng, hash4, purpose, slowNoise, u01 } from "./rng";
import { LIGHT, NAP, SED, SLEEP, TRANSIT, WALK, WORKOUT, type Bout, type Night, type Plan, type Seg, type World } from "./world";

/* Flags on planted records, read by the ground truth. */
export const F_LATE = 1;
export const F_REMOVED = 2;
export const F_CORR_OLD = 4;
export const F_CORR_NEW = 8;
export const F_DUP = 16;
export const F_MIDNIGHT = 32;
export const F_WEIGHT_OLD = 64;
export const F_WEIGHT_NEW = 128;

/** One Record of the world. The object is reused: sinks must not keep a reference. */
export interface Rec {
  type: TypeDef;
  src: Src;
  created: number;
  start: number;
  end: number;
  /** Value in the base unit system (quantity types). */
  num: number;
  /** Full category value identifier (category types), or null. */
  cat: string | null;
  /** The record exists in the Health store from visFrom (inclusive) until visTo (exclusive). */
  visFrom: number;
  visTo: number;
  metaN: number;
  metaK: string[];
  metaV: string[];
  /** HRV beats: beats per minute and UTC seconds (with hundredths); the zone offset for their clock strings. */
  beatsN: number;
  beatBpm: number[];
  beatT: number[];
  beatOff: number;
  /**
   * The plan day a record belongs to, for the ground truth: day * 8 + kind, where kind is 1 for
   * the night ending on that day (sleep and night vitals), 2 for a daytime nap, 3 for a nap after
   * midnight, and 4 for the day's once-a-day summaries (resting and walking heart rate); 0 for
   * everything else. During a trip a plan day runs on the destination's clock.
   */
  sess: number;
  flag: number;
  /** Index of the planted event the flag refers to. */
  aux: number;
}

/** Receives every record of the world; decides what one export contains (render.ts). */
export interface Sink {
  record(r: Rec): void;
}

const VALUE_NA = "HKCategoryValueNotApplicable";
const SLEEP_VALUE = [
  "HKCategoryValueSleepAnalysisAsleepCore",
  "HKCategoryValueSleepAnalysisAsleepDeep",
  "HKCategoryValueSleepAnalysisAsleepREM",
  "HKCategoryValueSleepAnalysisAwake",
  "HKCategoryValueSleepAnalysisInBed",
  "HKCategoryValueSleepAnalysisAsleepUnspecified",
];

const TY = {
  steps: T("steps"),
  distance: T("distance"),
  active: T("active"),
  basal: T("basal"),
  flights: T("flights"),
  exercise: T("exercise"),
  standTime: T("standTime"),
  standHour: T("standHour"),
  heartRate: T("heartRate"),
  hrv: T("hrv"),
  sleep: T("sleep"),
};

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** The emission context: world, current plan, sink and the reusable record. */
export class Ctx {
  readonly w: World;
  p!: Plan;
  sink!: Sink;
  readonly rec: Rec;
  /* Pending extras for the next record. */
  vf = -1;
  vt = Infinity;
  flag = 0;
  aux = 0;
  sess = 0;

  constructor(w: World) {
    this.w = w;
    this.rec = {
      type: TYPES[0]!,
      src: w.sources[0]!,
      created: 0,
      start: 0,
      end: 0,
      num: 0,
      cat: null,
      visFrom: 0,
      visTo: Infinity,
      metaN: 0,
      metaK: [],
      metaV: [],
      beatsN: 0,
      beatBpm: [],
      beatT: [],
      beatOff: 0,
      sess: 0,
      flag: 0,
      aux: 0,
    };
  }

  meta(k: string, v: string): void {
    const r = this.rec;
    r.metaK[r.metaN] = k;
    r.metaV[r.metaN] = v;
    r.metaN++;
  }

  private out(type: TypeDef, src: Src, created: number, start: number, end: number, num: number, cat: string | null): void {
    const r = this.rec;
    r.type = type;
    r.src = src;
    r.created = created;
    r.start = start;
    r.end = end;
    r.num = num;
    r.cat = cat;
    r.visFrom = this.vf >= 0 ? this.vf : created;
    r.visTo = this.vt;
    r.sess = this.sess;
    r.flag = this.flag;
    r.aux = this.aux;
    this.sink.record(r);
    r.metaN = 0;
    r.beatsN = 0;
    this.vf = -1;
    this.vt = Infinity;
    this.flag = 0;
    this.aux = 0;
    this.sess = 0;
  }

  /** Emit a quantity record. */
  q(type: TypeDef, src: Src, created: number, start: number, end: number, num: number): void {
    this.out(type, src, created, start, end, num, null);
  }

  /** Emit a category record. */
  c(type: TypeDef, src: Src, created: number, start: number, end: number, cat: string): void {
    this.out(type, src, created, start, end, 0, cat);
  }

  /** Emit the same record again (a legitimately identical reading). */
  again(): void {
    const r = this.rec;
    r.flag |= F_DUP;
    this.sink.record(r);
  }

  /** creationDate and source for a Watch record; marks records held back by a planted late sync. */
  watch(worn: number, start: number, natural: number): number {
    const w = this.w;
    const created = w.watchCreated(start, natural);
    if (w.lateHit >= 0) {
      this.flag |= F_LATE;
      this.aux = w.lateHit;
    }
    this.wsrc = w.srcWatch(worn, created);
    return created;
  }
  wsrc!: Src;

  /** Quantity record from the Watch, created `delay` seconds after it ends. */
  wq(type: TypeDef, worn: number, start: number, end: number, num: number, delay: number): void {
    const created = this.watch(worn, start, end + delay);
    this.out(type, this.wsrc, created, start, end, num, null);
  }

  wc(type: TypeDef, worn: number, start: number, end: number, cat: string, delay: number): void {
    const created = this.watch(worn, start, end + delay);
    this.out(type, this.wsrc, created, start, end, 0, cat);
  }

  /** Quantity record from the iPhone. */
  pq(type: TypeDef, start: number, end: number, num: number, delay: number): void {
    const created = end + delay;
    this.out(type, this.w.srcPhone(created), created, start, end, num, null);
  }

  private withoutDevice(src: Src): Src {
    return this.w.bare(src);
  }

  qNoDevice(type: TypeDef, src: Src, created: number, start: number, end: number, num: number): void {
    this.out(type, this.withoutDevice(src), created, start, end, num, null);
  }

  /** An instantaneous iPhone record without a device attribute. */
  pqNoDevice(type: TypeDef, t: number, num: number): void {
    const created = t + 3;
    this.out(type, this.withoutDevice(this.w.srcPhone(created)), created, t, t, num, null);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Helpers                                                                                      */
/* ------------------------------------------------------------------------------------------ */

const P = {
  steps: purpose("e-steps"),
  distance: purpose("e-distance"),
  active: purpose("e-active"),
  basal: purpose("e-basal"),
  flights: purpose("e-flights"),
  exercise: purpose("e-exercise"),
  stand: purpose("e-stand"),
  hr: purpose("e-hr"),
  hrv: purpose("e-hrv"),
  sleep: purpose("e-sleep"),
  nightVitals: purpose("e-night"),
  spo2: purpose("e-spo2"),
  mobility: purpose("e-mobility"),
  mobilityV: purpose("e-mobility-v"),
  audio: purpose("e-audio"),
  daylight: purpose("e-daylight"),
  effort: purpose("e-effort"),
  water: purpose("e-water"),
  body: purpose("e-body"),
  misc: purpose("e-misc"),
  run: purpose("e-run"),
  swim: purpose("e-swim"),
  bp: purpose("e-bp"),
  symptoms: purpose("e-symptoms"),
  vo2: purpose("e-vo2"),
};

/** Length of one chopped record in seconds: about 10 seconds to 10 minutes at normal density. */
function chopLen(r: Rng, scale: number): number {
  const u = r.u();
  const len = u < 0.55 ? 10 + r.u() * 50 : u < 0.9 ? 60 + r.u() * 180 : 240 + r.u() * 360;
  return Math.max(10, Math.round(len * scale));
}

/** Calls fn(a, b) for device-specific pieces of the bout [s, e). */
function chop(r: Rng, s: number, e: number, scale: number, mid: number, fn: (a: number, b: number) => void): void {
  let t = s;
  while (t < e) {
    let len = chopLen(r, scale);
    if (e - t - len < 8) len = e - t;
    if (mid > t && mid < t + len) len = mid - t;
    fn(t, t + len);
    t += len;
  }
}

/** The moment the Watch writes a night's records: shortly after waking. */
export function nightCreated(w: World, n: Night): number {
  return n.wake + 45 + (hash4(w.seed, n.d, P.sleep, 77) % 840);
}

function segAt(p: Plan, t: number): Seg {
  const segs = p.segs;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid]!.s <= t) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo]!;
}

function isAwake(st: number): boolean {
  return st !== SLEEP && st !== NAP;
}

/* ------------------------------------------------------------------------------------------ */
/* Movement: steps, distance, energy, flights, exercise, standing                              */
/* ------------------------------------------------------------------------------------------ */

function emitSteps(E: Ctx): void {
  const { w, p } = E;
  const scale = w.lenScale;
  const dupDay = w.dup.steps.has(p.d);
  /* iPhone first, then the Watch, then the step-counting app: sources are not interleaved. */
  let r = new Rng(w.seed, p.d, P.steps, 1);
  let n = 0;
  for (const b of p.bouts) {
    if (!b.carried || b.steps <= 0) continue;
    const bias = 0.93 + 0.04 * r.n4();
    const js = b.e - b.s > 30 ? r.int(-3, 3) : 0;
    chop(r, b.s + js, b.e + r.int(-2, 4), scale * 1.3, 0, (a, e) => {
      const v = Math.round(b.cad * (e - a) * bias);
      if (v < 1) return;
      E.pq(TY.steps, a, e, v, r.int(30, 620));
      if (dupDay && ++n === 2) E.again();
    });
  }
  r = new Rng(w.seed, p.d, P.steps, 0);
  for (const b of p.bouts) {
    if (b.worn < 0 || b.steps <= 0) continue;
    const bias = 1 + 0.02 * r.n4();
    chop(r, b.s, b.e, scale * 1.3, b.mid, (a, e) => {
      const v = Math.round(b.cad * (e - a) * bias);
      if (v < 1) return;
      if (b.mid && (a === b.mid || e === b.mid)) E.flag |= F_MIDNIGHT;
      E.wq(TY.steps, b.worn, a, e, v, r.int(20, 600));
    });
  }
  if (w.opt.content.stepsApp) {
    r = new Rng(w.seed, p.d, P.steps, 2);
    const rm = w.removal;
    for (const b of p.bouts) {
      if (!b.carried || b.steps <= 0 || b.e - b.s < 20) continue;
      let t = b.s + r.int(0, 5);
      while (t < b.e - 10) {
        let len = Math.round(r.range(300, 900) * Math.max(1, scale * 0.5));
        if (b.e - t - len < 60) len = b.e - t;
        const v = Math.round(b.cad * len * 0.9);
        if (v >= 1) {
          const created = t + len + r.int(60, 1800);
          if (rm && t >= rm.from && t < rm.to) {
            E.vt = rm.at;
            E.flag |= F_REMOVED;
          }
          E.q(TY.steps, w.srcStepsApp, created, t, t + len, v);
        }
        t += len;
      }
    }
  }
}

function emitDistance(E: Ctx): void {
  const { w, p } = E;
  const scale = w.lenScale;
  let r = new Rng(w.seed, p.d, P.distance, 1);
  for (const b of p.bouts) {
    if (!b.carried || b.spd <= 0) continue;
    const bias = 0.96 + 0.05 * r.n4();
    chop(r, b.s + (b.e - b.s > 30 ? r.int(-3, 3) : 0), b.e + r.int(-2, 4), scale * 1.3, 0, (a, e) => {
      const v = (b.spd * (e - a) * bias) / 1000;
      if (v >= 0.0005) E.pq(TY.distance, a, e, v, r.int(30, 620));
    });
  }
  r = new Rng(w.seed, p.d, P.distance, 0);
  for (const b of p.bouts) {
    if (b.worn < 0 || b.spd <= 0) continue;
    const bias = 1 + 0.03 * r.n4();
    chop(r, b.s, b.e, scale * 1.3, b.mid, (a, e) => {
      const v = (b.spd * (e - a) * bias) / 1000;
      if (v >= 0.0005) E.wq(TY.distance, b.worn, a, e, v, r.int(20, 600));
    });
  }
}

/** True active energy outside bouts while awake, in kilojoules per second. */
export const TRICKLE_KJ = 0.008;
/** True basal energy in kilojoules per second, asleep and awake. */
export const BASAL_ASLEEP = 0.074;
export const BASAL_AWAKE = 0.083;

function emitActive(E: Ctx): void {
  const { w, p } = E;
  const scale = w.lenScale;
  let r = new Rng(w.seed, p.d, P.active, 1);
  for (const b of p.bouts) {
    if (!b.carried || b.steps <= 0) continue;
    chop(r, b.s + (b.e - b.s > 30 ? r.int(-3, 3) : 0), b.e + r.int(-2, 4), scale * 1.6, 0, (a, e) => {
      const v = b.kj * (e - a) * (0.85 + 0.06 * r.n4());
      if (v >= 0.01) E.pq(TY.active, a, e, v, r.int(30, 620));
    });
  }
  /* The Watch: every bout it sees, and a trickle in the gaps while the person is awake. */
  r = new Rng(w.seed, p.d, P.active, 0);
  const bouts = p.bouts;
  let bi = 0;
  const trickle = (sg: Seg, a: number, b: number): void => {
    let t = a + r.int(0, 40);
    while (t < b - 30) {
      let len = Math.round(r.range(240, 900) * scale);
      if (b - t - len < 60) len = b - t;
      E.wq(TY.active, sg.worn, t, t + len, TRICKLE_KJ * len * r.range(0.6, 1.4), r.int(20, 600));
      t += len;
    }
  };
  for (const sg of p.segs) {
    if (sg.ghost) continue;
    while (bi < bouts.length && bouts[bi]!.s < sg.s) bi++;
    let t = sg.s;
    while (bi < bouts.length && bouts[bi]!.s < sg.e) {
      const b = bouts[bi]!;
      if (sg.worn >= 0 && isAwake(sg.st) && b.s - t > 90) trickle(sg, t, b.s);
      if (b.worn >= 0) {
        chop(r, b.s, b.e, scale * 1.1, b.mid, (a, e) => {
          const v = b.kj * (e - a) * (1 + 0.06 * r.n4());
          if (v >= 0.01) E.wq(TY.active, b.worn, a, e, v, r.int(20, 600));
        });
      }
      t = b.e;
      bi++;
    }
    if (sg.worn >= 0 && isAwake(sg.st) && sg.e - t > 90) trickle(sg, t, sg.e);
  }
}

const SEAM_BASAL = 1;
const SEAM_EFFORT = 2;

/** Calls fn for every worn segment, with the day edges moved to this stream's seams. */
function wornSpans(E: Ctx, stream: number, fn: (sg: Seg, a: number, b: number) => void): void {
  const { w, p } = E;
  const t0 = w.seam(p.d, stream);
  const t1 = w.seam(p.d + 1, stream);
  const segs = p.segs;
  for (let i = 0; i < segs.length; i++) {
    const sg = segs[i]!;
    if (sg.worn < 0) continue;
    const a = i === 0 ? Math.max(sg.s, t0) : sg.s;
    const b = i === segs.length - 1 && sg.e === p.b1 ? t1 : sg.e;
    if (b > a) fn(sg, a, b);
  }
}

function emitBasal(E: Ctx): void {
  const { w, p } = E;
  const scale = w.lenScale;
  let r = new Rng(w.seed, p.d, P.basal, 1);
  for (const sg of p.segs) {
    if (!sg.carried || sg.ghost) continue;
    let t = sg.s + r.int(0, 30);
    while (t < sg.e - 45) {
      let len = Math.round(r.range(400, 1200) * scale);
      if (sg.e - t - len < 90) len = sg.e - t;
      E.pq(TY.basal, t, t + len, BASAL_AWAKE * len * (0.97 + 0.03 * r.n4()), r.int(30, 620));
      t += len;
    }
  }
  r = new Rng(w.seed, p.d, P.basal, 0);
  wornSpans(E, SEAM_BASAL, (sg, a, b) => {
    const rate = sg.st === SLEEP || sg.st === NAP ? BASAL_ASLEEP : BASAL_AWAKE;
    let t = a;
    while (t < b) {
      let len = Math.round(r.range(300, 900) * scale);
      if (b - t - len < 60) len = b - t;
      E.wq(TY.basal, sg.worn, t, t + len, rate * len * (1 + 0.015 * r.n4()), r.int(20, 600));
      t += len;
    }
  });
}

function emitFlights(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.flights);
  for (const f of p.flights) {
    if (f.carried && r.chance(0.8)) {
      const j = r.int(-4, 6);
      E.pq(TY.flights, f.t + j, f.t + j + f.dur + r.int(-3, 5), Math.max(1, f.floors - (r.chance(0.2) ? 1 : 0)), r.int(30, 620));
    }
  }
  for (const f of p.flights) if (f.worn >= 0) E.wq(TY.flights, f.worn, f.t, f.t + f.dur, f.floors, r.int(20, 600));
}

function emitExercise(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.exercise);
  // One record a minute at normal density; sparse worlds write several minutes per record.
  const per = w.dens >= 0.5 ? 1 : Math.min(10, Math.max(1, Math.round(0.6 / w.dens)));
  for (const b of p.bouts) {
    if (!b.brisk || b.worn < 0) continue;
    const minutes = Math.floor((b.e - b.s) / 60);
    const delay = r.int(20, 300);
    for (let k = 0; k < minutes; k += per) {
      const m = Math.min(per, minutes - k);
      E.wq(TY.exercise, b.worn, b.s + 60 * k, b.s + 60 * (k + m), m, delay);
    }
  }
}

function emitStandTime(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.stand, 0);
  const thin = Math.min(1, w.dens) ** 0.5;
  const bouts = p.bouts;
  let bi = 0;
  const first = Math.ceil(p.b0 / 300) * 300;
  for (let slot = first; slot < p.b1; slot += 300) {
    while (bi < bouts.length && bouts[bi]!.e <= slot) bi++;
    let sec = 0;
    let worn = -1;
    for (let k = bi; k < bouts.length && bouts[k]!.s < slot + 300; k++) {
      const b = bouts[k]!;
      if (b.worn < 0 || b.steps <= 0) continue;
      sec += Math.min(b.e, slot + 300) - Math.max(b.s, slot);
      worn = b.worn;
    }
    const keep = r.u() < thin;
    if (sec < 8 || !keep) continue;
    E.wq(TY.standTime, worn, slot, slot + 300, clamp(Math.ceil(sec / 60), 1, 5), r.int(20, 400));
  }
}

function emitStandHour(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.stand, 1);
  const bouts = p.bouts;
  let bi = 0;
  const first = Math.ceil(p.b0 / 3600) * 3600;
  for (let h = first; h < p.b1; h += 3600) {
    // Worn for at least half of the hour?
    let wornSec = 0;
    let worn = -1;
    for (const sg of p.segs) {
      if (sg.e <= h || sg.s >= h + 3600 || sg.worn < 0) continue;
      wornSec += Math.min(sg.e, h + 3600) - Math.max(sg.s, h);
      worn = sg.worn;
    }
    while (bi < bouts.length && bouts[bi]!.e <= h) bi++;
    let moved = 0;
    for (let k = bi; k < bouts.length && bouts[k]!.s < h + 3600; k++) {
      const b = bouts[k]!;
      if (b.worn >= 0 && b.steps > 0) moved += Math.min(b.e, h + 3600) - Math.max(b.s, h);
    }
    const delay = r.int(8, 70);
    if (wornSec < 1800) continue;
    E.wc(TY.standHour, worn, h, h + 3600, moved >= 60 ? "HKCategoryValueAppleStandHourStood" : "HKCategoryValueAppleStandHourIdle", delay);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Heart                                                                                        */
/* ------------------------------------------------------------------------------------------ */

const MOTION = ["0", "1", "2"];
const KEY_MOTION = "HKMetadataKeyHeartRateMotionContext";

function emitHeartRate(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.hr);
  const dens = Math.min(1, w.dens);
  const L = p.lat;
  const bouts = p.bouts;
  const dupDay = w.dup.hr.has(p.d);
  let bi = 0;
  let ar = 0;
  let n = 0;
  if (w.midnightSet.has(p.d) && p.segs[0]!.worn >= 0) {
    // Planted: a sample exactly on local midnight.
    E.meta(KEY_MOTION, "2");
    E.flag |= F_MIDNIGHT;
    E.wq(TY.heartRate, p.segs[0]!.worn, p.b0, p.b0, Math.round(L.walkHr + 3), 117);
  }
  for (const sg of p.segs) {
    if (sg.worn < 0) continue;
    const st = sg.st;
    const wk = sg.wk >= 0 ? p.workouts[sg.wk]! : null;
    const gap = st === WORKOUT ? Math.min(240, 5 / dens) : Math.min(5400, (st === LIGHT || st === WALK ? 230 : 300) / dens);
    let t = sg.s + Math.round(gap * r.range(0.2, 1));
    while (t < sg.e) {
      while (bi < bouts.length && bouts[bi]!.e <= t) bi++;
      const moving = bi < bouts.length && bouts[bi]!.s <= t && bouts[bi]!.steps > 0;
      let base: number;
      let ctx = 1;
      if (st === SLEEP) base = L.rhr - 3;
      else if (st === NAP) base = L.rhr + 1;
      else if (st === WORKOUT && wk) {
        const into = Math.min(1, (t - wk.s) / 300);
        const peak = wk.kind === "run" ? 158 : wk.kind === "walk" ? 112 : wk.kind === "strength" ? 112 : wk.kind === "tennis" ? 138 : wk.kind === "cycle" ? 141 : 134;
        base = L.rhr + 30 + (peak - L.rhr - 30) * into;
        ctx = 2;
      } else if (st === WALK || moving) {
        base = st === WALK ? L.walkHr : L.rhr + 30;
        ctx = 2;
      } else if (st === LIGHT) base = L.rhr + 22;
      else base = L.rhr + (st === TRANSIT ? 10 : 13);
      ar = 0.75 * ar + r.n4() * (st === SLEEP ? 1.6 : st === WORKOUT ? 2.2 : 3.2);
      const v = Math.round(clamp(base + ar, 38, 196));
      if (ctx === 1 && r.chance(0.12)) ctx = 0;
      E.meta(KEY_MOTION, MOTION[ctx]!);
      E.wq(TY.heartRate, sg.worn, t, t, v, st === WORKOUT ? r.int(2, 15) : r.int(80, 190));
      if (dupDay && ++n === 4) {
        E.rec.metaN = 1;
        E.again();
        E.rec.metaN = 0;
      }
      t += Math.max(1, Math.round(gap * r.range(0.75, 1.25)));
    }
  }
}

const KEY_ALGO = "HKAlgorithmVersion";

function emitHrv(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.hrv);
  const N = p.night;
  const L = p.lat;
  const total = Math.max(6, Math.round(40 * Math.min(1, w.dens)));
  const times: number[] = [];
  const vals: number[] = [];
  const night: boolean[] = [];
  /* During the night: values centred so that their median is the night's planted value. */
  if (N && !N.off && N.wake - N.bed > 3600) {
    const k = Math.max(3, Math.round(total * 0.4));
    const span = N.wake - N.bed - 900;
    const start = vals.length;
    for (let i = 0; i < k; i++) {
      times.push(N.bed + 600 + Math.floor(((i + r.range(0.1, 0.9)) * span) / k));
      vals.push(N.hrv + 7 * r.n4());
      night.push(true);
    }
    const sorted = vals.slice(start).sort((a, b) => a - b);
    const med = k % 2 ? sorted[(k - 1) / 2]! : (sorted[k / 2 - 1]! + sorted[k / 2]!) / 2;
    for (let i = start; i < vals.length; i++) vals[i] = Math.max(8, vals[i]! + (N.hrv - med));
  }
  /* During the day: only while sitting or pottering with the Watch on, well clear of any sleep. */
  const kDay = total - vals.length;
  const span = p.dayE - p.dayS - 2400;
  if (span > 600) {
    for (let i = 0; i < kDay; i++) {
      const t = p.dayS + 1200 + Math.floor(((i + r.range(0.1, 0.9)) * span) / kDay);
      const sg = segAt(p, t);
      const v = (N ? N.hrv : 44) * 0.8 + 8 * r.n4();
      if (sg.worn < 0 || (sg.st !== SED && sg.st !== LIGHT && sg.st !== TRANSIT) || sg.e - t < 80 || t - sg.s < 20) continue;
      times.push(t);
      vals.push(Math.max(8, v));
      night.push(false);
    }
  }
  const rec = E.rec;
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    const end = t + 60 + r.int(0, 5);
    const hr = night[i] ? L.rhr - 2 + 2 * r.n4() : L.rhr + 14 + 4 * r.n4();
    /* Beat list: instantaneous rates that wander around the heart rate. */
    const sd = (vals[i]! / 1000) * hr * (hr / 60); // ms of SDNN as beats-per-minute spread
    let bt = t + r.range(0.3, 1.6);
    let dev = 0;
    let nb = 0;
    while (bt < end - 0.5 && nb < 110) {
      dev = 0.6 * dev + r.n4() * sd * 0.8;
      const bpm = Math.round(clamp(hr + dev, 35, 190));
      rec.beatBpm[nb] = bpm;
      rec.beatT[nb] = bt;
      nb++;
      bt += 60 / bpm;
    }
    rec.beatsN = nb;
    rec.beatOff = offsetAt(w.zoneAt(t), t);
    E.meta(KEY_ALGO, "2");
    if (night[i]) E.sess = p.d * 8 + 1;
    const worn = night[i] ? w.watchIdxAt(N!.bed + 60) : segAt(p, t).worn;
    E.wq(TY.hrv, worn, t, end, vals[i]!, r.int(2, 6));
  }
}

/** Session kind of a once-a-day summary record (see `Rec.sess`). */
export const SESS_DAILY = 4;

function emitDailyHeart(E: Ctx, which: "restingHr" | "walkingHr"): void {
  const { w, p } = E;
  if (p.transit) return;
  const r = new Rng(w.seed, p.d, P.misc, which === "restingHr" ? 1 : 2);
  if (which === "restingHr") {
    const s = p.b0 + r.int(60, 2400);
    const e = Math.min(p.b1 - 60, p.b0 + r.int(66600, 81000));
    E.sess = p.d * 8 + SESS_DAILY;
    E.wq(T("restingHr"), w.watchIdxAt(e), s, e, p.lat.rhr, r.int(30, 900));
    return;
  }
  let s = 0;
  let e = 0;
  let worn = -1;
  for (const b of p.bouts) {
    if (b.wk >= 0 || !b.brisk || b.worn < 0) continue;
    if (!s) s = b.s;
    e = Math.min(b.e, p.b1 - 1);
    worn = b.worn;
  }
  if (s && e > s) {
    E.sess = p.d * 8 + SESS_DAILY;
    E.wq(T("walkingHr"), worn, s, e, p.lat.walkHr, r.int(300, 1500));
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Sleep and night vitals                                                                       */
/* ------------------------------------------------------------------------------------------ */

/**
 * Stage intervals of a night as a flat list: start, end, stage (0 core, 1 deep, 2 REM, 3 awake).
 * `shift` moves every boundary off the usual 30-second grid (used for a re-staged night).
 */
export function stageIntervals(w: World, n: Night, version: number): number[] {
  const r = new Rng(w.seed, n.d, P.sleep, version);
  const bed = version ? n.bed + 433 : n.bed;
  const wake = version ? n.wake - 227 : n.wake;
  const U = Math.floor((wake - bed) / 30);
  const dens = Math.min(1, w.dens);
  const nC = Math.max(2, Math.round((U * 30) / 5400));
  const D = Math.round(n.deepMin * 2);
  const R = Math.round(U * (0.21 + 0.03 * r.n4()));
  const W = Math.round(U * (0.03 + 0.04 * r.u()));
  const wd = [0.42, 0.3, 0.18, 0.07, 0.03, 0, 0, 0];
  const wr = [0.1, 0.18, 0.24, 0.24, 0.24, 0.24, 0.24, 0.24];
  let sd = 0;
  let sr = 0;
  for (let i = 0; i < nC; i++) {
    sd += wd[i]!;
    sr += wr[i]!;
  }
  const parts: number[] = []; // stage, units
  const add = (stage: number, units: number): void => {
    if (units <= 0) return;
    const k = parts.length;
    if (k && parts[k - 2] === stage) parts[k - 1]! += units;
    else parts.push(stage, units);
  };
  let left = U;
  for (let i = 0; i < nC; i++) {
    const cu = i === nC - 1 ? left : Math.round(U / nC + 4 * r.n4());
    left -= cu;
    const d = Math.max(0, Math.min(Math.round((D * wd[i]!) / sd), cu - 8));
    const rem = Math.max(0, Math.min(Math.round((R * wr[i]!) / sr), cu - d - 6));
    const aw = Math.max(0, Math.min(Math.round(W / nC + r.range(-1, 2)), cu - d - rem - 4));
    const core = cu - d - rem - aw;
    const c1 = Math.max(1, Math.round(core * r.range(0.3, 0.5)));
    let c2 = core - c1;
    if (i === 0 && r.chance(0.5)) add(3, 0); // nights sometimes open with a short awake interval (below)
    add(0, c1);
    add(1, d);
    /* Brief awakenings split the second stretch of core sleep on fuller exports. */
    const splits = r.u() < 0.8 * dens ? (r.chance(0.4 * dens) ? 2 : 1) : 0;
    for (let sIdx = 0; sIdx < splits && c2 > 8; sIdx++) {
      const a = Math.max(2, Math.round(c2 * r.range(0.25, 0.6)));
      add(0, a);
      add(3, r.int(1, 3));
      c2 -= a + 0;
    }
    add(0, Math.max(1, c2));
    if (rem > 10 && r.u() < 0.6 * dens) {
      const a = Math.round(rem * r.range(0.3, 0.7));
      add(2, a);
      add(0, r.int(1, 4));
      add(2, rem - a);
    } else add(2, rem);
    add(3, aw);
  }
  /* Convert to seconds; the last interval ends exactly at the wake time. */
  const out: number[] = [];
  let total = 0;
  for (let i = 0; i < parts.length; i += 2) total += parts[i + 1]!;
  let t = bed;
  let acc = 0;
  for (let i = 0; i < parts.length; i += 2) {
    acc += parts[i + 1]!;
    const e = i === parts.length - 2 ? wake : bed + Math.round((acc * U) / total) * 30;
    if (e > t) {
      out.push(t, e, parts[i]!);
      t = e;
    }
  }
  return out;
}

const KEY_TZ = "HKTimeZone";

function emitSleep(E: Ctx): void {
  const { w, p } = E;
  const N = p.night;
  const sleepT = TY.sleep;
  if (N) {
    const key = p.d * 8 + 1;
    const worn = w.watchIdxAt(N.bed + 60);
    if (!N.off) {
      const created = nightCreated(w, N);
      // Sleep records carry no device attribute (docs/apple-export-format.md).
      const src = w.bare(w.srcWatch(worn, created));
      const iv = stageIntervals(w, N, 0);
      const corrIdx = w.correctionDays.get(p.d);
      const corr = corrIdx === undefined ? null : w.opt.events.sleepCorrections[corrIdx]!;
      const at = corr ? w.homeClock(w.startDay + corr.atDay, corr.atHour ?? 9.4) : 0;
      const changed = new Map<number, number>(); // interval index -> new stage
      if (corr?.kind === "stage") {
        const n = iv.length / 3;
        const want = Math.min(4, Math.max(1, n - 2));
        for (let k = 0, i = 1; changed.size < want && k < n * 2; k++, i = (i + 3) % n) {
          const st = iv[i * 3 + 2]!;
          if (!changed.has(i)) changed.set(i, st === 0 ? 2 : st === 3 ? 0 : st === 2 ? 0 : 0 + (st === 1 ? 0 : 2));
        }
      }
      for (let i = 0; i < iv.length; i += 3) {
        const idx = i / 3;
        E.meta(KEY_TZ, N.zone);
        E.sess = key;
        if (corr?.kind === "times" || changed.has(idx)) {
          E.vt = at;
          E.flag |= F_CORR_OLD;
          E.aux = corrIdx!;
        }
        E.c(sleepT, src, created, iv[i]!, iv[i + 1]!, SLEEP_VALUE[iv[i + 2]!]!);
      }
      if (corr?.kind === "stage") {
        for (const [idx, st] of changed) {
          E.meta(KEY_TZ, N.zone);
          E.sess = key;
          E.vf = at;
          E.flag |= F_CORR_NEW;
          E.aux = corrIdx!;
          E.c(sleepT, src, created, iv[idx * 3]!, iv[idx * 3 + 1]!, SLEEP_VALUE[st]!);
        }
      } else if (corr?.kind === "times") {
        const iv2 = stageIntervals(w, N, 1);
        const src2 = w.bare(w.srcWatch(worn, at + 5));
        for (let i = 0; i < iv2.length; i += 3) {
          E.meta(KEY_TZ, N.zone);
          E.sess = key;
          E.flag |= F_CORR_NEW;
          E.aux = corrIdx!;
          E.c(sleepT, src2, at + 5, iv2[i]!, iv2[i + 1]!, SLEEP_VALUE[iv2[i + 2]!]!);
        }
      }
    }
    if (w.opt.content.sleepApp) {
      const r = new Rng(w.seed, p.d, P.sleep, 9);
      const created = N.wake + 1200 + r.int(0, 2400);
      const s = N.bed - r.int(300, 900);
      const e = N.wake + r.int(60, 400);
      const put = (a: number, b: number, v: number): void => {
        E.meta(KEY_TZ, N.zone);
        E.sess = key;
        E.c(sleepT, w.srcSleepApp, created, a, b, SLEEP_VALUE[v]!);
      };
      put(s, e, 4);
      const a = N.bed + r.int(500, 1500);
      const b = N.wake - r.int(60, 600);
      if (r.chance(0.4) && b - a > 4 * 3600) {
        const mid = a + Math.round((b - a) * r.range(0.4, 0.7));
        put(a, mid, 5);
        put(mid + r.int(240, 900), b, 5);
      } else put(a, b, 5);
    }
    if (N.napAM) emitNap(E, N.napAM, p.d * 8 + 3);
  }
  if (p.nap) emitNap(E, p.nap, p.d * 8 + 2);
}

function emitNap(E: Ctx, nap: [number, number], key: number): void {
  const { w, p } = E;
  const sg = segAt(p, nap[0] + 1);
  if (sg.worn < 0) return;
  const r = new Rng(w.seed, p.d, P.sleep, key & 7);
  const created = nap[1] + 200 + r.int(0, 400);
  const src = w.bare(w.srcWatch(sg.worn, created));
  const zone = w.zoneAt(nap[0]);
  const s = nap[0] + 30 * r.int(4, 16);
  const e = nap[1] - 30 * r.int(0, 6);
  const cut = s + 30 * Math.max(2, Math.round(((e - s) / 30) * r.range(0.35, 0.65)));
  const put = (a: number, b: number, v: number): void => {
    if (b <= a) return;
    E.meta(KEY_TZ, zone);
    E.sess = key;
    E.c(TY.sleep, src, created, a, b, SLEEP_VALUE[v]!);
  };
  if (e - s > 1500 && r.chance(0.7)) {
    put(s, cut, 0);
    put(cut, cut + 60, 3);
    put(cut + 60, e, 0);
  } else put(s, e, 0);
}

function emitNightVitals(E: Ctx, which: "respRate" | "wristTemp" | "spo2"): void {
  const { w, p } = E;
  const N = p.night;
  const dens = Math.min(1, w.dens);
  if (which === "spo2") {
    const r = new Rng(w.seed, p.d, P.spo2);
    const type = T("spo2");
    const pts: number[] = [];
    if (N && !N.off) {
      const k = Math.max(2, Math.round(9 * dens ** 0.5));
      for (let i = 0; i < k; i++) pts.push(N.bed + 900 + Math.floor(((i + r.u()) * (N.wake - N.bed - 1200)) / k));
    }
    const kd = Math.round(3 * dens ** 0.5);
    for (let i = 0; i < kd; i++) pts.push(p.dayS + 1800 + Math.floor(((i + r.u()) * Math.max(0, p.dayE - p.dayS - 3600)) / Math.max(1, kd)));
    for (const t of pts) {
      const sg = segAt(p, clamp(t, p.b0, p.b1 - 1));
      const inNight = N !== null && t >= N.bed && t < N.wake;
      if (!inNight && (sg.worn < 0 || sg.st === WORKOUT)) continue;
      const v = clamp(Math.round(96.6 + 1.3 * r.n4()), 90, 100) / 100;
      E.meta("HKMetadataKeyBarometricPressure", `${fmt6(100.6 + 0.9 * r.n4())} kPa`);
      E.wq(type, inNight ? w.watchIdxAt(N!.bed + 60) : sg.worn, t, t, v, r.int(20, 240));
    }
    return;
  }
  if (!N || N.off) return;
  const worn = w.watchIdxAt(N.bed + 60);
  const created = nightCreated(w, N);
  if (which === "wristTemp") {
    E.meta(KEY_ALGO, "1");
    const c = E.watch(worn, N.bed, created + 20);
    E.q(T("wristTemp"), E.wsrc, c, N.bed, N.wake, N.temp);
    return;
  }
  const r = new Rng(w.seed, p.d, P.nightVitals);
  const k = Math.max(4, Math.round(30 * dens ** 0.5));
  const type = T("respRate");
  for (let i = 0; i < k; i++) {
    const t = N.bed + 600 + Math.floor(((i + r.range(0.1, 0.9)) * (N.wake - N.bed - 900)) / k);
    E.sess = p.d * 8 + 1;
    const c = E.watch(worn, t, created + 30 + i);
    E.q(type, E.wsrc, c, t, t, Math.round((N.resp + 0.9 * r.n4()) * 2) / 2);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* iPhone mobility metrics                                                                      */
/* ------------------------------------------------------------------------------------------ */

function emitMobility(E: Ctx, which: "walkingSpeed" | "stepLength" | "doubleSupport" | "asymmetry"): void {
  const { w, p } = E;
  /* All four types walk the same segments (one stream) and draw values from their own. */
  const r = new Rng(w.seed, p.d, P.mobility);
  const k = which === "walkingSpeed" ? 0 : which === "stepLength" ? 1 : which === "doubleSupport" ? 2 : 3;
  const rv = new Rng(w.seed, p.d, P.mobilityV, k);
  const type = T(which);
  const scale = Math.max(1, w.lenScale * 0.6);
  let idx = 0;
  for (const b of p.bouts) {
    if (!b.carried || b.wk >= 0 || b.cad < 1.6 || b.e - b.s < 30) continue;
    let t = b.s + r.int(2, 12);
    while (t < b.e - 22) {
      const len = Math.min(b.e - t - 1, Math.round(r.range(20, 90)));
      const delay = r.int(600, 3600);
      const sel = hash4(w.seed, p.d, P.mobility, idx++) % 100;
      const stride = b.spd / b.cad;
      if (k === 0) E.pq(type, t, t + len, b.spd * 3.6 * (1 + 0.04 * rv.n4()), delay);
      else if (k === 1) E.pq(type, t, t + len, Math.round(stride * 100 * (1 + 0.03 * rv.n4())), delay);
      else if (k === 2 && sel < 80) E.pq(type, t, t + len, Math.round(clamp(28.5 + 1.6 * rv.n4(), 20, 40) * 10) / 1000, delay);
      else if (k === 3 && sel >= 55) E.pq(type, t, t + len, rv.chance(0.6) ? 0 : rv.int(1, 8) / 100, delay);
      t += len + Math.round(r.range(30, 150) * scale);
    }
  }
}

function emitStairs(E: Ctx, up: boolean): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.flights, up ? 3 : 4);
  const type = T(up ? "stairUp" : "stairDown");
  for (const f of p.flights) {
    if (!f.carried || !r.chance(up ? 0.6 : 0.5)) continue;
    const t = up ? f.t : f.t + r.int(120, 600);
    if (t + f.dur >= p.b1) continue;
    E.pq(type, t, t + f.dur, Math.round(r.range(up ? 0.3 : 0.4, up ? 0.6 : 0.75) * 1000) / 1000, r.int(600, 3600));
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Environment                                                                                  */
/* ------------------------------------------------------------------------------------------ */

function emitAudio(E: Ctx, which: "envAudio" | "headphoneAudio" | "soundReduction"): void {
  const { w, p } = E;
  const dens = Math.min(1, w.dens);
  if (which === "envAudio") {
    const r = new Rng(w.seed, p.d, P.audio, 0);
    const type = T("envAudio");
    for (const sg of p.segs) {
      if (sg.worn < 0 || !isAwake(sg.st) || sg.ghost) continue;
      let t = sg.s + r.int(0, 300);
      while (t < sg.e - 120) {
        const len = Math.min(sg.e - t, Math.round(r.range(1500, 2100) / dens ** 0.5));
        const base = sg.st === SED ? 52 : sg.st === LIGHT ? 60 : sg.st === TRANSIT ? 74 : 68;
        E.wq(type, sg.worn, t, t + len, base + 6 * r.n4(), r.int(20, 600));
        t += len;
      }
    }
    return;
  }
  const r = new Rng(w.seed, p.d, P.audio, which === "headphoneAudio" ? 1 : 2);
  const type = T(which);
  const hp = p.headphones;
  for (let i = 0; i < hp.length; i += 2) {
    let t = hp[i]! + r.int(0, 60);
    const end = hp[i + 1]!;
    while (t < end - 60) {
      const len = Math.min(end - t, Math.round((which === "headphoneAudio" ? r.range(180, 480) : r.range(500, 900)) / dens ** 0.5));
      E.pq(type, t, t + len, which === "headphoneAudio" ? 72 + 6 * r.n4() : 20 + 5 * r.n4(), r.int(30, 900));
      t += len + (which === "headphoneAudio" ? 0 : r.int(60, 400));
    }
  }
}

function emitDaylight(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.daylight);
  /* Candidate time: awake, Watch on, between about 6:40 am and 5:50 pm on the local clock. */
  const lo = p.b0 + 24000;
  const hi = p.b0 + 64200;
  const spans: number[] = [];
  let avail = 0;
  for (const sg of p.segs) {
    if (sg.worn < 0 || !isAwake(sg.st) || sg.st === TRANSIT || sg.ghost) continue;
    const a = Math.max(sg.s, lo);
    const b = Math.min(sg.e, hi);
    if (b - a < 600) continue;
    spans.push(a, b, sg.worn);
    avail += b - a;
  }
  if (!spans.length) return;
  const n = Math.max(1, Math.round(10 * Math.min(1, w.dens) ** 0.5));
  const target = Math.min(p.lat.daylight, Math.floor(avail / 60) - n);
  if (target < 1) return;
  /* Split the target minutes over n records by random weights. */
  const weights: number[] = [];
  let ws = 0;
  for (let i = 0; i < n; i++) {
    weights.push(0.3 + r.u());
    ws += weights[i]!;
  }
  const pieces: number[] = [];
  let given = 0;
  for (let i = 0; i < n; i++) {
    const m = i === n - 1 ? target - given : Math.min(target - given, Math.round((target * weights[i]!) / ws));
    pieces.push(Math.max(0, m));
    given += Math.max(0, m);
  }
  /*
   * Place every minute (NOTES N7): piece i goes near i/n of the way along the candidate time when
   * its span has room there, otherwise into the first free room after that point that holds it,
   * otherwise it is split over the free room left. Free room is the candidate spans minus what is
   * already placed, with a minute between records, so records never overlap.
   */
  const free: { s: number; e: number; worn: number }[] = [];
  for (let k = 0; k < spans.length; k += 3) free.push({ s: spans[k]!, e: spans[k + 1]!, worn: spans[k + 2]! });
  const placed: { s: number; e: number; m: number; worn: number }[] = [];
  const take = (f: number, s: number, m: number) => {
    const room = free[f]!;
    const e = Math.min(room.e, s + m * 60 + r.int(0, 240));
    placed.push({ s, e, m, worn: room.worn });
    const rest = [];
    if (s - room.s >= 120) rest.push({ s: room.s, e: s - 60, worn: room.worn });
    if (room.e - e >= 120) rest.push({ s: e + 60, e: room.e, worn: room.worn });
    free.splice(f, 1, ...rest);
  };
  const slot = avail / n;
  for (let i = 0; i < n; i++) {
    let m = pieces[i]!;
    if (m < 1) continue;
    /* The preferred start: i * slot along the candidate time, with some jitter. */
    let pos = i * slot + r.range(0, Math.max(0, slot - m * 60 - 30));
    let at = spans[0]!;
    for (let k = 0; k < spans.length; k += 3) {
      const len = spans[k + 1]! - spans[k]!;
      if (pos < len) {
        at = Math.floor(spans[k]! + pos);
        break;
      }
      pos -= len;
    }
    while (m >= 1 && free.length) {
      const here = free.findIndex((f) => f.s <= at && at + m * 60 <= f.e);
      if (here >= 0) {
        take(here, at, m);
        break;
      }
      let f = free.findIndex((x) => x.s >= at && x.e - x.s >= m * 60);
      if (f < 0) f = free.findIndex((x) => x.e - x.s >= m * 60);
      if (f >= 0) {
        take(f, free[f]!.s, m);
        break;
      }
      /* No room holds it whole: fill the largest room and carry on with the rest. */
      let big = 0;
      for (let k = 1; k < free.length; k++) if (free[k]!.e - free[k]!.s > free[big]!.e - free[big]!.s) big = k;
      const fit = Math.floor((free[big]!.e - free[big]!.s) / 60);
      if (fit < 1) break;
      const part = Math.min(m, fit);
      take(big, free[big]!.s, part);
      m -= part;
    }
  }
  placed.sort((a, b) => a.s - b.s);
  const type = T("daylight");
  for (const x of placed) {
    E.meta("HKMetadataKeyMaximumLightIntensity", `${Math.round(r.range(900, 62000))} lx`);
    E.wq(type, x.worn, x.s, x.e, x.m, r.int(60, 900));
  }
}

function emitEffort(E: Ctx): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.effort);
  const type = T("effort");
  const scale = w.lenScale;
  wornSpans(E, SEAM_EFFORT, (sg, a, b) => {
    const st = sg.st;
    const lo = st === SLEEP || st === NAP ? 200 : st === SED || st === TRANSIT ? 120 : st === WORKOUT ? 30 : 60;
    const hi = st === SLEEP || st === NAP ? 420 : st === SED || st === TRANSIT ? 300 : st === WORKOUT ? 90 : 150;
    const met = st === SLEEP || st === NAP ? 0.95 : st === SED || st === TRANSIT ? 1.3 : st === LIGHT ? 2.1 : st === WALK ? 3.8 : 7.5;
    let t = a;
    while (t < b) {
      let len = Math.round(r.range(lo, hi) * scale * 1.25);
      if (b - t - len < 30) len = b - t;
      E.meta("HKPhysicalEffortEstimationType", st === WORKOUT ? "2" : "1");
      E.wq(type, sg.worn, t, t + len, Math.max(0.8, met * (1 + 0.12 * r.n4())), r.int(20, 600));
      t += len;
    }
  });
}

/* ------------------------------------------------------------------------------------------ */
/* Apps and manual entries                                                                      */
/* ------------------------------------------------------------------------------------------ */

function emitWater(E: Ctx): void {
  const { w, p } = E;
  if (!w.opt.content.bottle || p.transit || p.dayE - p.dayS < 7200) return;
  const r = new Rng(w.seed, p.d, P.water);
  const n = Math.max(2, Math.round(r.int(5, 8) * Math.min(1, w.dens) ** 0.3));
  const dupDay = w.dup.water.has(p.d);
  const sizes = [150, 200, 250, 250, 330, 350, 473.176, 500, 236.588];
  for (let i = 0; i < n; i++) {
    const t = p.dayS + 900 + Math.floor(((i + r.range(0.1, 0.9)) * (p.dayE - p.dayS - 2700)) / n);
    const id = `siptrack-${hex8(hash4(w.seed, p.d, P.water, i))}`;
    E.meta("HKMetadataKeySyncIdentifier", id);
    E.meta("HKMetadataKeySyncVersion", "1");
    const named = r.chance(0.25);
    if (named) E.meta("com.siptrack.bottle", `Alex's 750 mL "Steel"`);
    E.q(T("water"), w.srcBottle, t + r.int(5, 60), t, t, r.pick(sizes));
    if (dupDay && i === 1) {
      E.rec.metaN = named ? 3 : 2;
      E.again();
      E.rec.metaN = 0;
    }
  }
}

/** Body mass in kilograms on a day (a slow drift plus scale noise). */
function bodyMass(w: World, d: number, r: Rng): number {
  return Math.round((78.4 + 1.6 * slowNoise(w.seed, d, P.body, 60) + 0.25 * r.n4()) * 100) / 100;
}

/** True when the scale is used on day `d`. */
export function scaleDay(w: World, d: number): boolean {
  if (!w.opt.content.scale || w.zoneOfDay(d) !== "Australia/Sydney") return false;
  const h = u01(w.seed, d, P.body, 1);
  const wd = w.lat(d).wd;
  if (w.weightFix && d === firstScaleDayFrom(w, w.weightFix.day)) return true;
  return (wd === 1 || wd === 5 ? h < 0.8 : h < 0.07) && !w.plan(d).transit;
}

function firstScaleDayFrom(w: World, d: number): number {
  // The correction applies to the first day on or after `d` that is at home; that day always has a reading.
  let x = d;
  while (w.zoneOfDay(x) !== "Australia/Sydney" || w.inTransit(w.dayStart(x), w.dayStart(x + 1))) x++;
  return x;
}

function emitBody(E: Ctx, which: "bodyMass" | "bodyFat" | "leanMass" | "bmi"): void {
  const { w, p } = E;
  if (!scaleDay(w, p.d)) return;
  const r = new Rng(w.seed, p.d, P.body);
  const t = p.dayS + r.int(480, 1500);
  const mass = bodyMass(w, p.d, r);
  const fat = Math.round((0.185 + 0.006 * r.n4()) * 1000) / 1000;
  const created = t + r.int(4, 40);
  const fix = w.weightFix && p.d === firstScaleDayFrom(w, w.weightFix.day) ? w.weightFix : null;
  const put = (key: string, v: number, version: string): void => {
    E.meta("HKMetadataKeySyncIdentifier", `fitline-${p.d - w.startDay}-${key}`);
    E.meta("HKMetadataKeySyncVersion", version);
    E.q(T(key), w.srcScale, created, t, t, v);
  };
  if (which === "bodyMass") {
    if (fix) {
      E.vt = fix.at;
      E.flag |= F_WEIGHT_OLD;
      put("bodyMass", Math.round((mass + fix.by) * 100) / 100, "1");
      E.vf = fix.at;
      E.flag |= F_WEIGHT_NEW;
      put("bodyMass", mass, "2");
    } else put("bodyMass", mass, "1");
  } else if (which === "bodyFat") put("bodyFat", fat, "1");
  else if (which === "leanMass") put("leanMass", Math.round(mass * (1 - fat) * 100) / 100, "1");
  else put("bmi", Math.round((mass / (1.78 * 1.78)) * 10) / 10, "1");
}

function emitManual(E: Ctx, which: "height" | "sleepGoal" | "caffeine" | "drinks" | "fatigue" | "headache"): void {
  const { w, p } = E;
  const rel = p.d - w.startDay;
  const r = new Rng(w.seed, p.d, P.misc, 10 + which.length + which.charCodeAt(0));
  if (which === "height") {
    if (rel !== 0) return;
    const t = p.dayS + 3700;
    E.q(T("height"), w.srcHealth(t), t + 4, t, t, 178);
  } else if (which === "sleepGoal") {
    if (rel !== 0 && rel !== 40) return;
    const t = p.dayS + 5000 + rel;
    E.pqNoDevice(T("sleepGoal"), t, rel === 0 ? 8 : 7.5);
  } else if (which === "caffeine") {
    if (p.transit || !r.chance(0.35)) return;
    const t = p.dayS + r.int(2400, 9000);
    E.q(T("caffeine"), w.srcHealth(t), t + r.int(3, 30), t, t, r.pick([63, 95, 126]));
  } else if (which === "drinks") {
    if (!p.lat.alcohol || !r.chance(0.5)) return;
    const t = Math.min(p.dayE - 600, p.b0 + r.int(68400, 77400));
    if (t <= p.dayS) return;
    E.q(T("drinks"), w.srcHealth(t), t + r.int(3, 30), t, t, r.int(1, 4));
  } else {
    if (!w.opt.content.symptoms || p.transit) return;
    const fatigue = which === "fatigue";
    const short = p.night !== null && p.night.wake - p.night.bed < 6 * 3600;
    if (!r.chance(fatigue ? (short ? 0.4 : 0.05) : 0.06)) return;
    const t = p.dayS + r.int(3600, Math.max(3700, p.dayE - p.dayS - 7200));
    const sev = r.pick(["Mild", "Mild", "Moderate", "Moderate", "Severe", "NotPresent", "Unspecified"]);
    E.c(T(which), w.srcHealth(t), t + r.int(5, 400), t, t + r.int(1, 4) * 3600, `HKCategoryValueSeverity${sev}`);
  }
}

function emitWatchEvents(E: Ctx, which: "mindful" | "handwashing" | "highHr" | "audioEvent" | "afib" | "sixMinuteWalk" | "steadiness" | "postureReminder" | "hydrationIndex"): void {
  const { w, p } = E;
  const r = new Rng(w.seed, p.d, P.misc, 40 + which.length * 3 + which.charCodeAt(1));
  const span = p.dayE - p.dayS;
  if (span < 3 * 3600) return;
  const wornAt = (t: number): number => {
    const sg = segAt(p, t);
    return sg.st === SED || sg.st === LIGHT ? sg.worn : -1;
  };
  if (which === "mindful") {
    if (!r.chance(p.lat.weekend ? 0.2 : 0.45)) return;
    const t = p.dayS + r.int(1200, 5400);
    const worn = wornAt(t);
    if (worn >= 0 && wornAt(t + 320) >= 0) E.wc(T("mindful"), worn, t, t + r.int(60, 300), VALUE_NA, r.int(2, 20));
  } else if (which === "handwashing") {
    const n = Math.max(1, Math.round(r.int(2, 5) * Math.min(1, w.dens) ** 0.3));
    for (let i = 0; i < n; i++) {
      const t = p.dayS + 600 + Math.floor(((i + r.u()) * (span - 1800)) / n);
      const worn = wornAt(t);
      if (worn >= 0) E.wc(T("handwashing"), worn, t, t + r.int(20, 38), VALUE_NA, r.int(2, 30));
    }
  } else if (which === "highHr") {
    if (!r.chance(0.012)) return;
    const t = p.dayS + r.int(7200, span - 3600);
    const worn = wornAt(t);
    if (worn < 0) return;
    E.meta("HKMetadataKeyHeartRateEventThreshold", "120 count/min");
    E.wc(T("highHr"), worn, t, t + r.int(600, 900), VALUE_NA, r.int(5, 60));
  } else if (which === "audioEvent") {
    if (!r.chance(0.015)) return;
    const t = p.dayS + r.int(7200, span - 3600);
    const sg = segAt(p, t);
    if (sg.worn < 0) return;
    E.meta("HKMetadataKeyAudioExposureLevel", `${fmt6(91 + 3 * r.u())} dBASPL`);
    E.wc(T("audioEvent"), sg.worn, t, t + r.int(30, 240), "HKCategoryValueEnvironmentalAudioExposureEventMomentaryLimit", r.int(5, 60));
  } else if (which === "afib") {
    if (p.lat.wd !== 0 || p.transit) return;
    E.wq(T("afib"), w.watchIdxAt(p.b0), p.b0 - 7 * 86400, p.b0, r.int(0, 3) / 100, r.int(3600, 9000));
  } else if (which === "sixMinuteWalk") {
    if (p.lat.wd !== 6 || p.transit) return;
    const t = p.dayS + r.int(3600, 9000);
    E.wq(T("sixMinuteWalk"), w.watchIdxAt(t), t, t, r.int(480, 560), r.int(60, 900));
  } else if (which === "steadiness") {
    if (p.lat.wd !== 0 || p.transit) return;
    E.pq(T("steadiness"), p.b0 - 6 * 86400, p.b0 + 3600, r.int(86, 99) / 100, r.int(600, 7200));
  } else if (!w.opt.content.unknownTypes) {
    return;
  } else if (which === "postureReminder") {
    const t = p.dayS + r.int(7200, span - 3600);
    const worn = wornAt(t);
    if (worn >= 0) E.wc(T("postureReminder"), worn, t, t + r.int(5, 40), "HKCategoryValuePostureReminderEventSlouching", r.int(2, 30));
  } else if (w.opt.content.bottle && !p.transit) {
    const t = Math.min(p.dayE - 300, p.b0 + 72000 + r.int(0, 1800));
    E.meta("HKMetadataKeySyncVersion", "1");
    E.q(T("hydrationIndex"), w.srcBottle, t + 30, t, t, r.int(35, 98));
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Workout-linked series                                                                        */
/* ------------------------------------------------------------------------------------------ */

function boutsOf(p: Plan, wk: number): Bout[] {
  return p.bouts.filter((b) => b.wk === wk);
}

/** VO2 max in mL/min·kg on a day. */
export function vo2maxOn(w: World, d: number): number {
  return Math.round((46.2 + 1.2 * slowNoise(w.seed, d, P.vo2, 90) + 0.3 * (u01(w.seed, d, P.vo2, 1) - 0.5)) * 100) / 100;
}

/** The effort score (1 to 10) the person gives a workout, and whether they rated it at all. */
export function effortOf(w: World, p: Plan, wkIdx: number): { score: number; rated: boolean; estimate: number } {
  const wk = p.workouts[wkIdx]!;
  const h = hash4(w.seed, p.d, P.run, 50 + wkIdx);
  const base = wk.kind === "run" ? 7 : wk.kind === "multi" ? 8 : wk.kind === "walk" ? 3 : wk.kind === "strength" ? 6 : wk.kind === "swim" ? 6 : wk.kind === "tennis" ? 6 : 6;
  return { score: clamp(base + (h % 3) - 1, 1, 10), rated: (h >>> 4) % 10 < 7, estimate: clamp(base + ((h >>> 8) % 3) - 1, 1, 10) };
}

function emitWorkoutSeries(E: Ctx, which: string): void {
  const { w, p } = E;
  const dens = Math.min(1, w.dens);
  for (const wk of p.workouts) {
    const r = new Rng(w.seed, p.d, P.run, wk.idx * 64 + which.length * 5 + which.charCodeAt(3));
    const kind = wk.kind;
    const dur = wk.e - wk.s;
    if (which === "effortScore" || which === "effortEstimate") {
      if (!w.opt.content.workoutRecordsAlsoTopLevel) continue;
      const ef = effortOf(w, p, wk.idx);
      const created = wk.e + 26;
      if (which === "effortScore" && ef.rated) E.qNoDevice(T("effortScore"), w.srcWatch(wk.worn, created), created, wk.s, wk.e, ef.score);
      if (which === "effortEstimate" && (kind === "run" || kind === "walk")) E.qNoDevice(T("effortEstimate"), w.srcWatch(wk.worn, created), created, wk.s, wk.e, ef.estimate);
    } else if (which === "hrRecovery") {
      if (kind === "strength" || kind === "swim" || wk.e + 70 >= p.b1) continue;
      E.wq(T("hrRecovery"), wk.worn, wk.e, wk.e + 60, r.int(16, 38), 90);
    } else if (which === "vo2max") {
      if ((kind !== "run" && kind !== "walk") || wk.indoor || dur < 1200) continue;
      E.meta("HKVO2MaxTestType", "2");
      E.meta("HKMetadataKeySyncIdentifier", `vo2-${hex8(hash4(w.seed, p.d, P.vo2, wk.idx))}`);
      E.meta("HKMetadataKeySyncVersion", "1");
      E.wq(T("vo2max"), wk.worn, wk.e, wk.e, vo2maxOn(w, p.d), 120);
    } else if (which.startsWith("run")) {
      if (kind !== "run" && kind !== "multi") continue;
      const type = T(which);
      for (const b of boutsOf(p, wk.idx)) {
        if (b.cad < 2) continue;
        let t = b.s + r.int(5, 40);
        while (t < b.e - 20) {
          const len = Math.min(b.e - t, Math.round(r.range(150, 400) / dens ** 0.5));
          const v =
            which === "runSpeed"
              ? b.spd * 3.6 * (1 + 0.03 * r.n4())
              : which === "runPower"
                ? Math.round(245 + 18 * r.n4())
                : which === "runStride"
                  ? Math.round((b.spd / b.cad) * (1 + 0.02 * r.n4()) * 100) / 100
                  : which === "runOscillation"
                    ? Math.round((8.6 + 0.5 * r.n4()) * 10) / 10
                    : Math.round(248 + 9 * r.n4());
          E.wq(type, b.worn, t, t + len, v, r.int(3, 30));
          t += len;
        }
      }
    } else if (which === "cycling") {
      if (kind !== "cycle" && kind !== "multi") continue;
      const s = kind === "multi" ? wk.legs[0]! : wk.s;
      const e = kind === "multi" ? wk.legs[1]! : wk.e;
      chop(r, s, e, w.lenScale, 0, (a, b) => {
        let ok = true;
        for (let i = 0; i < wk.pauses.length; i += 2) if (a < wk.pauses[i + 1]! && b > wk.pauses[i]!) ok = false;
        if (ok) E.wq(T("cycling"), wk.worn, a, b, (wk.bikeSpd * (b - a) * (1 + 0.03 * r.n4())) / 1000, r.int(5, 120));
      });
    } else {
      /* Swimming: lengths of a 25 m pool. */
      if (kind !== "swim" && kind !== "multi") continue;
      const s = wk.s + 60;
      const e = kind === "multi" ? wk.legs[0]! : wk.e - 30;
      if (which === "waterTemp") {
        E.wq(T("waterTemp"), wk.worn, s + 30, s + 30, 27.2 + 0.4 * r.n4(), 60);
        if (dur > 1500) E.wq(T("waterTemp"), wk.worn, e - 90, e - 90, 27.3 + 0.4 * r.n4(), 60);
      } else if (which === "depth") {
        for (let i = 0; i < 2; i++) {
          const t = s + Math.floor(((i + r.u()) * (e - s - 60)) / 2);
          E.wq(T("depth"), wk.worn, t, t + r.int(4, 20), Math.round(r.range(0.5, 1.4) * 100) / 100, 60);
        }
      } else {
        const per = Math.max(1, Math.round(1 / dens ** 0.6));
        let t = s;
        while (t < e - 40) {
          let len = 0;
          for (let k = 0; k < per; k++) len += r.int(27, 40);
          if (t + len > e) break;
          if (which === "swimDistance") E.wq(T("swimDistance"), wk.worn, t, t + len, 25 * per, r.int(3, 30));
          else E.wq(T("swimStrokes"), wk.worn, t, t + len, per * 18 + r.int(-3 * per, 3 * per), r.int(3, 30));
          t += len + (r.chance(0.15) ? r.int(15, 50) : r.int(2, 6));
        }
      }
    }
  }
}

/** Blood pressure reading taken on a day, or null. */
export function bpReading(w: World, d: number): { t: number; sys: number; dia: number; created: number } | null {
  if (!w.opt.content.bloodPressure || w.zoneOfDay(d) !== "Australia/Sydney") return null;
  const wd = w.lat(d).wd;
  const p = w.plan(d);
  if ((wd !== 2 && wd !== 6) || p.transit || u01(w.seed, d, P.bp) > 0.85) return null;
  const r = new Rng(w.seed, d, P.bp, 1);
  const t = p.dayS + r.int(900, 2400);
  return { t, sys: 118 + Math.round(5 * r.n4()), dia: 76 + Math.round(4 * r.n4()), created: t + r.int(20, 90) };
}

function emitBp(E: Ctx, sys: boolean): void {
  const bp = bpReading(E.w, E.p.d);
  if (bp) E.q(T(sys ? "bpSys" : "bpDia"), E.w.srcCuff, bp.created, bp.t, bp.t, sys ? bp.sys : bp.dia);
}

/* ------------------------------------------------------------------------------------------ */

const EMITTERS: Record<string, (E: Ctx) => void> = {
  height: (E) => emitManual(E, "height"),
  bodyMass: (E) => emitBody(E, "bodyMass"),
  bmi: (E) => emitBody(E, "bmi"),
  bodyFat: (E) => emitBody(E, "bodyFat"),
  leanMass: (E) => emitBody(E, "leanMass"),
  heartRate: emitHeartRate,
  spo2: (E) => emitNightVitals(E, "spo2"),
  bpSys: (E) => emitBp(E, true),
  bpDia: (E) => emitBp(E, false),
  respRate: (E) => emitNightVitals(E, "respRate"),
  steps: emitSteps,
  distance: emitDistance,
  basal: emitBasal,
  active: emitActive,
  flights: emitFlights,
  water: emitWater,
  caffeine: (E) => emitManual(E, "caffeine"),
  drinks: (E) => emitManual(E, "drinks"),
  exercise: emitExercise,
  cycling: (E) => emitWorkoutSeries(E, "cycling"),
  swimDistance: (E) => emitWorkoutSeries(E, "swimDistance"),
  swimStrokes: (E) => emitWorkoutSeries(E, "swimStrokes"),
  restingHr: (E) => emitDailyHeart(E, "restingHr"),
  vo2max: (E) => emitWorkoutSeries(E, "vo2max"),
  walkingHr: (E) => emitDailyHeart(E, "walkingHr"),
  envAudio: (E) => emitAudio(E, "envAudio"),
  headphoneAudio: (E) => emitAudio(E, "headphoneAudio"),
  doubleSupport: (E) => emitMobility(E, "doubleSupport"),
  sixMinuteWalk: (E) => emitWatchEvents(E, "sixMinuteWalk"),
  standTime: emitStandTime,
  walkingSpeed: (E) => emitMobility(E, "walkingSpeed"),
  stepLength: (E) => emitMobility(E, "stepLength"),
  asymmetry: (E) => emitMobility(E, "asymmetry"),
  stairUp: (E) => emitStairs(E, true),
  stairDown: (E) => emitStairs(E, false),
  sleepGoal: (E) => emitManual(E, "sleepGoal"),
  steadiness: (E) => emitWatchEvents(E, "steadiness"),
  runStride: (E) => emitWorkoutSeries(E, "runStride"),
  runOscillation: (E) => emitWorkoutSeries(E, "runOscillation"),
  runContact: (E) => emitWorkoutSeries(E, "runContact"),
  hrRecovery: (E) => emitWorkoutSeries(E, "hrRecovery"),
  runPower: (E) => emitWorkoutSeries(E, "runPower"),
  soundReduction: (E) => emitAudio(E, "soundReduction"),
  runSpeed: (E) => emitWorkoutSeries(E, "runSpeed"),
  daylight: emitDaylight,
  effort: emitEffort,
  wristTemp: (E) => emitNightVitals(E, "wristTemp"),
  waterTemp: (E) => emitWorkoutSeries(E, "waterTemp"),
  depth: (E) => emitWorkoutSeries(E, "depth"),
  afib: (E) => emitWatchEvents(E, "afib"),
  effortScore: (E) => emitWorkoutSeries(E, "effortScore"),
  effortEstimate: (E) => emitWorkoutSeries(E, "effortEstimate"),
  hydrationIndex: (E) => emitWatchEvents(E, "hydrationIndex"),
  sleep: emitSleep,
  standHour: emitStandHour,
  mindful: (E) => emitWatchEvents(E, "mindful"),
  highHr: (E) => emitWatchEvents(E, "highHr"),
  audioEvent: (E) => emitWatchEvents(E, "audioEvent"),
  handwashing: (E) => emitWatchEvents(E, "handwashing"),
  fatigue: (E) => emitManual(E, "fatigue"),
  headache: (E) => emitManual(E, "headache"),
  postureReminder: (E) => emitWatchEvents(E, "postureReminder"),
  hrv: emitHrv,
};

const BY_INDEX: ((E: Ctx) => void)[] = TYPES.map((t) => {
  const f = EMITTERS[t.key];
  if (!f) throw new Error(`generator: no emitter for ${t.key}`);
  return f;
});

/** Emits every record of type `typeIndex` that belongs to day `d` into `sink`. */
export function emitType(E: Ctx, d: number, typeIndex: number, sink: Sink): void {
  if (!E.w.hasData(d)) return;
  E.p = E.w.plan(d);
  E.sink = sink;
  BY_INDEX[typeIndex]!(E);
}
