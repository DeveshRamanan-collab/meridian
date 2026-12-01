/**
 * The simulated truth: one person in Sydney wearing an Apple Watch and carrying an iPhone.
 *
 * Nothing here knows about XML or about any particular export. A World answers, for any day,
 * "what did the person do" (the Plan: sleep, wear, carry, bouts of movement, workouts) from
 * pure functions of (seed, options, day), so days can be generated independently and in any
 * order. Records are produced from plans by emit.ts; exports of them by render.ts.
 */
import {
  civilFromDays,
  dayStartUtc,
  daysFromCivil,
  formatAppleDate,
  localDayOf,
  localToUtc,
  parseIsoDate,
  weekdayOf,
} from "../../src/util/tz";
import {
  NAME_BOTTLE,
  NAME_CUFF,
  NAME_HEALTH,
  NAME_LAB,
  NAME_PHONE,
  NAME_RUN_APP,
  NAME_SCALE,
  NAME_SETTINGS,
  NAME_SLEEP_APP,
  NAME_STEPS_APP,
  NAME_WATCH,
  type Src,
} from "./catalog";
import { Rng, hash4, purpose, slowNoise, u01, z01 } from "./rng";
import { HOME_ZONE, type WorldOptions, type WorldOptionsInput } from "./types";

/* Segment states. */
export const SLEEP = 0;
export const SED = 1;
export const LIGHT = 2;
export const WALK = 3;
export const WORKOUT = 4;
export const TRANSIT = 5;
export const NAP = 6;

export type WorkoutKind = "run" | "walk" | "strength" | "tennis" | "cycle" | "swim" | "multi";

/** A stretch of the day with one state, one wear state and one carry state. */
export interface Seg {
  s: number;
  e: number;
  st: number;
  /** Which Watch is on the wrist: -1 none, 0 the first Watch, 1 its replacement. */
  worn: number;
  /** The iPhone is in a pocket or hand. */
  carried: boolean;
  /** Outdoors. */
  out: boolean;
  /** Index into Plan.workouts, or -1. */
  wk: number;
  /** A walk across midnight that belongs to the previous day's plan: no bouts are made here. */
  ghost: boolean;
}

/** One continuous stretch of movement: the unit both devices observe. */
export interface Bout {
  s: number;
  e: number;
  /** True steps in the bout (an integer) and cadence in steps per second. */
  steps: number;
  cad: number;
  /** Walking or running speed in metres per second (0 when the bout covers no ground on foot). */
  spd: number;
  /** Active energy in kilojoules per second. */
  kj: number;
  worn: number;
  carried: boolean;
  out: boolean;
  /** Counts toward exercise minutes. */
  brisk: boolean;
  wk: number;
  /** A record boundary the Watch must place exactly here (local midnight), or 0. */
  mid: number;
}

export interface WorkoutPlan {
  idx: number;
  kind: WorkoutKind;
  s: number;
  e: number;
  /** Pause intervals, flat: start, end, start, end. */
  pauses: number[];
  indoor: boolean;
  /** -1 none; 0 the repeated park loop; any other number is a one-off course. */
  routeId: number;
  carried: boolean;
  worn: number;
  /** Cycling speed in metres per second, or 0. */
  bikeSpd: number;
  /** For multi-sport: the instants at which the swim and the ride end. */
  legs: number[];
}

export interface FlightEvent {
  t: number;
  floors: number;
  dur: number;
  worn: number;
  carried: boolean;
}

export interface Night {
  /** Wake day. */
  d: number;
  bed: number;
  wake: number;
  zone: string;
  late: boolean;
  /** The Watch spent this night on its charger. */
  off: boolean;
  deepMin: number;
  hrv: number;
  resp: number;
  temp: number;
  /** A nap after midnight, before the main sleep. */
  napAM: [number, number] | null;
}

export interface DayLat {
  d: number;
  /** Offset from the first day of the world. */
  rel: number;
  wd: number;
  weekend: boolean;
  zone: string;
  alcohol: boolean;
  lateCaffeine: boolean;
  zDaylight: number;
  daylight: number;
  stepsMean: number;
  stepsTarget: number;
  walkHr: number;
  rhr: number;
  mood: number;
  workouts: { kind: WorkoutKind; slot: 0 | 1 | 2; minutes: number; routeId: number }[];
  napMin: number;
}

export interface Plan {
  d: number;
  b0: number;
  b1: number;
  zone: string;
  lat: DayLat;
  night: Night | null;
  nextNight: Night | null;
  /** Start and end of the main waking period. */
  dayS: number;
  dayE: number;
  segs: Seg[];
  bouts: Bout[];
  workouts: WorkoutPlan[];
  flights: FlightEvent[];
  /** Headphone sessions, flat: start, end. */
  headphones: number[];
  /** A daytime nap, or null. */
  nap: [number, number] | null;
  /** True when part of this day is spent on a flight. */
  transit: boolean;
}

const P_NIGHT = purpose("night");
const P_PLAN = purpose("plan");
const P_BOUT = purpose("bout");
const P_ALC = purpose("alcohol");
const P_CAF = purpose("late-caffeine");
const P_DAYLIGHT = purpose("daylight");
const P_STEPS = purpose("steps-target");
const P_WHR = purpose("walking-hr");
const P_RHR = purpose("resting-hr");
const P_HRV = purpose("hrv-night");
const P_HRVSLOW = purpose("hrv-slow");
const P_DEEP = purpose("deep");
const P_RESP = purpose("resp");
const P_TEMP = purpose("wrist-temp");
const P_MOOD = purpose("mood");
const P_WK = purpose("workout-schedule");
const P_NAP = purpose("nap");
const P_SW = purpose("software");
const P_SEAM = purpose("seam");

/** How far the planted midnight walk reaches on either side of local midnight, in seconds. */
export const MIDNIGHT_BEFORE = 540;
export const MIDNIGHT_AFTER = 760;

export const DEFAULT_OPTIONS: WorldOptions = {
  seed: 1,
  startDate: "2026-06-01",
  density: 1,
  content: {
    sleepApp: true,
    stepsApp: true,
    scale: true,
    bottle: true,
    runApp: true,
    bloodPressure: true,
    symptoms: true,
    clinical: true,
    audiogram: true,
    ecgs: 2,
    unknownTypes: false,
    duplicates: 0,
    workoutRecordsAlsoTopLevel: true,
    multisportDay: null,
    routes: true,
  },
  time: { trip: null, lateNights: [], napAfterMidnight: null, midnightRecords: [], watchOffNights: [], dataDays: null },
  events: {
    lateSync: [],
    sleepCorrections: [],
    weightCorrection: null,
    removeSource: null,
    softwareUpdates: [],
    deviceChange: null,
    rename: null,
  },
  patterns: { rhrChange: null, alcoholHrv: null, lag2: null, reversal: null, recordingBias: null, fog: null },
  logs: true,
};

