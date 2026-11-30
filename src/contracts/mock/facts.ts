/**
 * Facts and evidence receipts (PLAN.md 20.1, 20.5), computed from the day table.
 *
 * Ids: week facts are `f:<column>.week.median:<IsoWeek>` (plus `.week.baseline`, `.week.delta`,
 * `.week.total` for sums), coverage facts `f:cov.sleep.week:<IsoWeek>`, association facts
 * `f:assoc.<name>:<IsoWeek>`, day facts `f:<column>.day:<IsoDate>`. A receipt id is the fact id
 * with `r:` in place of `f:`. Display strings are rounded exactly as shown; `raw` is the value
 * the day table reproduces.
 */
import type { CanonicalUnit, EvidenceReceipt, Fact, IsoDate, IsoWeek, Maturity } from "../types";
import { dayStartUtc, daysFromCivil, isoDate, isoWeekOf, parseIsoDate, weekdayOf, weekStartOf } from "../../util/tz";
import { MAD_TO_SD, mad, median } from "../../util/num";
import { COLUMN_BY_ID, SOURCES, VERSIONS } from "./catalog";
import type { DataStore, SnapView } from "./data";
import { snapKey } from "./data";
import { coreError, countWord, fixed, formatClock, formatDuration, groupThousands, isoWeekLabel, parseIsoWeek, shortDate, signed } from "./util";

export type Fmt = "duration" | "clock" | "pct" | "frac" | "int" | "dec1" | "temp" | "rating" | "km" | "ml";

export interface WeekFactDef {
  column: string;
  label: string;
  kind: Maturity;
  unit: CanonicalUnit;
  fmt: Fmt;
  floor: number;
  nightly: boolean;
  total?: boolean;
  minN: number;
  /** Phrases for the headline and card titles. */
  up: string;
  down: string;
  unitWord: string;
}

export const WEEK_FACTS: WeekFactDef[] = [
  { column: "sleep.asleep", label: "Time asleep", kind: "device_estimate", unit: "min", fmt: "duration", floor: 30, nightly: true, minN: 3, up: "nights were longer", down: "nights were shorter", unitWord: "" },
  { column: "sleep.onset", label: "Sleep onset", kind: "device_estimate", unit: "clock", fmt: "clock", floor: 25, nightly: true, minN: 3, up: "sleep shifted later", down: "sleep shifted earlier", unitWord: "" },
  { column: "sleep.wake", label: "Wake time", kind: "device_estimate", unit: "clock", fmt: "clock", floor: 25, nightly: true, minN: 3, up: "you woke later", down: "you woke earlier", unitWord: "" },
  { column: "sleep.efficiency", label: "Sleep efficiency", kind: "calculated", unit: "none", fmt: "frac", floor: 0.03, nightly: true, minN: 3, up: "sleep efficiency rose", down: "sleep efficiency fell", unitWord: "" },
  { column: "hrv.night", label: "Overnight HRV", kind: "device_estimate", unit: "ms", fmt: "int", floor: 8, nightly: true, minN: 3, up: "overnight HRV was higher", down: "overnight HRV was lower", unitWord: " ms" },
  { column: "resp.night", label: "Overnight respiratory rate", kind: "device_estimate", unit: "count/min", fmt: "dec1", floor: 0.6, nightly: true, minN: 3, up: "breathing rate at night rose", down: "breathing rate at night fell", unitWord: " breaths a minute" },
  { column: "temp.wrist", label: "Wrist temperature deviation", kind: "device_estimate", unit: "degC", fmt: "temp", floor: 0.3, nightly: true, minN: 3, up: "wrist temperature ran warmer", down: "wrist temperature ran cooler", unitWord: " °C" },
  { column: "hr.resting", label: "Resting heart rate", kind: "device_estimate", unit: "count/min", fmt: "int", floor: 2, nightly: false, minN: 3, up: "resting heart rate was higher", down: "resting heart rate was lower", unitWord: " bpm" },
  { column: "hr.walking", label: "Walking heart rate", kind: "device_estimate", unit: "count/min", fmt: "int", floor: 4, nightly: false, minN: 3, up: "walking heart rate was higher", down: "walking heart rate was lower", unitWord: " bpm" },
  { column: "steps", label: "Daily steps", kind: "device_estimate", unit: "count", fmt: "int", floor: 2500, nightly: false, minN: 3, up: "you walked more", down: "you walked less", unitWord: " steps" },
  { column: "distance", label: "Walking and running distance", kind: "device_estimate", unit: "m", fmt: "km", floor: 2000, nightly: false, minN: 3, up: "you covered more distance", down: "you covered less distance", unitWord: "" },
  { column: "exercise.min", label: "Exercise minutes", kind: "device_estimate", unit: "min", fmt: "int", floor: 15, nightly: false, minN: 3, up: "exercise minutes rose", down: "exercise minutes fell", unitWord: " minutes" },
  { column: "energy.active", label: "Active energy", kind: "device_estimate", unit: "kcal", fmt: "int", floor: 180, nightly: false, minN: 3, up: "active energy rose", down: "active energy fell", unitWord: " kcal" },
  { column: "daylight.min", label: "Time in daylight", kind: "device_estimate", unit: "min", fmt: "int", floor: 30, nightly: false, minN: 3, up: "you spent more time in daylight", down: "you spent less time in daylight", unitWord: " minutes" },
  { column: "log.fog", label: "Afternoon fog", kind: "recorded_event", unit: "score", fmt: "rating", floor: 1.5, nightly: false, minN: 3, up: "afternoon fog was higher", down: "afternoon fog was lower", unitWord: " out of ten" },
  { column: "log.energy", label: "Energy rating", kind: "recorded_event", unit: "score", fmt: "rating", floor: 1.5, nightly: false, minN: 3, up: "energy ratings rose", down: "energy ratings fell", unitWord: " out of ten" },
  { column: "weight", label: "Weight", kind: "device_estimate", unit: "kg", fmt: "dec1", floor: 0.8, nightly: false, minN: 2, up: "weight was higher", down: "weight was lower", unitWord: " kg" },
  { column: "bodyfat", label: "Body fat", kind: "device_estimate", unit: "%", fmt: "dec1", floor: 1, nightly: false, minN: 2, up: "body fat read higher", down: "body fat read lower", unitWord: "%" },
  { column: "vo2max", label: "Cardio fitness (VO2 max)", kind: "device_estimate", unit: "mL/(kg·min)", fmt: "dec1", floor: 2, nightly: false, minN: 1, up: "cardio fitness rose", down: "cardio fitness fell", unitWord: "" },
  { column: "spo2", label: "Blood oxygen", kind: "device_estimate", unit: "%", fmt: "dec1", floor: 1.5, nightly: false, minN: 3, up: "blood oxygen read higher", down: "blood oxygen read lower", unitWord: "%" },
  { column: "water", label: "Water", kind: "recorded_event", unit: "mL", fmt: "ml", floor: 700, nightly: false, minN: 3, up: "you drank more water", down: "you drank less water", unitWord: "" },
  { column: "workout.count", label: "Workouts", kind: "exact_arithmetic", unit: "count", fmt: "int", floor: 3, nightly: false, total: true, minN: 0, up: "training rose", down: "training dropped", unitWord: "" },
];

