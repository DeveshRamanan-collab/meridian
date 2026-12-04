/**
 * Facts and evidence receipts for the real core (PLAN.md 20.1, 20.5), computed from the day frame
 * (the derived day table plus your log columns). The rules are the ones the mock core follows
 * (src/evidence/defs.ts), so the interface sees the same kinds of facts from both.
 *
 * Ids: week facts are `f:<column>.week.median:<IsoWeek>` (plus `.week.baseline`, `.week.delta`,
 * `.week.total` for sums), coverage facts `f:cov.sleep.week:<IsoWeek>`, association facts
 * `f:assoc.<name>:<IsoWeek>`, day facts `f:<column>.day:<IsoDate>`. A receipt id is the fact id
 * with `r:` in place of `f:`. Display strings are rounded exactly as shown; `raw` is the value the
 * day table reproduces.
 *
 * Plain TypeScript, no DOM: it runs in the core worker and under Node for tests.
 */
import type { PlanVersusActual } from "../contracts/planner";
import type { CanonicalUnit, EvidenceReceipt, Fact, IsoWeek, SnapshotId, UtcSeconds, VersionStamps } from "../contracts/types";
import type { DayFrame } from "../engine/frame";
import { MAD_TO_SD, mad, median } from "../util/num";
import { coreError } from "../util/errors";
import { formatDuration, isoWeekLabel, parseIsoWeek, shortDate } from "../util/format";
import { dayStartUtc, daysFromCivil, isoDate, isoWeekOf, parseIsoDate, weekdayOf, weekStartOf } from "../util/tz";
import { ASSOC_DAYS, DAY_FACT_COLUMNS, format, formatDelta, SHORT_NIGHT_MIN, shownChange, THIN, WEEK_FACT_BY_COLUMN, WEEK_FACTS, type Fmt } from "./defs";

export interface SourceCount {
  label: string;
  records: number;
}

/** Everything the evidence system reads, for one snapshot. */
export interface EvidenceInput {
  snapshot: SnapshotId;
  /** Display zone: days and weeks are local to it. */
  zone: string;
  /** The export instant: a week counts only once it ended before this. */
  end: UtcSeconds;
  frame: DayFrame;
  /** Days in the "your normal" window (PLAN.md 19.1; 60 by default). */
  baselineDays: number;
  /** Importer and derive versions stamped on every fact. */
  versions: Pick<VersionStamps, "importer" | "derive">;
  /** Records behind a column on the given local days, per source, for receipts and fact sources. */
  sourcesFor(column: string, days: number[]): SourceCount[];
  /** Source labels named by the coverage facts (the watch, and the phone for sleep). */
  coverageSources: { sleep: string[]; heart: string[] };
  /** The weekly training template, when you have one. */
  plan?: { workoutsPerWeek: number } | null;
  /** Plan versus actual for the newest plan saved for a week, by week (PLAN.md 21.6, NOTES L12). */
  plans?: Map<IsoWeek, PlanWeekCheck>;
}

/** The counts the weekly facts take from plan versus actual for one saved plan. */
export interface PlanWeekCheck {
  saved: string;
  /** Planned nights recorded so far, those with a main sleep to compare, and those kept to the plan. */
  nights: { planned: number; compared: number; kept: number };
  /** Planned workouts on recorded days, and those done (as planned or at another time that day). */
  workouts: { planned: number; done: number };
  /** Each saved forecast outcome with a recorded value: days compared and days inside its range. */
  outcomes: { outcome: string; label: string; days: number; inside: number }[];
}

