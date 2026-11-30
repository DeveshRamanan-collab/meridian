/**
 * The simulated person: plans and raw records, generated lazily one day at a time.
 *
 * Time is cut into *units*. Unit d (a local calendar day in the home zone) holds the night that
 * ends on day d (from getting into bed the evening before) and the waking day that follows, up
 * to getting into bed for the next night. Units never overlap, so the union of all units is the
 * whole record set with no duplicates. Each unit is generated from its own seeded streams
 * (seed, purpose, day), so asking for one night never generates the other 555 days.
 *
 * Plans are cheap (a few random draws) and are what the planted patterns act on; records are
 * expensive and are derived from plans through a per-minute activity timeline, so heart rate,
 * energy, steps and exercise minutes all agree with the workouts and walks that drive them.
 */
import { createRng, hash32, type Rng } from "../../util/random";
import { civilFromDays, dayStartUtc, localToUtc, offsetAt, weekdayOf } from "../../util/tz";
import type { SleepStage } from "../types";
import { BOTTLE, PHONE, SCALE, WATCH } from "./catalog";
import { DEFAULT_ZONE, TRAVEL_ZONE, truthDays, type TruthDays } from "./truth";
import { hex8 } from "./util";

// ───────────────────────────────────────────────────────────── raw record storage

/** Struct-of-arrays records for one metric in one unit, sorted by start time. */
export interface PointSet {
  n: number;
  t: Float64Array; // start, UTC seconds
  dur: Float32Array; // seconds, 0 for instants
  v: Float64Array; // canonical units
  src: Uint8Array; // source index (catalog)
  /** Bit mask of the sources recording during this record's walking bout (source resolution). */
  mask: Uint8Array;
}

class PointBuilder {
  private cap = 64;
  n = 0;
  private t = new Float64Array(64);
  private dur = new Float32Array(64);
  private v = new Float64Array(64);
  private src = new Uint8Array(64);
  private mask = new Uint8Array(64);
  private sorted = true;
  reset(): void {
    this.n = 0;
    this.sorted = true;
  }
  push(t: number, dur: number, v: number, src: number, mask = 1 << src): void {
    if (this.n === this.cap) this.grow();
    const i = this.n++;
    if (i > 0 && t < this.t[i - 1]!) this.sorted = false;
    this.t[i] = t;
    this.dur[i] = dur;
    this.v[i] = v;
    this.src[i] = src;
    this.mask[i] = mask;
  }
  private grow(): void {
    this.cap *= 2;
    const g = <A extends Float64Array | Float32Array | Uint8Array>(a: A, make: (n: number) => A): A => {
      const b = make(this.cap);
      b.set(a);
      return b;
    };
    this.t = g(this.t, (n) => new Float64Array(n));
    this.dur = g(this.dur, (n) => new Float32Array(n));
    this.v = g(this.v, (n) => new Float64Array(n));
    this.src = g(this.src, (n) => new Uint8Array(n));
    this.mask = g(this.mask, (n) => new Uint8Array(n));
  }
  build(): PointSet {
    const n = this.n;
    if (this.sorted) {
      return { n, t: this.t.slice(0, n), dur: this.dur.slice(0, n), v: this.v.slice(0, n), src: this.src.slice(0, n), mask: this.mask.slice(0, n) };
    }
    const idx = new Uint32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    idx.sort((a, b) => this.t[a]! - this.t[b]! || this.src[a]! - this.src[b]! || a - b);
    const out: PointSet = {
      n,
      t: new Float64Array(n),
      dur: new Float32Array(n),
      v: new Float64Array(n),
      src: new Uint8Array(n),
      mask: new Uint8Array(n),
    };
    for (let i = 0; i < n; i++) {
      const j = idx[i]!;
      out.t[i] = this.t[j]!;
      out.dur[i] = this.dur[j]!;
      out.v[i] = this.v[j]!;
      out.src[i] = this.src[j]!;
      out.mask[i] = this.mask[j]!;
    }
    return out;
  }
}

export const EMPTY_POINTS: PointSet = {
  n: 0,
  t: new Float64Array(0),
  dur: new Float32Array(0),
  v: new Float64Array(0),
  src: new Uint8Array(0),
  mask: new Uint8Array(0),
};

export interface RawInterval {
  start: number;
  end: number;
  stage: SleepStage;
  src: number;
}

export interface RawSleep {
  kind: "main" | "nap";
  intervals: RawInterval[]; // sorted by start; in_bed (phone) plus watch stages
}

export interface RawWorkout {
  id: string;
  day: number;
  activity: string;
  label: string;
  start: number;
  end: number;
  indoor: boolean;
  src: number;
  effort: number | null;
  hasRoute: boolean;
  /** Distance from the workout record itself (cycling, swimming); walks and runs use distance records. */
  ownDistanceM: number | null;
  strength?: { exercise: string; sets: { reps?: number; loadKg?: number }[] }[];
  laps: number;
}

export interface Unit {
  day: number;
  variant: string;
  zone: string;
  start: number;
  end: number;
  points: Map<string, PointSet>;
  /** Flat sorted disjoint intervals [s0, e0, s1, e1, …]. */
  watchWorn: number[];
  phoneCarried: number[];
  sleeps: RawSleep[];
  workouts: RawWorkout[];
}

// ───────────────────────────────────────────────────────────── plans

export interface NightPlan {
  day: number; // wake date (home calendar)
  exists: boolean;
  zone: string;
  inBedStart: number;
  onset: number;
  wake: number;
  inBedEnd: number;
  watch: "worn" | "thin" | "off";
  dieAt: number; // thin nights: when the watch stopped recording
  /** Approximate true sleep in hours (what fog responds to, whatever the watch recorded). */
  trueAsleepH: number;
  short: boolean;
}

