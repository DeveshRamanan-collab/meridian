/**
 * F0 test 4: Claude through `sample`. Five calls on the run's click: a named model, the
 * complex tier, a tool loop that counts how many rounds the platform allows, a 150 KB
 * prompt of generated filler with a checkable answer, and `sample.json`. The first call
 * opens the platform's consent dialog. No personal data is in any prompt.
 */

import { count, errorInfo, now, round, scrub, seconds, type ErrorInfo, type TestDef } from "../lab";

const FABLE = "claude-fable-5-2";
/** Each call gets this long before the page stops it (the platform ends over-long calls itself too). */
const CALL_LIMIT_MS = 240_000;

interface Timed {
  ok: boolean;
  firstTextMs: number | null;
  totalMs: number;
  updates: number;
  error?: ErrorInfo;
}

/** One streamed call, timed. Never rejects. */
async function timedCall(
  sample: typeof Claude.sample,
  input: string,
  options: Claude.sample.SampleOptions,
): Promise<Timed & { result?: Claude.sample.SampleResult }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_LIMIT_MS);
  const t0 = now();
  let firstTextMs: number | null = null;
  let updates = 0;
  try {
    const result = await sample(input, {
      ...options,
      signal: controller.signal,
      onText: () => {
        updates += 1;
        if (firstTextMs === null) firstTextMs = round(now() - t0, 0);
      },
    });
    return { ok: true, firstTextMs, totalMs: round(now() - t0, 0), updates, result };
  } catch (error) {
    return { ok: false, firstTextMs, totalMs: round(now() - t0, 0), updates, error: errorInfo(error) };
  } finally {
    clearTimeout(timer);
  }
}

function describe(call: Timed & { result?: Claude.sample.SampleResult }): Record<string, unknown> {
  const out: Record<string, unknown> = { ok: call.ok, firstTextMs: call.firstTextMs, totalMs: call.totalMs, updates: call.updates };
  if (call.result) {
    out.modelApplied = call.result.modelApplied ?? null;
    out.modelTierApplied = call.result.modelTierApplied;
    out.truncated = call.result.truncated;
    out.answerChars = call.result.text.length;
    out.answer = scrub(call.result.text.trim().slice(0, 40));
  }
  if (call.error) out.error = call.error;
  return out;
}

/** About 150 KB of numbered filler lines with one line holding the answer. */
function fillerPrompt(): { prompt: string; answer: string; bytes: number } {
  const words = ["amber", "basalt", "cedar", "delta", "ember", "fjord", "garnet", "harbor", "indigo", "juniper", "kelp", "lumen"];
  const answer = "40817";
  const lines: string[] = [];
  const needleAt = 1400;
  let size = 0;
  for (let i = 0; size < 150_000 || i <= needleAt; i++) {
    const a = words[i % words.length];
    const b = words[(i * 7) % words.length];
    const c = words[(i * 5 + 3) % words.length];
    const line =
      i === needleAt
        ? `line ${i}: the code word is KESTREL and its number is ${answer}.`
        : `line ${i}: ${a} ${b} ${c} filler text with nothing to find, number ${(i * 7919) % 100000}.`;
    lines.push(line);
    size += line.length + 1;
  }
  const prompt =
    "Below are numbered lines of filler text. Exactly one line contains the code word KESTREL " +
    "followed by a five-digit number. Reply with only that number.\n\n" +
    lines.join("\n");
  return { prompt, answer, bytes: new TextEncoder().encode(prompt).length };
}