const WEEK_FACT_BY_COLUMN = new Map(WEEK_FACTS.map((d) => [d.column, d]));

/** Day facts: one per column per date, where the value exists. */
const DAY_FACT_COLUMNS = ["sleep.asleep", "sleep.onset", "sleep.wake", "sleep.efficiency", "hrv.night", "hr.resting", "steps", "exercise.min", "energy.active", "log.fog", "log.energy", "workout.count"];

/** Headline-eligible week facts, most interesting first. */
const HEADLINE_COLUMNS = ["sleep.onset", "sleep.asleep", "log.fog", "hr.resting", "hrv.night", "steps", "exercise.min", "workout.count", "log.energy", "temp.wrist", "weight", "daylight.min"];

export const SHORT_NIGHT_MIN = 390;
const ASSOC_DAYS = 120;
const THIN = 0.6;

export function format(fmt: Fmt, v: number): string {
  switch (fmt) {
    case "duration":
      return formatDuration(v);
    case "clock":
      return formatClock(v);
    case "pct":
      return `${Math.round(v)}%`;
    case "frac":
      return `${Math.round(v * 100)}%`;
    case "int":
      return groupThousands(v);
    case "dec1":
      return fixed(v, 1);
    case "temp":
      return signed(fixed(Math.abs(v), 2), Math.abs(v) < 0.005 ? 0 : v);
    case "rating": {
      const r = Math.round(v * 2) / 2;
      return Number.isInteger(r) ? String(r) : fixed(r, 1);
    }
    case "km":
      return `${fixed(v / 1000, 1)} km`;
    case "ml":
      return `${groupThousands(v)} mL`;
  }
}

export function formatDelta(fmt: Fmt, d: number): string {
  if (fmt === "duration" || fmt === "clock") return signed(formatDuration(d), Math.round(d));
  if (fmt === "pct") return signed(`${Math.abs(Math.round(d))} points`, Math.round(d));
  if (fmt === "frac") return signed(`${Math.abs(Math.round(d * 100))} points`, Math.round(d * 100));
  if (fmt === "temp") return signed(fixed(Math.abs(d), 2), Math.round(d * 100) === 0 ? 0 : d);
  const s = format(fmt, Math.abs(d));
  return signed(s, Number(s.replace(/[^\d.]/g, "")) === 0 ? 0 : d);
}

/** What a fact was computed from, for its receipt. */
export interface Recipe {
  words: string;
  symbols: string;
  column: string;
  days: number[]; // local day numbers in scope
  covColumn: string | null;
  exclusions: { reason: string; count: number }[];
  query: unknown;
  title: string;
}

