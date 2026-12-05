/**
 * The deterministic weekly briefing (PLAN.md 24.3): built from the week's facts with templates,
 * always available, offline and instant. Every number in a body is a cited fact's display string,
 * so the validator (./validate.ts, PLAN.md 20.4) passes by construction; the tests check it.
 *
 * One builder serves the real core and the mock core through `BriefingSource`, so a briefing the
 * interface was built against reads the same on real data. The "fable" wording exists for the
 * mock, which uses it to stand in for a model-written briefing.
 */
import type { Briefing, BriefingItem, Fact, IsoWeek, SnapshotId, UtcSeconds } from "../contracts/types";
import { countWord, lowerLabel, monthName, weekdayName } from "../util/format";
import { isoDate, weekdayOf } from "../util/tz";
import { HEADLINE_COLUMNS, SHORT_NIGHT_MIN, THIN, WEEK_FACT_BY_COLUMN } from "./defs";
import { CAUSAL_ASSOCIATION } from "./validate";

export const FABLE_MODEL = "claude-fable-5-2";

/** The facts of a week or a day, by id. */
export interface FactLookup {
  byId: Map<string, Fact>;
}

/** What the briefing reads: the real `Evidence` and the mock's evidence both provide it. */
export interface BriefingSource {
  weekFacts(week: IsoWeek): FactLookup;
  dayFacts(day: number): FactLookup;
  weekMonday(week: IsoWeek): number;
  /** A day-table value, NaN when the column or the day is missing. */
  dayValue(column: string, day: number): number;
  /** Local day number of the first row of the day table. */
  firstDay: number;
}

/** An insight from earlier weeks, as the held-up section shows it. */
export type HeldUp = Briefing["heldUp"][number];

export interface BriefingOptions {
  snapshot: SnapshotId;
  baselineDays: number;
  createdAt: UtcSeconds;
  variant?: "deterministic" | "fable";
  /** Further held-up insights after the built-in associations (the mock adds its planted chapter). */
  extraHeldUp?: (fact: (id: string) => Fact | undefined, monday: number) => HeldUp[];
}

const B_WORDS: Record<number, string> = { 28: "four weeks", 60: "two months", 90: "three months" };

function cite(id: string): string {
  return `[${id}]`;
}

