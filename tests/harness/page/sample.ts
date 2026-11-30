/**
 * Page half of the `sample` capability. The rules of one call are here, as
 * `src/platform/contract/sample.d.ts` states them: arguments are read once and checked,
 * the request leaves on the next microtask, the first call asks for consent, text streams
 * through `onText` as a growing whole, tools run in the page between rounds, and every
 * failure is one rejected plain object. What Claude "says" comes from the test's handler
 * on the Node half, one request per round.
 */

import {
  stableJson,
  type ShimConfig,
  type WireSampleReply,
  type WireSampleResult,
  type WireSampleRound,
  type WireSampleTool,
  type WireToolResult,
} from "../protocol";
import { coded, deepFreeze, delay, getConfig, hostCall, logged, toRejection } from "./bridge";

type SampleInput = Claude.sample.SampleInput;
type SampleOptions = Claude.sample.SampleOptions;
type SampleResult = Claude.sample.SampleResult;
type SampleTool = Claude.sample.SampleTool;

const TIERS = ["default", "complex", "quick", "inherit"];
const EFFORTS = ["low", "medium", "high"];
const KNOWN_OPTIONS = ["onText", "signal", "tools", "images", "modelTier", "model", "effort", "fast", "cache"];
const DEFAULT_CACHE_MS = 300_000;

