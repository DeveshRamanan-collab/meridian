/**
 * The ground truth of one rendered snapshot.
 *
 * The renderer feeds this builder every record and element it writes (and every planted
 * record, written or not). Everything in the truth describes the bytes of that export, so a
 * test can compare it with what any parser reads back.
 *
 * The reference source-resolution rule (`resolved` in each day's cumulative totals):
 * split each record's value over the UTC-aligned one-minute bins it overlaps, in proportion
 * to overlap seconds (a record of zero length puts its whole value in the bin holding its
 * start); in each bin keep only the highest-priority source that has any overlap with the
 * bin (the Watch, then the iPhone, then other sources by name); sum the kept values; a bin
 * belongs to the local Sydney day containing its start.
 */
import { dayLengthSeconds, isoDate, localDayOf, transitionsBetween } from "../../src/util/tz";
import { CUMULATIVE, NAME_PHONE, NAME_SLEEP_APP, NAME_WATCH, T, TYPES, convert } from "./catalog";
import { F_CORR_NEW, F_CORR_OLD, F_DUP, F_LATE, F_MIDNIGHT, F_REMOVED, F_WEIGHT_NEW, F_WEIGHT_OLD, TRICKLE_KJ, BASAL_ASLEEP, BASAL_AWAKE, SESS_DAILY, type Rec } from "./emit";
import type { TopEl } from "./elements";
import {
  HOME_ZONE,
  type CumulativeTruth,
  type DayTruth,
  type LogEntry,
  type PlantedRecord,
  type Reconciliation,
  type SleepTruth,
  type Truth,
  type TypeCounts,
  type Units,
  type WorkoutTruth,
} from "./types";
import { NAP, SLEEP, type World } from "./world";

/**
 * Changes when the ground truth's meaning changes, so a saved truth.json can be told apart.
 * 2: resting and walking heart rate keyed by the person's day (not the Sydney date of the
 * start); night respiratory rate a median; night medians limited to onset..final wake.
 */
export const GENERATOR_VERSION = 2;

const SLOTS = 8;
const STAGE_NAME: Record<string, string> = {
  HKCategoryValueSleepAnalysisAsleepCore: "core",
  HKCategoryValueSleepAnalysisAsleepDeep: "deep",
  HKCategoryValueSleepAnalysisAsleepREM: "rem",
  HKCategoryValueSleepAnalysisAwake: "awake",
  HKCategoryValueSleepAnalysisInBed: "inBed",
  HKCategoryValueSleepAnalysisAsleepUnspecified: "unspecified",
};
const ASLEEP = new Set(["core", "deep", "rem", "unspecified"]);

/** Resolution priority class of a source name: 0 the Watch, 1 the iPhone, 2 anything else. */
export function priorityClass(name: string, world: World, exportAt: number): number {
  const rn = world.rename;
  if (name === NAME_WATCH || (rn && rn.cls === 0 && rn.to === name && exportAt >= rn.at)) return 0;
  if (name === NAME_PHONE || (rn && rn.cls === 1 && rn.to === name && exportAt >= rn.at)) return 1;
  return 2;
}

/** Compares two sources for resolution priority (negative: `a` wins). */
export function comparePriority(aCls: number, aName: string, bCls: number, bName: string): number {
  if (aCls !== bCls) return aCls - bCls;
  return aName < bName ? -1 : aName > bName ? 1 : 0;
}

function bump(m: Record<string, number>, k: string, n = 1): void {
  m[k] = (m[k] ?? 0) + n;
}

function typeCounts(m: Record<string, number>): TypeCounts {
  const byType: Record<string, number> = {};
  let total = 0;
  for (const k of Object.keys(m).sort()) {
    if (m[k]! === 0) continue;
    byType[k] = m[k]!;
    total += m[k]!;
  }
  return { total, byType };
}

/* ------------------------------------------------------------------------------------------ */
/* Minute bins for one cumulative metric                                                        */
/* ------------------------------------------------------------------------------------------ */

class Slots {
  readonly names: string[] = [];
  readonly cls: number[] = [];
  /** Slot indices, best priority first. */
  order: number[] = [];
  private readonly byName = new Map<string, number>();

  slot(name: string, cls: number): number {
    let s = this.byName.get(name);
    if (s !== undefined) return s;
    s = this.names.length;
    if (s >= SLOTS) throw new Error("generator: too many sources for one cumulative metric");
    this.names.push(name);
    this.cls.push(cls);
    this.byName.set(name, s);
    this.order = this.names.map((_, i) => i).sort((a, b) => comparePriority(this.cls[a]!, this.names[a]!, this.cls[b]!, this.names[b]!));
    return s;
  }
}

interface PendingRecord {
  slot: number;
  start: number;
  end: number;
  value: number;
}

/** A record's end for overlap: a record of zero length lasts one second. */
const overlapEnd = (r: { start: number; end: number }) => (r.end > r.start ? r.end : r.start + 1);

class MinuteBins {
  /** minute -> [value per slot from every record ..., value per slot from counted records ...] */
  private readonly bins = new Map<number, Float64Array>();
  /** Records not yet decided: a later record might still overlap them. */
  private pending: PendingRecord[] = [];
  /** Decided records a pending one might still overlap. */
  private history: PendingRecord[] = [];

