/**
 * F0 test 9: `tts` and `dictation` in the installed window. Speech is part of the run (it
 * speaks one sentence aloud after the click that started the run). Dictation has its own
 * button because `dictation.start()` must be called straight from a click with nothing
 * awaited first; `probeDictation` makes that call synchronously and only then waits.
 * Only counts are kept from dictation, never the words.
 */

import { count, errorInfo, now, round, seconds, sleep, type ErrorInfo, type TestDef, type TestResult } from "../lab";

export const speech: TestDef = {
  id: "9",
  title: "Speech and dictation",
  purpose: "Whether tts speaks and dictation is offered in the installed window. Dictation runs from its own button.",
  timeoutMs: 60_000,
  needsFullAccess: false,
  async run(ctx) {
    const data: Record<string, unknown> = { ttsResolved: ctx.tts !== null, dictationResolved: ctx.dictation !== null };
    const tts = ctx.tts;
    if (!tts) {
      return { status: "skipped", summary: `tts is not available in this view; dictation ${ctx.dictation ? "is" : "is not"} offered.`, data };
    }
    const states: string[] = [];
    const off = tts.onState((event) => states.push(event.reason ? `${event.state}:${event.reason}` : event.state));
    const t0 = now();
    try {
      const { playedMs } = await tts.speak("Meridian Lab is testing speech.");
      data.speak = { ok: true, playedMs, totalMs: round(now() - t0, 0) };
    } catch (error) {
      data.speak = { ok: false, totalMs: round(now() - t0, 0), error: errorInfo(error) };
    } finally {
      await sleep(50);
      off();
    }
    data.states = states;
    data.voices = await tts.voices().catch((error: unknown) => ({ error: errorInfo(error) }));
    data.languages = tts.languages ? await tts.languages().catch((error: unknown) => ({ error: errorInfo(error) })) : "absent";
    const speak = data.speak as { ok: boolean; playedMs?: number; error?: ErrorInfo };
    return {
      status: speak.ok ? "passed" : "failed",
      summary:
        `${speak.ok ? `Spoke one sentence (${seconds(speak.playedMs ?? 0)} of sound)` : `tts.speak failed (${speak.error?.code})`}; ` +
        `${Array.isArray(data.voices) ? `${data.voices.length} voices` : "voices unknown"}. ` +
        `Dictation ${ctx.dictation ? "is offered: use Test dictation" : "is not offered in this window"}.`,
      data,
    };
  },
};

/** Listens for about five seconds. Must be called directly from a click handler. */
export function probeDictation(dictation: typeof Claude.dictation, listenMs = 5000): Promise<TestResult> {
  const states: string[] = [];
  let partials = 0;
  let finals = 0;
  let finalChars = 0;
  const offState = dictation.onState((event) => states.push(event.reason ? `${event.state}:${event.reason}` : event.state));
  const offPartial = dictation.onPartial((event) => {
    if (event.text) partials += 1;
  });
  const offFinal = dictation.onFinal((event) => {
    finals += 1;
    finalChars += event.text.trim().length;
  });
  const t0 = now();
  // Called synchronously, inside the click: nothing is awaited before this line.
  const started = dictation.start();
  return (async (): Promise<TestResult> => {
    let startError: ErrorInfo | null = null;
    let listeningAfterMs: number | null = null;
    try {
      await started;
      listeningAfterMs = round(now() - t0, 0);
      await sleep(listenMs);
      await dictation.stop();
    } catch (error) {
      startError = errorInfo(error);
    } finally {
      await sleep(50);
      offState();
      offPartial();
      offFinal();
    }
    const data = { listeningAfterMs, listenMs, states, partialUpdates: partials, finalPhrases: finals, finalChars, startError };
    return {
      status: startError ? "failed" : "passed",
      summary: startError
        ? `dictation.start() failed (${startError.code}).`
        : `Listened for ${seconds(listenMs)} and heard ${count(partials, "partial update", "partial updates")} and ` +
          `${count(finals, "final phrase", "final phrases")} (${count(finalChars, "character", "characters")}).`,
      data,
      ms: round(now() - t0, 0),
    };
  })();
}