function invalid(message: string): never {
  throw toRejection(coded("invalid_request", message));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Copies and checks the input: a prompt string, or turns that start and end on the user. */
function readInput(input: unknown, limits: ShimConfig["sample"]): SampleInput {
  let copy: SampleInput;
  let text: string;
  if (typeof input === "string") {
    if (input.trim() === "") invalid("input is empty");
    copy = input;
    text = input;
  } else if (Array.isArray(input)) {
    if (input.length === 0) invalid("input has no turns");
    copy = input.map((turn: unknown, index) => {
      const t = turn as { role?: unknown; content?: unknown } | null;
      if (!t || (t.role !== "user" && t.role !== "assistant")) invalid(`turn ${index} needs role "user" or "assistant"`);
      if (typeof t.content !== "string" || t.content === "") invalid(`turn ${index} needs non-empty string content`);
      return { role: t.role as "user" | "assistant", content: t.content as string };
    });
    if (copy[0].role !== "user" || copy[copy.length - 1].role !== "user") {
      invalid("the turns must start and end with a user turn");
    }
    text = copy.map((turn) => turn.content).join("");
  } else {
    return invalid("input must be a prompt string or a list of turns (the prompt goes first: sample(prompt, options))");
  }
  if (new TextEncoder().encode(text).length > limits.maxPromptBytes) {
    throw toRejection(coded("prompt_too_large", `the input is over ${limits.maxPromptBytes} bytes of text`));
  }
  return copy;
}

interface ReadOptions {
  onText?: (update: Claude.sample.SampleTextUpdate) => void;
  signal?: AbortSignal;
  tools: SampleTool[];
  images: number;
  wire: WireSampleRound["options"];
  cache: { use: boolean; gcTime: number; refresh: boolean };
}

function readOptions(options: unknown, limits: ShimConfig["sample"]): ReadOptions {
  if (options !== undefined && !isPlainObject(options)) {
    invalid("options must be a plain object, such as {signal: controller.signal} or {images: [file]}");
  }
  const o = (options ?? {}) as SampleOptions & Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (!KNOWN_OPTIONS.includes(key)) console.warn(`sample: unknown option "${key}" is ignored`);
  }
  if (o.onText !== undefined && typeof o.onText !== "function") invalid("onText must be a function");
  if (o.signal !== undefined && !(o.signal instanceof AbortSignal)) {
    invalid("signal must be an AbortSignal: pass controller.signal, not the controller");
  }
  if (o.modelTier !== undefined && !TIERS.includes(o.modelTier)) invalid(`unknown modelTier "${String(o.modelTier)}"`);
  if (o.modelTier === "inherit" && limits.modelTiers && !limits.modelTiers.includes("inherit")) {
    invalid('this view does not accept modelTier "inherit"');
  }
  let effort = o.effort as string | undefined;
  if (effort !== undefined && !EFFORTS.includes(effort)) {
    console.warn(`sample: effort "${String(effort)}" is ignored`);
    effort = undefined;
  }
  let model = typeof o.model === "string" ? o.model : undefined;
  if (model !== undefined && o.modelTier === "inherit") {
    console.warn('sample: model is ignored when modelTier is "inherit"');
    model = undefined;
  }
  if (o.fast !== undefined && o.fast !== null && o.fast !== "auto" && o.fast !== false) {
    console.warn("sample: fast takes \"auto\" or false; the value is ignored");
  }

  let images = 0;
  if (o.images !== undefined) {
    const list = o.images instanceof Blob ? [o.images] : Array.from(o.images as ArrayLike<unknown>);
    if (list.some((image) => !(image instanceof Blob))) invalid("images must be Blobs or Files");
    if (!limits.images) throw toRejection(coded("images_unavailable", "this view cannot send images, or the artifact does not declare them"));
    if (list.length > limits.images.maxCount) throw toRejection(coded("image_rejected", "too many images"));
    for (const image of list as Blob[]) {
      if (!limits.images.mediaTypes.includes(image.type) || image.size > limits.images.maxInputBytes) {
        throw toRejection(coded("image_rejected", "an image has the wrong type or is too large"));
      }
    }
    images = list.length;
  }

  const tools = readTools(o.tools, limits);
  const cache = { use: true, gcTime: DEFAULT_CACHE_MS, refresh: false };
  if (o.cache === false) cache.use = false;
  else if (o.cache !== undefined && o.cache !== true) {
    if (!isPlainObject(o.cache)) invalid("cache must be true, false or {gcTime?, refresh?}");
    const c = o.cache as { gcTime?: unknown; refresh?: unknown };
    if (c.gcTime !== undefined) {
      if (typeof c.gcTime !== "number" || !Number.isFinite(c.gcTime) || c.gcTime <= 0) {
        invalid("cache.gcTime must be a finite number greater than zero; pass cache: false to disable caching");
      }
      cache.gcTime = Math.min(c.gcTime as number, 86_400_000);
    }
    cache.refresh = c.refresh === true;
  }
  if (tools.length > 0) {
    if (o.cache !== undefined && o.cache !== false) invalid("a call with tools is never cached: leave cache out");
    cache.use = false;
  }

  return {
    onText: o.onText,
    signal: o.signal,
    tools,
    images,
    cache,
    wire: {
      model,
      effort,
      modelTier: o.modelTier,
      fast: o.fast,
      cache: o.cache,
      streaming: typeof o.onText === "function",
      images,
      tools: tools.map(
        (tool): WireSampleTool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }),
      ),
    },
  };
}

function readTools(tools: unknown, limits: ShimConfig["sample"]): SampleTool[] {
  if (tools === undefined) return [];
  if (!Array.isArray(tools)) invalid("tools must be an array");
  const list = tools as unknown[];
  if (list.length === 0) return [];
  if (!limits.tools) throw toRejection(coded("tools_unavailable", "this view cannot run page tools"));
  if (list.length > limits.tools.maxCount) invalid(`at most ${limits.tools.maxCount} tools may be offered`);
  const names = new Set<string>();
  return list.map((raw, index) => {
    const tool = raw as Partial<SampleTool> | null;
    if (!isPlainObject(tool)) invalid(`tools[${index}] must be a plain object`);
    if (typeof tool.name !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(tool.name)) {
      invalid(`tools[${index}].name must be 1-128 of A-Z a-z 0-9 _ -`);
    }
    if (names.has(tool.name)) invalid(`tools[${index}].name "${tool.name}" is used twice`);
    names.add(tool.name);
    if (typeof tool.description !== "string" || tool.description === "" || tool.description.length > 1024) {
      invalid(`tools[${index}].description is required, at most 1 KB`);
    }
    if (typeof tool.execute !== "function") invalid(`tools[${index}].execute must be a function`);
    if (tool.inputSchema !== undefined) {
      if (!isPlainObject(tool.inputSchema) || tool.inputSchema.type !== "object") {
        invalid(`tools[${index}].inputSchema must be a JSON Schema with type "object"`);
      }
      if (JSON.stringify(tool.inputSchema).length > 4096) invalid(`tools[${index}].inputSchema is over 4 KB`);
    }
    return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, execute: tool.execute };
  });
}

