/**
 * The day table (PLAN.md 17.4): one row per local day in the display zone, one column per daily
 * quantity. Empty cells are NaN: "no data" is never written as zero.
 *
 * Cumulative metrics are the sum of the day's resolved minutes. Discrete metrics reduce the
 * day's kept samples (mean, median, last, minimum or maximum, per the catalogue), each sample
 * placed on the day of its midpoint or, for overnight values, of its end. Sleep columns describe
 * the night that ends on that date (main plus split sleep; naps separately). Overnight vitals
 * are the medians of samples between sleep onset and final wake. Coverage columns say how much
 * of the day each domain recorded, so a low step count on a day the watch was off is visible as
 * missing data rather than as a quiet day.
 */

import type { DayColumnInfo, DayTable, MetricFamily, Maturity, CanonicalUnit, SnapshotId } from "../contracts/types";
import { isoDate } from "../util/tz";
import { DayClock } from "./clock";
import type { MetricDef } from "./catalog";
import type { MinuteSeries } from "./cumulative";
import type { Level } from "./pyramid";
import type { Samples } from "./samples";
import type { Session } from "./sleep";
import type { SourceRegistry } from "./sources";
import { workoutKind, type Workout } from "./workouts";

export interface DayInputMetric {
  def: MetricDef;
  samples: Samples;
  kept: Uint8Array | null;
  minutes: MinuteSeries | null;
  levels: Level[];
}

export interface DayInputs {
  snapshot: SnapshotId;
  zone: string;
  clock?: DayClock;
  firstDay: number;
  lastDay: number;
  metrics: Map<string, DayInputMetric>;
  sleep: Session[];
  workouts: Workout[];
  sources: SourceRegistry;
}

class Columns {
  readonly columns: Record<string, Float64Array> = {};
  readonly info: DayColumnInfo[] = [];

  constructor(readonly n: number) {}

  add(id: string, label: string, unit: CanonicalUnit, family: MetricFamily, maturity: Maturity): Float64Array {
    const existing = this.columns[id];
    if (existing) return existing;
    const col = new Float64Array(this.n).fill(NaN);
    this.columns[id] = col;
    this.info.push({ id, label, unit, family, maturity });
    return col;
  }
}

function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function reduce(values: number[], how: MetricDef["daily"]): number {
  if (values.length === 0) return NaN;
  switch (how) {
    case "sum":
      return values.reduce((a, b) => a + b, 0);
    case "mean":
      return values.reduce((a, b) => a + b, 0) / values.length;
    case "median":
      return median(values);
    case "last":
      return values[values.length - 1]!;
    case "min":
      return Math.min(...values);
    case "max":
      return Math.max(...values);
  }
}

/** Kept sample values of a discrete metric whose time falls in [from, to). */
function valuesBetween(m: DayInputMetric, from: number, to: number): number[] {
  const s = m.samples;
  const out: number[] = [];
  // Samples are sorted by start; overnight windows are short, so a binary search then a scan.
  let lo = 0;
  let hi = s.n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s.t0[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < s.n && s.t0[i]! < to; i++) if (!m.kept || m.kept[i]) out.push(s.v[i]!);
  return out;
}

