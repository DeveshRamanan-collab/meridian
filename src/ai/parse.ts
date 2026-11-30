/**
 * Reads Claude's reply to a briefing prompt (PLAN.md 24.3) into the contract's `Briefing`. The
 * reply is read tolerantly, the way the platform's `sample.json` reads one: the whole reply as
 * JSON, else the body of one Markdown code fence, else the text from the first `{` to the last
 * `}`. Fields are checked one by one: a malformed card is left out and reported, never guessed.
 * Validation of the text itself (citations, numbers, wording) is the validator's job
 * (src/evidence/validate.ts), which runs after this.
 */
import type { Briefing, BriefingItem, IsoDate, IsoWeek, Maturity, SnapshotId } from "../contracts/types";

export class ReplyError extends Error {
  constructor(
    message: string,
    readonly raw: string,
  ) {
    super(message);
  }
}

/** The one JSON value in a reply, or throws `ReplyError`. */
export function extractJson(reply: string): unknown {
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const whole = tryParse(reply.trim());
  if (whole !== undefined) return whole;
  const fences = [...reply.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  if (fences.length === 1) {
    const v = tryParse(fences[0]![1]!.trim());
    if (v !== undefined) return v;
  }
  const a = reply.indexOf("{");
  const b = reply.lastIndexOf("}");
  if (a >= 0 && b > a) {
    const v = tryParse(reply.slice(a, b + 1));
    if (v !== undefined) return v;
  }
  throw new ReplyError("The reply held no JSON object.", reply);
}

const MATURITIES: Maturity[] = ["recorded_event", "device_estimate", "exact_arithmetic", "calculated", "association", "experiment_result", "forecast"];
const CONFIDENCE = ["low", "medium", "high"] as const;
const HELD_UP = ["supported", "weakened", "replicated", "retired"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const str = (v: unknown): string | null => (typeof v === "string" ? v.trim() : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export interface ParseContext {
  week: IsoWeek;
  snapshot: SnapshotId;
  createdAt: number;
  origin: "fable" | "fallback_model";
  model?: string;
  /** Day-table columns a chart may name. */
  columns: Set<string>;
}

/** Parses a briefing reply. Malformed parts are dropped and listed in `problems`. */
export function parseBriefingReply(reply: string, ctx: ParseContext): { briefing: Briefing; problems: string[] } {
  const root = obj(extractJson(reply));
  if (!root) throw new ReplyError("The reply's JSON is not an object.", reply);
  const problems: string[] = [];
  const headline = str(root.headline);
  if (!headline) throw new ReplyError("The reply has no headline.", reply);

  const changed: BriefingItem[] = [];
  list(root.changed).forEach((raw, i) => {
    const c = obj(raw);
    const title = str(c?.title);
    const body = str(c?.body);
    if (!c || !title || !body) {
      problems.push(`Card ${i + 1} has no title or body.`);
      return;
    }
    const maturity = MATURITIES.includes(c.maturity as Maturity) ? (c.maturity as Maturity) : "association";
    if (maturity !== c.maturity) problems.push(`Card ${i + 1} had an unknown maturity; it is treated as an association.`);
    const confidence = CONFIDENCE.includes(c.confidence as (typeof CONFIDENCE)[number]) ? (c.confidence as BriefingItem["confidence"]) : "low";
    const item: BriefingItem = { title, body, ids: strs(c.ids), maturity, confidence };
    const ce = obj(c.contrary_example);
    if (ce) {
      const date = str(ce.date);
      const ceBody = str(ce.body);
      if (date && DATE.test(date) && ceBody) item.contraryExample = { date: date as IsoDate, body: ceBody, ids: strs(ce.ids) };
      else problems.push(`Card ${i + 1}'s contrary example was malformed and is left out.`);
    }
    const ch = obj(c.chart);
    if (ch) {
      const metric = str(ch.metric);
      const from = str(ch.from);
      const to = str(ch.to);
      if (metric && ctx.columns.has(metric) && from && to && DATE.test(from) && DATE.test(to) && from <= to) {
        item.chart = { metric, from: from as IsoDate, to: to as IsoDate, overlay: str(ch.overlay), step: "day" };
      } else problems.push(`Card ${i + 1}'s chart named an unknown column or bad dates and is left out.`);
    }
    changed.push(item);
  });
  if (changed.length > 3) {
    problems.push(`${changed.length} cards came back; the first three are kept.`);
    changed.length = 3;
  }

  const heldUp = list(root.held_up).flatMap((raw) => {
    const h = obj(raw);
    const insightId = str(h?.insight_id);
    const body = str(h?.body);
    const status = h?.status as (typeof HELD_UP)[number];
    if (!h || !insightId || !body || !HELD_UP.includes(status)) {
      problems.push("A held-up insight was malformed and is left out.");
      return [];
    }
    return [{ insightId, status, body, ids: strs(h.ids) }];
  });

  const pva = obj(root.plan_vs_actual);
  const planVsActual = pva && str(pva.body) ? { body: str(pva.body)!, ids: strs(pva.ids) } : null;

  const measureNext = list(root.measure_next).flatMap((raw) => {
    const m = obj(raw);
    const question = str(m?.question);
    if (!m || !question) return [];
    return [{ question, smallestInput: str(m.smallest_input) ?? "", why: str(m.why) ?? "", ids: strs(m.ids) }];
  });

  const ex = obj(root.experiment_suggestion);
  let experimentSuggestion: Briefing["experimentSuggestion"] = null;
  if (ex) {
    const question = str(ex.question);
    const conditions = strs(ex.conditions);
    const outcome = str(ex.outcome);
    const days = typeof ex.duration_days === "number" && Number.isFinite(ex.duration_days) ? Math.round(ex.duration_days) : NaN;
    if (question && conditions.length >= 2 && outcome && days >= 7 && days <= 120) experimentSuggestion = { question, conditions, outcome, durationDays: days };
    else problems.push("The experiment suggestion was malformed and is left out.");
  }

  const coverage = root.coverage_note === null ? null : str(root.coverage_note);
  const briefing: Briefing = {
    week: ctx.week,
    snapshot: ctx.snapshot,
    origin: ctx.origin,
    ...(ctx.model ? { model: ctx.model } : {}),
    headline,
    coverageNote: coverage || null,
    changed,
    heldUp,
    planVsActual,
    measureNext,
    experimentSuggestion,
    questionsForYou: strs(root.questions_for_you).filter(Boolean).slice(0, 5),
    removed: [],
    createdAt: ctx.createdAt,
  };
  return { briefing, problems };
}