function cap(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

export function buildBriefing(src: BriefingSource, week: IsoWeek, o: BriefingOptions): { briefing: Briefing; factCount: number } {
  const set = src.weekFacts(week);
  const f = (id: string): Fact | undefined => set.byId.get(`f:${id}:${week}`);
  const monday = src.weekMonday(week);
  const bWords = B_WORDS[o.baselineDays] ?? `${countWord(Math.round(o.baselineDays / 7))} weeks`;
  const fable = o.variant === "fable";

  // sleep coverage
  const cov = f("cov.sleep.week");
  const recorded = cov?.raw ?? 7;
  const notWell = 7 - recorded;
  const sleepReliable = recorded >= 4;

  // changes: meaningful week facts on headline columns, strongest first
  const candidates: { col: string; fact: Fact; z: number }[] = [];
  for (const col of HEADLINE_COLUMNS) {
    const def = WEEK_FACT_BY_COLUMN.get(col)!;
    const main = f(`${col}.${def.total ? "week.total" : "week.median"}`);
    if (!main || !main.meaningful) continue;
    if (def.nightly && !sleepReliable) continue;
    candidates.push({ col, fact: main, z: Math.abs(main.comparison?.z ?? 0) || 1 });
  }
  candidates.sort((a, b) => b.z - a.z);
  const chosen = candidates.slice(0, 3);

  const changed: BriefingItem[] = chosen.map(({ col, fact }) => {
    const def = WEEK_FACT_BY_COLUMN.get(col)!;
    const base = f(`${col}.week.baseline`);
    const delta = f(`${col}.week.delta`);
    const phrase = fact.direction === "up" ? def.up : def.down;
    const ids = [fact.id];
    const u = def.unitWord;
    let body: string;
    if (def.total) {
      body = fable
        ? `You logged ${fact.value} ${lowerLabel(def.label)} ${cite(fact.id)}, ${delta ? `${delta.value} ${cite(delta.id)} ` : ""}against a usual ${base?.value ?? ""} ${base ? cite(base.id) : ""}.`
        : `You recorded ${fact.value} ${lowerLabel(def.label)} this week ${cite(fact.id)}, against your usual ${base?.value ?? ""} ${base ? cite(base.id) : ""} over the previous ${bWords}.`;
    } else if (fable) {
      body = `Your ${lowerLabel(def.label)} came in at ${fact.value}${u} ${cite(fact.id)}${delta ? `, ${delta.value} ${cite(delta.id)}` : ""} from your usual ${base?.value ?? ""}${base ? u : ""} ${base ? cite(base.id) : ""}.`;
    } else {
      body = `${def.label} had a weekly median of ${fact.value}${u} ${cite(fact.id)} against your usual ${base?.value ?? ""}${base ? u : ""} ${base ? cite(base.id) : ""} over the previous ${bWords}${delta ? `, a change of ${delta.value} ${cite(delta.id)}` : ""}.`;
    }
    if (base) ids.push(base.id);
    if (delta) ids.push(delta.id);
    if (def.nightly && cov) {
      body += ` Based on ${cov.value} nights ${cite(cov.id)}.`;
      ids.push(cov.id);
    }
    let maturity = fact.kind;
    let contraryExample: BriefingItem["contraryExample"];
    if (col === "log.fog" || col === "sleep.asleep") {
      const thr = f("assoc.short_sleep.threshold");
      const s = f("assoc.short_sleep.fog.short");
      const oth = f("assoc.short_sleep.fog.other");
      if (thr && s && oth) {
        body += fable
          ? ` Over the last four months, fog has been linked with short nights: ${s.value} ${cite(s.id)} after nights under ${thr.value} ${cite(thr.id)}, ${oth.value} ${cite(oth.id)} otherwise.`
          : ` Afternoon fog has been linked with short nights: over the last four months the median fog after nights under ${thr.value} ${cite(thr.id)} was ${s.value} ${cite(s.id)}, against ${oth.value} ${cite(oth.id)} after other nights.`;
        ids.push(thr.id, s.id, oth.id);
        maturity = "association";
        contraryExample = shortNightCounterexample(src, oth.raw ?? 3, monday);
      }
    } else if (col === "sleep.onset") {
      contraryExample = usualNight(set, monday, "sleep.onset", fact, (v, d) => `On ${weekdayName(weekdayOf(d))} you fell asleep at ${v.value} ${cite(v.id)}, close to your usual time.`);
    }
    const n = fact.n.nights ?? fact.n.days ?? 7;
    const z = Math.abs(fact.comparison?.z ?? 0);
    const item: BriefingItem = {
      title: fable ? cap(phrase.replace(/^you /, "You ")) : cap(phrase),
      body: body.replace(/\s+/g, " ").replace(/ \./g, ".").trim(),
      ids: [...new Set(ids)],
      maturity,
      chart: { metric: col, from: isoDate(monday - o.baselineDays), to: isoDate(monday + 6), overlay: "baseline", step: fact.comparison?.per ?? "day" },
      confidence: n >= 6 && z >= 2 ? "high" : n >= 4 ? "medium" : "low",
    };
    if (contraryExample) item.contraryExample = contraryExample;
    return item;
  });

  // held up: the standing associations, then any further insights
  const heldUp: HeldUp[] = [];
  {
    const thr = f("assoc.short_sleep.threshold");
    const s = f("assoc.short_sleep.fog.short");
    const oth = f("assoc.short_sleep.fog.other");
    const d = f("assoc.short_sleep.fog");
    if (thr && s && oth && d) {
      heldUp.push({
        insightId: "ins:short-sleep-fog",
        status: (d.raw ?? 0) >= 1 ? "supported" : "weakened",
        body: `Afternoons after nights under ${thr.value} ${cite(thr.id)} had a median fog of ${s.value} ${cite(s.id)}, against ${oth.value} ${cite(oth.id)} after other nights, over the last four months.`,
        ids: [thr.id, s.id, oth.id],
      });
    }
    const a = f("assoc.alcohol.hrv.after");
    const ao = f("assoc.alcohol.hrv.other");
    const ad = f("assoc.alcohol.hrv");
    if (a && ao && ad) {
      heldUp.push({
        insightId: "ins:alcohol-hrv",
        status: (ad.raw ?? 0) <= -4 ? "supported" : "weakened",
        body: `Nights after evenings with alcohol had a median overnight HRV of ${a.value} ms ${cite(a.id)}, against ${ao.value} ms ${cite(ao.id)} after other evenings, over the last four months.`,
        ids: [a.id, ao.id],
      });
    }
    if (o.extraHeldUp) heldUp.push(...o.extraHeldUp(f, monday));
  }

  // plan versus actual: the plan you saved for this week (NOTES L12), else the training template
  const plan = f("plan.workouts.week");
  const done = f("workout.count.week.total");
  const kept = f("plan.nights.kept");
  const workouts = f("plan.workouts.done");
  const forecasts = [...set.byId.values()].filter((x) => x.id.startsWith("f:plan.forecast.") && x.id.endsWith(`:${week}`));
  const forecast = forecasts.find((x) => x.metric === "sleep.asleep") ?? forecasts[0];
  let planVsActual: Briefing["planVsActual"] = null;
  if (kept || workouts || forecast) {
    const parts: string[] = [];
    if (kept) parts.push(`Against the plan you saved for this week, you kept to its lights-out and waking times on ${kept.value} recorded nights ${cite(kept.id)}.`);
    if (workouts) parts.push(`${kept ? "You" : "Against the plan you saved for this week, you"} did ${workouts.value} planned workouts ${cite(workouts.id)}.`);
    if (forecast) parts.push(`${forecast.label.split(":")[0]} was inside the saved forecast's range on ${forecast.value} days ${cite(forecast.id)}.`);
    planVsActual = { body: parts.join(" "), ids: [kept, workouts, forecast].filter((x): x is Fact => !!x).map((x) => x.id) };
  } else if (plan && done) {
    planVsActual = { body: `You planned ${plan.value} sessions ${cite(plan.id)} and recorded ${done.value} ${cite(done.id)}.`, ids: [plan.id, done.id] };
  }

  // measure next
  const measureNext: Briefing["measureNext"] = [];
  const fogCov = f("cov.log.fog.week");
  if (fogCov && (fogCov.raw ?? 7) < 7) {
    measureNext.push({ question: "Is afternoon fog tied to how long you sleep or to when you go to bed?", smallestInput: "Rate fog every afternoon next week, weekends included", why: `Fog was rated on ${fogCov.value} days ${cite(fogCov.id)}, and missing days blur the link with short nights.`, ids: [fogCov.id] });
  } else {
    const on = f("sleep.onset.week.median");
    measureNext.push({ question: "Does an earlier bedtime lower afternoon fog?", smallestInput: "Note your lights-out time on the next six nights", why: on ? `Bedtime is the easiest part of sleep to change, and this week's onset was ${on.value} ${cite(on.id)}.` : "Bedtime is the easiest part of sleep to change.", ids: on ? [on.id] : [] });
  }
  if (cov && notWell > 0) {
    measureNext.push({ question: "Were the thinly recorded nights a charging problem?", smallestInput: "Charge the watch before dinner instead of at bedtime", why: `Sleep was recorded well on ${cov.value} nights ${cite(cov.id)}.`, ids: [cov.id] });
  }

  // coverage note and headline (no digits in either; counts are words)
  let coverageNote: string | null = null;
  if (!sleepReliable) coverageNote = `Your watch recorded sleep well on ${countWord(recorded)} of seven nights, so sleep comparisons this week are not reliable.`;
  else if (notWell > 0) coverageNote = `${cap(countWord(notWell))} ${notWell === 1 ? "night was" : "nights were"} thinly recorded and ${notWell === 1 ? "is" : "are"} left out of the sleep figures.`;

  const phrases = chosen.map(({ col, fact }) => {
    const def = WEEK_FACT_BY_COLUMN.get(col)!;
    return fact.direction === "up" ? def.up : def.down;
  });
  if (notWell > 0) phrases.push(`${countWord(notWell)} ${notWell === 1 ? "night was" : "nights were"} thinly recorded`);
  let headline: string;
  if (!chosen.length) {
    headline = `Nothing moved beyond your usual week-to-week range. Your most stable signal was ${mostStable(set, week)}.`;
    if (notWell > 0) headline = `Nothing moved beyond your usual week-to-week range, and ${phrases[phrases.length - 1]}.`;
  } else {
    const joined = phrases.length === 1 ? phrases[0]! : `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
    headline = fable ? `${cap(joined)}.` : `Your week: ${joined}.`;
  }

  const questionsForYou: string[] = [];
  if (chosen.some((c) => c.col === "sleep.onset" && c.fact.direction === "up")) questionsForYou.push("Was the run of late nights planned, for example a deadline or travel?");
  if (notWell > 0) questionsForYou.push("Was the watch charging overnight on the thinly recorded nights?");
  if (!questionsForYou.length) questionsForYou.push("Was anything unusual this week that the data would not show?");

  // the bedtime experiment needs fog ratings and sleep onsets recorded in the last four months
  const canTrialBedtime = Number.isFinite(lastValue(src, "log.fog", monday)) && Number.isFinite(lastValue(src, "sleep.onset", monday));

  const briefing: Briefing = {
    week,
    snapshot: o.snapshot,
    origin: fable ? "fable" : "deterministic",
    headline,
    coverageNote,
    changed,
    heldUp,
    planVsActual,
    measureNext,
    experimentSuggestion: canTrialBedtime ? { question: "Does lights out before midnight lower next-day fog?", conditions: ["Lights out before midnight", "Usual bedtime"], outcome: "log.fog", durationDays: 14 } : null,
    questionsForYou,
    removed: fable ? [{ text: "The late nights caused the afternoon fog.", reason: CAUSAL_ASSOCIATION }] : [],
    createdAt: o.createdAt,
  };
  if (fable) {
    briefing.model = FABLE_MODEL;
    briefing.ledgerId = `ledger:${week}:${o.snapshot}`;
  }
  return { briefing, factCount: set.byId.size };
}

/** The latest value of a column in the 120 days up to the week's Sunday, NaN when none. */
function lastValue(src: BriefingSource, column: string, monday: number): number {
  for (let d = monday + 6; d >= Math.max(src.firstDay, monday + 6 - 119); d--) {
    const v = src.dayValue(column, d);
    if (Number.isFinite(v)) return v;
  }
  return NaN;
}

/** A short, well-recorded night followed by low fog: the strongest contrary example. */
function shortNightCounterexample(src: BriefingSource, otherFog: number, monday: number): BriefingItem["contraryExample"] {
  let best: { day: number; cov: number } | null = null;
  for (let d = monday + 6; d >= Math.max(src.firstDay, monday + 6 - 119); d--) {
    const sl = src.dayValue("sleep.asleep", d);
    const fog = src.dayValue("log.fog", d);
    const cv = src.dayValue("cov.sleep", d);
    if (!(sl < SHORT_NIGHT_MIN) || !(cv >= THIN) || !(fog <= otherFog - 1)) continue;
    if (!best || cv > best.cov + 0.02) best = { day: d, cov: cv };
  }
  if (!best) return undefined;
  const ds = src.dayFacts(best.day);
  const a = ds.byId.get(`f:sleep.asleep.day:${isoDate(best.day)}`);
  const fog = ds.byId.get(`f:log.fog.day:${isoDate(best.day)}`);
  if (!a || !fog) return undefined;
  const month = monthName(+isoDate(best.day).slice(5, 7));
  return {
    date: isoDate(best.day),
    body: `On a ${weekdayName(weekdayOf(best.day))} in ${month}, a night of ${a.value} asleep ${cite(a.id)} was followed by an afternoon fog of only ${fog.value} ${cite(fog.id)}.`,
    ids: [a.id, fog.id],
  };
}

/**
 * The usual value behind a week fact and how far from it a single day may be while still
 * counting as usual: the meaningful-change threshold (the larger of half a baseline spread and the
 * column's floor). Null when the fact has no baseline or no spread to recover.
 */
export function usualRange(week: Fact): { centre: number; threshold: number } | null {
  const centre = week.comparison?.baselineRaw;
  const z = week.comparison?.z ?? 0;
  const def = WEEK_FACT_BY_COLUMN.get(week.metric ?? "") ?? WEEK_FACT_BY_COLUMN.get(week.id.slice(2).split(".week.")[0]!);
  if (centre === null || centre === undefined || week.raw === null || !z || !def) return null;
  return { centre, threshold: Math.max(0.5 * Math.abs((week.raw - centre) / z), def.floor) };
}

/**
 * The week's night closest to the usual value, offered as a contrary example only when it is
 * within the usual range (`usualRange`): a week of late nights with no usual night has none.
 */
function usualNight(set: FactLookup, monday: number, column: string, week: Fact, text: (f: Fact, day: number) => string): BriefingItem["contraryExample"] {
  const u = usualRange(week);
  if (!u) return undefined;
  let best: { f: Fact; day: number; off: number } | null = null;
  for (let d = monday; d < monday + 7; d++) {
    const fct = set.byId.get(`f:${column}.day:${isoDate(d)}`);
    if (!fct || fct.raw === null || fct.exclusions.length) continue;
    const off = Math.abs(fct.raw - u.centre);
    if (off < u.threshold && (!best || off < best.off)) best = { f: fct, day: d, off };
  }
  if (!best) return undefined;
  return { date: isoDate(best.day), body: text(best.f, best.day), ids: [best.f.id] };
}

function mostStable(set: FactLookup, week: IsoWeek): string {
  let best: { label: string; z: number } | null = null;
  for (const col of ["hr.resting", "sleep.onset", "steps", "hrv.night"]) {
    const fct = set.byId.get(`f:${col}.week.median:${week}`);
    const z = Math.abs(fct?.comparison?.z ?? Infinity);
    if (fct && (!best || z < best.z)) best = { label: lowerLabel(WEEK_FACT_BY_COLUMN.get(col)!.label), z };
  }
  return best?.label ?? "resting heart rate";
}
