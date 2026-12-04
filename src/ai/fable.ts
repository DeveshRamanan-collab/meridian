/**
 * Fable's briefing and Ask answers (PLAN.md 24.2, 24.3): one `sample` call naming
 * `claude-fable-5-2` with the read-only tools, then the reply is parsed, every sentence is
 * checked by the validator (src/evidence/validate.ts) against the facts and the tool results
 * Claude received, and the whole exchange goes into the Transparency Ledger. What reaches the
 * screen is only what passed; what was removed is listed with its reason.
 *
 * If another model answered, the result says so ("fallback_model", `fallback: true`). A failure
 * is recorded in the ledger too and rejects with a contract error; the deterministic briefing and
 * the offline answer stay available, so Fable is an upgrade, never a dependency.
 */
import type { AskAnswer, AskDelta, Briefing, BriefingDelta, CoreError, IsoWeek, SnapshotId } from "../contracts/types";
import { FABLE_MODEL } from "../evidence/briefing";
import { citationsOf, validateBriefing, validateText, type Citable, type Removal } from "../evidence/validate";
import { coreError } from "../util/errors";
import type { Ledger, LedgerEntry, LedgerToolCall } from "./ledger";
import { parseBriefingReply, ReplyError } from "./parse";
import { isSamplerError, sampleEffort, type AiTool, type Sampler, type SamplerResult } from "./sampler";

const enc = new TextEncoder();

export interface FableCall {
  sampler: Sampler;
  ledger: Ledger;
  /** Citable facts of the snapshot. */
  fact(id: string): Citable | undefined;
  /** Builds the tools with a recorder; the call collects what they return. */
  tools(record: (call: LedgerToolCall, citable: Citable | null) => void, status: (text: string) => void): AiTool[];
  cancelled(): boolean;
  now(): number;
}

/** Platform codes that mean Claude is not available in this view at all (never retried). */
const UNAVAILABLE = ["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed", "tools_unavailable"];

/**
 * What the person reads for each platform code that is not "unavailable" or "cancelled", one per
 * code in the platform's `SampleErrorCode` (src/platform/contract/sample.d.ts), so every code is
 * handled on purpose (PLAN.md 30, F2 test 6). An unknown code reads as `upstream_error`, as the
 * platform asks. Meridian sends no images and never calls `json`, so the image and JSON codes
 * should not occur; they still get words of their own.
 */
const REASON: Record<string, string> = {
  rate_limited: "Claude is busy or your usage limit was reached; try again later",
  session_expired: "you need to sign in to Claude again",
  refused: "Claude declined this request",
  prompt_too_large: "the week's data was too large to send",
  empty_completion: "Claude returned no text",
  invalid_request: "Meridian's request was not in a form Claude accepts",
  transform_error: "Meridian's request could not be prepared",
  queue_overflow: "too many requests were waiting to start; try again in a moment",
  upstream_error: "the connection to Claude failed; try again",
  invalid_json: "Claude's reply could not be read; try again",
  images_unavailable: "this window cannot send images to Claude",
  image_rejected: "Claude could not take the image that was sent",
};

/** The ledger's error code and the contract error for a failed call. */
export function failure(e: unknown): { code: string; error: CoreError } {
  if (isSamplerError(e)) {
    const code = e.code;
    if (code === "cancelled") return { code, error: coreError("cancelled", "The request to Claude was stopped.") };
    if (UNAVAILABLE.includes(code)) return { code, error: { code: "permission_denied", message: "Claude is not available in this view, or was not allowed. The version made without Claude is shown instead.", detail: { sample: code } } };
    const why = REASON[code] ?? REASON.upstream_error!;
    return { code, error: { code: "internal", message: `Claude could not answer: ${why}. The version made without Claude is shown instead.`, detail: { sample: code, message: e.message } } };
  }
  if (e && typeof e === "object" && "code" in e && "message" in e) return { code: String((e as CoreError).code), error: e as CoreError };
  return { code: "internal", error: coreError("internal", e instanceof Error ? e.message : String(e)) };
}

async function ask(c: FableCall, o: { feature: LedgerEntry["feature"]; subject: string; prompt: string; effort: "low" | "medium" | "high"; trimmed: string[]; onText?: (text: string) => void; status: (text: string) => void }) {
  const citables = new Map<string, Citable>();
  const calls: LedgerToolCall[] = [];
  const tools = c.tools(
    (call, citable) => {
      calls.push(call);
      if (citable) citables.set(citable.id, citable);
    },
    o.status,
  );
  const id = c.ledger.nextId();
  const base = { id, lane: "R" as const, feature: o.feature, subject: o.subject, modelRequested: FABLE_MODEL, effort: o.effort, inputBytes: enc.encode(o.prompt).length, payload: o.prompt, trimmed: o.trimmed };
  let result: SamplerResult;
  try {
    result = await c.sampler(o.prompt, { model: FABLE_MODEL, modelTier: "complex", effort: o.effort, tools, cancelled: c.cancelled, cache: false, onText: o.onText ? ({ text }) => o.onText!(text) : undefined });
  } catch (e) {
    const f = failure(e);
    const kept = isSamplerError(e) ? (e.text ?? null) : null;
    await c.ledger.append({ ...base, modelApplied: null, tierApplied: null, outputBytes: kept ? enc.encode(kept).length : 0, reply: kept, tools: calls, outcome: f.code, removed: 0 });
    // the failed call is in the ledger too; say which record it is
    throw { ...f.error, detail: { ...(f.error.detail ?? {}), ledgerId: id } } satisfies CoreError;
  }
  const resolve = (cid: string) => c.fact(cid) ?? citables.get(cid);
  return { ledgerId: id, base, result, calls, resolve };
}