export function normaliseOptions(input: WorldOptionsInput): WorldOptions {
  const d = DEFAULT_OPTIONS;
  const opt: WorldOptions = {
    seed: input.seed ?? d.seed,
    startDate: input.startDate ?? d.startDate,
    density: input.density ?? d.density,
    content: { ...d.content, ...input.content },
    time: { ...d.time, ...input.time },
    events: { ...d.events, ...input.events },
    patterns: { ...d.patterns, ...input.patterns },
    logs: input.logs ?? d.logs,
  };
  if (!Number.isFinite(parseIsoDate(opt.startDate))) throw new Error(`generator: startDate "${opt.startDate}" is not YYYY-MM-DD`);
  if (!(opt.density > 0 && opt.density <= 4)) throw new Error("generator: density must be in (0, 4]");
  if (!Number.isInteger(opt.seed)) throw new Error("generator: seed must be an integer");
  return opt;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

interface DeviceLine {
  /** Sorted by `from`. */
  epochs: Src[];
  last: number;
}

export class World {
  readonly opt: WorldOptions;
  readonly seed: number;
  readonly startDay: number;
  readonly dens: number;
  /** Scale applied to the length of chopped records (1 at normal density, longer when sparse). */
  readonly lenScale: number;
  /** Fraction of the normal number of small movement bouts. */
  readonly boutF: number;

  readonly trip: {
    zone: string;
    outDay: number;
    retDay: number;
    dep: number;
    arr: number;
    rdep: number;
    rarr: number;
  } | null;
  /** Flight intervals, flat: start, end. */
  readonly transit: number[] = [];

  readonly lateSet = new Set<number>();
  readonly midnightSet = new Set<number>();
  readonly offSet = new Set<number>();
  /** Planted week shifts by absolute day (PatternOptions.weekShifts). */
  readonly shifts = new Map<number, { steps: number; rhr: number; hrv: number; late?: boolean; off?: boolean }>();
  readonly napAmDay: number;
  readonly correctionDays = new Map<number, number>();
  readonly lateWindows: { from: number; to: number; sync: number; idx: number }[] = [];
  /** Set by watchCreated: index of the late-sync window that applied, or -1. */
  lateHit = -1;

  readonly removal: { from: number; to: number; at: number } | null;
  readonly weightFix: { day: number; at: number; by: number } | null;
  readonly deviceChange: { day: number; at: number; lastOverlapDay: number; end: number } | null;
  /** A planted rename: from `at` on, sources of class `cls` (0 Watch, 1 iPhone) are called `to`. */
  readonly rename: { cls: 0 | 1; to: string; at: number } | null;
  /** Days on which one reading of each kind is written twice (legitimately identical readings). */
  readonly dup = { hr: new Set<number>(), water: new Set<number>(), steps: new Set<number>() };

  /* Sources. */
  readonly sources: Src[] = [];
  private readonly watchLines: DeviceLine[] = [];
  private readonly phoneLine: DeviceLine = { epochs: [], last: 0 };
  private readonly healthLine: DeviceLine = { epochs: [], last: 0 };
  private readonly settingsBy = new Map<number, Src>();
  readonly srcStepsApp: Src;
  readonly srcSleepApp: Src;
  readonly srcScale: Src;
  readonly srcBottle: Src;
  readonly srcRunApp: Src;
  readonly srcCuff: Src;
  readonly srcLab: Src;
  readonly softwareUpdates: { device: string; at: number; version: string; planted: boolean }[] = [];

  private readonly starts = new Map<string, Map<number, number>>();
  private readonly nights = new Map<number, Night | null>();
  private readonly lats = new Map<number, DayLat>();
  private readonly plans = new Map<number, Plan>();
  /** How many day plans to keep in memory. */
  planCap = 900;
  /** How many days of the small per-day caches (day state, nights) to keep. Pure, so safe to drop. */
  dayCap = 6000;

  constructor(input: WorldOptionsInput) {
    const opt = (this.opt = normaliseOptions(input));
    this.seed = opt.seed;
    this.startDay = parseIsoDate(opt.startDate);
    this.dens = opt.density;
    const dc = Math.min(1, this.dens);
    this.lenScale = Math.min(40, 1 / dc ** 0.75);
    this.boutF = Math.max(0.05, dc) ** 0.6;

    /* Trip. */
    const t = opt.time.trip;
    if (t) {
      const outDay = this.startDay + t.departDay;
      const retDay = this.startDay + t.returnDay;
      if (retDay < outDay + 2) throw new Error("generator: a trip needs returnDay >= departDay + 2");
      const co = civilFromDays(outDay);
      const cr = civilFromDays(retDay);
      const dep = localToUtc(HOME_ZONE, co.year, co.month, co.day, t.departHour ?? 14, 5, 0);
      const rdep = localToUtc(t.zone, cr.year, cr.month, cr.day, t.returnHour ?? 12, 10, 0);
      const len = Math.round(t.flightHours * 3600);
      this.trip = { zone: t.zone, outDay, retDay, dep, arr: dep + len, rdep, rarr: rdep + len };
      this.transit.push(dep, dep + len, rdep, rdep + len);
    } else this.trip = null;

    /* Planted time cases. */
    for (const x of opt.time.lateNights) this.lateSet.add(this.startDay + x);
    for (const x of opt.time.midnightRecords) {
      this.midnightSet.add(this.startDay + x);
      this.lateSet.add(this.startDay + x);
    }
    for (const x of opt.time.watchOffNights) this.offSet.add(this.startDay + x);
    for (const ws of opt.patterns.weekShifts ?? []) {
      const n = ws.days ?? 7;
      for (let k = 0; k < n; k++) {
        const d = this.startDay + ws.day + k;
        const e = this.shifts.get(d) ?? { steps: 0, rhr: 0, hrv: 0 };
        if (ws.kind === "steps") e.steps += ws.amount;
        else if (ws.kind === "rhr") e.rhr += ws.amount;
        else if (ws.kind === "hrv") e.hrv += ws.amount;
        else if (ws.kind === "late") e.late = k < ws.amount;
        else if (k < ws.amount) e.off = true;
        this.shifts.set(d, e);
      }
    }
    this.napAmDay = opt.time.napAfterMidnight === null ? -1 : this.startDay + opt.time.napAfterMidnight;

    /* Planted events. */
    opt.events.lateSync.forEach((ls, idx) => {
      const from = this.homeStart(this.startDay + ls.day) + Math.round(ls.fromHour * 3600);
      const to = this.homeStart(this.startDay + ls.day) + Math.round(ls.toHour * 3600);
      const sync = this.homeClock(this.startDay + ls.syncDay, ls.syncHour ?? 8.25);
      if (sync <= to) throw new Error("generator: a late sync must land after its window");
      this.lateWindows.push({ from, to, sync, idx });
    });
    opt.events.sleepCorrections.forEach((sc, idx) => this.correctionDays.set(this.startDay + sc.day, idx));
    const rs = opt.events.removeSource;
    this.removal = rs
      ? {
          from: this.homeStart(this.startDay + rs.fromDay),
          to: this.homeStart(this.startDay + rs.toDay),
          at: this.homeClock(this.startDay + rs.atDay, rs.atHour ?? 21.5),
        }
      : null;
    const wc = opt.events.weightCorrection;
    this.weightFix = wc ? { day: this.startDay + wc.day, at: this.homeClock(this.startDay + wc.atDay, wc.atHour ?? 7.6), by: wc.wrongByKg } : null;
    const dcg = opt.events.deviceChange;
    if (dcg) {
      const day = this.startDay + dcg.day;
      const lastOverlapDay = day + Math.max(1, dcg.overlapDays);
      this.deviceChange = { day, at: this.homeClock(day, 13), lastOverlapDay, end: this.homeClock(lastOverlapDay, 13) };
    } else this.deviceChange = null;
    const rn = opt.events.rename;
    this.rename = rn ? { cls: rn.device === "watch" ? 0 : 1, to: rn.to, at: this.homeClock(this.startDay + rn.atDay, rn.atHour ?? 18.5) } : null;

    for (let k = 0; k < opt.content.duplicates; k++) {
      // Spread the planted identical readings over the first days; kinds rotate.
      const day = this.startDay + 1 + Math.floor(k / 3);
      (k % 3 === 0 ? this.dup.hr : k % 3 === 1 ? this.dup.water : this.dup.steps).add(day);
    }

    this.buildDevices();
    const fixed = (name: string, version: string, deviceTail: string | null, deviceId: number, hardware = ""): Src => {
      const s: Src = { i: this.sources.length, name, cls: 2, version, deviceTail, deviceId, hardware, from: -Infinity };
      this.sources.push(s);
      return s;
    };
    this.srcStepsApp = fixed(NAME_STEPS_APP, "4.2.1", null, -1);
    this.srcSleepApp = fixed(NAME_SLEEP_APP, "7.0.3", null, -1);
    this.srcScale = fixed(NAME_SCALE, "2.8", ", name:Fitline Scale, manufacturer:Fitline, model:FS-2>", 3, "FS-2");
    this.srcBottle = fixed(NAME_BOTTLE, "3.1.0", ", name:Sip Bottle, manufacturer:Sip & Track Pty Ltd, model:SB-750>", 4, "SB-750");
    this.srcRunApp = fixed(NAME_RUN_APP, "12.4", null, -1);
    this.srcCuff = fixed(NAME_CUFF, "1", null, -1);
    this.srcLab = fixed(NAME_LAB, "", null, -1);
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Calendar                                                                                  */
  /* ---------------------------------------------------------------------------------------- */

  zoneOfDay(d: number): string {
    const t = this.trip;
    return t && d > t.outDay && d <= t.retDay ? t.zone : HOME_ZONE;
  }

  private zoneStart(zone: string, d: number): number {
    let m = this.starts.get(zone);
    if (!m) this.starts.set(zone, (m = new Map()));
    let v = m.get(d);
    if (v === undefined) {
      v = dayStartUtc(zone, d);
      if (m.size > 20000) m.clear();
      m.set(d, v);
    }
    return v;
  }

  /** First instant of the person's day `d` (midnight on the clock of wherever they are). */
  dayStart(d: number): number {
    return this.zoneStart(this.zoneOfDay(d), d);
  }

  /** First instant of home (Sydney) day `d`. */
  homeStart(d: number): number {
    return this.zoneStart(HOME_ZONE, d);
  }

  homeDayOf(utc: number): number {
    return localDayOf(HOME_ZONE, utc);
  }

  /** The instant at which the home clock reads `hour` (may be fractional) on day `d`. */
  homeClock(d: number, hour: number): number {
    const c = civilFromDays(d);
    const sec = Math.round(hour * 3600);
    return localToUtc(HOME_ZONE, c.year, c.month, c.day, Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60);
  }

  /** Where the person (and so the Watch's clock) is at an instant. */
  zoneAt(utc: number): string {
    const t = this.trip;
    return t && utc >= t.arr && utc < t.rarr ? t.zone : HOME_ZONE;
  }

  inTransit(a: number, b: number): boolean {
    const tr = this.transit;
    for (let i = 0; i < tr.length; i += 2) if (a < tr[i + 1]! && b > tr[i]!) return true;
    return false;
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Devices and sources                                                                       */
  /* ---------------------------------------------------------------------------------------- */

  private buildDevices(): void {
    const from0 = this.homeStart(this.startDay - 3) + 9 * 3600;
    const horizon = this.startDay + 4700;
    const season = (day: number): { major: number; start: number } => {
      let y = civilFromDays(day).year;
      let s = daysFromCivil(y, 9, 16);
      if (day < s) {
        y -= 1;
        s = daysFromCivil(y, 9, 16);
      }
      return { major: y - 1999, start: s };
    };
    const schedule = (device: "watch" | "phone", salt: number): { at: number; planted: boolean }[] => {
      const out: { at: number; planted: boolean }[] = [];
      for (let y = civilFromDays(this.startDay).year - 2; y <= civilFromDays(horizon).year; y++) {
        const s = daysFromCivil(y, 9, 16);
        for (let k = 0; k < 7; k++) {
          const day = s + 2 + 52 * k + (hash4(this.seed, y * 8 + k, P_SW, salt) % 11);
          if (day >= s + 365) continue;
          out.push({ at: this.homeClock(day, device === "watch" ? 19.6 : 2.4), planted: false });
        }
      }
      for (const u of this.opt.events.softwareUpdates) {
        if (u.device === device) out.push({ at: this.homeClock(this.startDay + u.day, u.hour ?? (device === "watch" ? 19.5 : 2.5)), planted: true });
      }
      out.sort((a, b) => a.at - b.at);
      return out;
    };
    const versions = (device: "watch" | "phone", salt: number): { from: number; version: string }[] => {
      const sched = schedule(device, salt);
      const s0 = season(this.startDay - 3);
      let major = s0.major;
      let minor = 0;
      for (const u of sched) if (u.at <= from0 && this.homeDayOf(u.at) >= s0.start && !u.planted) minor++;
      minor = Math.max(0, minor - 1);
      const out = [{ from: from0, version: `${major}.${minor}` }];
      for (const u of sched) {
        if (u.at <= from0) continue;
        const m = season(this.homeDayOf(u.at)).major;
        if (m !== major) {
          major = m;
          minor = 0;
        } else minor++;
        const version = `${major}.${minor}`;
        out.push({ from: u.at, version });
        if (this.homeDayOf(u.at) <= this.startDay + 4000) this.softwareUpdates.push({ device, at: u.at, version, planted: u.planted });
      }
      return out;
    };
    const wv = versions("watch", 1);
    const pv = versions("phone", 2);
    const add = (line: DeviceLine, s: Omit<Src, "i">): void => {
      const src = { ...s, i: this.sources.length };
      this.sources.push(src);
      line.epochs.push(src);
    };
    const tail = (name: string, model: string, hw: string, sw: string, created: number): string =>
      `, name:${name}, manufacturer:Apple Inc., model:${model}, hardware:${hw}, software:${sw}, creation date:${formatAppleDate(created, 0)}>`;

    /* Watches: hardware line 0 from the start, line 1 from the device change. */
    const hwOld = "Watch6,18";
    const hwNew = this.opt.events.deviceChange?.hardware ?? "Watch7,8";
    const chg = this.deviceChange ? this.deviceChange.at - 1500 : Infinity;
    for (let line = 0; line < 2; line++) {
      const dl: DeviceLine = { epochs: [], last: 0 };
      this.watchLines.push(dl);
      if (line === 1 && !this.deviceChange) break;
      const hw = line === 0 ? hwOld : hwNew;
      let first = true;
      for (let k = 0; k < wv.length; k++) {
        const v = wv[k]!;
        const next = wv[k + 1]?.from ?? Infinity;
        if (line === 1) {
          if (next <= chg) continue;
          const from = first ? chg : v.from;
          first = false;
          add(dl, { name: NAME_WATCH, cls: 0, version: v.version, deviceTail: tail("Apple Watch", "Watch", hw, v.version, from - 41), deviceId: 1, hardware: hw, from });
        } else {
          add(dl, { name: NAME_WATCH, cls: 0, version: v.version, deviceTail: tail("Apple Watch", "Watch", hw, v.version, v.from - 67), deviceId: 0, hardware: hw, from: v.from });
        }
      }
    }
    /* iPhone: a new device entry at every update and every few days in between. */
    for (let k = 0; k < pv.length; k++) {
      const v = pv[k]!;
      const next = pv[k + 1]?.from ?? this.homeStart(horizon);
      let from = v.from;
      let n = 0;
      while (from < next) {
        add(this.phoneLine, { name: NAME_PHONE, cls: 1, version: v.version, deviceTail: tail("iPhone", "iPhone", "iPhone17,1", v.version, from - 23), deviceId: 2, hardware: "iPhone17,1", from });
        from += (4 + (hash4(this.seed, k * 512 + n, P_SW, 3) % 6)) * 86400 + (hash4(this.seed, k * 512 + n, P_SW, 4) % 50000);
        n++;
      }
      add(this.healthLine, { name: NAME_HEALTH, cls: 2, version: v.version, deviceTail: null, deviceId: -1, hardware: "", from: v.from });
    }
  }

  private pick(line: DeviceLine, created: number): Src {
    const ep = line.epochs;
    let i = line.last;
    if (i >= ep.length) i = 0;
    if (ep[i]!.from <= created && (i + 1 >= ep.length || ep[i + 1]!.from > created)) return ep[i]!;
    let lo = 0;
    let hi = ep.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ep[mid]!.from <= created) lo = mid;
      else hi = mid - 1;
    }
    line.last = lo;
    return ep[lo]!;
  }

  /** The Watch source as it writes a record created at `created`, from the Watch with index `worn`. */
  srcWatch(worn: number, created: number): Src {
    return this.pick(this.watchLines[worn > 0 ? 1 : 0]!, created);
  }

  srcPhone(created: number): Src {
    return this.pick(this.phoneLine, created);
  }

  /** Manual entries in the Health app. */
  srcHealth(created: number): Src {
    return this.pick(this.healthLine, created);
  }

  /** The Settings source that writes the audiogram: the iPhone's device, its own version. */
  srcSettings(created: number): Src {
    const p = this.srcPhone(created);
    let s = this.settingsBy.get(p.i);
    if (!s) {
      s = { ...p, name: NAME_SETTINGS, version: "1308.4.4", cls: 2, i: this.sources.length };
      this.sources.push(s);
      this.settingsBy.set(p.i, s);
    }
    return s;
  }

  /** The same source writing without a device attribute (effort scores, the sleep goal). Shared by every caller. */
  bare(src: Src): Src {
    let s = this.bareBy.get(src.i);
    if (!s) {
      s = { ...src, deviceTail: null, deviceId: -1, i: this.sources.length };
      this.sources.push(s);
      this.bareBy.set(src.i, s);
    }
    return s;
  }
  private readonly bareBy = new Map<number, Src>();

  /** The name a source carries in an export made at `exportAt` (a rename rewrites every record, NOTES.md E9). */
  nameAt(src: Src, exportAt: number): string {
    const rn = this.rename;
    if (rn && exportAt >= rn.at && src.cls === rn.cls && (src.name === NAME_WATCH || src.name === NAME_PHONE)) return rn.to;
    return src.name;
  }

  /** False for days outside `time.dataDays`: nothing is recorded on them. */
  hasData(d: number): boolean {
    const r = this.opt.time.dataDays;
    if (!r) return true;
    const rel = d - this.startDay;
    for (const [a, b] of r) if (rel >= a && rel <= b) return true;
    return false;
  }

  /** Which Watch is the one in use at an instant, ignoring charging: 0 or 1. */
  watchIdxAt(utc: number): number {
    const dc = this.deviceChange;
    if (!dc || utc < dc.at) return 0;
    if (utc >= dc.end) return 1;
    // During the overlap the new Watch is worn 13:00 to 21:30 and the old one overnight.
    const day = this.homeDayOf(utc);
    const sod = utc - this.homeStart(day);
    return sod >= 13 * 3600 && sod < 21.5 * 3600 ? 1 : 0;
  }

  /**
   * creationDate of a Watch record that starts at `start` and would normally be created at
   * `natural`. Inside a planted late-sync window the record is created when the Watch syncs.
   */
  watchCreated(start: number, natural: number): number {
    const lw = this.lateWindows;
    for (let i = 0; i < lw.length; i++) {
      const w = lw[i]!;
      if (start >= w.from && start < w.to) {
        this.lateHit = w.idx;
        return w.sync + (Math.floor((start - w.from) / 45) % 240);
      }
    }
    this.lateHit = -1;
    return natural;
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Day-level values (pure functions of the day)                                              */
  /* ---------------------------------------------------------------------------------------- */

  alcohol(d: number): boolean {
    if (this.inTransit(this.dayStart(d) + 16 * 3600, this.dayStart(d) + 23 * 3600)) return false;
    const pw = weekdayOf(d);
    return u01(this.seed, d, P_ALC) < (pw === 4 || pw === 5 ? 0.45 : 0.14);
  }

  zDaylight(d: number): number {
    return z01(this.seed, d, P_DAYLIGHT);
  }

  lat(d: number): DayLat {
    let l = this.lats.get(d);
    if (l) return l;
    const seed = this.seed;
    const pat = this.opt.patterns;
    const rel = d - this.startDay;
    const wd = weekdayOf(d);
    const weekend = wd >= 5;
    const zone = this.zoneOfDay(d);
    const zDay = this.zDaylight(d);
    const shift = this.shifts.get(d);
    let stepsMean = 8200 - (weekend ? 600 : 0) + (shift?.steps ?? 0);
    let whr = 99;
    const rev = pat.reversal;
    if (rev && Math.floor(rel / rev.periodDays) % 2 === 1) {
      stepsMean += rev.betweenSteps;
      whr += rev.betweenHr;
    }
    const stepsTarget = Math.round(clamp(stepsMean + 1500 * z01(seed, d, P_STEPS), 2600, 24000));
    if (rev) whr += (rev.withinSlope * (stepsTarget - stepsMean)) / 1000;
    whr += 1.8 * z01(seed, d, P_WHR);
    const rc = pat.rhrChange;
    const rhr = Math.round(54 + (rc && rel >= rc.day ? rc.delta : 0) + (shift?.rhr ?? 0) + 1.4 * z01(seed, d, P_RHR));
    const b0 = this.dayStart(d);
    const travelDay = this.inTransit(b0, this.dayStart(d + 1));
    const away = zone !== HOME_ZONE;

    const workouts: DayLat["workouts"] = [];
    const u = (k: number): number => u01(seed, d, P_WK, k);
    if (!travelDay) {
      if (this.opt.content.multisportDay !== null && rel === this.opt.content.multisportDay) {
        workouts.push({ kind: "multi", slot: 0, minutes: 78 + Math.floor(u(9) * 20), routeId: -1 });
      } else if (away) {
        if (u(0) < 0.6) workouts.push({ kind: "walk", slot: 1, minutes: 30 + Math.floor(u(1) * 40), routeId: d * 4 + 1 });
      } else if (wd === 0 && u(0) < 0.78) workouts.push({ kind: "run", slot: 0, minutes: 28 + Math.floor(u(1) * 12), routeId: 0 });
      else if (wd === 1 && u(0) < 0.7) workouts.push({ kind: "strength", slot: 2, minutes: 35 + Math.floor(u(1) * 20), routeId: -1 });
      else if (wd === 2 && u(0) < 0.6) workouts.push({ kind: "swim", slot: 0, minutes: 25 + Math.floor(u(1) * 15), routeId: -1 });
      else if (wd === 3 && u(0) < 0.72) workouts.push({ kind: "run", slot: 2, minutes: 26 + Math.floor(u(1) * 16), routeId: u(2) < 0.6 ? 0 : d * 4 + 1 });
      else if (wd === 4 && u(0) < 0.35) workouts.push({ kind: "walk", slot: 2, minutes: 25 + Math.floor(u(1) * 20), routeId: d * 4 + 1 });
      else if (wd === 5) {
        if (u(0) < 0.5) workouts.push({ kind: "cycle", slot: 0, minutes: 45 + Math.floor(u(1) * 45), routeId: d * 4 + 1 });
        else if (u(0) < 0.75) workouts.push({ kind: "run", slot: 0, minutes: 45 + Math.floor(u(1) * 25), routeId: d * 4 + 1 });
      } else if (wd === 6 && u(0) < 0.5) workouts.push({ kind: "tennis", slot: 1, minutes: 50 + Math.floor(u(1) * 30), routeId: -1 });
    }
    const napU = u01(seed, d, P_NAP);
    const napMin = !travelDay && d !== this.napAmDay && napU < (weekend ? 0.16 : 0.05) ? 20 + Math.floor(u01(seed, d, P_NAP, 1) * 60) : 0;

    l = {
      d,
      rel,
      wd,
      weekend,
      zone,
      alcohol: this.alcohol(d),
      lateCaffeine: u01(seed, d, P_CAF) < 0.2,
      zDaylight: zDay,
      daylight: Math.round(clamp(48 + 24 * zDay, 4, 170)),
      stepsMean,
      stepsTarget,
      walkHr: Math.round(clamp(whr, 70, 140) * 2) / 2,
      rhr,
      mood: Math.round(clamp(4.3 + 1.4 * z01(seed, d, P_MOOD), 1, 7)),
      workouts,
      napMin,
    };
    if (this.lats.size >= this.dayCap) this.lats.clear();
    this.lats.set(d, l);
    return l;
  }

  /** The main sleep that ends on the morning of day `d`, or null when there is none (a flight). */
  night(d: number): Night | null {
    const have = this.nights.get(d);
    if (have !== undefined) return have;
    const n = this.makeNight(d);
    if (this.nights.size >= this.dayCap) this.nights.clear();
    this.nights.set(d, n);
    return n;
  }

  private makeNight(d: number): Night | null {
    const seed = this.seed;
    const zone = this.zoneOfDay(d);
    const c = civilFromDays(d);
    const cp = civilFromDays(d - 1);
    const r = new Rng(seed, d, P_NIGHT);
    const wd = weekdayOf(d);
    const pw = weekdayOf(d - 1);
    const party = pw === 4 || pw === 5;
    const corrected = this.correctionDays.has(d);
    const napAM = d === this.napAmDay;
    const shift = this.shifts.get(d);
    let late = !corrected && (this.lateSet.has(d) || napAM || r.chance(party ? 0.22 : 0.07));
    if (shift?.late !== undefined && !corrected && !napAM) late = shift.late;
    let bed: number;
    if (napAM) bed = localToUtc(zone, c.year, c.month, c.day, 2, 50 + r.int(0, 9), r.int(0, 59));
    else if (late) {
      const m = 65 + r.int(0, 80);
      bed = localToUtc(zone, c.year, c.month, c.day, Math.floor(m / 60), m % 60, r.int(0, 59));
    } else if (shift?.late === false && !corrected && !napAM) {
      // A planted usual night in a week of late nights: a plain weekday bedtime, so the week has
      // a night the briefing can offer as its contrary example.
      const m = 23 * 60 + r.int(-8, 8);
      bed = localToUtc(zone, cp.year, cp.month, cp.day, Math.floor(m / 60), m % 60, r.int(0, 59));
    } else {
      const m = Math.round(clamp(22 * 60 + 50 + 22 * r.n4() + (party ? 30 : 0), 21 * 60 + 40, 23 * 60 + 52));
      bed = localToUtc(zone, cp.year, cp.month, cp.day, Math.floor(m / 60), m % 60, r.int(0, 59));
    }
    let wm = wd >= 5 ? 7 * 60 + 55 + 28 * r.n4() : 6 * 60 + 42 + 14 * r.n4();
    if (napAM) wm = 8 * 60 + 35 + r.int(0, 20);
    else if (late) wm += 25 + r.int(0, 40);
    else if (!corrected && r.chance(0.07)) wm -= 80 + r.int(0, 30);
    wm = Math.round(clamp(wm, 4 * 60, 11 * 60));
    let wake = localToUtc(zone, c.year, c.month, c.day, Math.floor(wm / 60), wm % 60, r.int(0, 59));
    if (wake - bed < 3.2 * 3600) wake = bed + Math.round(3.2 * 3600) + r.int(0, 1500);
    // Stage boundaries fall on a 30-second grid from bedtime.
    wake = bed + Math.round((wake - bed) / 30) * 30;
    if (this.inTransit(bed - 5400, wake + 3600)) return null;

    const pat = this.opt.patterns;
    let hrv = 46 + 5 * slowNoise(seed, d, P_HRVSLOW, 40) + 4.5 * z01(seed, d, P_HRV);
    if (pat.alcoholHrv && this.alcohol(d - 1)) hrv += pat.alcoholHrv.effect;
    hrv += shift?.hrv ?? 0;
    let deep = 60 + 7 * z01(seed, d, P_DEEP);
    if (pat.lag2) deep += pat.lag2.slope * this.zDaylight(d - 2);
    const sleepMin = (wake - bed) / 60;
    deep = clamp(deep, 15, Math.min(118, sleepMin * 0.3));
    let napIv: [number, number] | null = null;
    if (napAM) {
      const s = localToUtc(zone, c.year, c.month, c.day, 0, 18 + r.int(0, 8), r.int(0, 59));
      napIv = [s, s + (55 + r.int(0, 12)) * 60];
    }
    return {
      d,
      bed,
      wake,
      zone: this.zoneAt(wake),
      late,
      off: !corrected && (this.offSet.has(d) || shift?.off === true || (!napAM && !this.midnightSet.has(d) && r.chance(0.012))),
      deepMin: Math.round(deep * 2) / 2,
      hrv: Math.max(14, hrv),
      resp: 14.6 + 0.45 * z01(seed, d, P_RESP),
      temp: 35.55 + 0.22 * z01(seed, d, P_TEMP),
      napAM: napIv,
    };
  }

  /**
   * Where the Watch's continuous streams (basal energy, physical effort) cut their records at
   * the start of day `d`: a few minutes after midnight when the person sleeps through it, so
   * that the previous day's last record crosses midnight; exactly midnight otherwise.
   */
  seam(d: number, stream: number): number {
    const b0 = this.dayStart(d);
    const n = this.night(d);
    if (!n || n.bed >= b0 || n.off) return b0;
    if (this.deviceChange && d > this.deviceChange.day && d <= this.deviceChange.lastOverlapDay + 1) return b0;
    const h = hash4(this.seed, d, P_SEAM, stream);
    if (h % 10 < 3) return b0;
    return b0 + 1 + ((h >>> 8) % 200);
  }

  /* ---------------------------------------------------------------------------------------- */
  /* The plan of one day                                                                       */
  /* ---------------------------------------------------------------------------------------- */

  plan(d: number): Plan {
    let p = this.plans.get(d);
    if (p) return p;
    p = this.makePlan(d);
    if (this.plans.size >= this.planCap) {
      // Drop the oldest entries (insertion order).
      let drop = Math.max(1, this.plans.size - this.planCap + 8);
      for (const k of this.plans.keys()) {
        this.plans.delete(k);
        if (--drop <= 0) break;
      }
    }
    this.plans.set(d, p);
    return p;
  }

  private makePlan(d: number): Plan {
    const b0 = this.dayStart(d);
    const b1 = this.dayStart(d + 1);
    const L = this.lat(d);
    const N0 = this.night(d);
    const N1 = this.night(d + 1);
    const r = new Rng(this.seed, d, P_PLAN);
    const segs: Seg[] = [];
    const workouts: WorkoutPlan[] = [];
    const push = (s: number, e: number, st: number, carried: boolean, out = false, wk = -1, ghost = false): void => {
      if (e > s) segs.push({ s, e, st, worn: 0, carried, out, wk, ghost });
    };

    /* Before the main waking period. */
    let dayS = b0;
    let dayE = b1;
    if (N0) {
      if (N0.bed > b0) {
        let t = b0;
        if (this.midnightSet.has(d)) {
          push(b0, b0 + MIDNIGHT_AFTER, WALK, true, true, -1, true);
          t = b0 + MIDNIGHT_AFTER;
        }
        if (N0.napAM) {
          push(t, N0.napAM[0], SED, false);
          push(N0.napAM[0], N0.napAM[1], NAP, false);
          t = N0.napAM[1];
        }
        push(t, N0.bed, t - b0 > 1800 ? SED : LIGHT, r.chance(0.5));
        push(N0.bed, N0.wake, SLEEP, false);
      } else push(b0, N0.wake, SLEEP, false);
      dayS = N0.wake;
    }
    if (N1 && N1.bed < b1) dayE = N1.bed;
    const midnightWalk = this.midnightSet.has(d + 1) && dayE === b1;
    const layoutEnd = midnightWalk ? b1 - MIDNIGHT_BEFORE : dayE;

    /* The waking period, cut by flights. */
    let transit = false;
    let nap: [number, number] | null = null;
    const pieces: [number, number, boolean][] = []; // start, end, inFlight
    {
      let t = dayS;
      const tr = this.transit;
      for (let i = 0; i < tr.length; i += 2) {
        const a = Math.max(tr[i]!, dayS);
        const b = Math.min(tr[i + 1]!, layoutEnd);
        if (b <= a) continue;
        transit = true;
        if (a > t) pieces.push([t, a, false]);
        pieces.push([a, b, true]);
        t = b;
      }
      if (t < layoutEnd) pieces.push([t, layoutEnd, false]);
    }

    if (transit) {
      for (const [s, e, flying] of pieces) {
        if (flying) {
          push(s, e, TRANSIT, true);
          continue;
        }
        // Around a flight: pottering, a walk through the terminal, then sitting.
        const len = e - s;
        const a = Math.min(len, 1500 + r.int(0, 900));
        push(s, s + a, LIGHT, true);
        const b = Math.min(len - a, 480 + r.int(0, 420));
        push(s + a, s + a + b, WALK, true, false);
        push(s + a + b, e, SED, true);
      }
    } else if (layoutEnd > dayS) {
      /* An ordinary day: a template of blocks, with the sedentary blocks absorbing the slack. */
      interface Item {
        st: number;
        dur: number;
        flex: number;
        out: boolean;
        carry: number;
        wk: number;
        nap: boolean;
      }
      const items: Item[] = [];
      const fixedItem = (st: number, minutes: number, out: boolean, carry: number, wk = -1, napItem = false): void => {
        if (minutes > 0) items.push({ st, dur: Math.round(minutes * 60), flex: 0, out, carry, wk, nap: napItem });
      };
      const flexItem = (weight: number, carry: number): void => {
        items.push({ st: SED, dur: 0, flex: weight, out: false, carry, wk: -1, nap: false });
      };
      const A = layoutEnd - dayS;
      const relaxed = L.weekend || L.zone !== HOME_ZONE;
      let wkSteps = 0;
      for (const w of L.workouts) {
        const k = w.kind;
        wkSteps += w.minutes * 60 * (k === "run" ? 2.72 : k === "walk" ? 1.97 : k === "tennis" ? 1.15 : k === "strength" ? 0.2 : k === "multi" ? 0.9 : 0);
      }
      const lightEst = (Math.max(2, A / 3600 - 4) * 170 + 1.6 * 950) * this.boutF;
      const walkMin = clamp((L.stepsTarget - lightEst - wkSteps) / (1.9 * 60), 6, 175);
      const wkItem = (slot: number): void => {
        L.workouts.forEach((w, i) => {
          if (w.slot !== slot) return;
          fixedItem(LIGHT, 4, false, 0.5);
          fixedItem(WORKOUT, w.minutes, w.kind !== "strength" && w.kind !== "swim", 0, i);
          fixedItem(LIGHT, 5, false, 0.5);
        });
      };
      if (!relaxed) {
        fixedItem(LIGHT, 34 + r.int(0, 14), false, 0.4);
        wkItem(0);
        fixedItem(WALK, walkMin * 0.25, true, 0.94);
        flexItem(4, 0.55);
        fixedItem(WALK, walkMin * 0.3, true, 0.92);
        if (L.napMin) fixedItem(NAP, L.napMin, false, 0, -1, true);
        wkItem(1);
        flexItem(4, 0.55);
        fixedItem(WALK, walkMin * 0.25, true, 0.94);
        fixedItem(LIGHT, 38 + r.int(0, 20), false, 0.35);
        wkItem(2);
        flexItem(2, 0.3);
        if (walkMin * 0.2 >= 4) fixedItem(WALK, walkMin * 0.2, true, 0.85);
        flexItem(1, 0.3);
      } else {
        fixedItem(LIGHT, 55 + r.int(0, 30), false, 0.4);
        wkItem(0);
        flexItem(1.5, 0.35);
        fixedItem(WALK, walkMin * 0.4, true, 0.92);
        wkItem(1);
        if (L.napMin) fixedItem(NAP, L.napMin, false, 0, -1, true);
        flexItem(3, 0.35);
        fixedItem(WALK, walkMin * 0.35, true, 0.92);
        fixedItem(LIGHT, 40 + r.int(0, 25), false, 0.35);
        wkItem(2);
        flexItem(2.5, 0.3);
        fixedItem(WALK, walkMin * 0.25, true, 0.88);
        flexItem(1, 0.3);
      }
      let fixedSum = 0;
      let flexSum = 0;
      for (const it of items) {
        fixedSum += it.dur;
        flexSum += it.flex;
      }
      let scale = 1;
      if (fixedSum > 0.88 * A) scale = (0.88 * A) / fixedSum;
      const flexUnit = (A - fixedSum * scale) / flexSum;
      let t = dayS;
      for (let k = 0; k < items.length; k++) {
        const it = items[k]!;
        const last = k === items.length - 1;
        let dur = it.flex > 0 ? Math.round(it.flex * flexUnit) : Math.round(it.dur * scale);
        if (last || t + dur > layoutEnd) dur = layoutEnd - t;
        if (dur <= 0) continue;
        const end = t + dur;
        if (it.wk >= 0) {
          const w = L.workouts[it.wk]!;
          const carry = w.kind === "run" ? 0.45 : w.kind === "walk" ? 0.9 : w.kind === "strength" ? 0.8 : w.kind === "cycle" ? 0.85 : w.kind === "tennis" ? 0.2 : 0;
          const carried = r.chance(carry);
          const pauses: number[] = [];
          if ((w.kind === "run" || w.kind === "walk" || w.kind === "cycle") && dur > 900 && r.chance(0.35)) {
            const ps = t + Math.round(dur * r.range(0.3, 0.7));
            pauses.push(ps, ps + r.int(20, 70));
          }
          const legs = w.kind === "multi" ? [t + Math.round(dur * 0.2), t + Math.round(dur * 0.66)] : [];
          workouts.push({
            idx: workouts.length,
            kind: w.kind,
            s: t,
            e: end,
            pauses,
            indoor: w.kind === "strength" || w.kind === "swim",
            routeId: this.opt.content.routes ? w.routeId : -1,
            carried,
            worn: 0,
            bikeSpd: w.kind === "cycle" || w.kind === "multi" ? r.range(6.2, 8.4) : 0,
            legs,
          });
          push(t, end, WORKOUT, carried, it.out, workouts.length - 1);
        } else if (it.nap) {
          nap = [t, end];
          push(t, end, NAP, false);
        } else if (it.flex > 0 && dur > 75 * 60) {
          // A long sit, broken by short stretches on the feet.
          let u = t;
          while (u < end) {
            const sit = Math.min(end - u, r.int(45, 70) * 60);
            push(u, u + sit, SED, r.chance(it.carry));
            u += sit;
            if (end - u > 600) {
              const brk = r.int(3, 6) * 60;
              push(u, u + brk, LIGHT, r.chance(0.5));
              u += brk;
            }
          }
        } else push(t, end, it.st, r.chance(it.carry), it.out);
        t = end;
      }
    }
    if (midnightWalk) push(b1 - MIDNIGHT_BEFORE, b1, WALK, true, true);
    if (N1 && N1.bed < b1) push(Math.max(N1.bed, dayS), b1, SLEEP, false);

    /* Tile check: fill any hole (rounding) with sitting, so the day is covered exactly. */
    segs.sort((a, b) => a.s - b.s);
    {
      let t = b0;
      const fixed: Seg[] = [];
      for (const sg of segs) {
        if (sg.s > t) fixed.push({ s: t, e: sg.s, st: SED, worn: 0, carried: false, out: false, wk: -1, ghost: false });
        if (sg.s < t) sg.s = t;
        if (sg.e > sg.s) {
          fixed.push(sg);
          t = sg.e;
        }
      }
      if (t < b1) fixed.push({ s: t, e: b1, st: SED, worn: 0, carried: false, out: false, wk: -1, ghost: false });
      segs.length = 0;
      for (const sg of fixed) segs.push(sg);
    }

    /* Wear: which Watch, charging, nights on the charger. */
    const cut = (t: number): void => {
      for (let i = 0; i < segs.length; i++) {
        const sg = segs[i]!;
        if (t > sg.s && t < sg.e) {
          if (sg.st === WORKOUT) return; // never cut a workout
          segs.splice(i + 1, 0, { ...sg, s: t });
          sg.e = t;
          return;
        }
      }
    };
    const dc = this.deviceChange;
    const overlapDay = dc !== null && d >= dc.day && d <= dc.lastOverlapDay && this.zoneOfDay(d) === HOME_ZONE;
    const offIv: number[] = [];
    if (overlapDay && dc) {
      offIv.push(b0 + 12.5 * 3600, b0 + 13 * 3600);
      if (d < dc.lastOverlapDay) offIv.push(b0 + 21.5 * 3600, b0 + 21.75 * 3600);
    } else if (!transit && dayE - dayS > 6 * 3600) {
      const len = r.int(40, 65) * 60;
      let c0 = dayE - r.int(100, 190) * 60;
      for (const w of workouts) if (c0 < w.e + 240 && c0 + len > w.s - 240) c0 = w.e + 300;
      if (c0 + len < dayE - 420 && c0 > dayS + 1800) offIv.push(c0, c0 + len);
    }
    for (const t of offIv) cut(t);
    for (const sg of segs) {
      const mid = (sg.s + sg.e) / 2;
      sg.worn = this.watchIdxAt(sg.st === WORKOUT ? sg.s : mid);
      for (let i = 0; i < offIv.length; i += 2) if (mid >= offIv[i]! && mid < offIv[i + 1]!) sg.worn = -1;
      if (sg.st === SLEEP) {
        const n = N0 && sg.e <= N0.wake ? N0 : N1;
        if (n?.off) sg.worn = -1;
      }
      if (sg.st === WORKOUT && sg.worn < 0) sg.worn = this.watchIdxAt(sg.s);
      if (sg.wk >= 0) workouts[sg.wk]!.worn = sg.worn;
    }

    /* Bouts of movement. */
    const bouts: Bout[] = [];
    const rb = new Rng(this.seed, d, P_BOUT);
    const bf = this.boutF;
    const addBout = (sg: Seg, s: number, e: number, cad: number, spd: number, kj: number, brisk: boolean): void => {
      if (e - s < 4) return;
      const steps = Math.round(cad * (e - s));
      bouts.push({ s, e, steps, cad: steps / (e - s), spd, kj, worn: sg.worn, carried: sg.carried, out: sg.out, brisk, wk: sg.wk, mid: 0 });
    };
    for (const sg of segs) {
      if (sg.ghost || sg.st === SLEEP || sg.st === NAP) continue;
      if (sg.st === WALK) {
        const cad = rb.range(1.8, 2.02);
        addBout(sg, sg.s, sg.e, cad, cad * rb.range(0.72, 0.8), 0.19 + 0.04 * rb.u(), true);
      } else if (sg.st === WORKOUT) {
        const w = workouts[sg.wk]!;
        const stretch: number[] = [w.s];
        for (let i = 0; i < w.pauses.length; i += 2) stretch.push(w.pauses[i]!, w.pauses[i + 1]!);
        stretch.push(w.e);
        for (let i = 0; i < stretch.length; i += 2) {
          const s = stretch[i]!;
          const e = stretch[i + 1]!;
          if (w.kind === "run") {
            const cad = rb.range(2.62, 2.84);
            addBout(sg, s, e, cad, cad * rb.range(1.05, 1.2), 0.85 + 0.2 * rb.u(), true);
          } else if (w.kind === "walk") {
            const cad = rb.range(1.9, 2.05);
            addBout(sg, s, e, cad, cad * rb.range(0.78, 0.86), 0.3 + 0.06 * rb.u(), true);
          } else if (w.kind === "cycle") addBout(sg, s, e, 0, 0, 0.55 + 0.15 * rb.u(), true);
          else if (w.kind === "swim") addBout(sg, s, e, 0, 0, 0.5 + 0.12 * rb.u(), true);
          else if (w.kind === "multi") {
            addBout(sg, s, w.legs[0]!, 0, 0, 0.52, true);
            addBout(sg, w.legs[0]!, w.legs[1]!, 0, 0, 0.58, true);
            const cad = rb.range(2.62, 2.8);
            addBout(sg, w.legs[1]!, e, cad, cad * 1.1, 0.9, true);
          } else {
            // Strength and tennis: alternating effort and rest, tiling the workout.
            const tennis = w.kind === "tennis";
            let t = s;
            let on = true;
            while (t < e) {
              let len = Math.round((tennis ? rb.range(15, 40) : on ? rb.range(40, 90) : rb.range(60, 120)) / bf);
              if (e - t - len < 12) len = e - t;
              if (tennis) addBout(sg, t, t + len, on ? rb.range(1.8, 2.3) : rb.range(0.2, 0.5), on ? 1.6 : 0.3, on ? 0.6 : 0.25, true);
              else addBout(sg, t, t + len, on ? 0 : rb.range(0.15, 0.4), on ? 0 : 0.25, on ? 0.42 : 0.2, true);
              t += len;
              on = !on;
            }
          }
        }
      } else {
        // Sitting, pottering or flying: short bursts of steps with gaps.
        const gap = (sg.st === LIGHT ? 330 : sg.st === TRANSIT ? 2400 : 1000) / bf;
        let t = sg.s + Math.round(gap * rb.range(0.1, 1.2));
        while (t < sg.e - 20) {
          const len = Math.min(sg.e - t - 5, Math.round((sg.st === LIGHT ? rb.range(10, 75) : rb.range(8, 45)) * (bf < 0.5 ? 1.6 : 1)));
          const cad = rb.range(1.35, 1.8);
          addBout(sg, t, t + len, cad, cad * 0.68, 0.11 + 0.03 * rb.u(), false);
          t += len + 25 + Math.round(gap * rb.range(0.25, 1.75));
        }
      }
    }
    if (midnightWalk) {
      // One bout across midnight, owned by this plan; the Watch cuts a record exactly at midnight.
      const last = bouts[bouts.length - 1];
      if (last && last.e === b1 && last.s === b1 - MIDNIGHT_BEFORE) {
        last.e = b1 + MIDNIGHT_AFTER;
        last.steps = Math.round(last.cad * (last.e - last.s));
        last.cad = last.steps / (last.e - last.s);
        last.mid = b1;
      }
    }
    /* Nudge ordinary walking so that the day's true steps land on the target. */
    {
      let total = 0;
      let walking = 0;
      for (const b of bouts) {
        total += b.steps;
        if (b.wk < 0 && b.brisk) walking += b.steps;
      }
      if (walking > 0 && !transit) {
        const f = clamp(1 + (L.stepsTarget - total) / walking, 0.86, 1.14);
        for (const b of bouts) {
          if (b.wk < 0 && b.brisk) {
            b.steps = Math.round(b.steps * f);
            b.cad = b.steps / (b.e - b.s);
            b.spd *= f;
          }
        }
      }
    }

    /* Flights of stairs. */
    const flights: FlightEvent[] = [];
    {
      const cand = bouts.filter((b) => b.cad > 1 && b.e - b.s >= 40);
      const n = cand.length ? Math.max(1, Math.round((5 + 7 * rb.u()) * Math.min(1, this.dens) ** 0.35)) : 0;
      const used = new Set<number>();
      for (let k = 0; k < n; k++) {
        const i = rb.int(0, cand.length - 1);
        if (used.has(i)) continue;
        used.add(i);
        const b = cand[i]!;
        const dur = rb.int(12, 34);
        const t = b.s + rb.int(0, Math.max(0, b.e - b.s - dur - 1));
        flights.push({ t, floors: rb.chance(0.25) ? rb.int(2, 3) : 1, dur, worn: b.worn, carried: b.carried });
      }
      flights.sort((a, b) => a.t - b.t);
    }

    /* Headphones: on most commutes and runs, and on some desk blocks. */
    const headphones: number[] = [];
    for (const sg of segs) {
      if (sg.ghost) continue;
      const p = sg.st === WALK ? 0.6 : sg.st === WORKOUT ? (workouts[sg.wk]!.kind === "run" ? 0.8 : 0.3) : sg.st === SED ? 0.18 : sg.st === TRANSIT ? 0.7 : 0;
      if (p > 0 && rb.chance(p) && sg.e - sg.s > 300) headphones.push(sg.s + 20, Math.min(sg.e - 10, sg.s + 20 + 5400));
    }

    return { d, b0, b1, zone: this.zoneOfDay(d), lat: L, night: N0, nextNight: N1, dayS, dayE, segs, bouts, workouts, flights, headphones, nap, transit };
  }
}
