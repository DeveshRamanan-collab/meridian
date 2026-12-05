/**
 * Running a Lab query (NOTES LC1): the engine method behind each tool, run through the core's own
 * engine so every result has a receipt, and the answer's frame around it: the window, coverage in
 * days and weeks, a plain reason when there is no answer, and sentences on the 12-hour clock.
 * Every number in the sentences comes from the engine's result.
 */
import type { MeridianCore } from "../contracts";
import type { EngineResult } from "../contracts/clients";
import type { CompareDaysGroup, CompareDaysResult, DayGroup, RelateParams, RelateResult } from "../contracts/engine";
import type { LabAnswer, LabAnswerBase, LabCoverage, LabTool, MeridianQuery, WorkbenchQuery, WorkbenchResult } from "../contracts/lab";
import type { MetricTrend } from "../contracts/forecast";
import type { IsoDate } from "../contracts/types";
import { isNightly } from "../engine/data";
import { num, plural } from "../engine/format";
import { timingWords } from "../engine/methods/relationships";
import { isoDate, parseIsoDate, weekStartOf } from "../util/tz";
import { afterNights, describeQuery, measureWhen, nameOf } from "./describe";
import { LAB_VERSION, queryKey, type LabSnap } from "./query";
import { labDelta, labValue, lowerName, rangeText, signedNum, windowWords } from "./words";

type Core = Pick<MeridianCore, "engine" | "forecasts">;