  constructor(
    private readonly slots: Slots,
    private readonly onBin: (minute: number, all: Float64Array, counted: number) => void,
  ) {}

  private bin(m: number): Float64Array {
    let b = this.bins.get(m);
    if (!b) {
      b = new Float64Array(SLOTS * 2);
      this.bins.set(m, b);
    }
    return b;
  }

  add(slot: number, start: number, end: number, value: number): void {
    this.pending.push({ slot, start, end, value });
  }

  private spread(r: PendingRecord, counted: boolean): void {
    if (r.end <= r.start) {
      const b = this.bin(Math.floor(r.start / 60));
      b[r.slot] += r.value;
      if (counted) b[SLOTS + r.slot] += r.value;
      return;
    }
    const len = r.end - r.start;
    let m = Math.floor(r.start / 60);
    const last = Math.ceil(r.end / 60) - 1;
    for (; m <= last; m++) {
      const ov = Math.min(r.end, m * 60 + 60) - Math.max(r.start, m * 60);
      if (ov <= 0) continue;
      const b = this.bin(m);
      b[r.slot] += (r.value * ov) / len;
      if (counted) b[SLOTS + r.slot] += (r.value * ov) / len;
    }
  }

  /**
   * Decides every record no later record can overlap (later records start at or after `t`'s
   * minute), then settles every minute that no undecided record reaches.
   */
  settleBefore(t: number): void {
    const limit = Number.isFinite(t) ? Math.floor(t / 60) * 60 : Infinity;
    const ready = this.pending.filter((r) => overlapEnd(r) <= limit);
    if (ready.length) {
      const rankOf = new Map(this.slots.order.map((s, i) => [s, i]));
      const all = [...this.history, ...this.pending];
      for (const r of ready) {
        const k = rankOf.get(r.slot)!;
        const z = overlapEnd(r);
        const counted = !all.some((o) => rankOf.get(o.slot)! < k && o.start < z && r.start < overlapEnd(o));
        this.spread(r, counted);
      }
      this.pending = this.pending.filter((r) => overlapEnd(r) > limit);
      this.history.push(...ready);
    }
    const hold = this.pending.reduce((h, r) => Math.min(h, Math.floor(r.start / 60)), Infinity);
    const until = Math.min(hold, Number.isFinite(limit) ? limit / 60 : Infinity);
    // a decided record can still drop a pending one only if it ends after that one starts
    const keepFrom = Math.min(...this.pending.map((r) => r.start), limit);
    this.history = this.history.filter((r) => overlapEnd(r) > keepFrom);
    const done: number[] = [];
    for (const m of this.bins.keys()) if (m < until) done.push(m);
    done.sort((a, b) => a - b);
    for (const m of done) {
      const b = this.bins.get(m)!;
      this.bins.delete(m);
      let counted = 0;
      for (let s = 0; s < SLOTS; s++) counted += b[SLOTS + s]!;
      this.onBin(m, b, counted);
    }
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Per-day accumulators                                                                         */
/* ------------------------------------------------------------------------------------------ */

interface CumAcc {
  bySlot: Float64Array;
  resolved: number;
}

interface SleepAcc {
  bed: number;
  wake: number;
  /** Start of the first and end of the last asleep interval (core, deep, REM, unspecified). */
  onset: number;
  finalWake: number;
  n: number;
  seconds: Record<string, number>;
  zone: string;
}

interface DayAcc {
  cum: CumAcc[];
  standHours: number;
  /** Main sleep (session key day*8+1) by source name. */
  sleep: Map<string, SleepAcc>;
  naps: Map<string, SleepAcc & { key: number }>;
  /** Night HRV and respiratory-rate samples (session key day*8+1): start instants and values. */
  hrvT: number[];
  hrvV: number[];
  respT: number[];
  respV: number[];
  restingHr: number | null;
  walkingHr: number | null;
  daylight: number;
  bodyMass: number[];
  workouts: WorkoutTruth[];
  activitySummary: DayTruth["activitySummary"];
}

function newDay(): DayAcc {
  return {
    cum: CUMULATIVE.map(() => ({ bySlot: new Float64Array(SLOTS), resolved: 0 })),
    standHours: 0,
    sleep: new Map(),
    naps: new Map(),
    hrvT: [],
    hrvV: [],
    respT: [],
    respV: [],
    restingHr: null,
    walkingHr: null,
    daylight: 0,
    bodyMass: [],
    workouts: [],
    activitySummary: null,
  };
}

const CUM_INDEX = new Int8Array(TYPES.length).fill(-1);
CUMULATIVE.forEach((c, i) => (CUM_INDEX[c.type.i] = i));

const TI = {
  sleep: T("sleep").i,
  standHour: T("standHour").i,
  hrv: T("hrv").i,
  resp: T("respRate").i,
  restingHr: T("restingHr").i,
  walkingHr: T("walkingHr").i,
  daylight: T("daylight").i,
  bodyMass: T("bodyMass").i,
};

/** One snapshot as the truth sees it. */
export interface SnapInfo {
  label: string;
  T: number;
  offset: number;
  units: Units;
  exportDateText: string;
  order: "byType" | "chunked";
}

export interface MalformedPlanted {
  kind: "bad-date" | "non-numeric-value" | "missing-attribute" | "unterminated-attribute" | "stray-lt";
  text: string;
  afterType: string;
  afterCount: number;
  /** True when a complete, well-formed record survives (the non-numeric value). */
  recordKept: boolean;
  /** True when an element is lost (a parser cannot read a record from the text). */
  elementLost: boolean;
  line: number;
  byteOffset: number;
}

/* ------------------------------------------------------------------------------------------ */
/* Reconciliation                                                                               */
/* ------------------------------------------------------------------------------------------ */

interface Cand {
  typeKey: string;
  start: number;
  end: number;
  n: number;
  planted: number;
}

export class Reconciler {
  private readonly unchangedN = { n: 0 };
  private readonly unitChanged: Record<string, number> = {};
  private readonly renamed: Record<string, number> = {};
  private readonly revisedInBoth: Record<string, number> = {};
  private routePathChanged = 0;
  private readonly add = new Map<string, Cand>();
  private readonly rem = new Map<string, Cand>();

  constructor(
    readonly prev: SnapInfo,
    readonly cur: SnapInfo,
  ) {}

  private cand(m: Map<string, Cand>, key: string, typeKey: string, start: number, end: number, planted: boolean): void {
    let c = m.get(key);
    if (!c) {
      c = { typeKey, start, end, n: 0, planted: 0 };
      m.set(key, c);
    }
    c.n++;
    if (planted) c.planted++;
  }

  /** A record of the world that is in at least one of the two exports. */
  record(r: Rec, inS: boolean, inP: boolean, nameS: string, nameP: string): void {
    const tk = `Record:${r.type.id}`;
    if (inS && inP) {
      const dim = r.type.dim;
      if (dim && this.prev.units[dim] !== this.cur.units[dim]) bump(this.unitChanged, tk);
      else if (nameS !== nameP) bump(this.renamed, tk);
      else this.unchangedN.n++;
    } else if (inS) this.cand(this.add, `${tk}|${nameS}|${r.start}|${r.end}`, tk, r.start, r.end, (r.flag & F_LATE) !== 0);
    else this.cand(this.rem, `${tk}|${nameP}|${r.start}|${r.end}`, tk, r.start, r.end, false);
  }

  /**
   * A top-level element. `canonS`/`canonP` are its canonical text in each export (dates in UTC,
   * device address removed), or null when it is not in that export.
   */
  element(typeKey: string, key: string, start: number, end: number, canonS: string | null, canonP: string | null, unitDependent: boolean, renamedSrc: boolean, routeChanged: boolean): void {
    if (canonS !== null && canonP !== null) {
      if (routeChanged) this.routePathChanged++;
      if (canonS === canonP) this.unchangedN.n++;
      else if (unitDependent) bump(this.unitChanged, typeKey);
      else if (renamedSrc) bump(this.renamed, typeKey);
      else bump(this.revisedInBoth, typeKey);
    } else if (canonS !== null) this.cand(this.add, key, typeKey, start, end, false);
    else if (canonP !== null) this.cand(this.rem, key, typeKey, start, end, false);
  }

  finish(): Reconciliation {
    const added: Record<string, number> = {};
    const late: Record<string, number> = {};
    const revised: Record<string, number> = { ...this.revisedInBoth };
    const removed: Record<string, number> = {};
    let planted = 0;
    for (const [key, r] of this.rem) {
      const a = this.add.get(key);
      const k = a ? Math.min(a.n, r.n) : 0;
      if (k) {
        bump(revised, r.typeKey, k);
        a!.n -= k;
        a!.planted = Math.min(a!.planted, a!.n);
      }
      if (r.n - k) bump(removed, r.typeKey, r.n - k);
    }
    for (const a of this.add.values()) {
      if (!a.n) continue;
      // NOTES.md S17: new when it ended at or after the previous export (a night in progress at
      // export time could not have been in it), late when it ended before.
      if (a.end >= this.prev.T) bump(added, a.typeKey, a.n);
      else {
        bump(late, a.typeKey, a.n);
        planted += a.planted;
      }
    }
    return {
      previousLabel: this.prev.label,
      previousExport: this.prev.T,
      added: typeCounts(added),
      late: { ...typeCounts(late), planted },
      revised: typeCounts(revised),
      removed: typeCounts(removed),
      unitChanged: typeCounts(this.unitChanged),
      renamed: typeCounts(this.renamed),
      routePathChanged: this.routePathChanged,
      unchanged: this.unchangedN.n,
    };
  }
}

/* ------------------------------------------------------------------------------------------ */
/* The builder                                                                                  */
/* ------------------------------------------------------------------------------------------ */

export class TruthBuilder {
  readonly firstDay: number;
  readonly lastDay: number;
  private readonly days: DayAcc[] = [];
  private readonly slots = CUMULATIVE.map(() => new Slots());
  private readonly bins: MinuteBins[];

  readonly elements: Record<string, number> = {};
  readonly topLevel: Record<string, number> = {};
  private readonly recByType = new Float64Array(TYPES.length);
  private readonly recBySrc: number[] = [];
  private readonly srcName: string[] = [];
  private metaN = 0;
  private hrvLists = 0;
  private beatN = 0;
  readonly nested: Record<string, number> = {};
  readonly workouts: Record<string, number> = {};
  readonly attachments = { routes: 0, ecgs: 0, clinical: 0 };
  private readonly priority = new Map<string, number>();

  private readonly midnight: PlantedRecord[] = [];
  private readonly dups: (PlantedRecord & { copies: number })[] = [];
  private readonly corrBefore = new Map<number, PlantedRecord[]>();
  private readonly corrAfter = new Map<number, PlantedRecord[]>();
  private weightBefore: PlantedRecord | null = null;
  private weightAfter: PlantedRecord | null = null;
  private readonly removedByType: Record<string, number> = {};
  private readonly lateByWindow = new Map<number, Record<string, number>>();
  readonly malformed: MalformedPlanted[] = [];
  private readonly unknownTypes = new Set<string>();
  private readonly unknownElements = new Set<string>();
  private readonly routeUse = new Map<number, number>();

  constructor(
    readonly world: World,
    readonly snap: SnapInfo,
    /** Track only what ActivitySummary needs (for the previous export of a reconciliation). */
    readonly light = false,
  ) {
    this.firstDay = world.startDay;
    this.lastDay = world.homeDayOf(snap.T);
    for (let d = this.firstDay; d <= this.lastDay; d++) this.days.push(newDay());
    this.bins = CUMULATIVE.map(
      (_, ci) =>
        new MinuteBins(this.slots[ci]!, (m, b, counted) => {
          const day = this.dayAcc(localDayOf(HOME_ZONE, m * 60));
          if (!day) return;
          const c = day.cum[ci]!;
          for (let s = 0; s < SLOTS; s++) c.bySlot[s] += b[s]!;
          c.resolved += counted;
        }),
    );
  }

  private dayAcc(d: number): DayAcc | null {
    return d >= this.firstDay && d <= this.lastDay ? this.days[d - this.firstDay]! : null;
  }

  private planted(r: Rec, name: string, value: string): PlantedRecord {
    const p: PlantedRecord = { type: r.type.id, source: name, creationDate: r.created, startDate: r.start, endDate: r.end, value };
    if (r.metaN) {
      const m: Record<string, string> = {};
      for (let i = 0; i < r.metaN; i++) m[r.metaK[i]!] = r.metaV[i]!;
      p.metadata = m;
    }
    return p;
  }

  /** A planted record of the world, whether or not it is in this export. */
  plantedRecord(r: Rec, name: string, value: string, inS: boolean): void {
    const f = r.flag;
    if (f & F_CORR_OLD) push(this.corrBefore, r.aux, this.planted(r, name, value));
    if (f & F_CORR_NEW) push(this.corrAfter, r.aux, this.planted(r, name, value));
    if (f & F_WEIGHT_OLD) this.weightBefore = this.planted(r, name, value);
    if (f & F_WEIGHT_NEW) this.weightAfter = this.planted(r, name, value);
    if (f & F_REMOVED && r.created <= this.snap.T) bump(this.removedByType, r.type.id);
    if (f & F_LATE && r.created <= this.snap.T + 0 && inS) {
      let m = this.lateByWindow.get(r.aux);
      if (!m) this.lateByWindow.set(r.aux, (m = {}));
      bump(m, r.type.id);
    }
    if (!inS) return;
    if (f & F_MIDNIGHT) this.midnight.push(this.planted(r, name, value));
    if (f & F_DUP) this.dups.push({ ...this.planted(r, name, value), copies: 2 });
  }

  /** A record written to this export. `value` is the number as printed, NaN for categories. */
  record(r: Rec, name: string, value: number): void {
    const t = r.type;
    if (this.light) {
      // The previous export's builder only needs what its ActivitySummary elements hold.
      if (t.i !== TI.standHour && t.i !== CUMULATIVE[3]!.type.i && t.i !== CUMULATIVE[4]!.type.i) return;
    } else {
      this.recByType[t.i]++;
      const si = r.src.i;
      this.recBySrc[si] = (this.recBySrc[si] ?? 0) + 1;
      if (this.srcName[si] === undefined) this.srcName[si] = name;
      if (r.metaN) this.metaN += r.metaN;
      if (r.beatsN) {
        this.hrvLists++;
        this.beatN += r.beatsN;
      }
      if (t.unknown) this.unknownTypes.add(t.id);
    }
    if (!this.priority.has(name)) this.priority.set(name, priorityClass(name, this.world, this.snap.T));

    const ci = CUM_INDEX[t.i]!;
    if (ci >= 0) {
      const slot = this.slots[ci]!.slot(name, this.priority.get(name)!);
      this.bins[ci]!.add(slot, r.start, r.end, value);
      return;
    }
    const ti = t.i;
    if (ti === TI.sleep) {
      const key = r.sess;
      if (!key) return;
      const d = Math.floor(key / 8);
      const kind = key & 7;
      const day = this.dayAcc(d);
      if (!day) return;
      const stage = STAGE_NAME[r.cat!]!;
      const zone = r.metaN && r.metaK[0] === "HKTimeZone" ? r.metaV[0]! : HOME_ZONE;
      if (kind === 1) addSleep(day.sleep, name, r.start, r.end, stage, zone);
      else {
        const k = `${name}|${kind}`;
        let a = day.naps.get(k);
        if (!a) day.naps.set(k, (a = { bed: r.start, wake: r.end, onset: Infinity, finalWake: -Infinity, n: 0, seconds: {}, zone, key: kind }));
        a.bed = Math.min(a.bed, r.start);
        a.wake = Math.max(a.wake, r.end);
        a.n++;
        a.seconds[stage] = (a.seconds[stage] ?? 0) + (r.end - r.start);
      }
      return;
    }
    if (ti === TI.hrv || ti === TI.resp) {
      if ((r.sess & 7) !== 1) return;
      const day = this.dayAcc(Math.floor(r.sess / 8));
      if (!day) return;
      if (ti === TI.hrv) {
        day.hrvT.push(r.start);
        day.hrvV.push(value);
      } else {
        day.respT.push(r.start);
        day.respV.push(value);
      }
      return;
    }
    if (ti === TI.restingHr || ti === TI.walkingHr) {
      // Once-a-day summaries belong to the plan day that wrote them, which runs on the clock of
      // wherever the person is: during a trip that is not the Sydney date of the record's start.
      if ((r.sess & 7) !== SESS_DAILY) return;
      const day = this.dayAcc(Math.floor(r.sess / 8));
      if (!day) return;
      if (ti === TI.restingHr) day.restingHr = value;
      else day.walkingHr = value;
      return;
    }
    const day = this.dayAcc(localDayOf(HOME_ZONE, r.start));
    if (!day) return;
    if (ti === TI.standHour) {
      if (r.cat === "HKCategoryValueAppleStandHourStood") day.standHours++;
    } else if (ti === TI.daylight) day.daylight += value;
    else if (ti === TI.bodyMass) day.bodyMass.push(value);
  }

  /** After the records of plan day `d` of type `typeIndex` are all written. */
  closeDay(typeIndex: number, dayStartUtc: number): void {
    const ci = CUM_INDEX[typeIndex]!;
    if (ci >= 0) this.bins[ci]!.settleBefore(dayStartUtc - 120);
  }

  /** After every record has been written. */
  closeRecords(): void {
    for (const b of this.bins) b.settleBefore(Infinity);
  }

  /** The resolved totals of a day, for its ActivitySummary (in the snapshot's units). */
  resolvedOf(d: number): { activeEnergy: number; exerciseMinutes: number; standHours: number } | null {
    const day = this.dayAcc(d);
    if (!day) return null;
    return { activeEnergy: day.cum[3]!.resolved, exerciseMinutes: day.cum[4]!.resolved, standHours: day.standHours };
  }

  /** Counts one element tree (any depth) under `elements`; nested records under `nested`. */
  countTree(name: string, kids: { name: string; kids: unknown[]; a: unknown[] }[], typeOfRecord: (k: { a: unknown[] }) => string): void {
    this.elements[name] = (this.elements[name] ?? 0) + 1;
    for (const k of kids) {
      if (k.name === "Record") bump(this.nested, typeOfRecord(k));
      this.countTree(k.name, k.kids as never, typeOfRecord);
    }
  }

  /** A top-level element written to this export. */
  element(el: TopEl, name: string, units: Units): void {
    bump(this.topLevel, el.typeKey);
    if (el.name === "Workout") bump(this.workouts, el.typeKey.slice(8));
    if (el.name !== "Workout" && el.name !== "Correlation" && el.name !== "Audiogram" && el.name !== "ClinicalRecord" && el.name !== "ActivitySummary") {
      this.unknownElements.add(el.name);
    }
    const wk = el.workout;
    if (wk) {
      const day = this.dayAcc(localDayOf(HOME_ZONE, el.start));
      if (wk.routeId >= 0) this.routeUse.set(wk.routeId, (this.routeUse.get(wk.routeId) ?? 0) + 1);
      if (day) {
        const t: WorkoutTruth = {
          type: wk.type,
          source: name,
          start: el.start,
          end: el.end,
          durationMinutes: wk.durationMinutes,
        };
        if (wk.distanceKm > 0) t.distance = +convert("distance", units, wk.distanceKm).toPrecision(6);
        t.energy = +convert("energy", units, wk.energyKj).toPrecision(6);
        if (wk.routeId >= 0) t.routeId = wk.routeId;
        if (wk.legacy) t.legacyAttributes = true;
        if (wk.duplicate) t.duplicateOfWatch = true;
        day.workouts.push(t);
      }
    }
  }

  setRoutePath(day: number, start: number, path: string): void {
    const d = this.dayAcc(day);
    if (!d) return;
    for (const w of d.workouts) if (w.start === start && w.routeId !== undefined && !w.legacyAttributes) w.route = path;
  }

  activitySummary(d: number, v: { activeEnergy: number; exerciseMinutes: number; standHours: number }): void {
    bump(this.topLevel, "ActivitySummary");
    this.elements.ActivitySummary = (this.elements.ActivitySummary ?? 0) + 1;
    const day = this.dayAcc(d);
    if (day) day.activitySummary = v;
  }

  /** Builds the manifest. `logs` and `patterns` come from the world; `file` from the writer. */
  finish(extra: { reconciliation: Reconciliation | null; logs: LogEntry[]; patterns: Record<string, unknown>; file: Truth["file"] }): Truth {
    const w = this.world;
    const S = this.snap;
    const names = [...this.priority.keys()].sort((a, b) => comparePriority(this.priority.get(a)!, a, this.priority.get(b)!, b));
    const days: DayTruth[] = [];
    const actual = actualTotals(w, this.firstDay, this.lastDay, S.units);
    for (let d = this.firstDay; d <= this.lastDay; d++) {
      const a = this.days[d - this.firstDay]!;
      const cum = (ci: number): CumulativeTruth => {
        const c = a.cum[ci]!;
        const bySource: Record<string, number> = {};
        const sl = this.slots[ci]!;
        for (const s of sl.order) if (c.bySlot[s]! !== 0) bySource[sl.names[s]!] = c.bySlot[s]!;
        return { actual: actual[d - this.firstDay]![ci]!, resolved: c.resolved, bySource };
      };
      const sleep = mainSleep(a.sleep);
      const hrv = inSleep(sleep, a.hrvT, a.hrvV);
      days.push({
        date: isoDate(d),
        day: d - w.startDay,
        hours: dayLengthSeconds(HOME_ZONE, d) / 3600,
        zone: w.zoneAt(w.homeStart(d) + 12 * 3600),
        flags: dayFlags(w, d, S.T),
        steps: cum(0),
        distance: cum(1),
        flights: cum(2),
        activeEnergy: cum(3),
        exerciseMinutes: cum(4),
        basalEnergy: cum(5),
        standHours: a.standHours,
        sleep,
        naps: [...a.naps.entries()]
          .map(([k, n]) => ({ start: n.bed, end: n.wake, source: k.split("|")[0]!, asleepSeconds: asleep(n.seconds), afterMidnight: n.key === 3 }))
          .sort((x, y) => x.start - y.start),
        workouts: a.workouts.sort((x, y) => x.start - y.start || (x.legacyAttributes ? 1 : 0) - (y.legacyAttributes ? 1 : 0)),
        restingHeartRate: a.restingHr,
        walkingHeartRate: a.walkingHr,
        hrvNightMedian: median(hrv),
        hrvNightCount: hrv.length,
        respiratoryRateNight: median(inSleep(sleep, a.respT, a.respV)),
        daylightMinutes: a.daylight,
        bodyMass: a.bodyMass,
        activitySummary: a.activitySummary,
      });
    }

    const opt = w.opt;
    const sc = opt.events.sleepCorrections;
    const at = (day: number, hour: number): number => w.homeClock(w.startDay + day, hour);
    let repeated: { routeId: number; workouts: number } | null = null;
    for (const [id, n] of this.routeUse) if (n > 1 && (!repeated || n > repeated.workouts)) repeated = { routeId: id, workouts: n };
    const trip = w.trip;
    const tripDays: string[] = [];
    if (trip) for (let d = this.firstDay; d <= this.lastDay; d++) if (w.zoneAt(w.homeStart(d) + 12 * 3600) !== HOME_ZONE) tripDays.push(isoDate(d));
    const lateNights: string[] = [];
    const offNights: string[] = [];
    for (let d = this.firstDay; d <= this.lastDay; d++) {
      const n = w.night(d);
      if (n?.late) lateNights.push(isoDate(d));
      if (n?.off) offNights.push(isoDate(d));
    }
    const napDay = w.napAmDay;
    const napNight = napDay >= this.firstDay && napDay <= this.lastDay ? w.night(napDay) : null;
    const records: Record<string, number> = {};
    for (const t of TYPES) {
      const n = this.recByType[t.i]!;
      if (!n) continue;
      records[t.id] = n;
      this.topLevel[`Record:${t.id}`] = n;
    }
    const bySource: Record<string, number> = {};
    this.recBySrc.forEach((n, i) => {
      if (n) bump(bySource, this.srcName[i]!, n);
    });
    let recTotal = 0;
    for (const n of this.recByType) recTotal += n;
    if (recTotal) this.elements.Record = (this.elements.Record ?? 0) + recTotal;
    if (this.metaN) this.elements.MetadataEntry = (this.elements.MetadataEntry ?? 0) + this.metaN;
    if (this.hrvLists) {
      this.elements.HeartRateVariabilityMetadataList = (this.elements.HeartRateVariabilityMetadataList ?? 0) + this.hrvLists;
      this.elements.InstantaneousBeatsPerMinute = (this.elements.InstantaneousBeatsPerMinute ?? 0) + this.beatN;
    }
    const elementsAll: Record<string, number> = { ExportDate: 1, Me: 1, ...this.elements };
    const sortedElements: Record<string, number> = {};
    for (const k of Object.keys(elementsAll).sort()) sortedElements[k] = elementsAll[k]!;

    return {
      generator: { version: GENERATOR_VERSION },
      options: opt,
      snapshot: {
        label: S.label,
        exportDate: S.T,
        exportDateText: S.exportDateText,
        offset: S.offset,
        units: S.units,
        order: S.order,
        firstDate: isoDate(this.firstDay),
        lastDate: isoDate(this.lastDay),
      },
      sourcePriority: names,
      counts: {
        elements: sortedElements,
        topLevel: typeCounts(this.topLevel),
        records: typeCounts(records),
        nestedRecords: typeCounts(this.nested),
        recordsBySource: sortRecord(bySource),
        workouts: typeCounts(this.workouts),
        attachments: { ...this.attachments },
      },
      days,
      logs: extra.logs,
      planted: {
        daylightSaving: transitionsBetween(HOME_ZONE, w.homeStart(this.firstDay), w.homeStart(this.lastDay + 1)).map((x) => {
          const d = localDayOf(HOME_ZONE, x.at - 1);
          return { date: isoDate(d), hours: dayLengthSeconds(HOME_ZONE, d) / 3600, at: x.at };
        }),
        trip: trip ? { zone: trip.zone, departs: trip.dep, arrives: trip.arr, returnDeparts: trip.rdep, returnArrives: trip.rarr, days: tripDays } : null,
        lateNights,
        napAfterMidnight: napNight?.napAM ? { date: isoDate(napDay), start: napNight.napAM[0], end: napNight.napAM[1] } : null,
        midnightRecords: this.midnight,
        watchOffNights: offNights,
        duplicates: this.dups,
        unknownTypes: [...this.unknownTypes].sort(),
        unknownElements: [...this.unknownElements].sort(),
        lateSync: opt.events.lateSync.map((ls, i) => {
          const win = w.lateWindows[i]!;
          return { date: isoDate(w.startDay + ls.day), from: win.from, to: win.to, syncedAt: win.sync, visible: S.T >= win.sync, records: typeCounts(this.lateByWindow.get(i) ?? {}) };
        }),
        sleepCorrections: sc.map((c, i) => {
          const when = at(c.atDay, c.atHour ?? 9.4);
          return { date: isoDate(w.startDay + c.day), kind: c.kind, at: when, applied: S.T >= when, before: this.corrBefore.get(i) ?? [], after: this.corrAfter.get(i) ?? [] };
        }),
        weightCorrection:
          w.weightFix && this.weightBefore && this.weightAfter
            ? { date: isoDate(w.homeDayOf(this.weightBefore.startDate)), at: w.weightFix.at, applied: S.T >= w.weightFix.at, before: this.weightBefore, after: this.weightAfter }
            : null,
        removedSource: w.removal
          ? {
              source: w.srcStepsApp.name,
              from: isoDate(w.homeDayOf(w.removal.from)),
              to: isoDate(w.homeDayOf(w.removal.to)),
              at: w.removal.at,
              applied: S.T >= w.removal.at,
              records: typeCounts(this.removedByType),
            }
          : null,
        sourceRename: w.rename ? { from: w.rename.cls === 0 ? NAME_WATCH : NAME_PHONE, to: w.rename.to, at: w.rename.at, applied: S.T >= w.rename.at } : null,
        softwareUpdates: w.softwareUpdates.filter((u) => u.at <= S.T && u.at >= w.homeStart(this.firstDay) - 7 * 86400).map((u) => ({ device: u.device, at: u.at, version: u.version })),
        deviceChange: w.deviceChange
          ? {
              at: w.deviceChange.at,
              overlapEnds: w.deviceChange.end,
              oldHardware: "Watch6,18",
              newHardware: opt.events.deviceChange?.hardware ?? "Watch7,8",
            }
          : null,
        repeatedRoute: repeated,
        malformed: this.malformed.map((m) => ({
          kind: m.kind,
          text: m.text,
          afterType: m.afterType,
          afterCount: m.afterCount,
          recordKept: m.recordKept,
          elementLost: m.elementLost,
        })),
        patterns: extra.patterns,
      },
      reconciliation: extra.reconciliation,
      file: extra.file,
    };
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  let a = m.get(k);
  if (!a) m.set(k, (a = []));
  a.push(v);
}

function sortRecord(m: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(m).sort()) out[k] = m[k]!;
  return out;
}

function addSleep(m: Map<string, SleepAcc>, name: string, s: number, e: number, stage: string, zone: string): void {
  let a = m.get(name);
  if (!a) m.set(name, (a = { bed: s, wake: e, onset: Infinity, finalWake: -Infinity, n: 0, seconds: {}, zone }));
  a.bed = Math.min(a.bed, s);
  a.wake = Math.max(a.wake, e);
  if (ASLEEP.has(stage)) {
    a.onset = Math.min(a.onset, s);
    a.finalWake = Math.max(a.finalWake, e);
  }
  a.n++;
  a.seconds[stage] = (a.seconds[stage] ?? 0) + (e - s);
}

function asleep(sec: Record<string, number>): number {
  let t = 0;
  for (const [k, v] of Object.entries(sec)) if (ASLEEP.has(k)) t += v;
  return t;
}

/** The primary source of a night: the Watch if it recorded the night, else the sleep app. */
function mainSleep(m: Map<string, SleepAcc>): SleepTruth | null {
  let best: [string, SleepAcc] | null = null;
  for (const e of m) {
    const watch = e[0] !== NAME_SLEEP_APP;
    if (!best || (watch && best[0] === NAME_SLEEP_APP)) best = e;
  }
  if (!best) return null;
  const [source, a] = best;
  const seconds: Record<string, number> = {};
  for (const k of Object.keys(a.seconds).sort()) seconds[k] = a.seconds[k]!;
  const slept = a.onset <= a.finalWake;
  return { bed: a.bed, wake: a.wake, onset: slept ? a.onset : null, finalWake: slept ? a.finalWake : null, source, timeZone: a.zone, intervals: a.n, asleepSeconds: asleep(a.seconds), seconds };
}

/** The night samples between the main sleep's onset and final wake (NOTES.md D7). */
function inSleep(sleep: SleepTruth | null, t: number[], v: number[]): number[] {
  if (!sleep || sleep.onset === null || sleep.finalWake === null) return [];
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) if (t[i]! >= sleep.onset && t[i]! <= sleep.finalWake) out.push(v[i]!);
  return out;
}

function median(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}

/** Labels for what happens on a day; see docs/synthetic-data.md. */
function dayFlags(w: World, d: number, T: number): string[] {
  const f: string[] = [];
  const len = dayLengthSeconds(HOME_ZONE, d);
  if (len === 82800) f.push("dst-23h");
  if (len === 90000) f.push("dst-25h");
  if (w.zoneAt(w.homeStart(d) + 12 * 3600) !== HOME_ZONE) f.push("away");
  if (w.inTransit(w.homeStart(d), w.homeStart(d + 1))) f.push("flight");
  const n = w.night(d);
  if (n?.late) f.push("late-night");
  if (n?.off) f.push("watch-off-night");
  if (n && n.bed < w.dayStart(d)) f.push("sleep-over-midnight");
  if (d === w.napAmDay) f.push("nap-after-midnight");
  if (w.midnightSet.has(d)) f.push("midnight-records");
  if (w.correctionDays.has(d)) f.push("sleep-corrected");
  for (const lw of w.lateWindows) if (w.homeDayOf(lw.from) === d) f.push("late-sync");
  if (w.weightFix && w.homeDayOf(w.weightFix.at) === d) f.push("weight-correction-lands");
  if (w.removal && w.homeStart(d) >= w.removal.from && w.homeStart(d) < w.removal.to) f.push("source-removed-later");
  if (w.deviceChange && d >= w.deviceChange.day && d <= w.deviceChange.lastOverlapDay) f.push("two-watches");
  for (const u of w.softwareUpdates) if (w.homeDayOf(u.at) === d && u.at <= T) f.push(`update-${u.device}`);
  if (w.lat(d).alcohol) f.push("alcohol");
  return f;
}

/** What the person really did on each home day, before any device bias, in the snapshot's units. */
function actualTotals(w: World, first: number, last: number, units: Units): number[][] {
  const out: number[][] = [];
  for (let d = first; d <= last; d++) out.push([0, 0, 0, 0, 0, 0]);
  const add = (ci: number, s: number, e: number, perSec: number): void => {
    // Spread over home days in proportion to seconds.
    let t = s;
    while (t < e) {
      const d = w.homeDayOf(t);
      const z = Math.min(e, w.homeStart(d + 1));
      if (d >= first && d <= last) out[d - first]![ci] += perSec * (z - t);
      t = z;
    }
  };
  for (let d = first - 1; d <= last; d++) {
    if (!w.hasData(d)) continue;
    const p = w.plan(d);
    for (const sg of p.segs) {
      const asleepSeg = sg.st === SLEEP || sg.st === NAP;
      add(5, sg.s, sg.e, asleepSeg ? BASAL_ASLEEP : BASAL_AWAKE);
      if (!asleepSeg) add(3, sg.s, sg.e, TRICKLE_KJ);
    }
    for (const b of p.bouts) {
      const len = b.e - b.s;
      if (len <= 0) continue;
      add(0, b.s, b.e, b.steps / len);
      if (b.spd > 0) add(1, b.s, b.e, b.spd / 1000);
      add(3, b.s, b.e, b.kj - TRICKLE_KJ);
      if (b.brisk) add(4, b.s, b.e, 1 / 60);
    }
    for (const f of p.flights) add(2, f.t, f.t + f.dur, f.floors / f.dur);
  }
  for (const row of out) {
    row[1] = convert("distance", units, row[1]!);
    row[3] = convert("energy", units, row[3]!);
    row[5] = convert("energy", units, row[5]!);
    for (let i = 0; i < row.length; i++) row[i] = Math.round(row[i]! * 1000) / 1000;
  }
  return out;
}

