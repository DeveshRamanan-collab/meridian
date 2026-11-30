/**
 * The Node side of the capabilities that are not `desktop`: the scripted Claude behind
 * `sample`, the consent answers for `sample` and `dictation`, the folder `downloads` saves
 * into, and the built-in `permissions`. The call semantics (streaming, tools, validation)
 * live in the page half; this side holds what must survive a reload or needs the test.
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import {
  type ModelTier,
  type PermissionState,
  type WireSampleReply,
  type WireSampleResult,
  type WireSampleRound,
} from "../protocol";
import type {
  DictationMockOptions,
  DownloadsMockOptions,
  SampleCall,
  SampleHandler,
  SampleMockOptions,
  SampleReply,
} from "../types";
import { CodedError } from "./errors";
import type { Host } from "./host";

const TIER_ORDER: ModelTier[] = ["quick", "default", "complex"];
const DEFAULT_CACHE_MS = 5 * 60 * 1000;
const MAX_CACHE_MS = 24 * 60 * 60 * 1000;

interface CacheEntry {
  result: WireSampleResult;
  storedAt: number;
  gcTime: number;
}

export interface CapabilityOptions {
  /** Which of the consent-bearing capabilities this view serves. */
  served: Record<string, boolean>;
  sample: SampleMockOptions;
  dictation: DictationMockOptions;
  downloads: DownloadsMockOptions;
}

export class Capabilities {
  private sampleConsent: PermissionState;
  private dictationConsent: PermissionState;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly handler: SampleHandler;
  private saving = false;

  constructor(
    private readonly host: Host,
    private readonly options: CapabilityOptions,
  ) {
    this.sampleConsent = options.sample.consent === "granted" ? "granted" : "prompt";
    this.dictationConsent = options.dictation.consent === "granted" ? "granted" : "prompt";
    this.handler = options.sample.handler ?? (() => "Mock answer.");

    host.register("$sample.consent", () => this.askSample());
    host.register("$sample.round", ([round]) => this.round(round as WireSampleRound));
    host.register("$sample.cache.get", ([key, gcTime, refresh]) => this.cacheGet(key, gcTime, refresh));
    host.register("$sample.cache.put", ([key, result, gcTime]) => {
      this.cache.set(String(key), {
        result: result as WireSampleResult,
        storedAt: Date.now(),
        gcTime: clampGcTime(gcTime),
      });
    });
    host.register("$dictation.consent", () => this.askDictation());

    host.register("permissions.state", ([name]) => {
      if (name === undefined) return this.availableStates();
      return this.stateOf(name);
    });
    host.register("permissions.request", ([names]) => {
      const all = names === undefined || names === null;
      const wanted = all ? Object.keys(this.availableStates()) : (names as unknown[]).map(String);
      host.prompts.push({ kind: "permissions-request", subject: wanted.join(","), answer: "see states" });
      for (const name of wanted) {
        if (name === "sample" && this.stateOf(name) === "prompt") this.askSample();
        if (name === "dictation" && this.stateOf(name) === "prompt") this.askDictation();
      }
      if (all) return this.availableStates();
      return Object.fromEntries(wanted.map((name) => [name, this.stateOf(name)]));
    });
    host.register("permissions.manage", () => undefined);

    host.onPageLoad(() => {
      // A viewer's "no" is final for one page load; the next load starts fresh.
      if (this.sampleConsent === "denied") this.sampleConsent = "prompt";
      if (this.dictationConsent === "denied") this.dictationConsent = "prompt";
    });
  }

  /** `downloads.save`, called by the HTTP side with the file's bytes. */
  async saveDownload(filename: string, body: Buffer): Promise<{ status: "saved" }> {
    if (this.options.downloads.error) {
      throw new CodedError(this.options.downloads.error, `the mock is set to reject saves with ${this.options.downloads.error}`);
    }
    if (this.saving) throw new CodedError("rate_limited", "a save prompt is already open");
    this.saving = true;
    try {
      const answer = this.options.downloads.answer ?? "accept";
      this.host.prompts.push({ kind: "download", subject: filename, answer });
      if (answer === "decline") throw new CodedError("declined", "the viewer declined the save");
      const dir = this.host.paths.downloadsDir;
      await fsp.mkdir(dir, { recursive: true });
      const parsed = path.parse(path.basename(filename.replace(/[\\/]/g, "_")));
      let target = path.join(dir, parsed.base);
      for (let n = 1; await exists(target); n += 1) target = path.join(dir, `${parsed.name} (${n})${parsed.ext}`);
      await fsp.writeFile(target, body);
      return { status: "saved" };
    } finally {
      this.saving = false;
    }
  }

  private askSample(): PermissionState {
    if (this.sampleConsent === "prompt") {
      this.sampleConsent = this.options.sample.consent === "deny" ? "denied" : "granted";
      this.host.prompts.push({ kind: "sample-consent", subject: "Allow this artifact to use Claude", answer: this.sampleConsent });
    }
    return this.sampleConsent;
  }

  /** Returns `"dismissed"` without keeping it: a later click may ask again. */
  private askDictation(): PermissionState | "dismissed" {
    if (this.dictationConsent !== "prompt") return this.dictationConsent;
    const policy = this.options.dictation.consent ?? "grant";
    if (policy === "dismiss") {
      this.host.prompts.push({ kind: "dictation-consent", subject: "Allow dictation", answer: "dismissed" });
      return "dismissed";
    }
    this.dictationConsent = policy === "deny" ? "denied" : "granted";
    this.host.prompts.push({ kind: "dictation-consent", subject: "Allow dictation", answer: this.dictationConsent });
    return this.dictationConsent;
  }