/** The weekly facts' counts from plan versus actual; the same counts its lines state. */
export function planWeekCheck(v: PlanVersusActual): PlanWeekCheck {
  const recorded = v.days.filter((d) => d.status === "recorded");
  const workouts = recorded.flatMap((d) => d.workouts).filter((m) => m.planned);
  return {
    saved: v.saved,
    nights: {
      planned: recorded.filter((d) => d.intended.night).length,
      compared: recorded.filter((d) => d.nightAsPlanned !== null).length,
      kept: recorded.filter((d) => d.nightAsPlanned === true).length,
    },
    workouts: { planned: workouts.length, done: workouts.filter((m) => m.status === "as_planned" || m.status === "moved").length },
    outcomes: v.outcomes.map((o) => ({ outcome: o.outcome, label: o.label.replace(/ \(0–10\)$/, "").replace(/ \(median\)$/, ""), days: o.days, inside: o.inside })),
  };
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

/**
 * The coverage column that decides whether a day's value counts (the mock follows the same map):
 * sleep and overnight values use the night's coverage, steps and distance the activity coverage,
 * logs, workouts and manual measurements none, and everything else heart-rate coverage.
 */
export function coverageColumnFor(column: string, nightly: boolean): string | null {
  if (nightly) return "cov.sleep";
  if (column.startsWith("log.") || column.startsWith("workout.")) return null;
  if (column === "steps" || column === "distance") return "cov.activity";
  if (column === "weight" || column === "bodyfat" || column === "water") return null;
  return "cov.heart";
}

export class Evidence {
  private readonly d0: number;
  private readonly d1: number;
  private readonly weekCache = new Map<string, FactSet>();
  private readonly dayCache = new Map<number, FactSet>();

  constructor(readonly input: EvidenceInput) {
    this.d0 = input.frame.firstDay;
    this.d1 = input.frame.firstDay + input.frame.dates.length - 1;
  }

  private get(col: string, d: number): number {
    const c = this.input.frame.columns[col];
    return c && d >= this.d0 && d <= this.d1 ? c[d - this.d0]! : NaN;
  }

  /** A day-table value, NaN when the column or the day is missing (for the briefing). */
  dayValue(column: string, day: number): number {
    return this.get(column, day);
  }

  get firstDay(): number {
    return this.d0;
  }

  private has(col: string): boolean {
    return this.input.frame.columns[col] !== undefined;
  }

  /** The day-table columns the facts read, the person's log columns ("log.fog") included. */
  columns(): string[] {
    return Object.keys(this.input.frame.columns);
  }

  /** Complete weeks with at least three weeks of history before them, newest first. */
  weeks(): IsoWeek[] {
    const out: IsoWeek[] = [];
    for (let m = weekStartOf(this.d1); m >= this.d0 + 21; m -= 7) {
      if (dayStartUtc(this.input.zone, m + 7) > this.input.end) continue;
      const iw = isoWeekOf(m);
      out.push(isoWeekLabel(iw.isoYear, iw.week));
    }
    return out;
  }

  weekMonday(week: IsoWeek): number {
    const p = parseIsoWeek(week);
    if (!p) throw coreError("invalid_query", `Not an ISO week: ${String(week)}`);
    const jan4 = daysFromCivil(p.year, 1, 4);
    return jan4 - weekdayOf(jan4) + (p.week - 1) * 7;
  }

  weekFacts(week: IsoWeek): FactSet {
    const hit = this.weekCache.get(week);
    if (hit) return hit;
    const monday = this.weekMonday(week);
    if (monday < this.d0 || dayStartUtc(this.input.zone, monday + 7) > this.input.end) {
      throw coreError("not_found", `No complete data for ${week} in snapshot ${this.input.snapshot}.`);
    }
    const set = this.buildWeek(week, monday);
    this.weekCache.set(week, set);
    return set;
  }

  dayFacts(day: number): FactSet {
    const hit = this.dayCache.get(day);
    if (hit) return hit;
    const set: FactSet = { facts: [], byId: new Map(), recipes: new Map() };
    if (day >= this.d0 && day <= this.d1) {
      for (const column of DAY_FACT_COLUMNS) if (this.has(column)) this.addDayFact(set, column, day);
    }
    this.dayCache.set(day, set);
    return set;
  }

  /** Resolves any fact id; throws not_found. */
  fact(id: string): { fact: Fact; recipe: Recipe } {
    const m = /^f:(.+):([^:]+)$/.exec(id);
    if (!m) throw coreError("not_found", `No fact ${id}.`);
    const scope = m[2]!;
    let set: FactSet | null = null;
    if (/^\d{4}-W\d{2}$/.test(scope)) {
      try {
        set = this.weekFacts(scope);
      } catch (e) {
        if ((e as { code?: string }).code === "invalid_query") throw coreError("not_found", `No fact ${id}.`);
        throw e;
      }
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(scope)) {
      set = this.dayFacts(parseIsoDate(scope));
    }
    const f = set?.byId.get(id);
    if (!f) throw coreError("not_found", `No fact ${id} in snapshot ${this.input.snapshot}.`);
    return { fact: f, recipe: set!.recipes.get(id)! };
  }

  receipt(id: string): EvidenceReceipt {
    if (!id.startsWith("r:")) throw coreError("not_found", `No receipt ${id}.`);
    const { fact, recipe } = this.fact(`f:${id.slice(2)}`);
    return this.buildReceipt(fact, recipe);
  }

  /**
   * Recomputes a fact from a freshly built input (re-reading the snapshot) and compares the shown
   * value and the raw value with this one's.
   */
  reproduce(receiptId: string, fresh: EvidenceInput): { receipt: string; identical: boolean; before: string; after: string } {
    if (!receiptId.startsWith("r:")) throw coreError("not_found", `No receipt ${receiptId}.`);
    const factId = `f:${receiptId.slice(2)}`;
    const before = this.fact(factId).fact;
    const after = new Evidence(fresh).fact(factId).fact;
    return { receipt: receiptId, identical: before.value === after.value && Object.is(before.raw, after.raw), before: before.value, after: after.value };
  }

  // ───────────────────────────────────────────────────────── builders

  private base(method?: string, formula?: string): Pick<Fact, "snapshot" | "versions"> {
    return { snapshot: this.input.snapshot, versions: { ...this.input.versions, ...(method ? { method } : {}), ...(formula ? { formula } : {}) } };
  }

  private sourcesFor(column: string, days: number[]): SourceCount[] {
    if (!days.length) return [];
    if (column.startsWith("log.")) return [{ label: "Your log", records: days.length }];
    return this.input.sourcesFor(column, days).filter((s) => s.records > 0);
  }

  private buildWeek(week: IsoWeek, monday: number): FactSet {
    const set: FactSet = { facts: [], byId: new Map(), recipes: new Map() };
    const B = this.input.baselineDays;
    const days = Array.from({ length: 7 }, (_, i) => monday + i);
    const range = `${shortDate(monday)} to ${shortDate(monday + 6)}`;
    const winFrom = monday - B;
    const winTo = monday - 1;
    const window = `${isoDate(winFrom)}..${isoDate(winTo)}`;
    const get = (col: string, d: number) => this.get(col, d);
    const covOk = (d: number) => get("cov.sleep", d) >= THIN;
    const cs = this.input.coverageSources;

    // coverage facts
    let recorded = 0;
    let thin = 0;
    let missing = 0;
    for (const d of days) {
      if (covOk(d)) recorded++;
      else if (Number.isFinite(get("cov.sleep", d)) && get("cov.sleep", d) > 0) thin++;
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
      sources: cs.sleep,
      exclusions: covExcl.map((e) => `${e.count} ${e.count === 1 ? "night" : "nights"} ${e.reason}`),
      ...this.base("coverage@1"),
      receipt: `r:cov.sleep.week:${week}`,
      scope: { week },
      metric: "sleep.asleep",
    }, { words: `The number of nights ending ${range} whose watch sleep data covers at least 60% of the time in bed.`, symbols: "Σ_n [cov(n) ≥ 0.6]", column: "cov.sleep", days, covColumn: "cov.sleep", exclusions: covExcl, query: { mq: 1, op: "count_days", column: "cov.sleep", where: ">= 0.6", from: isoDate(monday), to: isoDate(monday + 6) }, title: `Nights recorded well, ${week}` });

    for (const [col, label, cov] of [["cov.heart", "Days with heart data for most of the day", "cov.heart"], ["log.fog", "Days with a fog rating", null]] as const) {
      if (!this.has(col)) continue;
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
        sources: col === "log.fog" ? ["Your log"] : cs.heart,
        exclusions: n < 7 ? [`${7 - n} ${7 - n === 1 ? "day" : "days"} without ${col === "log.fog" ? "a rating" : "enough watch wear"}`] : [],
        ...this.base("coverage@1"),
        receipt: `r:${id.slice(2)}`,
        scope: { week },
        metric: col === "log.fog" ? "log.fog" : "hr",
      }, { words: col === "log.fog" ? `The number of days from ${range} with an afternoon fog rating.` : `The number of days from ${range} on which the watch was worn for at least 60% of the day.`, symbols: "Σ_d [x(d) present]", column: col, days, covColumn: cov, exclusions: n < 7 ? [{ reason: col === "log.fog" ? "no rating" : "watch worn for less than 60% of the day", count: 7 - n }] : [], query: { mq: 1, op: "count_days", column: col, from: isoDate(monday), to: isoDate(monday + 6) }, title: `${label}, ${week}` });
    }

    // plan fact, when there is a weekly training template
    const plan = this.input.plan;
    if (plan) {
      this.push(set, {
        id: `f:plan.workouts.week:${week}`,
        label: "Workouts planned",
        value: String(plan.workoutsPerWeek),
        raw: plan.workoutsPerWeek,
        unit: "count",
        kind: "exact_arithmetic",
        n: { days: 7, of: 7 },
        coverage: 1,
        sources: ["Your plan"],
        exclusions: [],
        ...this.base("plan@1"),
        receipt: `r:plan.workouts.week:${week}`,
        scope: { week },
        metric: "workout.count",
      }, { words: "The number of sessions in your weekly training template.", symbols: "|template|", column: "workout.count", days, covColumn: null, exclusions: [], query: { mq: 1, op: "plan_count", week }, title: `Planned workouts, ${week}` });
    }

    // plan versus actual, when you saved a plan for this week (NOTES L12)
    const pc = this.input.plans?.get(week);
    if (pc) this.addPlanFacts(set, week, days, pc);

    // metric week facts
    for (const def of WEEK_FACTS) {
      if (!this.has(def.column)) continue;
      const vals: number[] = [];
      const used: number[] = [];
      let excludedThin = 0;
      let excludedMissing = 0;
      let excludedWear = 0;
      const covCol = coverageColumnFor(def.column, def.nightly);
      const usable = (d: number) => {
        const v = get(def.column, d);
        if (!Number.isFinite(v)) return { ok: false as const, why: "missing" as const };
        if (def.nightly && !covOk(d)) return { ok: false as const, why: "thin" as const };
        if (!def.nightly && covCol && !def.total && this.has(covCol)) {
          if (!(get(covCol, d) >= 0.5)) return { ok: false as const, why: "wear" as const };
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
        if (!used.length) continue;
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
      // baseline over the previous B days (weekly totals: the previous B/7 weeks)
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
      const srcs = this.sourcesFor(def.column, used).map((s) => s.label);
      const n = def.nightly ? { nights: used.length, of: 7 } : { days: used.length, of: 7 };
      const hasBaseline = bvals.length >= (def.total ? 2 : Math.max(3, Math.round(B / 3)));
      const baseline = hasBaseline ? median(bvals) : NaN;
      const spread = hasBaseline ? mad(bvals, baseline) * MAD_TO_SD : NaN;
      const delta = value - baseline;
      // the change as written: the written week value minus the written usual one (NOTES V15)
      const written = hasBaseline ? shownChange(def.fmt, value, baseline) : NaN;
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
        // the catalogue's kind for a measured column, so a week fact and the metric's state agree
        kind: this.input.frame.info[def.column]?.maturity ?? def.kind,
        n,
        coverage: used.length / 7,
        sources: srcs,
        exclusions,
        ...this.base(def.total ? "sum@1" : "baseline-robust@1", `${def.column}.${suffix}@1`),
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
          delta: formatDelta(def.fmt, written),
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
          ...this.base("baseline-robust@1", `${def.column}.baseline@1`),
          receipt: `r:${def.column}.week.baseline:${week}`,
          scope: { week, range: { start: dayStartUtc(this.input.zone, winFrom), end: dayStartUtc(this.input.zone, winTo + 1) } },
          metric: def.column,
        }, { words: `The ${rule} before ${week} (${window}), with a spread of 1.4826 times the median absolute deviation.`, symbols: "median{ x(d) : d ∈ [W − B, W) }", column: def.column, days: bDays, covColumn: covCol, exclusions: [], query: { mq: 1, op: "baseline", column: def.column, from: isoDate(winFrom), to: isoDate(winTo), method: "median_mad" }, title: `Baseline for ${def.label.toLowerCase()}, ${week}` });
        this.push(set, {
          id: `f:${def.column}.week.delta:${week}`,
          label: `${def.label}, change against your usual`,
          value: formatDelta(def.fmt, written),
          raw: written,
          unit: def.unit === "clock" ? "min" : def.unit,
          kind: "calculated",
          n,
          coverage: used.length / 7,
          sources: srcs,
          exclusions,
          ...this.base("baseline-robust@1", `${def.column}.delta@1`),
          receipt: `r:${def.column}.week.delta:${week}`,
          scope: { week },
          metric: def.column,
          meaningful,
          direction,
        }, { words: `The week's value minus the baseline (${rule}), each as it is written. A change is meaningful when it is at least ${format(def.fmt === "clock" ? "duration" : def.fmt, threshold)} (the larger of half a baseline spread and a fixed floor).`, symbols: "x̃_W − x̃_B", column: def.column, days: used, covColumn: covCol, exclusions: excl, query: { mq: 1, op: "delta", column: def.column, week, baselineDays: B }, title: `Change in ${def.label.toLowerCase()}, ${week}` });
      }
    }

    this.addAssociations(set, week, monday);

    // the week's day facts
    for (const d of days) {
      const ds = this.dayFacts(d);
      for (const f of ds.facts) {
        set.facts.push(f);
        set.byId.set(f.id, f);
        set.recipes.set(f.id, ds.recipes.get(f.id)!);
      }
    }
    return set;
  }

  /** Two fixed associations over the 120 days ending on the week's Sunday: short nights and fog, alcohol and HRV. */
  private addAssociations(set: FactSet, week: IsoWeek, monday: number): void {
    const get = (col: string, d: number) => this.get(col, d);
    const covOk = (d: number) => get("cov.sleep", d) >= THIN;
    const aFrom = monday + 6 - ASSOC_DAYS + 1;
    const aTo = monday + 6;
    const aDays: number[] = [];
    for (let d = Math.max(this.d0, aFrom); d <= aTo; d++) aDays.push(d);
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
    const watch = this.input.coverageSources.sleep[0] ?? "Apple Watch";
    if (fogShort.length >= 3 && fogOther.length >= 3) {
      const ms = median(fogShort);
      const mo = median(fogOther);
      const common = { unit: "score" as CanonicalUnit, sources: ["Your log", watch], ...this.base("groups-median@1"), scope: { week }, metric: "log.fog" };
      this.push(set, { id: `f:assoc.short_sleep.threshold:${week}`, label: "Short night threshold", value: formatDuration(SHORT_NIGHT_MIN), raw: SHORT_NIGHT_MIN, kind: "exact_arithmetic", n: {}, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.threshold:${week}`, ...common, unit: "min" }, { words: "Nights with less than this much time asleep count as short.", symbols: "τ = 390 min", column: "sleep.asleep", days: [], covColumn: null, exclusions: [], query: { mq: 1, op: "constant", name: "short_night_min", value: SHORT_NIGHT_MIN }, title: "Short night threshold" });
      this.push(set, { id: `f:assoc.short_sleep.fog.short:${week}`, label: "Afternoon fog after short nights (median)", value: format("rating", ms), raw: ms, kind: "association", n: { days: fogShort.length }, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.fog.short:${week}`, ...common }, { words: `The median afternoon fog rating on days whose night was under 6 h 30 min asleep, ${assocRange}.`, symbols: "median{ fog(d) : asleep(d) < τ }", column: "log.fog", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_short"), title: `Fog after short nights, ${week}` });
      this.push(set, { id: `f:assoc.short_sleep.fog.other:${week}`, label: "Afternoon fog after other nights (median)", value: format("rating", mo), raw: mo, kind: "association", n: { days: fogOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.fog.other:${week}`, ...common }, { words: `The median afternoon fog rating on days whose night was at least 6 h 30 min asleep, ${assocRange}.`, symbols: "median{ fog(d) : asleep(d) ≥ τ }", column: "log.fog", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_other"), title: `Fog after other nights, ${week}` });
      this.push(set, { id: `f:assoc.short_sleep.fog:${week}`, label: "Difference in afternoon fog after short nights", value: formatDelta("rating", ms - mo), raw: ms - mo, kind: "association", n: { days: fogShort.length + fogOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.short_sleep.fog:${week}`, ...common }, { words: `Median fog after short nights minus median fog after other nights, ${assocRange}. An association, not a cause.`, symbols: "m_short − m_other", column: "log.fog", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_difference"), title: `Short nights and fog, ${week}` });
    }
    if (hrvAfter.length >= 3 && hrvOther.length >= 3) {
      const ma = median(hrvAfter);
      const mo = median(hrvOther);
      const common = { unit: "ms" as CanonicalUnit, sources: [watch, "Your log"], ...this.base("groups-median@1"), scope: { week }, metric: "hrv.night" };
      this.push(set, { id: `f:assoc.alcohol.hrv.after:${week}`, label: "Overnight HRV after evenings with alcohol (median)", value: format("int", ma), raw: ma, kind: "association", n: { nights: hrvAfter.length }, coverage: null, exclusions: [], receipt: `r:assoc.alcohol.hrv.after:${week}`, ...common }, { words: `The median overnight HRV for nights after an evening with an alcohol tag, ${assocRange}.`, symbols: "median{ hrv(n) : alcohol(n − 1) > 0 }", column: "hrv.night", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_alcohol"), title: `HRV after alcohol, ${week}` });
      this.push(set, { id: `f:assoc.alcohol.hrv.other:${week}`, label: "Overnight HRV after other evenings (median)", value: format("int", mo), raw: mo, kind: "association", n: { nights: hrvOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.alcohol.hrv.other:${week}`, ...common }, { words: `The median overnight HRV for nights after an evening without an alcohol tag, ${assocRange}.`, symbols: "median{ hrv(n) : alcohol(n − 1) = 0 }", column: "hrv.night", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_no_alcohol"), title: `HRV after other evenings, ${week}` });
      this.push(set, { id: `f:assoc.alcohol.hrv:${week}`, label: "Difference in overnight HRV after alcohol", value: formatDelta("int", ma - mo), raw: ma - mo, kind: "association", n: { nights: hrvAfter.length + hrvOther.length }, coverage: null, exclusions: [], receipt: `r:assoc.alcohol.hrv:${week}`, ...common }, { words: `Median HRV after alcohol minus median HRV after other evenings, ${assocRange}. An association, not a cause.`, symbols: "m_alcohol − m_other", column: "hrv.night", days: aDays, covColumn: "cov.sleep", exclusions: [], query: aq("group_median_difference"), title: `Alcohol and HRV, ${week}` });
    }
  }

  private addDayFact(set: FactSet, column: string, day: number): void {
    const v = this.get(column, day);
    if (!Number.isFinite(v)) return;
    const info = this.input.frame.info[column];
    const def = WEEK_FACT_BY_COLUMN.get(column);
    const fmt: Fmt = def?.fmt ?? "int";
    const label = def?.label ?? info?.label ?? column;
    const date = isoDate(day);
    const night = def?.nightly ?? column.startsWith("sleep.");
    const cov = coverageColumnFor(column, night);
    const covV = cov && this.has(cov) ? this.get(cov, day) : 1;
    const thin = night && !(covV >= THIN);
    const id = `f:${column}.day:${date}`;
    this.push(set, {
      id,
      label: `${label}, ${night ? "night ending" : ""} ${shortDate(day)}`.replace("  ", " "),
      value: format(fmt, v),
      raw: v,
      unit: def?.unit ?? info?.unit ?? "none",
      kind: info?.maturity ?? def?.kind ?? "calculated",
      n: night ? { nights: 1, of: 1 } : { days: 1, of: 1 },
      coverage: Number.isFinite(covV) ? Math.round(covV * 100) / 100 : null,
      sources: this.sourcesFor(column, [day]).map((s) => s.label),
      exclusions: thin ? ["thinly recorded (watch off for part of the night)"] : [],
      ...this.base("day-table@1", `${column}.day@1`),
      receipt: `r:${column}.day:${date}`,
      scope: { date },
      metric: column,
    }, { words: `The day-table value of ${label.toLowerCase()} for ${night ? "the night ending" : ""} ${shortDate(day)}${night ? " under the wake-date rule" : ", a local day in your display zone"}.`, symbols: "x(d)", column, days: [day], covColumn: cov, exclusions: thin ? [{ reason: "thinly recorded", count: 1 }] : [], query: { mq: 1, op: "day_value", column, date }, title: `${label}, ${shortDate(day)}` });
  }

  private addPlanFacts(set: FactSet, week: IsoWeek, days: number[], pc: PlanWeekCheck): void {
    const query = (part: string) => ({ mq: 1, op: "plan_versus_actual", saved: pc.saved, week, part });
    const common = { coverage: null, scope: { week }, ...this.base("plan-actual@1") };
    const { nights, workouts } = pc;
    if (nights.compared > 0) {
      const missing = nights.planned - nights.compared;
      this.push(set, {
        id: `f:plan.nights.kept:${week}`,
        label: "Nights kept to your saved plan",
        value: `${nights.kept} of ${nights.compared}`,
        raw: nights.kept,
        unit: "count",
        kind: "device_estimate",
        n: { nights: nights.compared, of: nights.planned },
        sources: ["Your saved plan", ...this.input.coverageSources.sleep],
        exclusions: missing ? [`${missing} planned ${missing === 1 ? "night" : "nights"} with no main sleep recorded`] : [],
        receipt: `r:plan.nights.kept:${week}`,
        ...common,
      }, { words: "The planned nights of the plan you saved for this week (the newest save) whose recorded lights-out and waking were both within 30 minutes of the plan, out of the planned nights with a main sleep recorded.", symbols: "Σ_n [|onset − planned| ≤ 30 min ∧ |wake − planned| ≤ 30 min]", column: "sleep.asleep", days, covColumn: "cov.sleep", exclusions: missing ? [{ reason: "no main sleep recorded", count: missing }] : [], query: query("nights"), title: `Nights kept to the saved plan, ${week}` });
    }
    if (workouts.planned > 0) {
      this.push(set, {
        id: `f:plan.workouts.done:${week}`,
        label: "Planned workouts done",
        value: `${workouts.done} of ${workouts.planned}`,
        raw: workouts.done,
        unit: "count",
        kind: "recorded_event",
        n: { samples: workouts.done, of: workouts.planned },
        sources: ["Your saved plan"],
        exclusions: [],
        receipt: `r:plan.workouts.done:${week}`,
        metric: "workout.count",
        ...common,
      }, { words: "The planned workouts of the plan you saved for this week that have a recorded workout on the same day, paired by the closest start (within 30 minutes is as planned, further is moved).", symbols: "Σ_w [a workout recorded on w's day]", column: "workout.count", days, covColumn: null, exclusions: [], query: query("workouts"), title: `Planned workouts done, ${week}` });
    }
    for (const o of pc.outcomes) {
      if (o.days <= 0) continue;
      this.push(set, {
        id: `f:plan.forecast.${o.outcome}:${week}`,
        label: `${o.label}: inside the saved forecast's range`,
        value: `${o.inside} of ${o.days}`,
        raw: o.inside,
        unit: "count",
        kind: "forecast",
        n: { days: o.days, of: 7 },
        sources: ["Your saved plan"],
        exclusions: [],
        receipt: `r:plan.forecast.${o.outcome}:${week}`,
        metric: o.outcome,
        ...common,
      }, { words: `The days of this week whose recorded ${o.label.toLowerCase()} fell inside the 80% range the forecast saved with the plan gave for that day, out of the days with both. The forecast is the one shown when the plan was saved, never recomputed.`, symbols: "Σ_d [low(d) ≤ actual(d) ≤ high(d)]", column: o.outcome, days, covColumn: null, exclusions: [], query: query(`forecast:${o.outcome}`), title: `${o.label} against the saved forecast, ${week}` });
    }
  }

  private push(set: FactSet, f: Fact, r: Recipe): void {
    set.facts.push(f);
    set.byId.set(f.id, f);
    set.recipes.set(f.id, r);
  }

  buildReceipt(fact: Fact, recipe: Recipe): EvidenceReceipt {
    const sources = this.sourcesFor(recipe.column, recipe.days);
    const coverageByDay = recipe.days.map((d) => {
      const v = recipe.covColumn && this.has(recipe.covColumn) ? this.get(recipe.covColumn, d) : Number.isFinite(this.get(recipe.column, d)) ? 1 : 0;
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
      snapshot: this.input.snapshot,
      versions: fact.versions,
      query: recipe.query,
    };
  }
}