/** Runs one round's tool calls concurrently; a throw becomes "Error: message" for Claude. */
async function runTools(
  calls: WireSampleReply["toolCalls"],
  tools: SampleTool[],
  signal: AbortSignal,
): Promise<WireToolResult[]> {
  return Promise.all(
    calls.map(async (call): Promise<WireToolResult> => {
      const tool = tools.find((candidate) => candidate.name === call.name);
      try {
        if (!tool) throw new Error(`no tool named ${call.name}`);
        const value = await tool.execute(call.input, { signal });
        const result = typeof value === "string" ? value : JSON.stringify(value === undefined ? null : value);
        return { name: call.name, input: call.input, result, isError: false };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { name: call.name, input: call.input, result: `Error: ${message}`, isError: true };
      }
    }),
  );
}

/** The tolerant reading `sample.json` promises: whole reply, one code fence, or first bracket to last. */
function parseJsonReply(text: string): { ok: true; value: unknown } | { ok: false } {
  const attempts = [text.trim()];
  const fences = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)];
  if (fences.length === 1) attempts.push(fences[0][1].trim());
  const first = text.search(/[{[]/);
  const last = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (first !== -1 && last > first) attempts.push(text.slice(first, last + 1));
  for (const attempt of attempts) {
    try {
      return { ok: true, value: JSON.parse(attempt) as unknown };
    } catch {
      // try the next reading
    }
  }
  return { ok: false };
}

async function run(verb: "sample" | "json", seq: number, rawInput: unknown, rawOptions: unknown): Promise<unknown> {
  const limits = getConfig().sample;
  const options = readOptions(rawOptions, limits);
  const input = readInput(rawInput, limits);
  const { signal } = options;
  let text = "";
  const cancelled = (): unknown =>
    toRejection(coded("cancelled", "the call's signal aborted", text === "" ? undefined : { text }));
  if (signal?.aborted) {
    console.warn("sample: the signal was already aborted; use a new AbortController for each call");
    throw cancelled();
  }
  // The request leaves on the next microtask: an abort in the same synchronous block sends nothing.
  await Promise.resolve();
  if (signal?.aborted) throw cancelled();

  const consent = await hostCall<string>("$sample.consent", []);
  if (signal?.aborted) throw cancelled();
  if (consent !== "granted") {
    throw toRejection(coded("not_granted", "the viewer has not allowed this artifact to use Claude"));
  }

  const emit = (delta: string): void => {
    text += delta;
    if (!options.onText) return;
    try {
      const returned = options.onText({ text, delta }) as unknown;
      if (returned instanceof Promise) returned.catch((error: unknown) => console.error(error));
    } catch (error) {
      console.error(error);
    }
  };

  const cacheKey = stableJson([verb, input, options.wire.modelTier ?? "default", options.wire.model ?? null, options.wire.effort ?? null]);
  if (options.cache.use) {
    const hit = await hostCall<WireSampleResult | null>("$sample.cache.get", [cacheKey, options.cache.gcTime, options.cache.refresh]);
    if (signal?.aborted) throw cancelled();
    if (hit) {
      await delay(0);
      emit(hit.text);
      return finish(verb, hit);
    }
  }

  const toolAbort = new AbortController();
  const toolTimer = setTimeout(() => toolAbort.abort(), limits.toolTimeoutMs);
  const onAbort = (): void => toolAbort.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    let toolResults: WireToolResult[] = [];
    let last: WireSampleReply | null = null;
    for (let round = 0; round < limits.maxRounds; round += 1) {
      const request: WireSampleRound = {
        callSeq: seq,
        verb,
        input,
        options: options.wire,
        round,
        mustAnswer: round === limits.maxRounds - 1,
        toolResults,
      };
      const reply = await hostCall<WireSampleReply>("$sample.round", [request]);
      last = reply;
      if (signal?.aborted) throw cancelled();
      const failure = reply.error;
      const reject = (): unknown => {
        const keep = failure?.code === "refused" || text === "" ? {} : { text };
        const reason = failure?.reason ? { reason: failure.reason } : {};
        return toRejection(coded(failure?.code ?? "upstream_error", failure?.message ?? "", { ...keep, ...reason }));
      };
      if (failure && failure.afterChunks === null) throw reject();

      // The first update must carry visible text: join leading blank pieces to what follows.
      const pieces = [...reply.chunks];
      while (pieces.length > 1 && (text + pieces[0]).trim() === "") pieces.splice(0, 2, pieces[0] + pieces[1]);
      if (pieces.length > 0 && text !== "") pieces[0] = `\n\n${pieces[0]}`;
      for (let index = 0; index < pieces.length; index += 1) {
        if (failure && failure.afterChunks === index) throw reject();
        await delay(index === 0 ? reply.firstTextDelayMs : reply.chunkDelayMs);
        if (signal?.aborted) throw cancelled();
        if ((text + pieces[index]).trim() !== "") emit(pieces[index]);
      }
      if (failure) throw reject();

      if (reply.toolCalls.length === 0) break;
      toolResults = await runTools(reply.toolCalls, options.tools, toolAbort.signal);
      if (signal?.aborted) throw cancelled();
    }

    if (text.trim() === "") {
      throw toRejection(coded("empty_completion", "Claude produced no text"));
    }
    const result: WireSampleResult = {
      text,
      truncated: last?.truncated === true,
      modelTierApplied: last?.modelTierApplied ?? "default",
      ...(last?.modelApplied ? { modelApplied: last.modelApplied } : {}),
    };
    const value = finish(verb, result);
    if (options.cache.use) await hostCall("$sample.cache.put", [cacheKey, result, options.cache.gcTime]);
    return value;
  } finally {
    clearTimeout(toolTimer);
    signal?.removeEventListener("abort", onAbort);
    toolAbort.abort();
  }
}