export interface FactSet {
  facts: Fact[];
  byId: Map<string, Fact>;
  recipes: Map<string, Recipe>;
}

interface Table {
  d0: number;
  d1: number;
  cols: Record<string, Float64Array>;
}

export class Evidence {
  private table: { key: string; t: Table } | null = null;
  private readonly weekCache = new Map<string, FactSet>();
  private readonly dayCache = new Map<string, FactSet>();

  constructor(
    readonly data: DataStore,
    private readonly baselineDays: () => number,
  ) {}

  private cacheKey(snap: SnapView): string {
    return `${this.data.ctx().sig}|${snapKey(snap)}|${this.baselineDays()}|${this.data.logs.version}`;
  }

  /** The full day table for a snapshot (all columns), cached. */
  fullTable(snap: SnapView): Table {
    const key = this.cacheKey(snap);
    if (this.table && this.table.key === key) return this.table.t;
    const w = this.data.world;
    const d0 = w.firstDay;
    const d1 = w.lastDay;
    const cols = this.data.dayColumns(d0, d1, this.data.allColumnIds(), snap);
    const t = { d0, d1, cols };
    this.table = { key, t };
    this.weekCache.clear();
    this.dayCache.clear();
    return t;
  }

  /** Complete weeks with enough history for a baseline, newest first. */
  weeks(snap: SnapView): IsoWeek[] {
    const w = this.data.world;
    const z = this.data.zone();
    const out: IsoWeek[] = [];
    let m = weekStartOf(w.lastDay);
    for (; m >= w.firstDay + 21; m -= 7) {
      if (dayStartUtc(z, m + 7) > snap.end) continue;
      const iw = isoWeekOf(m);
      out.push(isoWeekLabel(iw.isoYear, iw.week));
    }
    return out;
  }

  weekMonday(week: IsoWeek): number {
    const p = parseIsoWeek(week);
    if (!p) throw coreError("invalid_query", `Not an ISO week: ${String(week)}`);
    // Monday of ISO week 1 is the Monday of the week containing 4 January
    const jan4 = daysFromCivil(p.year, 1, 4);
    const wd = weekdayOf(jan4);
    return jan4 - wd + (p.week - 1) * 7;
  }

  weekFacts(week: IsoWeek, snap: SnapView): FactSet {
    const key = `${this.cacheKey(snap)}|${week}`;
    const t = this.fullTable(snap);
    const hit = this.weekCache.get(key);
    if (hit) return hit;
    const monday = this.weekMonday(week);
    const z = this.data.zone();
    if (monday < t.d0 || dayStartUtc(z, monday + 7) > snap.end) throw coreError("not_found", `No complete data for ${week} in snapshot ${snap.id}.`);
    const set = this.buildWeek(week, monday, t, snap);
    this.weekCache.set(key, set);
    return set;
  }

  dayFacts(day: number, snap: SnapView): FactSet {
    const key = `${this.cacheKey(snap)}|${day}`;
    const t = this.fullTable(snap);
    const hit = this.dayCache.get(key);
    if (hit) return hit;
    const set: FactSet = { facts: [], byId: new Map(), recipes: new Map() };
    if (day >= t.d0 && day <= t.d1) {
      for (const column of DAY_FACT_COLUMNS) this.addDayFact(set, column, day, t, snap);
    }
    this.dayCache.set(key, set);
    return set;
  }

  /** Resolves any fact id; throws not_found. */
  fact(id: string, snap: SnapView): { fact: Fact; recipe: Recipe } {
    const m = /^f:(.+):([^:]+)$/.exec(id);
    if (!m) throw coreError("not_found", `No fact ${id}.`);
    const scope = m[2]!;
    let set: FactSet | null = null;
    if (/^\d{4}-W\d{2}$/.test(scope)) {
      try {
        set = this.weekFacts(scope, snap);
      } catch (e) {
        if ((e as { code?: string }).code === "invalid_query") throw coreError("not_found", `No fact ${id}.`);
        throw e;
      }
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(scope)) {
      set = this.dayFacts(parseIsoDate(scope), snap);
    }
    const f = set?.byId.get(id);
    if (!f) throw coreError("not_found", `No fact ${id} in snapshot ${snap.id}.`);
    return { fact: f, recipe: set!.recipes.get(id)! };
  }

  receipt(id: string, snap: SnapView): EvidenceReceipt {
    if (!id.startsWith("r:")) throw coreError("not_found", `No receipt ${id}.`);
    const { fact, recipe } = this.fact(`f:${id.slice(2)}`, snap);
    return this.buildReceipt(fact, recipe, snap);
  }

  // ───────────────────────────────────────────────────────── builders

  private base(snap: SnapView, method?: string, formula?: string) {
    return { snapshot: snap.id, versions: { ...VERSIONS, ...(method ? { method } : {}), ...(formula ? { formula } : {}) } };
  }

