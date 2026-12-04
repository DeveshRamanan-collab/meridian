/**
 * Metric states (Body screen) and offline Ask answers, built only from a week's facts so every
 * number shown can be traced to a citable fact. Shared by the real core and the mock through
 * `StatesSource`.
 */

import { betterDirection } from "../derive/catalog";
import { parseIsoWeek, shortDate } from "../util/format";
import { isoDate } from "../util/tz";
import { WEEK_FACT_BY_COLUMN } from "./defs";
import type { AskAnswer, AskDefinition, AskDelta, AskRequest, Fact, IsoWeek, MetricId, MetricState } from "../contracts/types";

/** What states and answers read: the real `Evidence` and the mock's evidence both provide it. */
export interface StatesSource {
  weekFacts(week: IsoWeek): { facts: Fact[] };
  weekMonday(week: IsoWeek): number;
  /** A metric's or day column's plain name. */
  labelOf(metric: MetricId): string;
}

/** The week fact that compares a metric or day column with your normal, if the week has one. */
function weekFactFor(facts: Fact[], metric: MetricId): Fact | undefined {
  return (
    facts.find((f) => f.comparison && (f.id.startsWith(`f:${metric}.week.median:`) || f.id.startsWith(`f:${metric}.week.total:`))) ??
    facts.find((f) => f.comparison && f.metric === metric)
  );
}

export function metricStates(ev: StatesSource, week: IsoWeek, metrics: MetricId[]): MetricState[] {
  const facts = ev.weekFacts(week).facts;
  const labelOf = (m: MetricId) => ev.labelOf(m);
  return metrics.map((metric) => {
    const f = weekFactFor(facts, metric);
    if (!f || !f.comparison) {
      return { metric, week, value: null, baseline: null, deviation: null, z: null, coverage: 0, label: `${labelOf(metric)}: not enough data this week`, factId: null };
    }
    const value = f.raw;
    const baseline = f.comparison.baselineRaw;
    const deviation = value !== null && baseline !== null ? value - baseline : null;
    const state: MetricState = {
      metric,
      week,
      value,
      baseline,
      deviation,
      z: f.comparison.z ?? null,
      coverage: f.coverage ?? 0,
      label: stateLabel(f, deviation),
      factId: f.id,
    };
    const better = betterDirection(metric);
    if (better && f.meaningful && deviation !== null && deviation !== 0) {
      state.verdict = (deviation > 0) === (better === "higher") ? "better" : "worse";
    }
    return state;
  });
}

/**
 * The unit words that follow a week fact's value and its change: " bpm" and " bpm", or for a
 * 0 to 10 rating " out of ten" and " points". Values whose format already carries the unit
 * (durations, clock times, kilometres) have none. From the fact's id, `f:<column>.week.<stat>:…`.
 */
function unitWords(f: Fact): { value: string; change: string } {
  const column = /^f:(.+?)\.week\.(?:median|total):/.exec(f.id)?.[1];
  const def = column === undefined ? undefined : WEEK_FACT_BY_COLUMN.get(column);
  if (!def) return { value: "", change: "" };
  return { value: def.unitWord, change: def.fmt === "rating" ? " points" : def.unitWord };
}

function stateLabel(f: Fact, deviation: number | null): string {
  const u = unitWords(f);
  const base = `${f.label} ${f.value}${u.value}`;
  if (deviation === null || !f.meaningful || !f.comparison?.delta) return `${base}, about your normal`;
  const size = f.comparison.delta.replace(/^[+−-]\s*/, "");
  const clock = WEEK_FACT_BY_COLUMN.get(/^f:(.+?)\.week\./.exec(f.id)?.[1] ?? "")?.fmt === "clock";
  const way = clock ? (deviation > 0 ? "later than" : "earlier than") : deviation > 0 ? "above" : "below";
  return `${base}, ${size}${u.change} ${way} your normal`;
}

// ───────────────────────────────────────────────────────────── ask

