/**
 * The Ask conversation as signals (PLAN.md 10.8). The core answers; this file starts a
 * question, folds the stream of deltas into the turn on screen, and keeps the conversation
 * id so a follow-up continues it. Nothing here writes or checks an answer: text arrives
 * already validated, with its citations.
 */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import type { AskAnswer, AskDefinition, AskDelta, AskMode, CoreError, MeridianCore } from "@/contracts";
import { core, invalidateResources, onVaultSwitch } from "../core";
import { selection } from "../selection";
import { announce, askOpen } from "../ui";

export interface AskQuery {
  plain: string;
  definitions: AskDefinition[];
}

export interface Turn {
  key: number;
  question: string;
  mode: AskMode;
  state: "running" | "done" | "failed" | "stopped";
  /** The real step in progress, in the core's words. */
  status: string;
  queries: AskQuery[];
  /** The answer so far: sentences as they arrive, then the finished body. */
  body: string;
  charts: AskAnswer["charts"];
  removed: AskAnswer["removed"];
  answer: AskAnswer | null;
  problem: string | null;
}

const turnsSignal = signal<Turn[]>([]);
const modeSignal = signal<AskMode>("fable");
/** Whether Claude can be asked in this window; not known until the core has said. */
const claudeSignal = signal<boolean | undefined>(undefined);

export const turns: ReadonlySignal<Turn[]> = turnsSignal;
/** Who answers the next question. Without Claude it is always this Mac, whatever was chosen before. */
export const askMode: ReadonlySignal<AskMode> = computed(() => (claudeSignal.value === false ? "offline" : modeSignal.value));
/** False when the core has said Claude cannot be asked here: the choice of who answers is not offered. */
export const claudeCanAnswer: ReadonlySignal<boolean> = computed(() => claudeSignal.value !== false);

let conversationId: string | undefined;
let running: { cancel(): void } | null = null;
let seq = 0;

export function setAskMode(mode: AskMode): void {
  modeSignal.value = mode;
}

/** What the core says about Claude in this window (`core.ai.status`), or undefined while it is not known. */
export function setClaudeAvailable(available: boolean | undefined): void {
  claudeSignal.value = available;
}

export function isAnswering(): boolean {
  return turnsSignal.peek().some((t) => t.state === "running");
}

/** One delta folded into a turn. Pure, so the stream's effect on the screen is tested directly. */
export function applyDelta(turn: Turn, d: AskDelta): Turn {
  switch (d.type) {
    case "status":
      return { ...turn, status: d.text };
    case "query":
      return { ...turn, queries: [...turn.queries, { plain: d.plain, definitions: d.definitions }] };
    case "text":
      return { ...turn, body: turn.body ? `${turn.body} ${d.text}` : d.text };
    case "chart":
      return { ...turn, charts: [...turn.charts, d.chart] };
    case "removed":
      return { ...turn, removed: [...turn.removed, { text: d.text, reason: d.reason }] };
    case "done":
      return finish(turn, d.answer);
    case "error":
      return { ...turn, state: "failed", status: "", problem: d.message };
  }
}

/** The finished answer replaces what streamed: it is the validated record. */
export function finish(turn: Turn, answer: AskAnswer): Turn {
  return { ...turn, state: "done", status: "", body: answer.body, charts: answer.charts, removed: answer.removed, queries: answer.queries.map((q) => ({ plain: q.plain, definitions: q.definitions })), answer, problem: null };
}

function patch(key: number, fn: (t: Turn) => Turn): void {
  turnsSignal.value = turnsSignal.peek().map((t) => (t.key === key ? fn(t) : t));
}

/** Asks a question in the current conversation. `definitions` re-runs it under edited terms (A74). */
export function askQuestion(question: string, opts: { definitions?: AskDefinition[]; core?: MeridianCore | null } = {}): void {
  const c = opts.core === undefined ? core.peek() : opts.core;
  const q = question.trim();
  if (!c || !q || isAnswering()) return;
  const key = ++seq;
  const mode = askMode.peek();
  turnsSignal.value = [...turnsSignal.peek(), { key, question: q, mode, state: "running", status: "Starting", queries: [], body: "", charts: [], removed: [], answer: null, problem: null }];
  let handle;
  try {
    handle = c.ask.ask({ question: q, mode, conversationId, selection: selection.peek(), ...(opts.definitions?.length ? { definitions: opts.definitions } : {}) });
  } catch (e) {
    patch(key, (t) => ({ ...t, state: "failed", status: "", problem: messageOf(e) }));
    return;
  }
  running = handle;
  const stop = handle.onProgress((d) => patch(key, (t) => (t.state === "running" ? applyDelta(t, d) : t)));
  handle.done.then(
    (answer) => {
      stop();
      // A new conversation was started meanwhile (or another vault opened): this answer belongs to the one that was dropped.
      if (running !== handle) return;
      running = null;
      conversationId = answer.conversationId;
      patch(key, (t) => finish(t, answer));
      // A call to Claude is a new row in the list of what was sent.
      if (mode !== "offline") invalidateResources("ai.ledger");
      announce("The answer is ready");
    },
    (e: unknown) => {
      stop();
      if (running !== handle) return;
      running = null;
      const stopped = (e as CoreError | undefined)?.code === "cancelled";
      patch(key, (t) => ({ ...t, state: stopped ? "stopped" : "failed", status: "", problem: stopped ? null : messageOf(e) }));
      if (mode !== "offline") invalidateResources("ai.ledger");
      announce(stopped ? "Stopped" : "The question could not be answered");
    },
  );
}

export function stopAnswer(): void {
  running?.cancel();
}

/** Opens the panel and asks straight away: "Tell me more" on a card. */
export function askAbout(question: string): void {
  askOpen.value = true;
  askQuestion(question);
}

export function newConversation(): void {
  running?.cancel();
  running = null;
  conversationId = undefined;
  turnsSignal.value = [];
}

// A conversation is about one vault's data, so it does not follow the app to another vault.
onVaultSwitch(newConversation);

function messageOf(e: unknown): string {
  const m = (e as { message?: unknown } | undefined)?.message;
  return typeof m === "string" && m ? m : "Something went wrong while answering.";
}

/** Tests only. */
export function resetAsk(): void {
  newConversation();
  modeSignal.value = "fable";
  claudeSignal.value = undefined;
  seq = 0;
}