  private sourcesFor(column: string, days: number[], snap: SnapView): { label: string; records: number }[] {
    const c = COLUMN_BY_ID.get(column);
    if (!c) return [];
    if (c.how === "logs") return [{ label: "Your log", records: days.length }];
    if (c.how === "workouts") return [{ label: SOURCES[0]!.label, records: days.length }];
    const metric = c.metric;
    if (!metric || !days.length) return [];
    const lo = Math.min(...days);
    const hi = Math.max(...days);
    const aggs = this.data.dayAggs(lo, hi, snap);
    const counts = [0, 0, 0, 0];
    for (const d of days) {
      const g = aggs[d - lo]!.get(metric);
      if (g) for (let s = 0; s < 4; s++) counts[s]! += g.bySrc[s]!;
    }
    return SOURCES.filter((s) => counts[s.idx]! > 0).map((s) => ({ label: s.label, records: counts[s.idx]! }));
  }

  private covColumnFor(def: { nightly: boolean; column: string }): string | null {
    if (def.nightly) return "cov.sleep";
    const c = COLUMN_BY_ID.get(def.column);
    if (!c) return null;
    if (c.how === "logs" || c.how === "workouts") return null;
    const m = c.metric ?? "";
    if (m === "steps" || m === "distance") return "cov.activity";
    if (m === "weight" || m === "bodyfat" || m === "water") return null;
    return "cov.heart";
  }

