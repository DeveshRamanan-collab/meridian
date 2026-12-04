/**
 * Checking a trial's protocol (PLAN.md 22.1 and 22.7, A61, A65; NOTES T1).
 *
 * Meridian runs trials of low-risk routines only. A question or condition that names a medicine,
 * a supplement, a dose, alcohol or another drug, or something needing clinical supervision, is
 * refused with one sentence. Everything else is checked field by field, each problem said as a
 * sentence. Pure: the protocol and what the vault knows in, the check out.
 */
import type { ProtocolCheck, ProtocolInput } from "../contracts/experiments";
import type { CanonicalUnit } from "../contracts/types";
import { stableJson } from "../engine/data";
import { sha256Hex } from "../util/sha256";
import { parseIsoDate } from "../util/tz";

export const MIN_DAYS = 14;
export const MAX_DAYS = 84;
export const MAX_CARRYOVER = 2;
export const MAX_EXPLORATORY = 5;
const SEED = /^[A-Za-z0-9_-]{1,40}$/;
const LOG_COLUMN = /^log\.[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * Words that put a trial outside what Meridian will schedule: medicines and their forms, doses,
 * supplements, alcohol and other drugs, and clinical care. Matched as whole words or word starts.
 */
const REFUSED =
  /\b(medic\w*|medicine\w*|drugs?|dos(e|es|ed|ing|age)|\d+\s*mg|milligrams?|micrograms?|pills?|capsules?|supplement\w*|vitamins?|melatonin|magnesium|creatine|ashwagandha|prescri\w*|antidepress\w*|ssris?|insulin|ibuprofen|paracetamol|acetaminophen|aspirin|antihistamine\w*|steroids?|inhalers?|alcohol\w*|beers?|wine|spirits|vodka|whisk(e)?y|nicotine|vap(e|es|ing)|cigarettes?|cannabis|cbd|thc|clinical\w*|injections?)\b/i;

export const REFUSAL =
  "Meridian only runs trials of low-risk routines, such as the timing of sleep, meals, caffeine, walks, workouts, screens, light and study blocks; medicines, supplements, doses, alcohol and other drugs are for you and your doctor or pharmacist, so it will not schedule this one.";

/** The refusal sentence when any of the texts names something out of bounds, else null. */
export function refusalFor(texts: unknown[]): string | null {
  for (const t of texts) if (typeof t === "string" && REFUSED.test(t)) return REFUSAL;
  return null;
}

export interface ProtocolContext {
  /** A day-table or log column's label and unit, or null for a column the vault does not know. */
  column(id: string): { label: string; unit: CanonicalUnit } | null;
  /** Today's day number in the vault's zone. */
  today: number;
}

const text = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const int = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** Every problem with a protocol, the refusal if it is out of bounds, and the outcome's label and unit. */
export function checkProtocol(p: ProtocolInput, ctx: ProtocolContext): ProtocolCheck {
  if (!p || typeof p !== "object") return { ok: false, refused: null, problems: ["A protocol must be an object."], outcome: null };
  const problems: string[] = [];
  const conditions = Array.isArray(p.conditions) ? p.conditions : [];
  const refused = refusalFor([p.question, ...conditions]);
  if (!text(p.question, 200)) problems.push("The question must be text of 1 to 200 characters.");
  if (conditions.length !== 2 || !conditions.every((c) => text(c, 80))) problems.push("There must be two conditions, each text of 1 to 80 characters.");
  else if (conditions[0]!.trim().toLowerCase() === conditions[1]!.trim().toLowerCase()) problems.push("The two conditions must differ.");
  const col = typeof p.outcome?.column === "string" ? p.outcome.column : "";
  const outcome = col ? ctx.column(col) : null;
  if (!outcome) problems.push(col ? `"${col}" is not a measure or rating Meridian knows.` : "The primary outcome must name a measure or a rating.");
  if (p.outcome?.measuredAt !== undefined && !text(p.outcome.measuredAt, 40)) problems.push("When the outcome is measured must be text of 1 to 40 characters.");
  if (p.better !== "higher" && p.better !== "lower") problems.push('Say whether higher or lower is better for the outcome ("higher" or "lower").');
  if (!(typeof p.meaningfulDifference === "number" && Number.isFinite(p.meaningfulDifference) && p.meaningfulDifference > 0)) problems.push("The difference that matters must be a number above 0, chosen before the first day.");
  const d = p.design;
  if (!d || typeof d !== "object") problems.push("The design is missing.");
  else {
    const start = typeof d.start === "string" ? parseIsoDate(d.start) : NaN;
    if (!Number.isFinite(start)) problems.push(`"${String(d.start)}" is not a date like 2026-12-07.`);
    else if (start < ctx.today) problems.push("The first day must be today or later.");
    if (!int(d.days, MIN_DAYS, MAX_DAYS)) problems.push(`A trial runs ${MIN_DAYS} to ${MAX_DAYS} days.`);
    if (d.blocking !== "weekday" && d.blocking !== "none") problems.push('Blocking must be "weekday" or "none".');
    if (!int(d.carryoverDays, 0, MAX_CARRYOVER)) problems.push(`Carryover days must be 0, 1 or ${MAX_CARRYOVER}.`);
  }
  const ex = p.exploratory ?? [];
  if (!Array.isArray(ex) || ex.length > MAX_EXPLORATORY) problems.push(`At most ${MAX_EXPLORATORY} exploratory outcomes.`);
  else
    for (const e of ex) {
      if (typeof e !== "string" || !ctx.column(e)) problems.push(`"${String(e)}" is not a measure or rating Meridian knows.`);
      else if (e === col) problems.push("An exploratory outcome cannot be the primary outcome.");
    }
  if (p.seed !== undefined && !(typeof p.seed === "string" && SEED.test(p.seed))) problems.push('A seed is letters, digits, "-" and "_", at most 40 characters.');
  return { ok: !refused && problems.length === 0, refused, problems, outcome };
}

/** A rating that has not been logged yet is still a valid outcome: it will be logged during the trial. */
export const isLogColumn = (id: string) => LOG_COLUMN.test(id);

/** The protocol as it is locked: every field present, in a fixed order. */
export function lockedProtocol(p: ProtocolInput, seed: string): Required<Omit<ProtocolInput, "exploratory">> & { exploratory: string[] } {
  return {
    question: p.question.trim(),
    conditions: [p.conditions[0].trim(), p.conditions[1].trim()],
    outcome: p.outcome.measuredAt === undefined ? { column: p.outcome.column } : { column: p.outcome.column, measuredAt: p.outcome.measuredAt.trim() },
    better: p.better,
    meaningfulDifference: p.meaningfulDifference,
    design: { start: p.design.start, days: p.design.days, blocking: p.design.blocking, carryoverDays: p.design.carryoverDays },
    exploratory: [...(p.exploratory ?? [])],
    seed,
  };
}

/** SHA-256 of the protocol written canonically (keys sorted), as lowercase hex. */
export function protocolHash(p: object): string {
  return sha256Hex(new TextEncoder().encode(stableJson(p)));
}
