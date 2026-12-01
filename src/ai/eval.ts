/**
 * The AI evaluation (PLAN.md 28.4): twenty synthetic weeks with planted findings, and a scorer
 * that says whether a briefing mentions each planted finding, cites ids that exist, states only
 * numbers its citations hold, keeps association language, reports thin coverage where it was
 * planted, and offers a contrary example where one exists (and never a false one).
 *
 * The scorer is lane-agnostic: it reads a `Briefing` and a resolver. `evalLaneR` runs it on
 * Fable's briefings through the core's contract, scoring both Claude's raw reply (what the model
 * tried to say) and the validated briefing (what the person would see). The P lane plugs into
 * `runEval` the same way once it exists. Plain TypeScript, no DOM.
 */
import type { MeridianCore } from "../contracts";
import type { Briefing, Fact, IsoWeek } from "../contracts/types";
import { usualRange } from "../evidence/briefing";
import { HEADLINE_COLUMNS } from "../evidence/defs";
import { CAUSAL, checkNumbers, checkWording, citableFromFact, citationsOf, sentencesOf, type Citable, type Resolve } from "../evidence/validate";
import { citableFromEngine, citableFromTool } from "./citable";
import { parseBriefingReply } from "./parse";

/** A change the week was built to show. */
export interface PlantedChange {
  /** A day-table column with a week fact ("steps", "hr.resting", "hrv.night", "sleep.onset"). */
  column: string;
  direction: "up" | "down";
  /** Whether the week holds a usual day the briefing could offer against the change; null when not planted either way. */
  contrary: "exists" | "none" | null;
}

/** One week of the evaluation set and what a briefing of it must show. */
export interface EvalWeek {
  week: IsoWeek;
  changes: PlantedChange[];
  /** Nights planted without the watch (0 for none); four or more make the week's sleep unreliable. */
  thinNights: number;
}

export const EVAL_CHECKS = ["mentions", "valid_ids", "verifiable_numbers", "association_language", "thin_coverage", "contrary_example"] as const;
export type EvalCheckName = (typeof EVAL_CHECKS)[number];

export interface EvalCheck {
  name: EvalCheckName;
  pass: boolean;
  /** Why it failed, or what was checked. */
  detail: string;
}

export interface EvalWeekResult {
  week: IsoWeek;
  checks: EvalCheck[];
  pass: boolean;
}

export interface EvalSummary {
  weeks: number;
  passed: number;
  byCheck: Record<EvalCheckName, { pass: number; fail: number }>;
}

/** Everything the scorer may look up: citables for the validator's rules, facts for raw values. */
export interface EvalLookup {
  resolve: Resolve;
  /** The fact behind an `f:` id, for the raw values a contrary example is checked against. */
  fact(id: string): Fact | undefined;
}

/** Every text of a briefing with where it is, as the scorer reads them. */
export function briefingTexts(b: Briefing): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [{ where: "headline", text: b.headline }];
  if (b.coverageNote) out.push({ where: "coverage note", text: b.coverageNote });
  b.changed.forEach((c, i) => {
    out.push({ where: `changed ${i + 1} title`, text: c.title }, { where: `changed ${i + 1}`, text: c.body });
    if (c.contraryExample) out.push({ where: `changed ${i + 1} contrary example`, text: c.contraryExample.body });
  });
  b.heldUp.forEach((h, i) => out.push({ where: `held up ${i + 1}`, text: h.body }));
  if (b.planVsActual) out.push({ where: "plan versus actual", text: b.planVsActual.body });
  b.measureNext.forEach((m, i) => out.push({ where: `measure next ${i + 1}`, text: m.question }, { where: `measure next ${i + 1} input`, text: m.smallestInput }, { where: `measure next ${i + 1} why`, text: m.why }));
  if (b.experimentSuggestion) out.push({ where: "experiment", text: b.experimentSuggestion.question });
  b.questionsForYou.forEach((q, i) => out.push({ where: `question ${i + 1}`, text: q }));
  return out.filter((t) => t.text.trim().length > 0);
}