export function buildDayTable(inp: DayInputs): DayTable {
  const nDays = Math.max(0, inp.lastDay - inp.firstDay + 1);
  const cols = new Columns(nDays);
  const cursor = inp.clock ?? new DayClock(inp.zone);
  const rowOf = (day: number) => {
    const r = day - inp.firstDay;
    return r >= 0 && r < nDays ? r : -1;
  };

  // Per-metric daily values.
  for (const m of inp.metrics.values()) {
    const d = m.def;
    if (d.kind === "cumulative" && m.minutes) {
      const col = cols.add(d.id, d.label, d.unit, d.family, d.maturity);
      const day = m.levels[2]!;
      for (let i = 0; i < day.n; i++) {
        const r = rowOf(day.key[i]!);
        if (r >= 0) col[r] = day.sum[i]!;
      }
    } else if (d.kind === "discrete") {
      const col = cols.add(d.id, d.label, d.unit, d.family, d.maturity);
      const byDay = new Map<number, { t: number; v: number }[]>();
      const s = m.samples;
      for (let i = 0; i < s.n; i++) {
        if (m.kept && !m.kept[i]) continue;
        const t = d.anchor === "end" ? s.t1[i]! : (s.t0[i]! + s.t1[i]!) / 2;
        const day = cursor.day(t);
        let list = byDay.get(day);
        if (!list) byDay.set(day, (list = []));
        list.push({ t, v: s.v[i]! });
      }
      for (const [day, list] of byDay) {
        const r = rowOf(day);
        if (r < 0) continue;
        list.sort((a, b) => a.t - b.t);
        col[r] = reduce(
          list.map((x) => x.v),
          d.daily,
        );
      }
      if (d.id === "hr") {
        const mn = cols.add("hr.min", "Lowest heart rate", "count/min", "heart", "recorded_event");
        const mx = cols.add("hr.max", "Highest heart rate", "count/min", "heart", "recorded_event");
        const cov = cols.add("cov.heart", "Heart-rate coverage (share of hours)", "none", "heart", "calculated");
        const day = m.levels[2]!;
        for (let i = 0; i < day.n; i++) {
          const r = rowOf(day.key[i]!);
          if (r < 0) continue;
          mn[r] = day.min[i]!;
          mx[r] = day.max[i]!;
        }
        hourCoverage(m.levels[1]!, cov, rowOf, cursor);
      }
    } else if (d.kind === "category" || d.kind === "interval") {
      categoryColumns(m, cols, rowOf, cursor);
    }
  }

  // Activity coverage and device mix from the step minutes.
  const steps = inp.metrics.get("steps");
  const energy = inp.metrics.get("energy.active");
  const activity = energy ?? steps;
  if (activity) {
    const cov = cols.add("cov.activity", "Activity coverage (share of hours)", "none", "activity", "calculated");
    hourCoverage(activity.levels[1]!, cov, rowOf, cursor);
  }
  if (steps?.minutes) {
    const mix = cols.add("mix.watch_steps", "Share of steps from a watch", "none", "activity", "calculated");
    const watchSteps = new Float64Array(nDays);
    const allSteps = new Float64Array(nDays);
    const isWatch = inp.sources.list.map((e) => e.category === "watch");
    const ms = steps.minutes;
    for (let k = 0; k < ms.n; k++) {
      const r = rowOf(cursor.day(ms.minute[k]! * 60));
      if (r < 0) continue;
      allSteps[r] += ms.value[k]!;
      if (isWatch[ms.winner[k]!]) watchSteps[r] += ms.value[k]!;
    }
    for (let r = 0; r < nDays; r++) if (allSteps[r]! > 0) mix[r] = watchSteps[r]! / allSteps[r]!;
  }

  workoutColumns(inp, cols, rowOf, cursor);
  sleepColumns(inp, cols, rowOf);
  zeroEventCounts(inp, cols, nDays);

  // Coverage is a measurement: a day inside the range with nothing recorded has coverage 0.
  for (const info of cols.info) {
    if (!info.id.startsWith("cov.")) continue;
    const col = cols.columns[info.id]!;
    for (let r = 0; r < nDays; r++) if (!(col[r]! === col[r]!)) col[r] = 0;
  }

  const dates: string[] = [];
  for (let r = 0; r < nDays; r++) dates.push(isoDate(inp.firstDay + r));
  return { snapshot: inp.snapshot, dates, columns: cols.columns, info: cols.info };
}

/**
 * Event counts are 0, not "no data", on a day your devices were recording (D10): a day with
 * heart-rate or activity samples and no workout had no workout. Heart notifications need the
 * watch, so they count from heart-rate coverage alone. Days with nothing recorded stay NaN.
 */
function zeroEventCounts(inp: DayInputs, cols: Columns, nDays: number): void {
  const heart = cols.columns["cov.heart"];
  const activity = cols.columns["cov.activity"];
  const on = (c: Float64Array | undefined, r: number) => c !== undefined && c[r]! > 0;
  const ids: { id: string; heartOnly: boolean }[] = ["workout.count", "workout.min", "workout.kcal", "workout.strength.min", "workout.cardio.min"].map((id) => ({ id, heartOnly: false }));
  for (const m of inp.metrics.values()) {
    const d = m.def;
    if ((d.kind === "category" || d.kind === "interval") && d.id !== "sleep" && d.id !== "stand.hours") {
      ids.push({ id: d.id, heartOnly: d.family === "heart" });
    }
  }
  for (const { id, heartOnly } of ids) {
    const col = cols.columns[id];
    if (!col) continue;
    for (let r = 0; r < nDays; r++) {
      if (col[r]! === col[r]!) continue;
      if (on(heart, r) || (!heartOnly && on(activity, r))) col[r] = 0;
    }
  }
}