/** Words that point at a metric or day column, checked before labels. */
const WORDS: [RegExp, MetricId][] = [
  [/\bresting\b/i, "hr.resting"],
  [/\bhrv\b|variability/i, "hrv.night"],
  [/\bsleep|slept|asleep\b/i, "sleep.asleep"],
  [/\bsteps?\b|walk(ed|ing)?\b/i, "steps"],
  [/\bfog(gy)?\b/i, "log.fog"],
  [/\bweight\b/i, "weight"],
  [/\bworkouts?|exercise|training\b/i, "workout.count"],
  [/\bbreath(ing)?|respiratory\b/i, "resp.night"],
];

export interface AskPlan {
  answer: AskAnswer;
  deltas: AskDelta[];
}

/**
 * A deterministic answer from a week's facts, in the shape Fable's answers take. `model` names
 * who wrote it (absent when offline); `baselineDays` is the "your normal" window.
 */
export function planAnswer(ev: StatesSource, q: AskRequest, week: IsoWeek, ids: { answer: string; conversation: string }, now: number, o: { model: string; baselineDays: number }): AskPlan {
  const facts = ev.weekFacts(week).facts;
  const labelOf = (m: MetricId) => ev.labelOf(m);
  const asked = WORDS.filter(([re]) => re.test(q.question)).map(([, m]) => m);
  const metrics = asked.length ? [...new Set(asked)] : facts.filter((f) => f.meaningful && f.comparison).slice(0, 2).map((f) => f.metric!).filter(Boolean);
  const monday = ev.weekMonday(week);
  const definitions: AskDefinition[] = q.definitions?.length
    ? q.definitions
    : [
        { term: "this week", meaning: `${isoDate(monday)} to ${isoDate(monday + 6)}` },
        { term: "your normal", meaning: `the median of the ${o.baselineDays} days before the week` },
      ];
  const sentences: string[] = [];
  const cited: string[] = [];
  const charts: AskAnswer["charts"] = [];
  for (const m of metrics) {
    const f = weekFactFor(facts, m);
    if (!f || !f.comparison) {
      sentences.push(`There is not enough ${labelOf(m).toLowerCase()} data this week to compare with your normal.`);
      continue;
    }
    const where = f.meaningful ? (f.direction === "up" ? "higher than" : "lower than") : "about the same as";
    const u = unitWords(f).value;
    sentences.push(`${f.label} was ${f.value}${u} this week [${f.id}], ${where} your normal of ${f.comparison.baseline}${u}.`);
    cited.push(f.id);
    charts.push({ metric: m, from: isoDate(monday - o.baselineDays), to: isoDate(monday + 6), overlay: "baseline", step: f.comparison.per });
  }
  if (!sentences.length) sentences.push("Nothing changed enough this week to stand out from your normal.");
  const plain = metrics.length ? `Compare this week's ${metrics.map((m) => labelOf(m).toLowerCase()).join(" and ")} with your normal` : "List this week's meaningful changes";
  const body = sentences.join(" ");
  const answer: AskAnswer = {
    id: ids.answer,
    conversationId: ids.conversation,
    question: q.question,
    mode: q.mode ?? "fable",
    model: q.mode === "offline" ? undefined : o.model,
    body,
    ids: cited,
    queries: [{ plain, definitions }],
    charts,
    goTo: [{ label: `Open week ${parseIsoWeek(week)?.week ?? week} (${weekSpan(monday)})`, selection: { metrics } }],
    removed: [],
    fallback: false,
    createdAt: now,
  };
  if (answer.model === undefined) delete answer.model;
  const deltas: AskDelta[] = [
    { type: "status", text: "Reading this week's facts" },
    { type: "query", plain, definitions },
    ...sentences.map((text) => ({ type: "text" as const, text })),
    ...charts.map((chart) => ({ type: "chart" as const, chart })),
  ];
  return { answer, deltas };
}

/** "3–9 Aug" for the week starting on `monday`, or "28 Sep – 4 Oct" across a month's end. */
function weekSpan(monday: number): string {
  const a = shortDate(monday).split(" ");
  const b = shortDate(monday + 6).split(" ");
  return a[1] === b[1] ? `${a[0]}–${b[0]} ${b[1]}` : `${a.join(" ")} – ${b.join(" ")}`;
}