export interface FableBriefingInput {
  week: IsoWeek;
  snapshot: SnapshotId;
  prompt: string;
  trimmed: string[];
  effort?: "medium" | "high";
  columns: Set<string>;
  emit(d: BriefingDelta): void;
}

export async function fableBriefing(c: FableCall, i: FableBriefingInput): Promise<Briefing> {
  i.emit({ type: "status", text: "Asking Claude (Fable 5.2) to read the week" });
  let writing = false;
  const a = await ask(c, {
    feature: "briefing",
    subject: i.week,
    prompt: i.prompt,
    effort: sampleEffort(i.effort, "high"),
    trimmed: i.trimmed,
    status: (text) => i.emit({ type: "status", text }),
    onText: () => {
      if (!writing) i.emit({ type: "status", text: "Claude is writing the briefing" });
      writing = true;
    },
  });
  const fable = a.result.modelApplied === FABLE_MODEL;
  const record = (outcome: string, removed: number) =>
    c.ledger.append({ ...a.base, modelApplied: a.result.modelApplied ?? null, tierApplied: a.result.modelTierApplied, outputBytes: enc.encode(a.result.text).length, reply: a.result.text, tools: a.calls, outcome, removed });
  let parsed: ReturnType<typeof parseBriefingReply>;
  try {
    parsed = parseBriefingReply(a.result.text, { week: i.week, snapshot: i.snapshot, createdAt: c.now(), origin: fable ? "fable" : "fallback_model", ...(a.result.modelApplied ? { model: a.result.modelApplied } : {}), columns: i.columns });
  } catch (e) {
    await record("invalid_reply", 0);
    throw coreError("internal", e instanceof ReplyError ? `Claude's reply could not be read: ${e.message} The deterministic briefing is shown instead.` : String(e));
  }
  i.emit({ type: "status", text: "Checking every number against the facts" });
  const v = validateBriefing(parsed.briefing, a.resolve);
  const removed: Removal[] = [...v.removed, ...parsed.problems.map((p) => ({ text: p, reason: "The reply did not follow the briefing's format." }))];
  const briefing: Briefing = { ...v.briefing, removed, ledgerId: a.ledgerId };
  if (!briefing.headline) briefing.headline = "Claude's headline did not pass the checks; the cards below did.";
  await record("ok", removed.length);
  i.emit({ type: "headline", text: briefing.headline });
  briefing.changed.forEach((item, index) => i.emit({ type: "item", section: "changed", index, item }));
  for (const r of removed) i.emit({ type: "removed", text: r.text, reason: r.reason });
  i.emit({ type: "done", briefing });
  return briefing;
}

export interface FableAskInput {
  answerId: string;
  conversationId: string;
  question: string;
  prompt: string;
  trimmed: string[];
  effort?: "medium" | "high" | "xhigh";
  emit(d: AskDelta): void;
}

export async function fableAsk(c: FableCall, i: FableAskInput): Promise<AskAnswer> {
  i.emit({ type: "status", text: "Asking Claude (Fable 5.2)" });
  const a = await ask(c, { feature: "ask", subject: i.conversationId, prompt: i.prompt, effort: sampleEffort(i.effort, "medium"), trimmed: i.trimmed, status: (text) => i.emit({ type: "status", text }) });
  const fable = a.result.modelApplied === FABLE_MODEL;
  const v = validateText(a.result.text.trim(), a.resolve);
  await c.ledger.append({ ...a.base, modelApplied: a.result.modelApplied ?? null, tierApplied: a.result.modelTierApplied, outputBytes: enc.encode(a.result.text).length, reply: a.result.text, tools: a.calls, outcome: "ok", removed: v.removed.length });
  const body = v.text || "None of Claude's sentences passed the checks, so there is nothing to show. The removed sentences are listed below.";
  const queries = a.calls.filter((t) => t.id && t.name === "run_method").map((t) => ({ plain: plainCall(t), definitions: [], receipt: t.id }));
  for (const q of queries) i.emit({ type: "query", plain: q.plain, definitions: [] });
  i.emit({ type: "text", text: body });
  for (const r of v.removed) i.emit({ type: "removed", text: r.text, reason: r.reason });
  const answer: AskAnswer = {
    id: i.answerId,
    conversationId: i.conversationId,
    question: i.question,
    mode: "fable",
    ...(a.result.modelApplied ? { model: a.result.modelApplied } : {}),
    body,
    ids: [...new Set(citationsOf(body))],
    queries,
    charts: [],
    goTo: [],
    removed: v.removed,
    fallback: !fable,
    ledgerId: a.ledgerId,
    createdAt: c.now(),
  };
  i.emit({ type: "done", answer });
  return answer;
}

function plainCall(t: LedgerToolCall): string {
  const input = (t.input ?? {}) as { method?: string; params?: Record<string, unknown> };
  const method = String(input.method ?? t.name).replace(/_/g, " ");
  const params = input.params && Object.keys(input.params).length ? ` with ${Object.entries(input.params).map(([k, v]) => `${k} ${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ")}` : "";
  return `Ran ${method}${params}`;
}