export interface WorkoutPlan {
  activity: "walking" | "running" | "traditionalStrengthTraining" | "tennis" | "cycling" | "swimming";
  startMin: number; // local minutes after midnight
  durMin: number;
  src: number;
}

export interface DayPlan {
  day: number;
  zone: string;
  weekday: number;
  quiet: boolean;
  streak: boolean;
  gap: boolean;
  travel: boolean;
  noise: number;
  rhr: number;
  hrvNight: number; // for the night ending on this day
  resp: number;
  wristDev: number;
  mass: number;
  fat: number;
  vo2: number;
  alcohol: number; // drinks this evening
  caffeine: number;
  fog: number | null;
  energy: number | null;
  mood: number | null;
  workouts: WorkoutPlan[];
}

const ACT_LABEL: Record<WorkoutPlan["activity"], string> = {
  walking: "Outdoor walk",
  running: "Outdoor run",
  traditionalStrengthTraining: "Strength training",
  tennis: "Tennis",
  cycling: "Outdoor cycle",
  swimming: "Pool swim",
};

/** Metabolic equivalent and step cadence per activity. */
const ACT_MET: Record<WorkoutPlan["activity"], { met: number; cadence: number; outdoor: boolean }> = {
  walking: { met: 4.0, cadence: 112, outdoor: true },
  running: { met: 9.8, cadence: 164, outdoor: true },
  traditionalStrengthTraining: { met: 5.0, cadence: 14, outdoor: false },
  tennis: { met: 7.0, cadence: 62, outdoor: true },
  cycling: { met: 7.4, cadence: 0, outdoor: true },
  swimming: { met: 8.0, cadence: 0, outdoor: false },
};

const STRENGTH_EXERCISES = [
  { exercise: "Back squat", reps: 5, load: 80 },
  { exercise: "Bench press", reps: 8, load: 60 },
  { exercise: "Romanian deadlift", reps: 8, load: 70 },
  { exercise: "Pull-up", reps: 6, load: 0 },
  { exercise: "Overhead press", reps: 6, load: 40 },
];

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export interface WorldOptions {
  seed: number;
  now: number;
  zone?: string;
}

export class World {
  readonly seed: number;
  readonly now: number;
  readonly zone: string;
  readonly days: TruthDays;
  readonly firstDay: number;
  readonly lastDay: number; // today (local day of now)
  private readonly nightCache = new Map<number, NightPlan>();
  private readonly planCache = new Map<number, DayPlan>();
  private readonly unitCache = new Map<string, Unit>();
  private readonly sets: {
    thin: Set<number>;
    gap: Set<number>;
    streak: Set<number>;
    travel: Set<number>;
    counter: Set<number>;
  };
  private readonly scratch = new Map<string, PointBuilder>();
  /** Workout id → home day, filled as units are generated. */
  readonly workoutIndex = new Map<string, number>();

  constructor(opts: WorldOptions) {
    this.seed = opts.seed >>> 0;
    this.now = opts.now;
    this.zone = opts.zone ?? DEFAULT_ZONE;
    this.days = truthDays(this.now, this.zone);
    this.firstDay = this.days.first;
    this.lastDay = this.days.today;
    this.sets = {
      thin: new Set(this.days.thinNights),
      gap: new Set(this.days.gap),
      streak: new Set(this.days.lateStreak),
      travel: new Set(this.days.travelNights),
      counter: new Set(this.days.counterexamples),
    };
  }

  rng(purpose: string, day: number): Rng {
    return createRng(`${this.seed}|${purpose}|${day}`);
  }

  zoneFor(day: number): string {
    return this.sets.travel.has(day) ? TRAVEL_ZONE : this.zone;
  }

  /** UTC instant of local wall time `minutes` after midnight of `day` in `zone` (minutes may exceed a day). */
  wall(zone: string, day: number, minutes: number): number {
    const m = Math.round(minutes);
    const extra = Math.floor(m / 1440);
    const c = civilFromDays(day + extra);
    const r = m - extra * 1440;
    return localToUtc(zone, c.year, c.month, c.day, Math.floor(r / 60), r % 60, 0);
  }

  isQuiet(day: number): boolean {
    return day >= this.days.quietMonday && day < this.days.quietMonday + 7;
  }

  isGap(day: number): boolean {
    return this.sets.gap.has(day);
  }

  // ───────────────────────────────────────────────────────── night plan

  nightPlan(day: number): NightPlan {
    let p = this.nightCache.get(day);
    if (p) return p;
    p = this.makeNightPlan(day);
    this.nightCache.set(day, p);
    return p;
  }

