/**
 * The mock's metric states (Body screen) and Ask answers, built only from its own week facts so
 * every number shown can be traced to a citable fact, as in the real core.
 */

import { betterDirection } from "../../derive/catalog";
import { isoDate } from "../../util/tz";
import type { AskAnswer, AskDefinition, AskDelta, AskRequest, Fact, IsoWeek, MetricId, MetricState } from "../types";
import { COLUMN_BY_ID, METRIC_BY_ID } from "./catalog";
import type { SnapView } from "./data";
import type { Evidence } from "./facts";

/** The week fact that compares a metric or day column with your normal, if the week has one. */
function weekFactFor(facts: Fact[], metric: MetricId): Fact | undefined {
  return (
    facts.find((f) => f.comparison && (f.id.startsWith(`f:${metric}.week.median:`) || f.id.startsWith(`f:${metric}.week.total:`))) ??
    facts.find((f) => f.comparison && f.metric === metric)
  );
}

const labelOf = (metric: MetricId) => COLUMN_BY_ID.get(metric)?.label ?? METRIC_BY_ID.get(metric)?.label ?? metric;

export function metricStates(ev: Evidence, week: IsoWeek, metrics: MetricId[], snap: SnapView): MetricState[] {
  const facts = ev.weekFacts(week, snap).facts;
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

function stateLabel(f: Fact, deviation: number | null): string {
  const base = `${f.label} ${f.value}`;
  if (deviation === null || !f.meaningful || !f.comparison?.delta) return `${base}, about your normal`;
  const size = f.comparison.delta.replace(/^[+−-]\s*/, "");
  return `${base}, ${size} ${deviation > 0 ? "above" : "below"} your normal`;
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

/** A deterministic answer from the latest week's facts, in the shape Fable's answers take. */
export function planAnswer(ev: Evidence, q: AskRequest, week: IsoWeek, snap: SnapView, ids: { answer: string; conversation: string }, now: number): AskPlan {
  const facts = ev.weekFacts(week, snap).facts;
  const asked = WORDS.filter(([re]) => re.test(q.question)).map(([, m]) => m);
  const metrics = asked.length ? [...new Set(asked)] : facts.filter((f) => f.meaningful && f.comparison).slice(0, 2).map((f) => f.metric!).filter(Boolean);
  const monday = ev.weekMonday(week);
  const definitions: AskDefinition[] = q.definitions?.length
    ? q.definitions
    : [
        { term: "this week", meaning: `${isoDate(monday)} to ${isoDate(monday + 6)}` },
        { term: "your normal", meaning: "the median of the 28 days before the week" },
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
    sentences.push(`${f.label} was ${f.value} this week [${f.id}], ${where} your normal of ${f.comparison.baseline}.`);
    cited.push(f.id);
    charts.push({ metric: m, from: isoDate(monday - 28), to: isoDate(monday + 6), overlay: "baseline", step: f.comparison.per });
  }
  if (!sentences.length) sentences.push("Nothing changed enough this week to stand out from your normal.");
  const plain = metrics.length ? `Compare this week's ${metrics.map((m) => labelOf(m).toLowerCase()).join(" and ")} with your normal` : "List this week's meaningful changes";
  const body = sentences.join(" ");
  const answer: AskAnswer = {
    id: ids.answer,
    conversationId: ids.conversation,
    question: q.question,
    mode: q.mode ?? "fable",
    model: q.mode === "offline" ? undefined : "mock",
    body,
    ids: cited,
    queries: [{ plain, definitions }],
    charts,
    goTo: [{ label: `Open ${week}`, selection: { metrics } }],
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