export const claude: TestDef = {
  id: "4",
  title: "Claude through sample",
  purpose: "Whether Fable 5.2 answers by name, how many tool rounds are allowed, and how a 150 KB prompt fares.",
  timeoutMs: 1_200_000,
  needsFullAccess: false,
  async run(ctx) {
    const sample = ctx.sample;
    if (!sample) {
      return { status: "skipped", summary: "The sample capability is not available in this view.", data: { available: false } };
    }
    const calls: Record<string, Record<string, unknown>> = {};

    ctx.progress("Asking Fable 5.2 by name (the consent dialog may open)");
    const named = await timedCall(sample, "Reply with exactly one word: ready", { model: FABLE, effort: "high", cache: false });
    calls.namedModel = describe(named);
    if (named.error && ["not_granted", "sampling_disabled", "not_declared", "capability_disabled"].includes(named.error.code)) {
      return {
        status: "skipped",
        summary: `Claude is not available to this page (${named.error.code}), so the other calls were not made.`,
        data: { calls },
      };
    }

    ctx.progress("Asking the complex tier");
    calls.complexTier = describe(await timedCall(sample, "Reply with exactly one word: ready", { modelTier: "complex", cache: false }));

    ctx.progress("Counting tool rounds");
    let toolCalls = 0;
    let rounds = 0;
    // Calls of one round run in the same task; the next round needs a reply from Claude first.
    let roundOpen = false;
    const callTimes: number[] = [];
    const t0 = now();
    const tools: Claude.sample.SampleTool[] = [
      {
        name: "next_step",
        description: "Returns the next instruction of a test procedure. Its result says whether to call it again.",
        execute: () => {
          toolCalls += 1;
          callTimes.push(round(now() - t0, 0));
          if (!roundOpen) {
            rounds += 1;
            roundOpen = true;
            setTimeout(() => (roundOpen = false), 0);
          }
          return toolCalls < 12
            ? `Step ${toolCalls} of 12 done. Call next_step again now.`
            : "Step 12 of 12 done. The procedure is finished: reply with the word finished.";
        },
      },
    ];
    const loop = await timedCall(
      sample,
      "You are running a test procedure. Call the next_step tool. Each time its result says to call it again, call it again. " +
        "When it says the procedure is finished, reply with the single word: finished",
      { modelTier: "quick", tools },
    );
    calls.toolRounds = { ...describe(loop), toolCalls, toolRounds: rounds, callTimesMs: callTimes, finishedAllTwelve: toolCalls >= 12 };

    ctx.progress("Sending a 150 KB prompt");
    const filler = fillerPrompt();
    const big = await timedCall(sample, filler.prompt, { model: FABLE, effort: "low", cache: false });
    calls.largePrompt = {
      ...describe(big),
      promptBytes: filler.bytes,
      correct: big.result ? big.result.text.includes(filler.answer) : false,
    };

    ctx.progress("Asking for JSON");
    const t1 = now();
    try {
      const value = await sample.json<{ ok?: unknown; n?: unknown }>(
        'Reply with only this JSON object and nothing else: {"ok": true, "n": 3}',
        { modelTier: "quick", cache: false },
      );
      calls.json = { ok: true, totalMs: round(now() - t1, 0), shapeMatches: value?.ok === true && value?.n === 3 };
    } catch (error) {
      calls.json = { ok: false, totalMs: round(now() - t1, 0), error: errorInfo(error) };
    }

    const n = calls.namedModel;
    const nameText = named.ok
      ? n.modelApplied === FABLE
        ? `Fable 5.2 answered by name (tier ${n.modelTierApplied}), first text in ${seconds(Number(n.firstTextMs))}`
        : `the named model did not answer; tier ${n.modelTierApplied} did`
      : `the named-model call failed (${named.error?.code})`;
    const failures = Object.values(calls).filter((c) => c.ok === false).length;
    return {
      status: failures === 0 ? "passed" : "failed",
      summary:
        `${nameText[0].toUpperCase()}${nameText.slice(1)}. Tool loop: ${count(toolCalls, "call", "calls")} in ${count(rounds, "round", "rounds")} before the answer. ` +
        `150 KB prompt: ${calls.largePrompt.correct ? "correct" : "not correct"}${big.ok ? ` in ${seconds(big.totalMs)}` : ` (${big.error?.code})`}. ` +
        `JSON: ${calls.json.ok ? (calls.json.shapeMatches ? "parsed" : "parsed, wrong shape") : `failed (${(calls.json.error as ErrorInfo).code})`}.`,
      data: { calls },
    };
  },
};