  private makeNightPlan(day: number): NightPlan {
    const zone = this.zoneFor(day);
    if (day <= this.firstDay) {
      const start = this.wall(zone, day, 600); // data starts at 10:00 on the first day
      return { day, exists: false, zone, inBedStart: start, onset: start, wake: start, inBedEnd: start, watch: "off", dieAt: start, trueAsleepH: 7.5, short: false };
    }
    const r = this.rng("night", day);
    const quiet = this.isQuiet(day);
    const ns = quiet ? 0.25 : 1;
    const wd = weekdayOf(day); // weekday of the wake date
    const weekendNight = wd === 5 || wd === 6; // Friday and Saturday evenings
    const streak = this.sets.streak.has(day);
    const counter = this.sets.counter.has(day);
    // onset: minutes after midnight of the evening before (day - 1)
    let onsetMin = (weekendNight ? 1445 : 1405) + r.normal() * 22 * ns;
    // wake: minutes after midnight of the wake date
    let wakeMin = (weekendNight ? 500 : 420) + r.normal() * (weekendNight ? 28 : 14) * ns;
    let short = false;
    if (streak) {
      onsetMin = 1505 + r.next() * 40;
      wakeMin = wd === 5 ? 530 + r.next() * 20 : 435 + r.next() * 10;
      short = true;
    } else if (counter) {
      onsetMin = 1410 + r.next() * 10;
      wakeMin = 325 + r.next() * 10;
      short = true;
    } else if (day === this.days.splitSleep) {
      onsetMin = 1440 + 185;
      wakeMin = 570;
    } else if (!quiet && r.next() < 0.13) {
      // an ordinary short night: woke early
      wakeMin = 330 + r.next() * 35;
      short = true;
    } else {
      r.next();
    }
    if (this.sets.travel.has(day)) wakeMin += 15;
    const onset = this.wall(zone, day - 1, Math.round(onsetMin));
    const wake = this.wall(zone, day, Math.round(wakeMin));
    const latency = 6 + r.int(16);
    const lieIn = 3 + r.int(12);
    const inBedStart = onset - latency * 60;
    const inBedEnd = wake + lieIn * 60;
    let watch: NightPlan["watch"] = "worn";
    let dieAt = wake;
    if (this.sets.gap.has(day)) watch = "off";
    else if (this.sets.thin.has(day)) {
      watch = "thin";
      dieAt = onset + (70 + r.int(80)) * 60;
    }
    const trueAsleepH = ((wake - onset) / 3600) * 0.94;
    return { day, exists: true, zone, inBedStart, onset, wake, inBedEnd, watch, dieAt, trueAsleepH, short };
  }

  // ───────────────────────────────────────────────────────── day plan

  alcoholOn(day: number): number {
    if (day < this.firstDay || this.isQuiet(day) || this.sets.streak.has(day) || this.sets.streak.has(day + 1)) return 0;
    if (this.sets.counter.has(day + 1) || this.sets.thin.has(day + 1)) return 0;
    const r = this.rng("alcohol", day);
    const wd = weekdayOf(day);
    const p = wd === 4 || wd === 5 ? 0.32 : 0.07;
    if (r.next() >= p) return 0;
    return 1 + r.int(3);
  }

  plan(day: number): DayPlan {
    let p = this.planCache.get(day);
    if (p) return p;
    p = this.makePlan(day);
    this.planCache.set(day, p);
    return p;
  }

  private makePlan(day: number): DayPlan {
    const r = this.rng("plan", day);
    const quiet = this.isQuiet(day);
    const ns = quiet ? 0.25 : 1;
    const wd = weekdayOf(day);
    const streak = this.sets.streak.has(day);
    const gap = this.sets.gap.has(day);
    const travel = this.sets.travel.has(day);
    const night = this.nightPlan(day);
    const prevDrinks = this.alcoholOn(day - 1);
    const C = this.days.rhrChange;
    const ramp = clamp((day - C) / 3, 0, 1);
    const sinceStart = (day - this.firstDay) / 556;
    const rhr = 58.3 - 4.1 * ramp + r.normal() * 1.05 * ns + (prevDrinks > 0 ? 1.8 : 0) + (night.short && !quiet ? 0.7 : 0) + (travel ? 1.0 : 0);
    const hrvNight = Math.max(18, 47 + 3.5 * ramp + 2.5 * Math.sin((day / 365) * 2 * Math.PI) * ns + r.normal() * 6 * ns - (prevDrinks > 0 ? 12 + (prevDrinks - 1) * 1.5 : 0));
    const resp = 14.4 + r.normal() * 0.35 * ns + (prevDrinks > 0 ? 0.5 : 0);
    const wristDev = r.normal() * 0.11 * ns + (prevDrinks > 0 ? 0.24 : 0) + (travel ? 0.15 : 0);
    const mass = 72.9 - 1.1 * sinceStart + 0.25 * Math.sin(day / 9) * ns + r.normal() * 0.3 * ns;
    const fat = 18.6 - 0.9 * sinceStart + r.normal() * 0.5 * ns;
    const vo2 = 43.6 + 1.9 * ramp + 0.8 * sinceStart + r.normal() * 0.45 * ns;
    const alcohol = this.alcoholOn(day);
    const caffeine = r.next() < 0.86 ? 1 + (r.next() < 0.35 ? 1 : 0) + (streak ? 1 : 0) : 0;
    // ratings: fog responds to the true length of the night that ended this morning
    const deficit = Math.max(0, 7.0 - night.trueAsleepH);
    let fogRaw = 2.4 + 1.8 * deficit + r.normal() * 0.8 * ns + (prevDrinks > 0 ? 0.6 : 0) + (streak ? 0.5 : 0);
    if (this.sets.counter.has(day)) fogRaw = 1;
    const fog = clamp(Math.round(fogRaw), 0, 10);
    const energy = clamp(Math.round(7.2 - 0.7 * (fog - 3) + r.normal() * 0.7 * ns), 0, 10);
    const mood = clamp(Math.round(6.6 - 0.3 * (fog - 3) + r.normal() * 1.0 * ns), 0, 10);
    const forced = quiet || streak || this.sets.counter.has(day);
    const logged = day > this.firstDay && (forced || r.next() < 0.88);
    const moodLogged = logged && r.next() < 0.3;
    // workouts
    const workouts: WorkoutPlan[] = [];
    const skip = () => !quiet && r.next() < 0.15;
    const add = (activity: WorkoutPlan["activity"], startMin: number, durMin: number, src = WATCH) =>
      workouts.push({ activity, startMin: Math.round(startMin), durMin: Math.round(durMin), src });
    if (gap) {
      if (day === this.days.gap[1]) add("walking", 1110, 34, PHONE);
    } else if (travel) {
      add("walking", 960 + r.int(60), 35 + r.int(20));
    } else if (day > this.firstDay) {
      const jitter = () => r.normal() * 8 * ns;
      switch (wd) {
        case 0:
          if (!skip()) add("traditionalStrengthTraining", 1095 + jitter(), 50 + r.int(12));
          break;
        case 1:
        case 3:
          if (!streak && !skip()) add("running", 1070 + jitter(), 38 + r.int(11));
          break;
        case 2:
          if (!skip()) add("traditionalStrengthTraining", 1095 + jitter(), 48 + r.int(12));
          break;
        case 4:
          if (!skip()) add("walking", 750 + jitter(), 30 + r.int(8));
          break;
        case 5:
          if (!skip()) add("tennis", 570 + jitter(), 70 + r.int(20));
          break;
        case 6:
          if (!skip()) {
            if (Math.floor(day / 7) % 2 === 0) add("cycling", 510 + jitter(), 80 + r.int(30));
            else add("swimming", 510 + jitter(), 40 + r.int(10));
          }
          break;
      }
      const evening = r.next();
      if (!streak && (quiet ? wd === 6 : evening < 0.3)) add("walking", 1200 + r.int(30), 25 + r.int(15));
    }
    return {
      day,
      zone: this.zoneFor(day),
      weekday: wd,
      quiet,
      streak,
      gap,
      travel,
      noise: ns,
      rhr,
      hrvNight,
      resp,
      wristDev,
      mass,
      fat,
      vo2,
      alcohol,
      caffeine,
      fog: logged ? fog : null,
      energy: logged ? energy : null,
      mood: moodLogged ? mood : null,
      workouts,
    };
  }

