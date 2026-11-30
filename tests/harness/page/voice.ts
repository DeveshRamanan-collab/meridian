/**
 * Page half of `tts` and `dictation`. Nothing is spoken and nothing is heard: the mock
 * walks the states `tts.d.ts` and `dictation.d.ts` describe on short timers, checks the
 * rules about clicks, and lets the test play the viewer (a Stop, scripted phrases).
 */

import type { DictationStep } from "../protocol";
import { coded, deepFreeze, delay, getConfig, hadGesture, hostCall, logged, onHostEvent, toRejection } from "./bridge";

type Listener<E> = (event: E) => void;

/** A set of handlers with the contract's unsubscribe: synchronous and idempotent. */
function subscribers<E>(): { add(handler: Listener<E>): () => void; emit(event: E): void } {
  const handlers = new Set<Listener<E>>();
  return {
    add(handler) {
      if (typeof handler !== "function") return () => {};
      handlers.add(handler);
      return () => void handlers.delete(handler);
    },
    emit(event) {
      for (const handler of [...handlers]) {
        try {
          handler(event);
        } catch (error) {
          console.error(error);
        }
      }
    },
  };
}

// ----- tts -----

type TtsState = Claude.tts.State;
type TtsEnd = Claude.tts.EndReason;

interface QueuedLine {
  id?: string;
  owner: PendingSpeak;
}

interface PendingSpeak {
  remaining: number;
  playedMs: number;
  resolve(value: { playedMs: number }): void;
  reject(error: unknown): void;
}

