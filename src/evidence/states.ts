/**
 * Metric states (Body screen) and offline Ask answers, built only from a week's facts so every
 * number shown can be traced to a citable fact. Shared by the real core and the mock through
 * `StatesSource`.
 */

import { betterDirection } from "../derive/catalog";
import { namesOutOfBounds } from "../util/bounds";
import { lowerLabel, parseIsoWeek, shortDate } from "../util/format";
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

/**
 * A metric's or column's plain name. A vault without the column (no fog ratings yet) has no label
 * for it, and the source hands back the id; the week-fact table names it instead (NOTES V16).
 */
function nameOf(ev: StatesSource, m: MetricId): string {
  const label = ev.labelOf(m);
  return label && label !== m ? label : (WEEK_FACT_BY_COLUMN.get(m)?.label ?? label);
}

/** Whether a week fact's column is a clock time, which moves later or earlier, not up or down. */
function isClock(f: Fact): boolean {
  return WEEK_FACT_BY_COLUMN.get(/^f:(.+?)\.week\./.exec(f.id)?.[1] ?? "")?.fmt === "clock";
}

export function metricStates(ev: StatesSource, week: IsoWeek, metrics: MetricId[]): MetricState[] {
  const facts = ev.weekFacts(week).facts;
  const labelOf = (m: MetricId) => nameOf(ev, m);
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
  const way = isClock(f) ? (deviation > 0 ? "later than" : "earlier than") : deviation > 0 ? "above" : "below";
  return `${base}, ${size}${u.change} ${way} your normal`;
}

// ───────────────────────────────────────────────────────────── ask

/** Words that point at a metric or day column, checked before labels. */
const WORDS: [RegExp, MetricId][] = [
  [/\bresting\b/i, "hr.resting"],
  [/\bhrv\b|variability/i, "hrv.night"],
  [/\bsleep|slept|asleep\b/i, "sleep.asleep"],
  [/\bbed(time)?\b|\blights.out\b|\bonset\b|\b(fell|fall|falling) asleep\b|\b(go|goes|going|went) to sleep\b/i, "sleep.onset"],
  [/\bwake|\bwoke|\bwaking\b|\bg[eo]t up\b/i, "sleep.wake"],
  [/\bsteps?\b|walk(ed|ing)?\b/i, "steps"],
  [/\bfog(gy)?\b/i, "log.fog"],
  [/\bweigh(t|s|ed|ing)?\b/i, "weight"],
  [/\bworkouts?|exercise|training\b/i, "workout.count"],
  [/\bbreath(ing)?|respiratory\b/i, "resp.night"],
];

/** What offline Ask says when a question names a medicine, a supplement, a dose, alcohol or a drug. */
export const ASK_REFUSAL = "Meridian does not give advice on medicines, supplements, doses, alcohol or other drugs; those are for you and your doctor or pharmacist.";

/** What offline Ask says when no word in the question points at something it tracks. */
const UNMATCHED = "Offline, Meridian could not tell which measurement the question is about";
const UNDERSTOOD = "It understands questions that name sleep, bedtime, wake time, resting heart rate, HRV, breathing, steps, workouts, weight or fog.";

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
  const labelOf = (m: MetricId) => nameOf(ev, m);
  const asked = [...new Set(WORDS.filter(([re]) => re.test(q.question)).map(([, m]) => m))];
  const refused = namesOutOfBounds(q.question);
  // With nothing named, the week's two largest meaningful changes, by distance from normal; a
  // refused question with nothing named gets the refusal alone.
  const largest = facts
    .filter((f) => f.meaningful && f.comparison && f.metric)
    .map((f, i) => ({ f, i, z: Math.abs(f.comparison!.z ?? 0) }))
    .sort((a, b) => b.z - a.z || a.i - b.i)
    .map(({ f }) => f.metric!);
  const metrics = asked.length ? asked : refused ? [] : [...new Set(largest)].slice(0, 2);
  const monday = ev.weekMonday(week);
  const definitions: AskDefinition[] = q.definitions?.length
    ? q.definitions
    : [
        { term: "this week", meaning: `${isoDate(monday)} to ${isoDate(monday + 6)}` },
        { term: "your normal", meaning: `the median of the ${o.baselineDays} days before the week` },
      ];
  const sentences: string[] = [];
  if (refused) sentences.push(ASK_REFUSAL);
  else if (!asked.length) sentences.push(`${UNMATCHED}, so ${metrics.length ? `here ${metrics.length === 1 ? "is this week's largest change" : "are this week's two largest changes"} from your normal instead` : "it looked for changes from your normal this week"}. ${UNDERSTOOD}`);
  const cited: string[] = [];
  const charts: AskAnswer["charts"] = [];
  for (const m of metrics) {
    const f = weekFactFor(facts, m);
    if (!f || !f.comparison) {
      sentences.push(`There is not enough ${lowerLabel(labelOf(m))} data this week to compare with your normal.`);
      continue;
    }
    const up = f.direction === "up";
    const where = !f.meaningful ? "about the same as" : isClock(f) ? (up ? "later than" : "earlier than") : up ? "higher than" : "lower than";
    const u = unitWords(f).value;
    sentences.push(`${f.label} was ${f.value}${u} this week [${f.id}], ${where} your normal of ${f.comparison.baseline}${u}.`);
    cited.push(f.id);
    charts.push({ metric: m, from: isoDate(monday - o.baselineDays), to: isoDate(monday + 6), overlay: "baseline", step: f.comparison.per });
  }
  if (!metrics.length && !refused) sentences.push("Nothing changed enough this week to stand out from your normal.");
  const plain = metrics.length ? `Compare this week's ${metrics.map((m) => lowerLabel(labelOf(m))).join(" and ")} with your normal` : "List this week's meaningful changes";
  // A refusal with nothing else asked looks nothing up.
  const queries: AskAnswer["queries"] = refused && !metrics.length ? [] : [{ plain, definitions }];
  const body = sentences.join(" ");
  const answer: AskAnswer = {
    id: ids.answer,
    conversationId: ids.conversation,
    question: q.question,
    mode: q.mode ?? "fable",
    model: q.mode === "offline" ? undefined : o.model,
    body,
    ids: cited,
    queries,
    charts,
    goTo: queries.length ? [{ label: `Open week ${parseIsoWeek(week)?.week ?? week} (${weekSpan(monday)})`, selection: { metrics } }] : [],
    removed: [],
    fallback: false,
    createdAt: now,
  };
  if (answer.model === undefined) delete answer.model;
  const deltas: AskDelta[] = [
    { type: "status", text: queries.length ? "Reading this week's facts" : "Reading the question" },
    ...queries.map((x) => ({ type: "query" as const, plain: x.plain, definitions: x.definitions })),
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
