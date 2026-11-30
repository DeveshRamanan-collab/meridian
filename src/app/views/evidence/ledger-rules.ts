/**
 * The Transparency Ledger's words and small pure steps (PLAN.md 24.14): what a row says
 * about one call to Claude, and how the list is searched. Sizes, counts and outcomes are the
 * core's; nothing is worked out here. No DOM and no core calls.
 */
import type { AiCall, AiCallSummary } from "@/contracts";
import { formatBytes, formatInt, formatWeek } from "@/ui/format";

export type LedgerFilter = "all" | AiCall["feature"];

export const LEDGER_FILTERS: { value: LedgerFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "briefing", label: "Briefings" },
  { value: "ask", label: "Questions" },
];

export const featureWords: Record<AiCall["feature"], string> = { briefing: "Weekly briefing", ask: "Question in Ask" };

const WEEK = /^\d{4}-W\d{2}$/;

/** What the call was for: "Week 48 · 23–29 Nov" for a briefing, the conversation for a question. */
export function subjectWords(call: Pick<AiCallSummary, "feature" | "subject">): string {
  if (call.feature === "briefing" && WEEK.test(call.subject)) return formatWeek(call.subject as Parameters<typeof formatWeek>[0], { dates: true, year: true });
  if (call.feature === "ask") return "A question you asked";
  return call.subject;
}

const OUTCOMES: Record<string, string> = {
  ok: "Answered",
  invalid_reply: "The reply could not be used",
  rate_limited: "Claude was busy and did not answer",
  not_granted: "Claude was not allowed in this window",
  cancelled: "Stopped before it finished",
  timeout: "Claude took too long",
};

/** How the call ended. A code this screen does not know is shown as the core gave it. */
export function outcomeWords(outcome: string): { label: string; ok: boolean } {
  return { label: OUTCOMES[outcome] ?? `Did not finish (${outcome})`, ok: outcome === "ok" };
}

/** Which model was asked for and whether it is the one that answered. */
export function modelWords(call: Pick<AiCallSummary, "modelRequested" | "modelApplied" | "tierApplied" | "outcome">): string {
  if (call.modelApplied) return call.modelApplied === call.modelRequested ? call.modelRequested : `${call.modelApplied} answered; ${call.modelRequested} was asked for`;
  if (call.outcome !== "ok") return `${call.modelRequested} was asked`;
  return `Another model answered${call.tierApplied ? ` (the "${call.tierApplied}" tier)` : ""}; ${call.modelRequested} was asked for`;
}

/** "81 KB sent, 6 KB back". */
export function sizeWords(call: Pick<AiCallSummary, "inputBytes" | "outputBytes">): string {
  return `${formatBytes(call.inputBytes)} sent, ${formatBytes(call.outputBytes)} back`;
}

const count = (n: number, one: string, many: string) => `${formatInt(n)} ${n === 1 ? one : many}`;

/** The rest of what the core recorded about a call, one short sentence each. */
export function noteWords(call: Pick<AiCallSummary, "toolCount" | "removed" | "trimmed" | "expired" | "effort">): string[] {
  const out: string[] = [];
  if (call.toolCount > 0) out.push(`Claude ran ${count(call.toolCount, "read-only query", "read-only queries")} on your data.`);
  if (call.removed > 0) out.push(`${count(call.removed, "sentence was", "sentences were")} removed before anything was shown, because a number could not be verified.`);
  if (call.trimmed.length > 0) out.push(`Shortened to fit what one call can hold: ${call.trimmed.join("; ")}.`);
  if (call.expired) out.push("What was sent and the reply have been blanked, as they are after 90 days. The rest of the record is kept.");
  return out;
}

/** True when the row is of the kind asked for and every word of the query is found in what it shows. */
export function matchCall(call: AiCallSummary, query: string, filter: LedgerFilter = "all"): boolean {
  if (filter !== "all" && call.feature !== filter) return false;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [featureWords[call.feature], subjectWords(call), call.subject, modelWords(call), outcomeWords(call.outcome).label, call.outcome, call.effort].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** A tool's input as text. It is shown as text and never run or rendered as markup. */
export function inputText(input: unknown): string {
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 1) ?? "";
  } catch {
    return String(input);
  }
}

/** A model's id with hyphens that do not break, so it stays on one line inside a sentence. */
const whole = (id: string) => id.replace(/-/g, "\u2011");

/** What the page says about Claude's availability in this window. */
export function availabilityWords(status: { claude: boolean; tools: boolean; model: string } | undefined): { label: string; note: string; ok: boolean } | null {
  if (!status) return null;
  if (!status.claude) return { label: "Claude cannot be asked in this window", note: "Briefings are the ones computed on this Mac, and Ask answers from the engine on this Mac. Nothing is sent.", ok: false };
  return {
    label: "Claude can be asked in this window",
    note: status.tools ? `Briefings and answers ask for ${whole(status.model)}, which can run read-only queries on your data while it writes.` : `Briefings and answers ask for ${whole(status.model)}. It is given the week's data and cannot run queries of its own here.`,
    ok: true,
  };
}