  // ───────────────────────────────────────────────────────── units

  unitSpan(day: number): { start: number; end: number } {
    return { start: this.nightPlan(day).inBedStart, end: this.nightPlan(day + 1).inBedStart };
  }

  /** The unit for a home day. `variant` "rev" regenerates the night's stages (the revised night). */
  unit(day: number, variant: "" | "rev" = ""): Unit {
    const key = variant ? `${day}:${variant}` : String(day);
    let u = this.unitCache.get(key);
    if (!u) {
      u = this.makeUnit(day, variant);
      this.unitCache.set(key, u);
    }
    return u;
  }

  hasUnit(day: number): boolean {
    return day >= this.firstDay && day <= this.lastDay + 1;
  }

  private makeUnit(day: number, variant: "" | "rev"): Unit {
    const np = this.nightPlan(day);
    const next = this.nightPlan(day + 1);
    const plan = this.plan(day);
    const zone = this.zoneFor(day);
    const start = np.inBedStart;
    const end = next.inBedStart;
    const N = Math.max(0, Math.round((end - start) / 60));
    const startMin = Math.round(start / 60);
    const rWear = this.rng("wear", day);
    const rAct = this.rng("activity", day);
    const rHr = this.rng("hr", day);
    const rMisc = this.rng("misc", day);
    const ns = plan.noise;
    const minuteOf = (utc: number) => clamp(Math.round((utc - start) / 60), 0, N);
    const utcOf = (m: number) => start + m * 60;

    // states: 0 awake idle, 1 asleep or in bed (main), 2 workout, 3 nap
    const state = new Uint8Array(N);
    const met = new Float32Array(N).fill(1.15);
    const cadence = new Float32Array(N);
    const outdoor = new Uint8Array(N);
    const worn = new Uint8Array(N);
    const carried = new Uint8Array(N);
    const actOf = new Int8Array(N).fill(-1);

    const wakeM = np.exists ? minuteOf(np.wake) : 0;
    const inBedEndM = np.exists ? minuteOf(np.inBedEnd) : 0;
    for (let m = 0; m < inBedEndM; m++) {
      state[m] = 1;
      met[m] = 1.0;
    }

    // ── watch wear
    const off: [number, number][] = [];
    if (plan.gap || np.watch === "off") off.push([0, N]);
    let chargeA = -1;
    let chargeB = -1;
    if (!plan.gap) {
      if (np.watch === "thin") {
        chargeA = minuteOf(np.dieAt);
        chargeB = day === this.days.removal ? minuteOf(this.wall(zone, day, 13 * 60 + 15)) : wakeM + 55 + rWear.int(25);
      } else if (rWear.next() < 0.6) {
        chargeA = wakeM + 22 + rWear.int(15);
        chargeB = chargeA + 40 + rWear.int(30);
      } else {
        chargeA = minuteOf(this.wall(zone, day, 1170 + rWear.int(40)));
        chargeB = chargeA + 35 + rWear.int(25);
      }
      if (day === this.firstDay) chargeA = chargeB = -1;
    }
    for (let m = 0; m < N; m++) worn[m] = 1;
    for (const [a, b] of off) for (let m = a; m < b; m++) worn[m] = 0;
    if (chargeA >= 0) for (let m = Math.max(0, chargeA); m < Math.min(N, chargeB); m++) worn[m] = 0;

    // ── naps (main sleep is in the night plan)
    const naps: { a: number; b: number }[] = [];
    if (day + 1 === this.days.splitSleep) {
      const a = minuteOf(this.wall(this.zoneFor(day + 1), day + 1, 20));
      naps.push({ a, b: a + 75 });
    } else if (!plan.quiet && !plan.gap && day > this.firstDay && rMisc.next() < (plan.weekday >= 5 ? 0.12 : 0.04)) {
      const a = minuteOf(this.wall(zone, day, 840 + rMisc.int(80)));
      naps.push({ a, b: a + 25 + rMisc.int(50) });
    }
    for (const nap of naps) {
      nap.b = Math.min(nap.b, N - 30);
      for (let m = Math.max(nap.a, 0); m < nap.b; m++) {
        state[m] = 3;
        met[m] = 1.0;
      }
    }

    // ── workouts
    const workouts: RawWorkout[] = [];
    const wakeLimit = Math.max(wakeM, inBedEndM) + 20;
    plan.workouts.forEach((w, k) => {
      let a = minuteOf(this.wall(zone, day, w.startMin));
      if (day === this.firstDay) a = Math.max(a, 60);
      const b = Math.min(a + w.durMin, N - 45);
      if (a < wakeLimit || b - a < 15) return;
      for (let m = a; m < b; m++) if (state[m] !== 0) return;
      const prof = ACT_MET[w.activity];
      const isInterval = w.activity === "tennis" || w.activity === "traditionalStrengthTraining";
      for (let m = a; m < b; m++) {
        state[m] = 2;
        actOf[m] = k;
        const warm = Math.min(1, (m - a + 1) / 5);
        const burst = isInterval ? (Math.floor((m - a) / 3) % 2 === 0 ? 1.1 : 0.75) : 1;
        met[m] = 1.15 + (prof.met - 1.15) * warm * burst * (1 + rAct.normal() * 0.04);
        cadence[m] = prof.cadence * (isInterval ? burst : 1) * (1 + rAct.normal() * 0.04);
        outdoor[m] = prof.outdoor ? 1 : 0;
      }
      // twelve hex digits, like the real core
      const id = `ev:workout:${hex8(hash32(`${this.seed}|workout|${day}|${k}`))}${hex8(hash32(`${this.seed}|workout2|${day}|${k}`)).slice(0, 4)}`;
      this.workoutIndex.set(id, day);
      const durMin = b - a;
      const strength =
        w.activity === "traditionalStrengthTraining"
          ? STRENGTH_EXERCISES.filter((_, i) => (i + day) % 5 < 4).map((ex) => ({
              exercise: ex.exercise,
              sets: Array.from({ length: 3 }, (_, s) => ({ reps: ex.reps - (s === 2 ? 1 : 0), loadKg: ex.load ? ex.load + 2.5 * Math.floor((day - this.firstDay) / 60) : undefined })),
            }))
          : undefined;
      workouts.push({
        id,
        day,
        activity: w.activity,
        label: w.src === PHONE ? "Outdoor walk (iPhone)" : ACT_LABEL[w.activity],
        start: utcOf(a),
        end: utcOf(b),
        indoor: !prof.outdoor,
        src: w.src,
        effort: w.src === PHONE ? null : clamp(Math.round(prof.met * 0.75 + rAct.normal() * 0.8), 1, 10),
        hasRoute: w.activity === "running",
        ownDistanceM:
          w.activity === "cycling" ? Math.round(durMin * (420 + rAct.normal() * 25)) : w.activity === "swimming" ? Math.round((durMin * 38) / 25) * 25 : null,
        strength,
        laps: w.activity === "swimming" ? Math.round((durMin * 38) / 50) : w.activity === "running" ? Math.floor((durMin * 165 * 1.12) / 1000) : 0,
      });
    });

    // ── walking bouts outside workouts
    const bouts: [number, number][] = [];
    const tryBout = (a: number, len: number, out = rAct.next() < 0.5) => {
      const b = a + Math.max(2, Math.round(len));
      if (a < wakeLimit || b > N - 25) return;
      for (let m = a - 1; m <= b; m++) if (m >= 0 && m < N && state[m] !== 0) return;
      const pace = 100 + rAct.next() * 15;
      for (let m = a; m < b; m++) {
        state[m] = 4;
        met[m] = 3.2 + (pace - 100) * 0.03 + rAct.next() * 0.1;
        cadence[m] = pace * (1 + rAct.normal() * 0.03);
        outdoor[m] = out ? 1 : 0;
      }
      bouts.push([a, b]);
    };
    if (day >= this.firstDay) {
      const workday = plan.weekday < 5 && !plan.travel && !plan.gap;
      const lunch = day === this.days.removal ? 735 : 740;
      if (workday) {
        tryBout(minuteOf(this.wall(zone, day, 485 + rAct.int(10))), 18 + rAct.int(5), true);
        tryBout(minuteOf(this.wall(zone, day, lunch + rAct.int(15))), 14 + rAct.int(8), true);
        tryBout(minuteOf(this.wall(zone, day, 1050 + rAct.int(15))), 18 + rAct.int(5), true);
      }
      const extra = Math.round((workday ? 8 : 11) + rAct.normal() * 2 * ns);
      for (let i = 0; i < extra; i++) {
        const span = Math.max(60, N - wakeLimit - 60);
        tryBout(wakeLimit + rAct.int(span), 2 + (plan.quiet ? 0.5 : rAct.next()) * (workday ? 6 : 12));
      }
    }
    bouts.sort((x, y) => x[0] - y[0]);

    // ── phone carried: waking hours except workouts (other than walks) and desk spells
    for (let m = Math.max(wakeM, inBedEndM) + 8; m < N - 15; m++) {
      if (state[m] === 3) continue;
      if (state[m] === 2) {
        const w = plan.workouts[actOf[m]!];
        if (!w || w.activity !== "walking") continue;
      }
      carried[m] = 1;
    }
    if (plan.weekday < 5 && !plan.travel) {
      const desk = minuteOf(this.wall(zone, day, 600 + rWear.int(300)));
      const len = 40 + rWear.int(70);
      for (let m = desk; m < Math.min(N, desk + len); m++) if (state[m] !== 4) carried[m] = 0;
    }

    // ── assemble records
    const P = new Map<string, PointBuilder>();
    const pb = (id: string) => {
      let b = P.get(id);
      if (!b) {
        b = this.scratch.get(id);
        if (!b) {
          b = new PointBuilder();
          this.scratch.set(id, b);
        }
        b.reset();
        P.set(id, b);
      }
      return b;
    };
    const hourEnd = (m: number) => m + (60 - ((startMin + m) % 60));

    // steps and distance: tile each constant-mask segment of each bout or workout
    const movers: [number, number][] = [...bouts];
    for (const w of workouts) movers.push([minuteOf(w.start), minuteOf(w.end)]);
    movers.sort((x, y) => x[0] - y[0]);
    const rSteps = this.rng("steps", day);
    for (const [a, b] of movers) {
      let m = a;
      while (m < b) {
        const mask = (worn[m] ? 1 << WATCH : 0) | (carried[m] ? 1 << PHONE : 0);
        let e = m + 1;
        while (e < b && ((worn[e] ? 1 << WATCH : 0) | (carried[e] ? 1 << PHONE : 0)) === mask) e++;
        if (mask) {
          for (const s of [WATCH, PHONE]) {
            if (!(mask & (1 << s))) continue;
            let i = m;
            while (i < e) {
              const j = Math.min(e, i + 1 + rSteps.int(5), hourEnd(i));
              let steps = 0;
              for (let q = i; q < j; q++) steps += cadence[q]!;
              steps = Math.round(steps * (s === WATCH ? 1 : 0.93) * (1 + rSteps.normal() * 0.03));
              if (steps > 0) {
                const run = cadence[i]! > 140;
                pb("steps").push(utcOf(i), (j - i) * 60, steps, s, mask);
                pb("distance").push(utcOf(i), (j - i) * 60, Math.round(steps * (run ? 1.12 : 0.74) * 10) / 10, s, mask);
              }
              i = j;
            }
          }
          // step length and flights from the phone, during walking bouts
          if (mask & (1 << PHONE) && state[m] === 4 && e - m >= 3) {
            const tLen = utcOf(Math.floor((m + e) / 2)) + rSteps.int(50);
            const stepLen = Math.round((0.72 + rSteps.normal() * 0.02) * 1000) / 1000;
            pb("walk.step_length").push(tLen, 0, stepLen, PHONE);
            // speed = step length × cadence (about 1.85 steps a second); no extra random draws
            pb("walk.speed").push(tLen + 1, 0, Math.round(stepLen * 1.85 * 100) / 100, PHONE);
            if (rSteps.next() < 0.35) pb("flights").push(utcOf(m + 1), 60, 1 + rSteps.int(2), PHONE);
          }
        }
        m = e;
      }
    }

    // active energy: 5-minute blocks while worn; basal: hourly while worn
    const kg = plan.mass;
    for (let blk = 0; blk < N; ) {
      const blkEnd = Math.min(N, blk + (5 - ((startMin + blk) % 5)));
      let a = -1;
      let kcal = 0;
      let last = -1;
      for (let m = blk; m < blkEnd; m++) {
        if (!worn[m]) continue;
        if (a < 0) a = m;
        last = m;
        kcal += Math.max(0, met[m]! - 1.05) * 1.2 * (kg / 72);
      }
      if (a >= 0 && kcal > 0.05) pb("energy.active").push(utcOf(a), (last + 1 - a) * 60, Math.round(kcal * 1000) / 1000, WATCH);
      blk = blkEnd;
    }
    for (let h = 0; h < N; ) {
      const he = Math.min(N, hourEnd(h));
      let a = -1;
      let cnt = 0;
      let last = -1;
      for (let m = h; m < he; m++)
        if (worn[m]) {
          if (a < 0) a = m;
          last = m;
          cnt++;
        }
      if (a >= 0) pb("energy.basal").push(utcOf(a), (last + 1 - a) * 60, Math.round(cnt * 1.17 * (kg / 72) * 1000) / 1000, WATCH);
      h = he;
    }

    // exercise minutes: runs of brisk worn minutes, split at hours and capped at five minutes
    for (let m = 0; m < N; ) {
      if (!(worn[m] && met[m]! >= 3.8)) {
        m++;
        continue;
      }
      let e = m + 1;
      const cap = Math.min(hourEnd(m), m + 5);
      while (e < cap && worn[e] && met[e]! >= 3.8) e++;
      pb("exercise.min").push(utcOf(m), (e - m) * 60, e - m, WATCH);
      m = e;
    }

    // stand minutes: one record per waking hour with enough wear
    for (let h = 0; h < N; ) {
      const he = Math.min(N, hourEnd(h));
      let wornAwake = 0;
      let active = 0;
      for (let m = h; m < he; m++)
        if (worn[m] && state[m] !== 1 && state[m] !== 3) {
          wornAwake++;
          if (met[m]! > 2) active++;
        }
      if (wornAwake >= 30) {
        const k = Math.min(wornAwake - 5, 2 + rMisc.int(4) + Math.round(active / 10));
        let a = h + rMisc.int(Math.max(1, he - h - k));
        while (a < he - k && !worn[a]) a++;
        if (k > 0 && a + k <= he) {
          pb("stand.min").push(utcOf(a), k * 60, k, WATCH);
          pb("stand.hours").push(utcOf(h), 0, 1, WATCH);
        }
      }
      h = he;
    }

    // daylight: runs of outdoor worn minutes between 06:00 and 19:00 local
    const offMin = Math.round(offsetAt(zone, start) / 60);
    const daytime = (m: number) => {
      const lm = (((startMin + m + offMin) % 1440) + 1440) % 1440;
      return lm >= 360 && lm < 1140;
    };
    for (let m = 0; m < N; ) {
      if (!(worn[m] && outdoor[m] && daytime(m))) {
        m++;
        continue;
      }
      let e = m + 1;
      const cap = hourEnd(m);
      while (e < cap && worn[e] && outdoor[e] && daytime(e)) e++;
      pb("daylight.min").push(utcOf(m), (e - m) * 60, e - m, WATCH);
      m = e;
    }

    // heart rate
    const phase = rHr.int(5);
    const hrHigh =
      day === this.days.hrNotification ? [minuteOf(this.wall(zone, day, 900)), minuteOf(this.wall(zone, day, 912))] : [-1, -1];
    for (let m = 0; m < N; m++) {
      if (!worn[m]) continue;
      const s = state[m]!;
      if (s === 2) {
        for (let k = 0; k < 6; k++) {
          const target = plan.rhr + 8 + (met[m]! - 1.15) * 13.2;
          pb("hr").push(utcOf(m) + k * 10 + rHr.int(4), 0, Math.round(clamp(target + rHr.normal() * 3.2, 50, 188)), WATCH);
        }
      } else if ((startMin + m) % 5 === phase) {
        let v: number;
        if (s === 1 || s === 3) v = plan.rhr - 2.5 + Math.sin(m / 23) * 1.5 + rHr.normal() * 1.8;
        else if (m >= hrHigh[0]! && m < hrHigh[1]!) v = 124 + rHr.normal() * 2;
        else v = plan.rhr + 9 + (met[m]! - 1.15) * 13 + rHr.normal() * 3.5;
        pb("hr").push(utcOf(m) + rHr.int(60), 0, Math.round(clamp(v, 40, 190)), WATCH);
      }
    }

    // overnight vitals (only while the watch was on during the night)
    if (np.exists && np.watch !== "off") {
      const nightEnd = np.watch === "thin" ? np.dieAt : np.wake;
      const span = nightEnd - np.onset;
      if (span > 1800) {
        const hrvN = 4 + rHr.int(2);
        for (let k = 0; k < hrvN; k++) pb("hrv.sdnn").push(np.onset + Math.round(((k + 0.5) / hrvN) * span), 0, Math.round(Math.max(12, plan.hrvNight + rHr.normal() * 5.5 * ns) * 10) / 10, WATCH);
        for (let t = np.onset + 900; t < nightEnd; t += 1800) pb("resp").push(t + rHr.int(120), 0, Math.round((plan.resp + rHr.normal() * 0.4) * 10) / 10, WATCH);
        for (let t = np.onset + 1800; t < nightEnd; t += 3600) pb("spo2").push(t + rHr.int(300), 0, Math.round(clamp(96.4 + rHr.normal() * 0.8, 90, 100) * 10) / 10, WATCH);
      }
      if (np.watch === "worn") pb("temp.wrist").push(np.wake, 0, Math.round(plan.wristDev * 100) / 100, WATCH);
    }
    // a daytime HRV reading
    {
      const m = minuteOf(this.wall(zone, day, 630 + rHr.int(60)));
      if (m < N && worn[m] && state[m] === 0) pb("hrv.sdnn").push(utcOf(m), 0, Math.round(Math.max(12, plan.hrvNight - 7 + rHr.normal() * 6) * 10) / 10, WATCH);
    }

    // daily summaries written by the watch in the evening
    {
      let wornDay = 0;
      let walkHr = 0;
      let walkMin = 0;
      for (let m = 0; m < N; m++) {
        if (worn[m]) wornDay++;
        if (worn[m] && state[m] === 4) {
          walkHr += plan.rhr + 9 + (met[m]! - 1.15) * 13;
          walkMin++;
        }
      }
      const m = Math.min(N - 3, minuteOf(this.wall(zone, day, 1260)));
      if (m > 0 && wornDay > 600) pb("hr.resting").push(utcOf(m), 0, Math.round(plan.rhr), WATCH);
      if (m > 0 && walkMin >= 15) pb("hr.walking").push(utcOf(m) + 60, 0, Math.round(walkHr / walkMin + rMisc.normal() * 1.5), WATCH);
    }

    // VO2 max after outdoor runs
    for (const w of workouts) {
      if (w.activity === "running" && worn[minuteOf(w.end) - 1]) pb("vo2max").push(w.end + 60, 0, Math.round(plan.vo2 * 10) / 10, WATCH);
    }

    // environmental sound every half hour while worn and awake
    for (let m = (30 - ((startMin) % 30)) % 30; m < N; m += 30) {
      if (!worn[m] || state[m] === 1 || state[m] === 3) continue;
      const s = state[m]!;
      const k = actOf[m]!;
      const act = s === 2 && k >= 0 ? plan.workouts[k]?.activity : undefined;
      const base = act === "traditionalStrengthTraining" ? 78 : act === "tennis" ? 72 : s === 4 ? 66 : 57;
      pb("audio.env").push(utcOf(m) + rMisc.int(60), 0, Math.round((base + rMisc.normal() * 3) * 10) / 10, WATCH);
    }

    // mindful sessions (Breathe on the watch)
    if (!plan.gap && rMisc.next() < 0.42) {
      const a = minuteOf(this.wall(zone, day, 1290));
      const len = 5 + rMisc.int(6);
      if (a + len < N - 10 && worn[a] && state[a] === 0) {
        let m = a;
        while (m < a + len) {
          const e = Math.min(a + len, hourEnd(m));
          pb("mindful.min").push(utcOf(m), (e - m) * 60, e - m, WATCH);
          m = e;
        }
      }
    }

    // scale: weight and body fat on most mornings at home
    if (!plan.travel && day > this.firstDay && rMisc.next() < 0.62) {
      const m = Math.max(wakeM, inBedEndM) + 12 + rMisc.int(10);
      if (m < N) {
        pb("weight").push(utcOf(m), 0, Math.round(plan.mass * 10) / 10, SCALE);
        pb("bodyfat").push(utcOf(m) + 5, 0, Math.round(plan.fat * 10) / 10, SCALE);
      }
    }

    // water bottle sips
    {
      const sips = day === this.firstDay ? 4 : plan.quiet ? 9 + rMisc.int(2) : 7 + rMisc.int(6);
      const a0 = Math.max(wakeM, inBedEndM) + 45;
      const span = N - 90 - a0;
      if (span > 60) {
        for (let k = 0; k < sips; k++) {
          const m = a0 + rMisc.int(span);
          pb("water").push(utcOf(m) + rMisc.int(60), 0, 120 + 10 * rMisc.int(34), BOTTLE);
        }
      }
    }

    // sleep intervals: main night and naps
    const sleeps: RawSleep[] = [];
    if (np.exists) {
      const intervals: RawInterval[] = [{ start: np.inBedStart, end: np.inBedEnd, stage: "in_bed", src: PHONE }];
      if (np.watch !== "off") {
        const stages = this.stages(variant === "rev" ? this.rng("stages-rev", day) : this.rng("stages", day), np.onset, np.wake, variant === "rev" ? 1.25 : 1);
        for (const s of stages) {
          if (np.watch === "thin" && s.start >= np.dieAt) break;
          intervals.push({ ...s, end: np.watch === "thin" ? Math.min(s.end, np.dieAt) : s.end });
        }
      }
      sleeps.push({ kind: "main", intervals });
    }
    naps.forEach((nap, k) => {
      if (!worn[nap.a]) return;
      const stages = this.stages(this.rng(`nap${k}`, day), utcOf(nap.a), utcOf(nap.b), 0.4);
      sleeps.push({ kind: "nap", intervals: stages });
    });
    for (const s of sleeps) {
      for (const iv of s.intervals) {
        const id = iv.stage === "in_bed" ? "sleep.inbed" : `sleep.${iv.stage}`;
        pb(id).push(iv.start, iv.end - iv.start, (iv.end - iv.start) / 60, iv.src);
        pb("sleep").push(iv.start, iv.end - iv.start, 1, iv.src);
        if (iv.stage === "core" || iv.stage === "deep" || iv.stage === "rem") pb("sleep.asleep").push(iv.start, iv.end - iv.start, (iv.end - iv.start) / 60, iv.src);
      }
    }

    const points = new Map<string, PointSet>();
    for (const [id, b] of P) {
      const ps = b.build();
      // every record starts inside the unit, so units partition the record set
      let lo = 0;
      while (lo < ps.n && ps.t[lo]! < start) lo++;
      let hi = ps.n;
      while (hi > lo && ps.t[hi - 1]! >= end) hi--;
      points.set(id, lo === 0 && hi === ps.n ? ps : slicePoints(ps, lo, hi));
    }
    return {
      day,
      variant,
      zone,
      start,
      end,
      points,
      watchWorn: runsToFlat(worn, start),
      phoneCarried: runsToFlat(carried, start),
      sleeps,
      workouts,
    };
  }