/** Share of the day's local hours that have at least one sample. */
function hourCoverage(hour: Level, col: Float64Array, rowOf: (d: number) => number, cursor: DayClock): void {
  const hoursWith = new Map<number, number>();
  for (let i = 0; i < hour.n; i++) {
    if (hour.count[i]! === 0) continue;
    const day = cursor.day(hour.start[i]!);
    hoursWith.set(day, (hoursWith.get(day) ?? 0) + 1);
  }
  for (const [day, h] of hoursWith) {
    const r = rowOf(day);
    if (r < 0) continue;
    const hours = cursor.dayLength(day) / 3600;
    col[r] = Math.min(1, h / hours);
  }
}

function categoryColumns(m: DayInputMetric, cols: Columns, rowOf: (d: number) => number, cursor: DayClock): void {
  const d = m.def;
  const s = m.samples;
  if (d.id === "sleep") return; // sessions, below
  if (d.id === "stand.hours") {
    const col = cols.add(d.id, d.label, "count", d.family, d.maturity);
    const stood = s.values.findIndex((v) => /Stood$/.test(v));
    for (let i = 0; i < s.n; i++) {
      const r = rowOf(cursor.day(s.t0[i]!));
      if (r < 0) continue;
      if (!(col[r]! === col[r]!)) col[r] = 0;
      if (s.cat[i] === stood) col[r]! += 1;
    }
    return;
  }
  if (d.kind === "interval") {
    const col = cols.add(d.id, d.label, "min", d.family, d.maturity);
    for (let i = 0; i < s.n; i++) {
      const r = rowOf(cursor.day((s.t0[i]! + s.t1[i]!) / 2));
      if (r < 0) continue;
      col[r] = (col[r]! === col[r]! ? col[r]! : 0) + (s.t1[i]! - s.t0[i]!) / 60;
    }
    return;
  }
  const col = cols.add(d.id, d.label, "count", d.family, d.maturity);
  for (let i = 0; i < s.n; i++) {
    const r = rowOf(cursor.day(s.t0[i]!));
    if (r < 0) continue;
    col[r] = (col[r]! === col[r]! ? col[r]! : 0) + 1;
  }
}

function workoutColumns(inp: DayInputs, cols: Columns, rowOf: (d: number) => number, cursor: DayClock): void {
  const count = cols.add("workout.count", "Workouts", "count", "workouts", "recorded_event");
  const minutes = cols.add("workout.min", "Workout minutes", "min", "workouts", "recorded_event");
  const kcal = cols.add("workout.kcal", "Workout active energy", "kcal", "workouts", "device_estimate");
  // By kind and by time of day, for Lab's questions ("late gym days"; NOTES LC2): minutes of
  // strength and cardio workouts, and when the day's last workout (and last strength workout)
  // ended, in minutes after midnight of the day it started (past 1440 after midnight).
  const strength = cols.add("workout.strength.min", "Strength workout minutes", "min", "workouts", "recorded_event");
  const cardio = cols.add("workout.cardio.min", "Cardio workout minutes", "min", "workouts", "recorded_event");
  const end = cols.add("workout.end", "Last workout ended", "clock", "workouts", "recorded_event");
  const strengthEnd = cols.add("workout.strength.end", "Last strength workout ended", "clock", "workouts", "recorded_event");
  const add = (col: Float64Array, r: number, v: number) => (col[r] = (col[r]! === col[r]! ? col[r]! : 0) + v);
  const later = (col: Float64Array, r: number, v: number) => (col[r] = col[r]! === col[r]! && col[r]! >= v ? col[r]! : v);
  for (const w of inp.workouts) {
    const day = cursor.day(w.start);
    const r = rowOf(day);
    if (r < 0) continue;
    add(count, r, 1);
    add(minutes, r, w.durationMin);
    if (w.energyKcal === w.energyKcal) add(kcal, r, w.energyKcal);
    // a day with a workout knows its minutes of each kind, even without other recordings
    const kind = workoutKind(w.activity);
    add(strength, r, kind === "strength" ? w.durationMin : 0);
    add(cardio, r, kind === "cardio" ? w.durationMin : 0);
    const ended = (cursor.day(w.end) - day) * 1440 + cursor.secondOfDay(w.end) / 60;
    later(end, r, ended);
    if (kind === "strength") later(strengthEnd, r, ended);
  }
  // Steps outside workouts (A29): resolved step minutes not inside any workout.
  const steps = inp.metrics.get("steps");
  if (!steps?.minutes || inp.workouts.length === 0) return;
  const col = cols.add("steps.nonworkout", "Steps outside workouts", "count", "activity", "recorded_event");
  const spans = inp.workouts.map((w) => [Math.floor(w.start / 60), Math.ceil(w.end / 60)] as const).sort((a, b) => a[0] - b[0]);
  let k = 0;
  const ms = steps.minutes;
  for (let i = 0; i < ms.n; i++) {
    const m = ms.minute[i]!;
    while (k < spans.length && spans[k]![1] <= m) k++;
    let inside = false;
    for (let j = k; j < spans.length && spans[j]![0] <= m; j++) {
      if (m < spans[j]![1]) {
        inside = true;
        break;
      }
    }
    const r = rowOf(cursor.day(m * 60));
    if (r < 0) continue;
    if (!(col[r]! === col[r]!)) col[r] = 0;
    if (!inside) col[r]! += ms.value[i]!;
  }
}