export function buildTts(): typeof Claude.tts {
  const settings = getConfig().tts;
  const stateSubs = subscribers<{ state: TtsState; reason?: TtsEnd }>();
  const lineSubs = subscribers<{ line: number; id?: string }>();
  const positionSubs = subscribers<{ ms: number; line: number; id?: string }>();
  let state: TtsState = "idle";
  let queue: QueuedLine[] = [];
  let pending = new Set<PendingSpeak>();
  let nextLine = 0;
  let reading = 0;
  let paused = false;

  const setState = (next: TtsState, reason?: TtsEnd): void => {
    if (next === state && next !== "idle") return;
    state = next;
    stateSubs.emit(next === "idle" && reason ? { state: next, reason } : { state: next });
  };

  /** Ends the reading under way: every pending call rejects "stopped" with the reason. */
  const endReading = (reason: TtsEnd, code: Claude.tts.ErrorCode = "stopped"): void => {
    if (state === "idle") return;
    reading += 1;
    const waiting = [...pending];
    pending = new Set();
    queue = [];
    paused = false;
    setState("idle", reason);
    for (const call of waiting) {
      call.reject(toRejection(coded(code, `the reading ended: ${reason}`, code === "stopped" ? { reason } : undefined)));
    }
  };

  const play = async (): Promise<void> => {
    const mine = reading;
    const alive = (): boolean => mine === reading;
    await delay(settings.startDelayMs);
    if (!alive()) return;
    if (settings.outcome) {
      const { error, reason } = settings.outcome;
      // A scripted outcome names the error code and, optionally, the reason the state event carries.
      const ending = (reason ?? error) as TtsEnd;
      endReading(ending, error as Claude.tts.ErrorCode);
      return;
    }
    while (alive() && nextLine < queue.length) {
      while (alive() && paused) await delay(5);
      if (!alive()) return;
      setState("speaking");
      const index = nextLine;
      const line = queue[index];
      const tag = line.id === undefined ? { line: index } : { line: index, id: line.id };
      lineSubs.emit(tag);
      positionSubs.emit({ ms: 0, ...tag });
      let heard = 0;
      while (alive() && heard < settings.lineMs) {
        if (paused) {
          await delay(5);
          continue;
        }
        const step = Math.min(10, settings.lineMs - heard);
        await delay(step);
        heard += step;
      }
      if (!alive()) return;
      positionSubs.emit({ ms: heard, ...tag });
      nextLine = index + 1;
      line.owner.playedMs += heard;
      line.owner.remaining -= 1;
      if (line.owner.remaining === 0) {
        pending.delete(line.owner);
        line.owner.resolve({ playedMs: line.owner.playedMs });
      }
    }
    if (alive()) {
      reading += 1;
      queue = [];
      setState("idle", "completed");
    }
  };

  const enqueue = (what: unknown, options: unknown, replace: boolean): Promise<{ playedMs: number }> => {
    const invalid = (message: string): never => {
      throw toRejection(coded("invalid_argument", message));
    };
    const language = (options as { language?: unknown } | undefined)?.language;
    if (language !== undefined && language !== null && typeof language !== "string") invalid("language must be a string");
    let lines: { text: string; id?: string }[];
    if (typeof what === "string") lines = [{ text: what }];
    else if (Array.isArray(what)) lines = what as { text: string; id?: string }[];
    else return invalid("give a text or a list of lines");
    if (lines.length === 0) invalid("there is no text to say");
    if (lines.length > 100) invalid("a reading takes at most 100 lines");
    for (const line of lines) {
      if (!line || typeof line.text !== "string" || line.text.trim() === "") invalid("a line has no text");
      if (line.text.length > 2000) invalid("a text may hold up to 2,000 characters");
      if (line.id !== undefined && (typeof line.id !== "string" || line.id.length > 64)) invalid("a line id is a string of up to 64 characters");
    }
    if (!hadGesture("ever")) {
      throw toRejection(coded("no_gesture", "the viewer has not yet clicked or typed in this page"));
    }
    const starts = replace || state === "idle";
    if (replace) endReading("replaced");
    return new Promise((resolve, reject) => {
      const owner: PendingSpeak = { remaining: lines.length, playedMs: 0, resolve, reject };
      pending.add(owner);
      if (starts) {
        queue = [];
        nextLine = 0;
      }
      for (const line of lines) queue.push({ id: line.id, owner });
      if (starts) {
        setState("starting");
        void play();
      }
    });
  };

  onHostEvent("tts.end", (reason) => endReading((reason as TtsEnd | null) ?? "viewer_stopped"));

  const tts = {
    speak: (what: unknown, options?: unknown) => logged("tts.speak", [what, options], () => enqueue(what, options, true)),
    add: (what: unknown, options?: unknown) => logged("tts.add", [what, options], () => enqueue(what, options, false)),
    stop: () => logged("tts.stop", [], () => endReading("stopped")),
    pause: () =>
      logged("tts.pause", [], () => {
        if (state === "idle") return;
        paused = true;
        setState("paused");
      }),
    resume: () =>
      logged("tts.resume", [], () => {
        if (state !== "paused") return;
        paused = false;
        setState(nextLine === 0 && queue.length > 0 ? "starting" : "speaking");
      }),
    setRate: (rate: number) => logged("tts.setRate", [rate], () => undefined),
    active: () => state !== "idle",
    voices: () => logged("tts.voices", [], () => [...settings.voices] as Claude.tts.Voice[]),
    ...(settings.languages
      ? { languages: () => logged("tts.languages", [], () => [...(settings.languages as string[])]) }
      : {}),
    onState(handler: Listener<{ state: TtsState; reason?: TtsEnd }>) {
      const off = stateSubs.add(handler);
      if (state !== "idle") {
        const now = state;
        queueMicrotask(() => handler({ state: now }));
      }
      return off;
    },
    onLine: (handler: Listener<{ line: number; id?: string }>) => lineSubs.add(handler),
    onPosition: (handler: Listener<{ ms: number; line: number; id?: string }>) => positionSubs.add(handler),
  };
  return deepFreeze(tts) as unknown as typeof Claude.tts;
}

// ----- dictation -----

type DictationState = Claude.dictation.State;
type DictationEnd = Claude.dictation.EndReason;

