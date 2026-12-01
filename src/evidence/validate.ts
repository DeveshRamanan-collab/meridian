/**
 * The validator for text shown as evidence (PLAN.md 20.4): Claude's briefings and answers, and
 * the deterministic briefing as a self-check. It works sentence by sentence:
 *
 * 1. every cited id (`[f:…]` or `[r:…]`) must exist;
 * 2. every number must match a value of a cited fact or tool result, at its displayed rounding
 *    or coarser (times and dates normalised), and a number with no citation fails;
 * 3. the wording must suit the evidence: no causal verbs for an association, none at all
 *    outside a disclaimer ("the data cannot show whether alcohol caused it"), and a device
 *    estimate is never "measured exactly".
 *
 * A sentence that fails is removed and reported with its reason. Plain data in, plain data out:
 * it runs in the evidence worker and under Node.
 */
import type { Briefing, BriefingItem, Fact, IsoDate, Maturity } from "../contracts/types";

/** Anything a sentence may cite: a fact, or a stored tool result (PLAN.md 20.2). */
export interface Citable {
  id: string;
  /** Display strings whose numbers may be quoted (value, baseline, rows of a tool result). */
  values: string[];
  kind: Maturity;
  /** Dates the citable is about; their day, month and year may be quoted. */
  dates: IsoDate[];
}

export type Resolve = (id: string) => Citable | undefined;

export interface Removal {
  text: string;
  reason: string;
}

export function citableFromFact(f: Fact): Citable {
  const values = [f.value];
  if (f.comparison) values.push(f.comparison.baseline);
  if (f.comparison?.delta) values.push(f.comparison.delta);
  const dates: IsoDate[] = [];
  if (f.scope.date) dates.push(f.scope.date);
  return { id: f.id, values, kind: f.kind, dates };
}

const CITATION = /\[([fr]:[^\]\s]+)\]/g;

export function citationsOf(text: string): string[] {
  return [...text.matchAll(CITATION)].map((m) => m[1]!);
}

/** Splits text into sentences without breaking decimals, times or citations. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === "." || ch === "!" || ch === "?")) {
      // a sentence ends at punctuation followed by space and a capital, a quote, or the end
      const rest = text.slice(i + 1);
      if (rest.length === 0 || /^\s+["“(]?[A-Z]/.test(rest)) {
        out.push(text.slice(start, i + 1).trim());
        start = i + 1;
      }
    }
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out.filter((s) => s.length > 0);
}

/** A number as written in prose: a clock time (minutes since midnight) or a plain value with its decimals. */
interface Num {
  text: string;
  clock: number | null;
  value: number;
  decimals: number;
}