  private stateOf(name: unknown): PermissionState {
    if (name === "sample" && this.options.served.sample) return this.sampleConsent;
    if (name === "dictation" && this.options.served.dictation) return this.dictationConsent;
    if (name === "downloads" && this.options.served.downloads) return "granted";
    return "unavailable";
  }

  /** The no-argument map leaves unavailable capabilities out entirely. */
  private availableStates(): Record<string, PermissionState> {
    const states: Record<string, PermissionState> = {};
    for (const name of ["sample", "dictation", "downloads"]) {
      const state = this.stateOf(name);
      if (state !== "unavailable") states[name] = state;
    }
    return states;
  }

  private cacheGet(key: unknown, gcTime: unknown, refresh: unknown): WireSampleResult | null {
    const entry = this.cache.get(String(key));
    if (!entry || refresh === true) return null;
    const window = Math.min(entry.gcTime, clampGcTime(gcTime));
    return Date.now() - entry.storedAt < window ? entry.result : null;
  }

  /** Runs the test's handler for one round and puts its answer into the wire shape. */
  private async round(round: WireSampleRound): Promise<WireSampleReply> {
    const { options } = round;
    const prompt =
      typeof round.input === "string"
        ? round.input
        : ([...round.input].reverse().find((turn) => turn.role === "user")?.content ?? "");
    const call: SampleCall = { ...round, prompt };

    const mock = this.options.sample;
    const requested: ModelTier = isTier(options.modelTier) ? options.modelTier : "default";
    let tierApplied = mock.tiers?.[requested] ?? requested;
    let modelApplied: string | undefined;
    if (typeof options.model === "string" && options.modelTier !== "inherit") {
      const models = mock.models ?? "any";
      const modelTier = models === "any" ? guessTier(options.model) : models[options.model];
      if (modelTier) {
        modelApplied = options.model;
        tierApplied = TIER_ORDER.indexOf(modelTier) > TIER_ORDER.indexOf(requested) ? modelTier : requested;
      }
    }
    const base = {
      truncated: false,
      firstTextDelayMs: mock.firstTextDelayMs ?? 5,
      chunkDelayMs: mock.chunkDelayMs ?? 2,
      modelTierApplied: tierApplied,
      modelApplied,
    };

    let answer: string | SampleReply;
    try {
      answer = await this.handler(call);
    } catch (thrown) {
      const code = (thrown as { code?: unknown })?.code;
      if (typeof code !== "string") {
        // Not a scripted rejection: the test's handler has a bug. Surface it both ways.
        this.host.internalErrors.push(`sample handler: ${String((thrown as Error)?.stack ?? thrown)}`);
      }
      const message = (thrown as { message?: unknown })?.message;
      return {
        ...base,
        chunks: [],
        toolCalls: [],
        error: {
          code: typeof code === "string" ? code : "upstream_error",
          message: typeof message === "string" ? message : "the scripted Claude threw",
          afterChunks: null,
          reason: (thrown as { reason?: string })?.reason,
        },
      };
    }

    const reply: SampleReply = typeof answer === "string" ? { text: answer } : (answer ?? {});
    const chunks = (reply.chunks ?? cutInThree(reply.text ?? "")).filter((piece) => piece !== "");
    const offered = new Set(options.tools.map((tool) => tool.name));
    const toolCalls = round.mustAnswer
      ? []
      : (reply.toolCalls ?? [])
          .filter((toolCall) => offered.has(toolCall.name))
          .map((toolCall) => ({ name: toolCall.name, input: toolCall.input ?? {} }));
    return {
      ...base,
      chunks,
      toolCalls,
      truncated: reply.truncated === true,
      firstTextDelayMs: reply.firstTextDelayMs ?? base.firstTextDelayMs,
      chunkDelayMs: reply.chunkDelayMs ?? base.chunkDelayMs,
      error: reply.error
        ? {
            code: reply.error.code,
            message: reply.error.message ?? `scripted ${reply.error.code}`,
            afterChunks: reply.error.afterChunks ?? null,
            reason: reply.error.reason,
          }
        : undefined,
    };
  }
}

function isTier(value: unknown): value is ModelTier {
  return value === "default" || value === "complex" || value === "quick";
}

function guessTier(model: string): ModelTier {
  if (/haiku/i.test(model)) return "quick";
  if (/sonnet/i.test(model)) return "default";
  return "complex";
}

function clampGcTime(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return DEFAULT_CACHE_MS;
  return Math.min(value, MAX_CACHE_MS);
}

/** Three pieces, so a streamed answer arrives as several `onText` updates. */
function cutInThree(text: string): string[] {
  const points = Array.from(text); // by code point, so no piece ends inside a surrogate pair
  if (points.length < 3) return [text];
  const a = Math.ceil(points.length / 3);
  const b = Math.ceil((2 * points.length) / 3);
  return [points.slice(0, a).join(""), points.slice(a, b).join(""), points.slice(b).join("")];
}

async function exists(target: string): Promise<boolean> {
  try {
    await fsp.lstat(target);
    return true;
  } catch {
    return false;
  }
}
