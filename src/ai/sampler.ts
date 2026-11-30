/**
 * How the core asks Claude (PLAN.md 24.1, lane R). The artifact's `sample` capability lives on
 * the page (`src/platform/` is the only code that touches it); the core runs in a worker and
 * reaches it through a `Sampler`: in the app a message bridge (`src/workers/samplerpc.ts`), in
 * tests a scripted Claude. Tools are executed where the core is, so a tool call costs a round
 * trip to the worker and nothing else.
 */

/** One read-only function offered to Claude (PLAN.md 24.4). */
export interface AiTool {
  name: string;
  description: string;
  inputSchema?: { type: "object"; properties?: Record<string, unknown>; required?: string[] };
  execute(input: Record<string, unknown>): Promise<unknown>;
}

export type SampleTurn = { role: "user" | "assistant"; content: string };

export interface SamplerOptions {
  /** A Claude API model id; the R lane names `claude-fable-5-2`. */
  model?: string;
  modelTier?: "default" | "complex" | "quick";
  effort?: "low" | "medium" | "high";
  tools?: AiTool[];
  /** The whole answer so far, and the new part. */
  onText?: (u: { text: string; delta: string }) => void;
  /** Polled by the bridge; true stops the call, which then rejects with code "cancelled". */
  cancelled?: () => boolean;
  /** Reuse an identical answer from the last five minutes (the platform's default is on). */
  cache?: boolean;
}

export interface SamplerResult {
  text: string;
  truncated: boolean;
  /** The model that answered, when it is the one named. Absent: another model answered. */
  modelApplied?: string;
  modelTierApplied: string;
}

/** Rejections carry the platform's error shape: branch on `code`, never on `message`. */
export interface SamplerError {
  code: string;
  message: string;
  /** The part of the answer that may stay on screen. */
  text?: string;
}

/** What the view's Claude can do; null where there is none. */
export interface SamplerInfo {
  tools: boolean;
  maxPromptBytes: number;
}

export type Sampler = ((input: string | SampleTurn[], o: SamplerOptions) => Promise<SamplerResult>) & {
  /** Resolves once the view knows; a sampler without it is always available, with tools. */
  info?: () => Promise<SamplerInfo | null>;
};

export function isSamplerError(e: unknown): e is SamplerError {
  return !!e && typeof e === "object" && typeof (e as SamplerError).code === "string" && typeof (e as SamplerError).message === "string";
}

/** The platform's input cap (PLAN.md 24.1: "per call up to 256 KiB"). */
export const MAX_PROMPT_BYTES = 256 * 1024;

/** Effort the platform accepts: "xhigh" exists only on the Pro lane. */
export function sampleEffort(e: string | undefined, fallback: "low" | "medium" | "high"): "low" | "medium" | "high" {
  return e === "low" || e === "medium" || e === "high" ? e : e === "xhigh" ? "high" : fallback;
}