export function buildDictation(): typeof Claude.dictation {
  const settings = getConfig().dictation;
  const stateSubs = subscribers<{ state: DictationState; reason?: DictationEnd }>();
  const partialSubs = subscribers<{ text: string }>();
  const finalSubs = subscribers<{ text: string }>();
  let state: DictationState = "idle";
  let session = 0;
  let idleWaiters: (() => void)[] = [];

  const setState = (next: DictationState, reason?: DictationEnd): void => {
    state = next;
    stateSubs.emit(next === "idle" && reason ? { state: next, reason } : { state: next });
    if (next === "idle") {
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const wake of waiters) wake();
    }
  };
  /** The state now. Read through a function because `setState` changes it behind the compiler's back. */
  const current = (): DictationState => state;
  const fail = (code: Claude.dictation.ErrorCode, message: string): unknown => toRejection(coded(code, message));

  // A settled piece starts with a space when it needs one to join the last piece, even one
  // from an earlier start(), as the contract says; the script and the test give bare text.
  let lastFinal = "";
  const deliver = (step: DictationStep): void => {
    if (state !== "listening" && state !== "finishing") return;
    if (step.partial !== undefined) partialSubs.emit({ text: step.partial });
    if (step.final !== undefined) {
      const joined = lastFinal !== "" && !/\s$/.test(lastFinal) && !/^\s/.test(step.final) ? ` ${step.final}` : step.final;
      if (joined !== "") lastFinal = joined;
      partialSubs.emit({ text: "" });
      finalSubs.emit({ text: joined });
    }
  };

  const start = async (options?: { language?: unknown }): Promise<void> => {
    if (!hadGesture("now")) {
      throw fail("no_gesture", "start() must be called from the viewer's click or key press, before anything is awaited");
    }
    if (options?.language !== undefined && typeof options.language !== "string") {
      throw fail("invalid_argument", "language must be a string such as \"es\" or \"es-MX\"");
    }
    if (state === "listening" || state === "starting") return;
    if (state === "finishing") await new Promise<void>((resolve) => idleWaiters.push(resolve));
    const mine = ++session;
    setState("starting");
    const consent = await hostCall<string>("$dictation.consent", []);
    if (mine !== session) throw fail("stopped", "listening was stopped before it began");
    if (consent !== "granted") {
      const code = consent === "dismissed" ? "dismissed" : "not_granted";
      setState("idle", code);
      throw fail(code, code === "dismissed" ? "the viewer closed the question without answering" : "the viewer did not allow dictation");
    }
    await delay(settings.startDelayMs);
    if (mine !== session) throw fail("stopped", "listening was stopped before it began");
    setState("listening");
    void (async () => {
      for (const step of settings.script) {
        await delay(settings.stepMs);
        if (mine !== session || current() !== "listening") return;
        deliver(step);
      }
    })();
  };

  const stop = async (): Promise<void> => {
    if (state === "idle") return;
    if (state === "finishing") {
      await new Promise<void>((resolve) => idleWaiters.push(resolve));
      return;
    }
    const wasListening = state === "listening";
    session += 1;
    if (wasListening) {
      setState("finishing");
      await delay(5);
    }
    setState("idle", "stopped");
  };

  onHostEvent("dictation.partial", (text) => deliver({ partial: String(text) }));
  onHostEvent("dictation.final", (text) => deliver({ final: String(text) }));
  onHostEvent("dictation.end", (reason) => {
    if (state === "idle") return;
    session += 1;
    setState("idle", (reason as DictationEnd | null) ?? "viewer_stopped");
  });

  const dictation = {
    start: (options?: { language?: unknown }) => logged("dictation.start", [options], () => start(options)),
    stop: () => logged("dictation.stop", [], stop),
    active: () => state !== "idle",
    onPartial: (handler: Listener<{ text: string }>) => partialSubs.add(handler),
    onFinal: (handler: Listener<{ text: string }>) => finalSubs.add(handler),
    onState(handler: Listener<{ state: DictationState; reason?: DictationEnd }>) {
      const off = stateSubs.add(handler);
      if (state !== "idle") {
        const now = state;
        queueMicrotask(() => handler({ state: now }));
      }
      return off;
    },
  };
  return deepFreeze(dictation) as unknown as typeof Claude.dictation;
}