const NUMBER = /(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?|\d[\d,]*(?:\.\d+)?/gi;

export function numbersOf(text: string): Num[] {
  const bare = text.replace(CITATION, " ");
  const out: Num[] = [];
  for (const m of bare.matchAll(NUMBER)) {
    if (m[1] !== undefined) {
      let h = Number(m[1]);
      const min = Number(m[2]);
      const ap = m[3]?.toLowerCase();
      if (ap === "a" && h === 12) h = 0;
      else if (ap === "p" && h < 12) h += 12;
      out.push({ text: m[0], clock: h * 60 + min, value: NaN, decimals: 0 });
      continue;
    }
    const t = m[0].replace(/,(?=\d{3}\b)/g, "");
    const dot = t.indexOf(".");
    out.push({ text: m[0], clock: null, value: Number(t), decimals: dot < 0 ? 0 : t.length - dot - 1 });
  }
  return out;
}

function allowedNumbers(cited: Citable[]): Num[] {
  const out: Num[] = [];
  for (const c of cited) {
    for (const v of c.values) out.push(...numbersOf(v));
    for (const d of c.dates) {
      const [y, mo, day] = d.split("-").map(Number) as [number, number, number];
      out.push({ text: String(y), clock: null, value: y, decimals: 0 }, { text: String(day), clock: null, value: day, decimals: 0 }, { text: String(mo), clock: null, value: mo, decimals: 0 });
    }
  }
  return out;
}

/** A written number matches an allowed one exactly, or as the allowed value rounded more coarsely. */
function matches(n: Num, allowed: Num[]): boolean {
  for (const a of allowed) {
    if (n.clock !== null || a.clock !== null) {
      if (n.clock !== null && a.clock !== null && (n.clock === a.clock || n.clock % 720 === a.clock % 720)) return true;
      continue;
    }
    if (n.decimals > a.decimals) continue; // finer than the display: cannot be checked
    const f = 10 ** n.decimals;
    if (Math.abs(Math.round(a.value * f) / f - n.value) < 1e-9) return true;
  }
  return false;
}

/** Causal wording ("caused", "led to", "because of", …). */
export const CAUSAL = /\b(caus(?:e|es|ed|ing)|made you|makes you|led to|leads to|lead to|result(?:s|ed)? in|because of|due to|drives|drove|trigger(?:s|ed)?|is why|was why)\b/i;
/** Words that turn causal wording into a disclaimer: "the data cannot show whether it caused …". */
const HEDGE = /\b(not|never|cannot|can[’']t|couldn[’']t|whether|doesn[’']t|don[’']t|didn[’']t|isn[’']t|wasn[’']t|won[’']t|no way to)\b/i;
const EXACT = /\b(measured exactly|exactly measured|precisely measured|measured precisely|exact (?:reading|measurement|count|value))\b/i;

export const CAUSAL_ASSOCIATION = "Causal wording for an association: the evidence supports “linked with”, not “caused”.";
export const CAUSAL_CLAIM = "Causal wording: Meridian's data shows what tended to come together, not what caused what.";

/** Rules 1 and 2: the citations exist and every number matches one of them. */
export function checkNumbers(sentence: string, resolve: Resolve): { reason: string | null; cited: Citable[] } {
  const cited: Citable[] = [];
  for (const id of citationsOf(sentence)) {
    const c = resolve(id);
    if (!c) return { reason: `Cites ${id}, which is not in the evidence.`, cited };
    cited.push(c);
  }
  const nums = numbersOf(sentence);
  if (nums.length && !cited.length) return { reason: `States ${nums[0]!.text} without citing where it comes from.`, cited };
  if (nums.length) {
    const allowed = allowedNumbers(cited);
    for (const n of nums) if (!matches(n, allowed)) return { reason: `${n.text} does not match any cited value.`, cited };
  }
  return { reason: null, cited };
}

/** Rule 3: the wording suits what the sentence cites. */
export function checkWording(sentence: string, cited: Citable[]): string | null {
  if (CAUSAL.test(sentence)) {
    if (cited.some((c) => c.kind === "association")) return CAUSAL_ASSOCIATION;
    if (!HEDGE.test(sentence)) return CAUSAL_CLAIM;
  }
  if (cited.some((c) => c.kind === "device_estimate") && EXACT.test(sentence)) return "Describes a device estimate as an exact measurement.";
  return null;
}

/** Checks one sentence; returns the reason it fails, or null when it passes. */
export function checkSentence(sentence: string, resolve: Resolve): string | null {
  const n = checkNumbers(sentence, resolve);
  return n.reason ?? checkWording(sentence, n.cited);
}

/** Keeps the sentences that pass and reports the rest. */
export function validateText(text: string, resolve: Resolve): { text: string; removed: Removal[] } {
  const kept: string[] = [];
  const removed: Removal[] = [];
  for (const s of sentencesOf(text)) {
    const reason = checkSentence(s, resolve);
    if (reason) removed.push({ text: s, reason });
    else kept.push(s);
  }
  return { text: kept.join(" "), removed };
}

/**
 * Validates every text of a briefing. A card whose body loses every sentence is dropped, as is
 * a contrary example or a held-up insight that fails. Ids that do not resolve are left out of
 * `ids`. Removals are appended to `removed`.
 */
export function validateBriefing(b: Briefing, resolve: Resolve): { briefing: Briefing; removed: Removal[] } {
  const removed: Removal[] = [];
  const check = (text: string): string => {
    const r = validateText(text, resolve);
    removed.push(...r.removed);
    return r.text;
  };
  const keepIds = (ids: string[]) => ids.filter((id) => resolve(id) !== undefined);

  const headline = check(b.headline);
  const coverageNote = b.coverageNote === null ? null : check(b.coverageNote) || null;

  const changed: BriefingItem[] = [];
  for (const it of b.changed) {
    const body = check(it.body);
    if (!body) continue;
    const next: BriefingItem = { ...it, title: check(it.title) || it.title, body, ids: keepIds(it.ids) };
    if (it.contraryExample) {
      const ce = check(it.contraryExample.body);
      if (ce) next.contraryExample = { ...it.contraryExample, body: ce, ids: keepIds(it.contraryExample.ids) };
      else delete next.contraryExample;
    }
    changed.push(next);
  }

  const heldUp = b.heldUp.flatMap((h) => {
    const body = check(h.body);
    return body ? [{ ...h, body, ids: keepIds(h.ids) }] : [];
  });

  let planVsActual = b.planVsActual;
  if (planVsActual) {
    const body = check(planVsActual.body);
    planVsActual = body ? { body, ids: keepIds(planVsActual.ids) } : null;
  }

  const measureNext = b.measureNext.flatMap((m) => {
    const question = check(m.question);
    if (!question) return [];
    return [{ question, smallestInput: check(m.smallestInput), why: check(m.why), ids: keepIds(m.ids) }];
  });

  let experimentSuggestion = b.experimentSuggestion;
  if (experimentSuggestion) {
    const question = check(experimentSuggestion.question);
    experimentSuggestion = question ? { ...experimentSuggestion, question } : null;
  }

  const questionsForYou = b.questionsForYou.map(check).filter((q) => q.length > 0);

  return {
    briefing: { ...b, headline, coverageNote, changed, heldUp, planVsActual, measureNext, experimentSuggestion, questionsForYou, removed: [...b.removed, ...removed] },
    removed,
  };
}