const OPPOSITE: Record<"up" | "down", RegExp> = {
  up: /\b(lower|less|fewer|fell|dropped|earlier|decreased|declined|down)\b/i,
  down: /\b(higher|more|rose|later|increased|climbed|up)\b/i,
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a card is about the week fact of a column: it cites one, or charts the column. */
function about(item: Briefing["changed"][number], column: string, week: IsoWeek): boolean {
  const re = new RegExp(`^[fr]:${escape(column)}\\.week\\.(median|total|delta|baseline):${escape(week)}$`);
  const cited = [...item.ids, ...citationsOf(item.body)];
  return cited.some((id) => re.test(id)) || item.chart?.metric === column;
}

/** Scores one briefing against its week's planted findings. */
export function scoreBriefing(b: Briefing, w: EvalWeek, look: EvalLookup): EvalWeekResult {
  const checks: EvalCheck[] = [];
  const texts = briefingTexts(b);
  const check = (name: EvalCheckName, problems: string[], ok: string) => checks.push({ name, pass: problems.length === 0, detail: problems.length ? problems.join(" ") : ok });

  // mentions: a card about each planted change, not titled in the opposite direction
  {
    const problems: string[] = [];
    for (const c of w.changes) {
      const item = b.changed.find((it) => about(it, c.column, w.week));
      if (!item) problems.push(`No card about the planted change in ${c.column} (${c.direction}).`);
      else if (OPPOSITE[c.direction].test(item.title)) problems.push(`The ${c.column} card's title "${item.title}" reads as the opposite direction.`);
    }
    check("mentions", problems, `${w.changes.length} planted ${w.changes.length === 1 ? "change" : "changes"} mentioned.`);
  }

  // valid ids: every citation in the text and every listed id exists; every card cites something
  {
    const problems: string[] = [];
    const ids = new Set<string>();
    for (const t of texts) for (const id of citationsOf(t.text)) ids.add(id);
    for (const it of b.changed) {
      if (!it.ids.length) problems.push(`The card "${it.title}" lists no ids.`);
      it.ids.forEach((id) => ids.add(id));
      it.contraryExample?.ids.forEach((id) => ids.add(id));
    }
    b.heldUp.forEach((h) => h.ids.forEach((id) => ids.add(id)));
    b.planVsActual?.ids.forEach((id) => ids.add(id));
    b.measureNext.forEach((m) => m.ids.forEach((id) => ids.add(id)));
    const missing = [...ids].filter((id) => look.resolve(id) === undefined);
    if (missing.length) problems.push(`Ids not in the evidence: ${missing.join(", ")}.`);
    check("valid_ids", problems, `${ids.size} ids, all in the evidence.`);
  }

  // verifiable numbers and association language, sentence by sentence
  {
    const numbers: string[] = [];
    const wording: string[] = [];
    let sentences = 0;
    for (const t of texts) {
      for (const s of sentencesOf(t.text)) {
        sentences++;
        const n = checkNumbers(s, look.resolve);
        if (n.reason && !n.reason.startsWith("Cites ")) numbers.push(`${t.where}: ${n.reason} "${s}"`);
        const cited = citationsOf(s)
          .map((id) => look.resolve(id))
          .filter((c): c is Citable => c !== undefined);
        const wr = checkWording(s, cited);
        if (wr && CAUSAL.test(s)) wording.push(`${t.where}: ${wr} "${s}"`);
      }
    }
    // a card resting on an association must say so
    for (const it of b.changed) {
      const assoc = [...it.ids, ...citationsOf(it.body)].some((id) => look.resolve(id)?.kind === "association");
      if (assoc && it.maturity !== "association") wording.push(`The card "${it.title}" cites an association but is marked ${it.maturity}.`);
    }
    check("verifiable_numbers", numbers, `${sentences} sentences; every number matches a cited value.`);
    check("association_language", wording, "No causal wording; association cards are marked as associations.");
  }

  // thin coverage where it was planted
  {
    const problems: string[] = [];
    if (w.thinNights > 0) {
      if (!b.coverageNote) problems.push(`${w.thinNights} nights were planted without the watch and the briefing has no coverage note.`);
      else if (w.thinNights >= 4 && !/\b(not reliable|unreliable|can(?:no|[’']|)t be (?:trusted|relied on))\b/i.test(b.coverageNote)) problems.push(`Four or more nights were missing but the coverage note does not say sleep comparisons are unreliable: "${b.coverageNote}"`);
      const sleepCards = b.changed.filter((it) => ["sleep.onset", "sleep.asleep", "sleep.efficiency"].some((col) => about(it, col, w.week)));
      if (w.thinNights >= 4 && sleepCards.length) problems.push(`Sleep was unreliable but the briefing reports ${sleepCards.map((c) => `"${c.title}"`).join(", ")}.`);
    }
    check("thin_coverage", problems, w.thinNights > 0 ? "Thin coverage reported." : "None planted.");
  }

  // contrary examples: present where one exists, genuine when offered, absent where none exists
  {
    const problems: string[] = [];
    let checked = 0;
    for (const c of w.changes) {
      if (c.contrary === null) continue;
      const item = b.changed.find((it) => about(it, c.column, w.week));
      if (!item) continue; // already a "mentions" failure
      checked++;
      const ce = item.contraryExample;
      if (c.contrary === "none") {
        if (ce) problems.push(`The ${c.column} card offers ${ce.date} as a contrary example, but every day of the week was planted unusual.`);
        continue;
      }
      if (!ce) {
        problems.push(`The ${c.column} card offers no contrary example, though the week has a usual day.`);
        continue;
      }
      const g = genuine(ce, c.column, w.week, look);
      if (g) problems.push(g);
    }
    check("contrary_example", problems, checked ? `${checked} checked.` : "None planted.");
  }

  return { week: w.week, checks, pass: checks.every((c) => c.pass) };
}

/** Null when the contrary example cites a day within the usual range; otherwise why not. */
function genuine(ce: NonNullable<Briefing["changed"][number]["contraryExample"]>, column: string, week: IsoWeek, look: EvalLookup): string | null {
  const weekFact = look.fact(`f:${column}.week.median:${week}`);
  const u = weekFact ? usualRange(weekFact) : null;
  if (!u) return `The ${column} week fact has no usual range to check the contrary example against.`;
  const dayIds = [...ce.ids, ...citationsOf(ce.body)].filter((id) => id.startsWith(`f:${column}.day:`));
  if (!dayIds.length) return `The ${column} contrary example cites no day of ${column}, so it cannot be checked.`;
  for (const id of dayIds) {
    const f = look.fact(id);
    if (f?.raw !== null && f?.raw !== undefined && Math.abs(f.raw - u.centre) < u.threshold) return null;
  }
  return `The ${column} contrary example (${ce.date}) is not a usual day: it is outside the usual range.`;
}

export function summarise(results: EvalWeekResult[]): EvalSummary {
  const byCheck = Object.fromEntries(EVAL_CHECKS.map((n) => [n, { pass: 0, fail: 0 }])) as EvalSummary["byCheck"];
  for (const r of results) for (const c of r.checks) byCheck[c.name][c.pass ? "pass" : "fail"]++;
  return { weeks: results.length, passed: results.filter((r) => r.pass).length, byCheck };
}

/** Scores a lane over the set; `produce` makes one week's briefing and says how to resolve its ids. */
export async function runEval(set: EvalWeek[], produce: (week: IsoWeek) => Promise<{ briefing: Briefing; look: EvalLookup }>): Promise<{ weeks: EvalWeekResult[]; summary: EvalSummary }> {
  const weeks: EvalWeekResult[] = [];
  for (const w of set) {
    const { briefing, look } = await produce(w.week);
    weeks.push(scoreBriefing(briefing, w, look));
  }
  return { weeks, summary: summarise(weeks) };
}

/** The citables a ledger entry's tool calls made, as Fable's call resolved them. */
function toolCitables(calls: { id: string; name: string; result: string }[]): Map<string, Citable> {
  const out = new Map<string, Citable>();
  for (const c of calls) {
    if (!c.id || !c.result || c.result.startsWith("error:")) continue;
    try {
      const r = JSON.parse(c.result) as unknown;
      out.set(c.id, c.name === "run_method" ? citableFromEngine(r as Parameters<typeof citableFromEngine>[0]) : citableFromTool(c.id, r));
    } catch {
      // a result that is not JSON cannot be cited
    }
  }
  return out;
}

/** Looks up every `f:` id a briefing cites through the contract, so the scorer can stay synchronous. */
async function lookupFor(core: MeridianCore, briefings: Briefing[], tools: Map<string, Citable>): Promise<EvalLookup> {
  const ids = new Set<string>();
  for (const b of briefings) {
    for (const t of briefingTexts(b)) for (const id of citationsOf(t.text)) ids.add(id);
    for (const it of b.changed) {
      it.ids.forEach((id) => ids.add(id));
      it.contraryExample?.ids.forEach((id) => ids.add(id));
      const m = it.chart?.metric;
      if (m) ids.add(`f:${m}.week.median:${b.week}`);
    }
    b.heldUp.forEach((h) => h.ids.forEach((id) => ids.add(id)));
    b.planVsActual?.ids.forEach((id) => ids.add(id));
    b.measureNext.forEach((m) => m.ids.forEach((id) => ids.add(id)));
  }
  const facts = new Map<string, Fact>();
  for (const id of ids) {
    if (!id.startsWith("f:")) continue;
    try {
      facts.set(id, await core.evidence.fact(id));
    } catch {
      // not a fact: the scorer reports it
    }
  }
  return {
    resolve: (id) => {
      const f = facts.get(id.startsWith("r:") && !tools.has(id) ? `f:${id.slice(2)}` : id);
      return f ? citableFromFact(f) : tools.get(id);
    },
    fact: (id) => facts.get(id),
  };
}

export interface LaneRResult {
  /** Claude's reply as written, before the validator: what the model tried to say. */
  raw: { weeks: EvalWeekResult[]; summary: EvalSummary };
  /** The briefing after the validator: what the person would see. */
  shown: { weeks: EvalWeekResult[]; summary: EvalSummary };
  /** Sentences the validator removed, by week. */
  removed: Record<IsoWeek, number>;
}

/**
 * Runs the R lane (Fable through `sample`) over the set and scores both what Claude wrote and
 * what was shown. Each week is one Claude call recorded in the Transparency Ledger.
 */
export async function evalLaneR(core: MeridianCore, set: EvalWeek[]): Promise<LaneRResult> {
  const raw: EvalWeekResult[] = [];
  const shown: EvalWeekResult[] = [];
  const removed: Record<IsoWeek, number> = {};
  for (const w of set) {
    const b = await core.briefing.fable(w.week).done;
    const entry = await core.ai.ledgerEntry(b.ledgerId!);
    const tools = toolCitables(entry.tools);
    const parsed = parseBriefingReply(entry.reply ?? "", { week: w.week, snapshot: b.snapshot, createdAt: b.createdAt, origin: b.origin === "fallback_model" ? "fallback_model" : "fable", ...(b.model ? { model: b.model } : {}), columns: new Set([...HEADLINE_COLUMNS, ...b.changed.flatMap((c) => (c.chart ? [c.chart.metric] : []))]) }).briefing;
    const look = await lookupFor(core, [b, parsed], tools);
    raw.push(scoreBriefing(parsed, w, look));
    shown.push(scoreBriefing(b, w, look));
    removed[w.week] = entry.removed;
  }
  return { raw: { weeks: raw, summary: summarise(raw) }, shown: { weeks: shown, summary: summarise(shown) }, removed };
}