function finish(verb: "sample" | "json", result: WireSampleResult): unknown {
  if (verb === "sample") return result satisfies SampleResult;
  const parsed = parseJsonReply(result.text);
  if (!parsed.ok || result.truncated) {
    const why = result.truncated ? "the reply was cut short before the JSON was complete" : "the reply held no parseable JSON value";
    throw toRejection(coded("invalid_json", why, { text: result.text }));
  }
  return parsed.value;
}

export function buildSample(): typeof Claude.sample {
  const limits = getConfig().sample;
  const sample = (input: SampleInput, options?: SampleOptions): Promise<SampleResult> =>
    logged("sample", [input, options], (seq) => run("sample", seq, input, options)) as Promise<SampleResult>;
  sample.json = <T = unknown>(input: SampleInput, options?: SampleOptions): Promise<T> =>
    logged("sample.json", [input, options], (seq) => run("json", seq, input, options)) as Promise<T>;
  sample.limits = (): Promise<Claude.sample.SampleLimits> =>
    logged("sample.limits", [], () => ({
      maxPromptBytes: limits.maxPromptBytes,
      ...(limits.images ? { images: { ...limits.images } } : {}),
      ...(limits.tools ? { tools: { ...limits.tools } } : {}),
      ...(limits.modelTiers ? { modelTiers: [...limits.modelTiers] as Claude.sample.SampleLimits["modelTiers"] } : {}),
    }));
  return deepFreeze(sample) as unknown as typeof Claude.sample;
}