  private buildWeek(week: IsoWeek, monday: number, t: Table, snap: SnapView): FactSet {
    const set: FactSet = { facts: [], byId: new Map(), recipes: new Map() };
    const B = this.baselineDays();
    const days = Array.from({ length: 7 }, (_, i) => monday + i);
    const range = `${shortDate(monday)} to ${shortDate(monday + 6)}`;
    const winFrom = monday - B;
    const winTo = monday - 1;
    const window = `${isoDate(winFrom)}..${isoDate(winTo)}`;
    const get = (col: string, d: number) => (d >= t.d0 && d <= t.d1 ? t.cols[col]![d - t.d0]! : NaN);
    const covOk = (d: number) => {
      const c = get("cov.sleep", d);
      return Number.isFinite(c) && c >= THIN;
    };

    // coverage facts
    let recorded = 0;
    let thin = 0;
    let missing = 0;
    for (const d of days) {
      if (covOk(d)) recorded++;
      else if (Number.isFinite(get("cov.sleep", d))) thin++;
      else missing++;
    }
    const covExcl = [
      ...(thin ? [{ reason: "thinly recorded (watch off for part of the night)", count: thin }] : []),
      ...(missing ? [{ reason: "not recorded", count: missing }] : []),
    ];
    this.push(set, {
      id: `f:cov.sleep.week:${week}`,
      label: "Nights with sleep recorded well",
      value: `${recorded} of 7`,
      raw: recorded,
      unit: "count",
      kind: "exact_arithmetic",
      n: { nights: recorded, of: 7 },
      coverage: recorded / 7,
      sources: [SOURCES[0]!.label, SOURCES[1]!.label],
      exclusions: covExcl.map((e) => `${e.count} ${e.count === 1 ? "night" : "nights"} ${e.reason}`),
      ...this.base(snap, "coverage@1"),
      receipt: `r:cov.sleep.week:${week}`,
      scope: { week },
      metric: "sleep.asleep",
    }, { words: `The number of nights ending ${range} whose watch sleep data covers at least 60% of the time in bed.`, symbols: "Σ_n [cov(n) ≥ 0.6]", column: "cov.sleep", days, covColumn: "cov.sleep", exclusions: covExcl, query: { mq: 1, op: "count_days", column: "cov.sleep", where: ">= 0.6", from: isoDate(monday), to: isoDate(monday + 6) }, title: `Nights recorded well, ${week}` });
    for (const [col, label, cov] of [["cov.heart", "Days with heart data for most of the day", "cov.heart"], ["log.fog", "Days with a fog rating", null]] as const) {
      let n = 0;
      for (const d of days) {
        const v = get(col, d);
        if (cov ? v >= THIN : Number.isFinite(v)) n++;
      }
      const id = col === "log.fog" ? `f:cov.log.fog.week:${week}` : `f:cov.heart.week:${week}`;
      this.push(set, {
        id,
        label,
        value: `${n} of 7`,
        raw: n,
        unit: "count",
        kind: "exact_arithmetic",
        n: { days: n, of: 7 },
        coverage: n / 7,
        sources: col === "log.fog" ? ["Your log"] : [SOURCES[0]!.label],
        exclusions: n < 7 ? [`${7 - n} ${7 - n === 1 ? "day" : "days"} without ${col === "log.fog" ? "a rating" : "enough watch wear"}`] : [],
        ...this.base(snap, "coverage@1"),
        receipt: `r:${id.slice(2)}`,
        scope: { week },
        metric: col === "log.fog" ? "log.fog" : "hr",
      }, { words: col === "log.fog" ? `The number of days from ${range} with an afternoon fog rating.` : `The number of days from ${range} on which the watch was worn for at least 60% of the day.`, symbols: "Σ_d [x(d) present]", column: col, days, covColumn: cov, exclusions: n < 7 ? [{ reason: col === "log.fog" ? "no rating" : "watch worn for less than 60% of the day", count: 7 - n }] : [], query: { mq: 1, op: "count_days", column: col, from: isoDate(monday), to: isoDate(monday + 6) }, title: `${label}, ${week}` });
    }

    // plan fact (the weekly training template: one session a day)
    this.push(set, {
      id: `f:plan.workouts.week:${week}`,
      label: "Workouts planned",
      value: "7",
      raw: 7,
      unit: "count",
      kind: "exact_arithmetic",
      n: { days: 7, of: 7 },
      coverage: 1,
      sources: ["Your plan"],
      exclusions: [],
      ...this.base(snap, "plan@1"),
      receipt: `r:plan.workouts.week:${week}`,
      scope: { week },
      metric: "workout.count",
    }, { words: "The number of sessions in your weekly training template (one a day).", symbols: "|template|", column: "workout.count", days, covColumn: null, exclusions: [], query: { mq: 1, op: "plan_count", week }, title: `Planned workouts, ${week}` });

    // metric week facts
    for (const def of WEEK_FACTS) {
      const vals: number[] = [];
      const used: number[] = [];
      let excludedThin = 0;
      let excludedMissing = 0;
      let excludedWear = 0;
      const covCol = this.covColumnFor(def);
      const usable = (d: number) => {
        const v = get(def.column, d);
        if (!Number.isFinite(v)) return { ok: false as const, why: "missing" as const };
        if (def.nightly && !covOk(d)) return { ok: false as const, why: "thin" as const };
        if (!def.nightly && covCol && !def.total) {
          const c = get(covCol, d);
          if (!(c >= 0.5)) return { ok: false as const, why: "wear" as const };
        }
        return { ok: true as const, v };
      };
      if (def.total) {
        let s = 0;
        for (const d of days) {
          const v = get(def.column, d);
          if (Number.isFinite(v)) {
            s += v;
            used.push(d);
          }
        }
        vals.push(s);
      } else {
        for (const d of days) {
          const u = usable(d);
          if (u.ok) {
            vals.push(u.v);
            used.push(d);
          } else if (u.why === "thin") excludedThin++;
          else if (u.why === "wear") excludedWear++;
          else excludedMissing++;
        }
      }
      if (!def.total && vals.length < Math.max(1, def.minN)) continue;
      const value = def.total ? vals[0]! : median(vals);
      // baseline over the previous B days
      const bvals: number[] = [];
      if (def.total) {
        for (let k = 1; k <= Math.round(B / 7); k++) {
          let s = 0;
          let any = false;
          for (let i = 0; i < 7; i++) {
            const v = get(def.column, monday - 7 * k + i);
            if (Number.isFinite(v)) {
              s += v;
              any = true;
            }
          }
          if (any) bvals.push(s);
        }
      } else {
        for (let d = winFrom; d <= winTo; d++) {
          const u = usable(d);
          if (u.ok) bvals.push(u.v);
        }
      }
      const unitDays = def.nightly ? "nights" : "days";
      const excl: { reason: string; count: number }[] = [];
      if (excludedThin) excl.push({ reason: "thinly recorded (watch off for part of the night)", count: excludedThin });
      if (excludedWear) excl.push({ reason: "watch worn for less than half the day", count: excludedWear });
      if (excludedMissing) excl.push({ reason: def.nightly ? "not recorded" : "no value", count: excludedMissing });
      const exclusions = excl.map((e) => `${e.count} ${e.count === 1 ? unitDays.slice(0, -1) : unitDays} ${e.reason}`);
      const srcs = this.sourcesFor(def.column, used, snap).map((s) => s.label);
      const n = def.nightly ? { nights: used.length, of: 7 } : { days: used.length, of: 7 };
      const hasBaseline = bvals.length >= (def.total ? 2 : Math.max(3, Math.round(B / 3)));
      const baseline = hasBaseline ? median(bvals) : NaN;
      const spread = hasBaseline ? mad(bvals, baseline) * MAD_TO_SD : NaN;
      const delta = value - baseline;
      const threshold = Math.max(Number.isFinite(spread) ? 0.5 * spread : 0, def.floor);
      const meaningful = hasBaseline && Math.abs(delta) >= threshold && (def.total || used.length >= def.minN);
      const direction: Fact["direction"] = meaningful ? (delta > 0 ? "up" : "down") : "flat";
      const suffix = def.total ? "week.total" : "week.median";
      const id = `f:${def.column}.${suffix}:${week}`;
      const rule = def.total ? `median of the previous ${Math.round(B / 7)} weekly totals` : `median of previous ${B} days`;
      const fact: Fact = {
        id,
        label: def.total ? `${def.label}, weekly total` : `${def.label}, weekly median`,
        value: format(def.fmt, value),
        raw: value,
        unit: def.unit,
        kind: def.kind,
        n,
        coverage: used.length / 7,
        sources: srcs,
        exclusions,
        ...this.base(snap, def.total ? "sum@1" : "baseline-robust@1", `${def.column}.${suffix}@1`),
        receipt: `r:${def.column}.${suffix}:${week}`,
        scope: { week },
        metric: def.column,
        meaningful,
        direction,
      };
      if (hasBaseline) {
        fact.comparison = {
          baseline: format(def.fmt, baseline),
          baselineRaw: baseline,
          per: def.total ? "week" : "day",
          window,
          rule,
          delta: formatDelta(def.fmt, delta),
          z: spread > 0 ? Math.round((delta / spread) * 100) / 100 : 0,
        };
      }
      const words = def.total
        ? `The number of ${def.label.toLowerCase()} recorded from ${range}.`
        : `The median of the ${used.length} ${def.nightly ? "nightly" : "daily"} values of ${def.label.toLowerCase()} for ${def.nightly ? "nights ending" : "days"} ${range}${def.nightly ? ", leaving out nights recorded for less than 60% of the time in bed" : ""}.`;
      this.push(set, fact, {
        words,
        symbols: def.total ? "Σ_{d ∈ W} x(d)" : "median{ x(d) : d ∈ W, cov(d) ≥ 0.6 }",
        column: def.column,
        days: used,
        covColumn: covCol,
        exclusions: excl,
        query: { mq: 1, op: def.total ? "week_total" : "week_median", column: def.column, from: isoDate(monday), to: isoDate(monday + 6), exclude: def.nightly ? { "cov.sleep": "< 0.6" } : covCol && !def.total ? { [covCol]: "< 0.5" } : {} },
        title: `${fact.label}, ${week}`,
      });
      if (hasBaseline) {
        const bDays: number[] = [];
        for (let d = winFrom; d <= winTo; d++) bDays.push(d);
        this.push(set, {
          id: `f:${def.column}.week.baseline:${week}`,
          label: `${def.label}, your usual (${rule})`,
          value: format(def.fmt, baseline),
          raw: baseline,
          unit: def.unit,
          kind: "calculated",
          n: def.nightly ? { nights: bvals.length, of: B } : { days: def.total ? bvals.length * 7 : bvals.length, of: B },
          coverage: def.total ? 1 : bvals.length / B,
          sources: srcs,
          exclusions: [],
          ...this.base(snap, "baseline-robust@1", `${def.column}.baseline@1`),
          receipt: `r:${def.column}.week.baseline:${week}`,
          scope: { week, range: { start: dayStartUtc(this.data.zone(), winFrom), end: dayStartUtc(this.data.zone(), winTo + 1) } },
          metric: def.column,
        }, { words: `The ${rule} before ${week} (${window}), with a spread of 1.4826 times the median absolute deviation.`, symbols: "median{ x(d) : d ∈ [W − B, W) }", column: def.column, days: bDays, covColumn: covCol, exclusions: [], query: { mq: 1, op: "baseline", column: def.column, from: isoDate(winFrom), to: isoDate(winTo), method: "median_mad" }, title: `Baseline for ${def.label.toLowerCase()}, ${week}` });
        this.push(set, {
          id: `f:${def.column}.week.delta:${week}`,
          label: `${def.label}, change against your usual`,
          value: formatDelta(def.fmt, delta),
          raw: delta,
          unit: def.unit === "clock" ? "min" : def.unit,
          kind: "calculated",
          n,
          coverage: used.length / 7,
          sources: srcs,
          exclusions,
          ...this.base(snap, "baseline-robust@1", `${def.column}.delta@1`),
          receipt: `r:${def.column}.week.delta:${week}`,
          scope: { week },
          metric: def.column,
          meaningful,
          direction,
        }, { words: `The week's value minus the baseline (${rule}). A change is meaningful when it is at least ${format(def.fmt === "clock" ? "duration" : def.fmt, threshold)} (the larger of half a baseline spread and a fixed floor).`, symbols: "x̃_W − x̃_B", column: def.column, days: used, covColumn: covCol, exclusions: excl, query: { mq: 1, op: "delta", column: def.column, week, baselineDays: B }, title: `Change in ${def.label.toLowerCase()}, ${week}` });
      }
    }

    // associations over the last 120 days ending on this week's Sunday
    const aFrom = monday + 6 - ASSOC_DAYS + 1;
    const aTo = monday + 6;
    const aDays: number[] = [];
    for (let d = Math.max(t.d0, aFrom); d <= aTo; d++) aDays.push(d);
    const fogShort: number[] = [];
    const fogOther: number[] = [];
    const hrvAfter: number[] = [];
    const hrvOther: number[] = [];
    for (const d of aDays) {
      const sl = get("sleep.asleep", d);
      const fog = get("log.fog", d);
      if (covOk(d) && Number.isFinite(sl) && Number.isFinite(fog)) (sl < SHORT_NIGHT_MIN ? fogShort : fogOther).push(fog);
      const hrv = get("hrv.night", d);
      const alc = get("log.alcohol", d - 1);
      if (covOk(d) && Number.isFinite(hrv) && Number.isFinite(alc)) (alc > 0 ? hrvAfter : hrvOther).push(hrv);
    }
    const assocRange = `${shortDate(aDays[0] ?? aFrom)} to ${shortDate(aTo)}`;
    const aq = (op: string) => ({ mq: 1, op, from: isoDate(aDays[0] ?? aFrom), to: isoDate(aTo) });
    if (fogShort.length >= 3 && fogOther.length >= 3) {
      const ms = median(fogShort);
      const mo = median(fogOther);
      const common = { unit: "score" as CanonicalUnit, sources: ["Your log", SOURCES[0]!.label], ...this.base(snap, "groups-median@1"), scope: { week }, metric: "log.fog" };
      this.push(set, { id: `f:assoc.short_sleep.threshold:${week}`, label: "Short night threshold", value: formatDuration(SHORT_NIGHT_MIN), raw: SHORT_NIGHT_MIN, kind: "exact_arithmetic", n: {}, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.threshold:${week}`, ...common, unit: "min" }, { words: "Nights with less than this much time asleep count as short.", symbols: "τ = 390 min", column: "sleep.asleep", days: [], covColumn: null, exclusions: [], query: { mq: 1, op: "constant", name: "short_night_min", value: SHORT_NIGHT_MIN }, title: "Short night threshold" });
      this.push(set, { id: `f:assoc.short_sleep.fog.short:${week}`, label: "Afternoon fog after short nights (median)", value: format("rating", ms), raw: ms, kind: "association", n: { days: fogShort.length }, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.fog.short:${week}`, ...common }, { words: `The median afternoon fog rating on days whose night was under 6 h 30 min asleep, ${assocRange}.`, symbols: "median{ fog(d) : asleep(d) < τ }", column: "log.fog", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_short"), title: `Fog after short nights, ${week}` });
      this.push(set, { id: `f:assoc.short_sleep.fog.other:${week}`, label: "Afternoon fog after other nights (median)", value: format("rating", mo), raw: mo, kind: "association", n: { days: fogOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.fog.other:${week}`, ...common }, { words: `The median afternoon fog rating on days whose night was at least 6 h 30 min asleep, ${assocRange}.`, symbols: "median{ fog(d) : asleep(d) ≥ τ }", column: "log.fog", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_other"), title: `Fog after other nights, ${week}` });
      this.push(set, { id: `f:assoc.short_sleep.fog:${week}`, label: "Difference in afternoon fog after short nights", value: formatDelta("rating", ms - mo), raw: ms - mo, kind: "association", n: { days: fogShort.length + fogOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.fog:${week}`, ...common }, { words: `Median fog after short nights minus median fog after other nights, ${assocRange}. An association, not a cause.`, symbols: "m_short − m_other", column: "log.fog", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_difference"), title: `Short nights and fog, ${week}` });
    }
    if (hrvAfter.length >= 3 && hrvOther.length >= 3) {
      const ma = median(hrvAfter);
      const mo = median(hrvOther);
      const common = { unit: "ms" as CanonicalUnit, sources: [SOURCES[0]!.label, "Your log"], ...this.base(snap, "groups-median@1"), scope: { week }, metric: "hrv.night" };
      this.push(set, { id: `f:assoc.alcohol.hrv.after:${week}`, label: "Overnight HRV after evenings with alcohol (median)", value: format("int", ma), raw: ma, kind: "association", n: { nights: hrvAfter.length }, coverage: null, exclusions: [], receipt: `r:assoc.alcohol.hrv.after:${week}`, ...common }, { words: `The median overnight HRV for nights after an evening with an alcohol tag, ${assocRange}.`, symbols: "median{ hrv(n) : alcohol(n − 1) > 0 }", column: "hrv.night", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_alcohol"), title: `HRV after alcohol, ${week}` });
      this.push(set, { id: `f:assoc.alcohol.hrv.other:${week}`, label: "Overnight HRV after other evenings (median)", value: format("int", mo), raw: mo, kind: "association", n: { nights: hrvOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.alcohol.hrv.other:${week}`, ...common }, { words: `The median overnight HRV for nights after an evening without an alcohol tag, ${assocRange}.`, symbols: "median{ hrv(n) : alcohol(n − 1) = 0 }", column: "hrv.night", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_no_alcohol"), title: `HRV after other evenings, ${week}` });
      this.push(set, { id: `f:assoc.alcohol.hrv:${week}`, label: "Difference in overnight HRV after alcohol", value: formatDelta("int", ma - mo), raw: ma - mo, kind: "association", n: { nights: hrvAfter.length + hrvOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.alcohol.hrv:${week}`, ...common }, { words: `Median HRV after alcohol minus median HRV after other evenings, ${assocRange}. An association, not a cause.`, symbols: "m_alcohol − m_other", column: "hrv.night", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_difference"), title: `Alcohol and HRV, ${week}` });
    }

    // the week's day facts
    for (const d of days) {
      const ds = this.dayFacts(d, snap);
      for (const f of ds.facts) {
        set.facts.push(f);
        set.byId.set(f.id, f);
        set.recipes.set(f.id, ds.recipes.get(f.id)!);
      }
    }
    return set;
  }

  private addDayFact(set: FactSet, column: string, day: number, t: Table, snap: SnapView): void {
    const v = t.cols[column]![day - t.d0]!;
    if (!Number.isFinite(v)) return;
    const c = COLUMN_BY_ID.get(column)!;
    const def = WEEK_FACT_BY_COLUMN.get(column);
    const fmt: Fmt = def?.fmt ?? "int";
    const date: IsoDate = isoDate(day);
    const night = def?.nightly ?? column.startsWith("sleep.");
    const cov = this.covColumnFor({ nightly: night, column });
    const covV = cov ? t.cols[cov]![day - t.d0]! : 1;
    const thin = night && !(covV >= THIN);
    const id = `f:${column}.day:${date}`;
    this.push(set, {
      id,
      label: `${c.label}, ${night ? "night ending" : ""} ${shortDate(day)}`.replace("  ", " "),
      value: format(fmt, v),
      raw: v,
      unit: c.unit,
      kind: c.maturity,
      n: night ? { nights: 1, of: 1 } : { days: 1, of: 1 },
      coverage: Number.isFinite(covV) ? Math.round(covV * 100) / 100 : null,
      sources: this.sourcesFor(column, [day], snap).map((s) => s.label),
      exclusions: thin ? ["thinly recorded (watch off for part of the night)"] : [],
      ...this.base(snap, "day-table@1", `${column}.day@1`),
      receipt: `r:${column}.day:${date}`,
      scope: { date },
      metric: column,
    }, { words: `The day-table value of ${c.label.toLowerCase()} for ${night ? "the night ending" : ""} ${shortDate(day)}${night ? " under the wake-date rule" : ", a local day in your display zone"}.`, symbols: "x(d)", column, days: [day], covColumn: cov, exclusions: thin ? [{ reason: "thinly recorded", count: 1 }] : [], query: { mq: 1, op: "day_value", column, date }, title: `${c.label}, ${shortDate(day)}` });
  }

  private push(set: FactSet, f: Fact, r: Recipe): void {
    set.facts.push(f);
    set.byId.set(f.id, f);
    set.recipes.set(f.id, r);
  }

  buildReceipt(fact: Fact, recipe: Recipe, snap: SnapView): EvidenceReceipt {
    const t = this.fullTable(snap);
    const sources = this.sourcesFor(recipe.column, recipe.days, snap);
    const coverageByDay = recipe.days.map((d) => {
      const v = recipe.covColumn ? t.cols[recipe.covColumn]![d - t.d0]! : Number.isFinite(t.cols[recipe.column]?.[d - t.d0] ?? NaN) ? 1 : 0;
      return { date: isoDate(d), coverage: Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0 };
    });
    return {
      id: fact.receipt,
      factId: fact.id,
      title: recipe.title,
      formulaWords: recipe.words,
      formulaSymbols: recipe.symbols,
      sources,
      recordCount: sources.reduce((s, x) => s + x.records, 0),
      distinctDays: new Set(recipe.days).size,
      coverageByDay,
      exclusions: recipe.exclusions,
      snapshot: snap.id,
      versions: fact.versions,
      query: recipe.query,
    };
  }

  /** Recomputes a fact from scratch and compares the shown value. */
  reproduce(receiptId: string, snap: SnapView) {
    const before = this.receiptFact(receiptId, snap);
    this.table = null;
    this.weekCache.clear();
    this.dayCache.clear();
    const after = this.receiptFact(receiptId, snap);
    return { receipt: receiptId, identical: before.value === after.value && before.raw === after.raw, before: before.value, after: after.value };
  }

  private receiptFact(receiptId: string, snap: SnapView): Fact {
    if (!receiptId.startsWith("r:")) throw coreError("not_found", `No receipt ${receiptId}.`);
    return this.fact(`f:${receiptId.slice(2)}`, snap).fact;
  }

  headlineColumns(): string[] {
    return HEADLINE_COLUMNS;
  }

  weekDef(column: string): WeekFactDef | undefined {
    return WEEK_FACT_BY_COLUMN.get(column);
  }
}

export { countWord };