function upperFirst(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

function coverage(from: number, to: number, dates: Iterable<string>): LabCoverage {
  const days = new Set<string>();
  const weeks = new Set<number>();
  for (const d of dates) {
    const n = parseIsoDate(d);
    if (n < from || n > to || days.has(d)) continue;
    days.add(d);
    weeks.add(weekStartOf(n));
  }
  const ofDays = Math.max(0, to - from + 1);
  return { ofDays, days: days.size, weeks: weeks.size, share: ofDays ? Math.round((days.size / ofDays) * 1000) / 1000 : 0 };
}

function frame<T extends LabTool>(s: LabSnap, q: MeridianQuery<T>, window: { from: number; to: number }, cov: LabCoverage, receipts: string[], version: string, maturity: LabAnswerBase<T>["maturity"]): Omit<LabAnswerBase<T>, "withheld" | "lines"> {
  return {
    tool: q.tool as T,
    snapshot: s.snapshot,
    zone: s.zone,
    through: isoDate(s.through) as IsoDate,
    window: { from: isoDate(window.from) as IsoDate, to: isoDate(window.to) as IsoDate },
    coverage: cov,
    receipts,
    query: q,
    key: queryKey(q as MeridianQuery),
    description: describeQuery(s, q as MeridianQuery),
    maturity,
    version,
  };
}

function coverageLine(c: LabCoverage): string {
  return `Based on ${plural(c.days, "day")} of the ${plural(c.ofDays, "day")} in the window, in ${plural(c.weeks, "week")}.`;
}

// ───────────────────────────────────────────────────────────── workbench

function plainGroup(g: DayGroup | undefined): boolean {
  return !g || (!g.where.length && !g.weekdays && !g.range && !g.otherwise);
}

/** "Overnight HRV the night after late gym days", "Resting heart rate since 1 Sep", "Steps" (every day). */
function subject(name: string, column: string, offset: number, g: DayGroup | undefined, label: string, first: DayGroup | undefined): string {
  const n = upperFirst(name);
  if (plainGroup(g)) return n;
  const when = measureWhen(column, offset, g, first);
  return `${n} ${when ? `${when} ` : ""}${lowerName(label)}`;
}

/** "that day", "that night", "the night after": when a missing value was due, for "had no X recorded …". */
function dueWords(column: string, offset: number, first: DayGroup | undefined): string {
  const when = measureWhen(column, offset, first, first);
  if (!when) return "";
  if (when === "on") return isNightly(column) ? "that night" : "that day";
  if (when === "after") return "that day";
  return when;
}

/** A difference on the interval's own scale: one smaller than the interval can resolve reads as zero. */
function onScale(d: number, low: number, high: number): number {
  const width = Math.abs(high - low);
  if (!(width > 0)) return d;
  const step = 10 ** Math.floor(Math.log10(width / 20));
  return Math.abs(d) < step / 2 ? 0 : d;
}

function workbenchLines(r: CompareDaysResult, p: WorkbenchQuery, s: LabSnap): string[] {
  const m = s.columns.get(p.measure.column);
  const name = m ? nameOf(m) : p.measure.column;
  const col = r.measure.column;
  const unit = r.measure.unit;
  const share = r.measure.stat === "share_above";
  const v = (x: number) => (share ? `${Math.round(Math.max(0, Math.min(1, x)) * 100)}%` : labValue(col, unit, x));
  const dv = (x: number) => (share ? `${x > 0 ? "+" : x < 0 ? "−" : ""}${num(Math.abs(x) * 100, 0)} percentage points` : labDelta(col, unit, x));
  const lines: string[] = [];
  // a group of nights counts nights; a span of dates counts its days
  const own = p.groups[0];
  const unitWord = afterNights(own) ? "night" : "day";
  const ranged = !!own?.range && !own.where.length && !own.weekdays;
  r.groups.forEach((g, i) => {
    if (!g.value) return;
    const iv = g.value;
    const range = iv.low !== iv.high ? ` (95% interval ${rangeText(v(iv.low), v(iv.high))})` : "";
    const who = subject(name, col, r.measure.offset, p.groups[i], g.label, p.groups[0]);
    const what = share
      ? `was above ${labValue(col, unit, r.measure.cut!)} on ${v(iv.estimate)} of ${plural(g.days, unitWord)}${range}, in ${plural(g.weeks, "week")}`
      : `${r.measure.stat === "median" ? "had a median of" : "averaged"} ${v(iv.estimate)}${range}, over ${plural(g.days, unitWord)} in ${plural(g.weeks, "week")}`;
    lines.push(`${who} ${what}.`);
  });
  const d = r.difference;
  if (d) {
    const clear = d.low > 0 || d.high < 0;
    lines.push(`The difference is ${dv(onScale(d.estimate, d.low, d.high))} (95% interval ${rangeText(dv(d.low), dv(d.high))})${clear ? "" : ", which could be no difference at all"}: an association, not a proven cause.`);
  }
  const mt = r.matched;
  if (mt) {
    if (mt.matchedDays) {
      const fd = (x: number) => labDelta(col, unit, x);
      lines.push(
        `Matched with similar days (the same weekday, close in date and alike the day before), the difference is ${fd(onScale(mt.difference.estimate, mt.difference.low, mt.difference.high))} (95% interval ${rangeText(fd(mt.difference.low), fd(mt.difference.high))}) over ${plural(mt.matchedDays, "day")}.`,
      );
    }
    if (mt.unmatched.length) lines.push(`${upperFirst(plural(mt.unmatched.length, "day"))} of the ${lowerName(r.groups[0]!.label)} found no similar day to compare with.`);
  }
  const missed = r.groups.filter((g) => g.missing);
  if (missed.length) {
    const total = missed.reduce((n, g) => n + g.missing, 0);
    const due = dueWords(col, r.measure.offset, p.groups[0]);
    const tail = `had no ${name} recorded${due ? ` ${due}` : ""}, so ${total === 1 ? "it is" : "they are"} left out.`;
    const of = (g: CompareDaysGroup) => (ranged ? `${plural(g.missing, "day")} ${lowerName(g.label)}` : `${g.missing} of the ${lowerName(g.label)}`);
    if (plainGroup(p.groups[0])) lines.push(`${upperFirst(plural(total, "day"))} ${tail}`);
    else if (missed.length === 1) lines.push(`${upperFirst(of(missed[0]!))} ${tail}`);
    else lines.push(`${upperFirst(plural(total, "day"))} ${tail.replace(/, so /, ` (${missed.map(of).join(" and ")}), so `)}`);
  }
  return lines;
}

/** Why a workbench question has no answer, or null. */
function workbenchWithheld(r: CompareDaysResult, p: WorkbenchQuery, s: LabSnap): string | null {
  const m = s.columns.get(p.measure.column);
  const name = m ? nameOf(m) : p.measure.column;
  const due = dueWords(p.measure.column, p.measure.offset, p.groups[0]);
  const recorded = due ? `recorded ${due.replace(/ (before|after)$/, " $1 them")}` : "recorded";
  const own = p.groups[0];
  const bare = plainGroup(own) || (!!own?.range && !own.where.length && !own.weekdays);
  const few = (g: CompareDaysGroup, need: string) => {
    const who = bare
      ? `${g.days === 0 ? "No days" : `Only ${plural(g.days, "day")}`}${plainGroup(own) ? "" : ` ${lowerName(g.label)}`}`
      : `${g.days === 0 ? "None" : `Only ${g.days}`} of the ${lowerName(g.label)}`;
    return `${who} ${g.days === 1 ? "has" : "have"} ${name} ${recorded}${g.days ? `, in ${plural(g.weeks, "week")}` : ""}; ${need}.`;
  };
  if (p.shape === "summary") return r.groups[0]!.value ? null : few(r.groups[0]!, "a summary needs at least 3 days");
  if (p.shape === "compare" && !r.difference) {
    const thin = r.groups.find((g) => g.thin) ?? r.groups[0]!;
    return few(thin, "a comparison needs at least 5 days in 3 different weeks");
  }
  return null;
}

export async function runWorkbench(core: Core, s: LabSnap, q: MeridianQuery<"workbench">): Promise<LabAnswer<"workbench">> {
  const p = q.params;
  const groups = p.groups.length ? p.groups : [{ label: "Every day", where: [] }];
  const params: Record<string, unknown> = { measure: p.measure, groups, from: p.window.from, to: p.window.to };
  if (p.matched) params.matched = true;
  const r = (await core.engine.run<CompareDaysResult>("compare_days", params, { snapshot: s.snapshot }).done) as EngineResult<CompareDaysResult>;
  let trend: MetricTrend | null = null;
  const from = Math.max(s.firstDay, parseIsoDate(p.window.from));
  const to = Math.min(s.through, parseIsoDate(p.window.to));
  let version = `${LAB_VERSION}+${r.version}`;
  if (p.shape === "trend") {
    const span = Math.max(28, Math.min(365, to - from + 1));
    const t = await core.forecasts.trends({ metrics: [p.measure.column], to: isoDate(to) as IsoDate, spanDays: span, horizonDays: 28, snapshot: s.snapshot });
    trend = t.items[0] ?? null;
    version += `+${t.version}`;
  }
  const dates = r.result.groups.flatMap((g) => g.points.map((x) => x.date));
  const cov = p.shape === "trend" && trend ? coverage(from, to, trend.points.map((x) => x.date)) : coverage(from, to, dates);
  const base = frame(s, q, { from, to }, cov, [r.id], version, p.shape === "trend" ? "calculated" : r.result.maturity);
  let withheld = workbenchWithheld(r.result, p, s);
  if (p.shape === "trend" && (!trend || !trend.points.length)) withheld = `There is no ${s.columns.get(p.measure.column) ? nameOf(s.columns.get(p.measure.column)!) : p.measure.column} recorded from ${windowWords(from, to)}.`;
  if (withheld) return { ...base, withheld, lines: [withheld], result: null };
  const result: WorkbenchResult = { ...r.result, shape: p.shape, trend };
  const lines = p.shape === "trend" ? [...(trend?.lines ?? []), ...workbenchLines(r.result, p, s).slice(0, p.groups.length)] : workbenchLines(r.result, p, s);
  lines.push(coverageLine(cov));
  return { ...base, withheld: null, lines, result };
}

// ───────────────────────────────────────────────────────────── relate

export async function runRelate(core: Core, s: LabSnap, q: MeridianQuery<"relate">): Promise<LabAnswer<"relate">> {
  const p = q.params as RelateParams;
  const r = (await core.engine.run<RelateResult>("relate", p as unknown as Record<string, unknown>, { snapshot: s.snapshot }).done) as EngineResult<RelateResult>;
  const res = r.result;
  const from = parseIsoDate(res.window.from);
  const to = parseIsoDate(res.window.to);
  const cov = coverage(from, to, res.points.map((x) => x.date));
  const base = frame(s, q, { from, to }, cov, [r.id], `${LAB_VERSION}+${r.version}`, "association");
  const cx = s.columns.get(p.x);
  const cy = s.columns.get(p.y);
  const nx = cx ? nameOf(cx) : p.x;
  const ny = cy ? nameOf(cy) : p.y;
  if (!res.comparisons.length) {
    const withheld = `There are too few days with both ${nx} and ${ny} from ${windowWords(from, to)} to compare them; it needs at least 28 such days.`;
    return { ...base, withheld, lines: [withheld], result: null };
  }
  const nameOfCol = (id: string) => (id === p.x ? nx : id === p.y ? ny : id);
  const lines: string[] = [];
  const lead = res.edges[0];
  if (lead) {
    const when = timingWords(isNightly(lead.x), isNightly(lead.y), lead.lag);
    lines.push(
      `${upperFirst(nameOfCol(lead.x))} went with ${lead.rho > 0 ? "more" : "less"} ${nameOfCol(lead.y)} ${when} (rank correlation ${signedNum(lead.rho)}, 95% interval ${signedNum(lead.low)} to ${signedNum(lead.high)}): an association, not a proven cause.`,
    );
    const md = lead.matched.difference;
    const unit = cy && lead.y === p.y ? cy.unit : cx && lead.y === p.x ? cx.unit : "none";
    lines.push(
      `On matched days (the same weekday, close in date), ${nameOfCol(lead.y)} differed by ${labDelta(lead.y, unit, md.estimate)} (95% interval ${rangeText(labDelta(lead.y, unit, md.low), labDelta(lead.y, unit, md.high))}) between days high and low in ${nameOfCol(lead.x)}, over ${plural(lead.matched.matchedDays, "day")}.`,
    );
    lines.push(lead.promotion);
    if (res.edges.length > 1) lines.push(`${upperFirst(plural(res.edges.length - 1, "other comparison"))} also ${res.edges.length === 2 ? "is a link" : "are links"}; the lag chart shows them all.`);
  } else {
    const strongest = [...res.comparisons].sort((a, b) => a.p - b.p)[0]!;
    lines.push(
      `No comparison between ${nx} and ${ny} cleared the check for false discoveries with matched-day support. The strongest had a rank correlation of ${signedNum(strongest.rho)} (q = ${num(strongest.q, 2)} across ${plural(res.comparisons.length, "comparison")}).`,
    );
    lines.push(res.promotion.words);
  }
  if (res.matched && res.matched.unmatched.length) lines.push(`${upperFirst(plural(res.matched.unmatched.length, "day"))} found no similar day to compare with.`);
  lines.push(coverageLine(cov));
  return { ...base, withheld: null, lines, result: res };
}