  /** Watch sleep stages from onset to wake in 30-second epochs, as ~90-minute cycles. */
  private stages(r: Rng, onset: number, wake: number, deepBias: number): RawInterval[] {
    const out: RawInterval[] = [];
    const epoch = 30;
    let t = onset;
    let cycle = 0;
    const push = (stage: SleepStage, seconds: number) => {
      const len = Math.max(epoch, Math.round(seconds / epoch) * epoch);
      const end = Math.min(wake, t + len);
      if (end <= t) return;
      const prev = out[out.length - 1];
      if (prev && prev.stage === stage && prev.end === t) prev.end = end;
      else out.push({ start: t, end, stage, src: WATCH });
      t = end;
    };
    while (t < wake - epoch) {
      const len = (88 + r.normal() * 9) * 60;
      const deep = Math.max(0.03, (0.27 - 0.07 * cycle) * deepBias) * len;
      const rem = Math.min(0.36, 0.1 + 0.065 * cycle) * len;
      const core = Math.max(0, len - deep - rem);
      push("core", core * 0.45);
      push("deep", deep);
      push("core", core * 0.55);
      push("rem", rem);
      if (r.next() < 0.55) push("awake", (1 + r.int(6)) * 60);
      cycle++;
    }
    // the night ends asleep: drop a trailing awake interval
    if (out.length && out[out.length - 1]!.stage === "awake") out.pop();
    return out;
  }
}

export function slicePoints(ps: PointSet, lo: number, hi: number): PointSet {
  return {
    n: hi - lo,
    t: ps.t.slice(lo, hi),
    dur: ps.dur.slice(lo, hi),
    v: ps.v.slice(lo, hi),
    src: ps.src.slice(lo, hi),
    mask: ps.mask.slice(lo, hi),
  };
}

function runsToFlat(flags: Uint8Array, start: number): number[] {
  const out: number[] = [];
  let m = 0;
  while (m < flags.length) {
    if (!flags[m]) {
      m++;
      continue;
    }
    let e = m + 1;
    while (e < flags.length && flags[e]) e++;
    out.push(start + m * 60, start + e * 60);
    m = e;
  }
  return out;
}

/** The home-zone day of an instant, for picking units. */
export function homeDayStart(world: World, day: number): number {
  return dayStartUtc(world.zone, day);
}