function sleepColumns(inp: DayInputs, cols: Columns, rowOf: (d: number) => number): void {
  const S = (id: string, label: string, unit: CanonicalUnit, maturity: Maturity = "device_estimate") => cols.add(id, label, unit, "sleep", maturity);
  const inbed = S("sleep.inbed", "Time in bed", "min");
  const asleep = S("sleep.asleep", "Time asleep", "min");
  const core = S("sleep.core", "Core sleep", "min");
  const deep = S("sleep.deep", "Deep sleep", "min");
  const rem = S("sleep.rem", "REM sleep", "min");
  const awake = S("sleep.awake", "Awake in bed", "min");
  const eff = S("sleep.efficiency", "Sleep efficiency", "none", "calculated");
  const onset = S("sleep.onset", "Sleep onset", "clock");
  const mid = S("sleep.midpoint", "Sleep midpoint", "clock", "calculated");
  const wake = S("sleep.wake", "Wake time", "clock");
  const waso = S("sleep.waso", "Awake after sleep onset", "min", "calculated");
  const wakes = S("sleep.awakenings", "Awakenings", "count", "calculated");
  const naps = S("sleep.naps", "Naps", "count");
  const napMin = S("sleep.nap_min", "Nap sleep", "min");
  const covSleep = S("cov.sleep", "Sleep recorded", "none", "calculated");
  const hrSleep = cols.add("hr.sleep", "Heart rate during sleep", "count/min", "heart", "recorded_event");
  const hrv = cols.add("hrv.night", "Overnight HRV (median)", "ms", "heart", "device_estimate");
  const hrvN = cols.add("hrv.night_count", "Overnight HRV readings", "count", "heart", "recorded_event");
  const resp = cols.add("resp.night", "Overnight respiratory rate", "count/min", "breathing", "device_estimate");
  const spo2 = cols.add("spo2.night", "Overnight blood oxygen", "%", "breathing", "device_estimate");

  const add = (col: Float64Array, r: number, v: number) => {
    if (!(v === v)) return;
    col[r] = (col[r]! === col[r]! ? col[r]! : 0) + v;
  };
  const night = new Map<number, Session[]>();
  for (const x of inp.sleep) {
    const r = rowOf(x.dayNumber);
    if (r < 0) continue;
    if (x.kind === "nap") {
      add(naps, r, 1);
      add(napMin, r, x.asleepMin);
      continue;
    }
    let list = night.get(r);
    if (!list) night.set(r, (list = []));
    list.push(x);
  }
  const hr = inp.metrics.get("hr");
  const hrvM = inp.metrics.get("hrv.sdnn");
  const respM = inp.metrics.get("resp");
  const spo2M = inp.metrics.get("spo2");
  for (const [r, list] of night) {
    const main = list.find((x) => x.kind === "main") ?? list[0]!;
    for (const x of list) {
      add(inbed, r, x.inBedMin);
      add(asleep, r, x.asleepMin);
      add(core, r, x.stagesMin.core ?? NaN);
      add(deep, r, x.stagesMin.deep ?? NaN);
      add(rem, r, x.stagesMin.rem ?? NaN);
      add(awake, r, x.stagesMin.awake ?? NaN);
      add(waso, r, x.wasoMin);
      add(wakes, r, x.awakenings);
    }
    eff[r] = inbed[r]! > 0 ? asleep[r]! / inbed[r]! : NaN;
    onset[r] = main.onsetClock;
    wake[r] = main.wakeClock;
    mid[r] = (main.onsetClock + main.wakeClock) / 2;
    covSleep[r] = 1;
    const windows = list.map((x) => [x.onset, x.wake] as const);
    const gather = (m: DayInputMetric | undefined) => (m ? windows.flatMap(([a, b]) => valuesBetween(m, a, b)) : []);
    hrSleep[r] = median(gather(hr));
    const h = gather(hrvM);
    hrv[r] = median(h);
    if (hrvM) hrvN[r] = h.length;
    resp[r] = median(gather(respM));
    spo2[r] = median(gather(spo2M));
  }
}
