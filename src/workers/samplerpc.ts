/**
 * Claude for the core worker (PLAN.md 24.1, lane R). The artifact's `sample` capability exists
 * only on the page, and only `src/platform/` may reach it; the core runs in a worker. This bridge
 * carries one call at a time each way over a `MessagePort`:
 *
 * - the worker sends the prompt and the tools' names, descriptions and input schemas (never
 *   code); the page calls `sample` with tools whose `execute` asks the worker to run the real
 *   tool against the vault and waits for the result;
 * - streamed text, the result, or the platform's error `{code, message, text?}` come back;
 * - the worker polls its own `cancelled()` and, when it turns true, rejects at once with
 *   `cancelled` and tells the page to abort the call.
 *
 * The page first says what this view can do (`ready`): whether Claude is available at all, and
 * whether page tools are. Without tools the call goes ahead without them; without Claude every
 * call rejects `capability_disabled`, which the core reports as `permission_denied` and Ask
 * answers offline. Plain data only crosses: the same code runs over a `MessageChannel` in tests.
 */
import type { SampleTurn, Sampler, SamplerError, SamplerOptions, SamplerResult } from "../ai/sampler";
import type { Port } from "./rpc";

/** What this view's `sample` can do. */
export interface PageSampleInfo {
  tools: boolean;
  /** Most tools one call may offer (0 when tools are unavailable). */
  maxTools: number;
  maxPromptBytes: number;
}

export interface PageTool {
  name: string;
  description: string;
  inputSchema?: { type: "object"; properties?: Record<string, unknown>; required?: string[] };
  execute(input: Record<string, unknown>, context: { signal: AbortSignal }): Promise<unknown>;
}

export interface PageSampleOptions {
  model?: string;
  modelTier?: "default" | "complex" | "quick";
  effort?: "low" | "medium" | "high";
  cache?: boolean;
  tools?: PageTool[];
  onText?: (u: { text: string; delta: string }) => void;
  signal?: AbortSignal;
}

/** The page's `sample` function, as `src/platform/sample.ts` hands it over. */
export interface PageSample {
  info: PageSampleInfo;
  call(input: string | SampleTurn[], o: PageSampleOptions): Promise<SamplerResult>;
}

type ToolSpec = Pick<PageTool, "name" | "description" | "inputSchema">;

type ToWorker =
  | { s: "ready"; info: PageSampleInfo | null }
  | { s: "text"; id: number; text: string; delta: string }
  | { s: "tool"; id: number; call: number; name: string; input: Record<string, unknown> }
  | { s: "done"; id: number; result: SamplerResult }
  | { s: "fail"; id: number; error: SamplerError };

type ToPage =
  | { s: "call"; id: number; input: string | SampleTurn[]; o: { model?: string; modelTier?: PageSampleOptions["modelTier"]; effort?: PageSampleOptions["effort"]; cache?: boolean; stream: boolean; tools?: ToolSpec[] } }
  | { s: "cancel"; id: number }
  | { s: "tool_result"; id: number; call: number; ok: true; value: unknown }
  | { s: "tool_result"; id: number; call: number; ok: false; message: string };

const isMsg = (m: unknown): m is { s: string } => !!m && typeof m === "object" && typeof (m as { s?: unknown }).s === "string";

/** A plain copy of a rejection, so it survives structured cloning. */
function plainError(e: unknown): SamplerError {
  if (e && typeof e === "object" && typeof (e as SamplerError).code === "string") {
    const x = e as SamplerError;
    return { code: x.code, message: String(x.message ?? x.code), ...(typeof x.text === "string" ? { text: x.text } : {}) };
  }
  return { code: "upstream_error", message: e instanceof Error ? e.message : String(e) };
}

/**
 * The page's side. `sample` resolves to the page's Claude, or null where this view has none.
 * Returns a function that stops serving and aborts any call in flight.
 */
export function serveSampler(sample: Promise<PageSample | null>, port: Port): () => void {
  const calls = new Map<number, { abort: AbortController; tools: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>; nextTool: number }>();
  let page: PageSample | null = null;

  const on = (e: { data: unknown }) => {
    const m = e.data as ToPage;
    if (!isMsg(m)) return;
    if (m.s === "cancel") return calls.get(m.id)?.abort.abort();
    if (m.s === "tool_result") {
      const c = calls.get(m.id);
      const t = c?.tools.get(m.call);
      if (!c || !t) return;
      c.tools.delete(m.call);
      if (m.ok) t.resolve(m.value);
      else t.reject(new Error(m.message));
      return;
    }
    if (m.s !== "call") return;
    if (!page) return port.postMessage({ s: "fail", id: m.id, error: { code: "capability_disabled", message: "Claude is not available in this view." } } satisfies ToWorker);
    const c = { abort: new AbortController(), tools: new Map(), nextTool: 0 };
    calls.set(m.id, c);
    const tools: PageTool[] | undefined = m.o.tools?.map((spec) => ({
      ...spec,
      execute: (input, context) =>
        new Promise((resolve, reject) => {
          const call = ++c.nextTool;
          c.tools.set(call, { resolve, reject });
          context.signal.addEventListener("abort", () => {
            if (c.tools.delete(call)) reject(new Error("The call was stopped."));
          });
          port.postMessage({ s: "tool", id: m.id, call, name: spec.name, input: input && typeof input === "object" ? input : {} } satisfies ToWorker);
        }),
    }));
    page
      .call(m.input, {
        ...(m.o.model ? { model: m.o.model } : {}),
        ...(m.o.modelTier ? { modelTier: m.o.modelTier } : {}),
        ...(m.o.effort ? { effort: m.o.effort } : {}),
        ...(m.o.cache !== undefined ? { cache: m.o.cache } : {}),
        ...(tools?.length ? { tools } : {}),
        ...(m.o.stream ? { onText: ({ text, delta }: { text: string; delta: string }) => port.postMessage({ s: "text", id: m.id, text, delta } satisfies ToWorker) } : {}),
        signal: c.abort.signal,
      })
      .then(
        (r) => port.postMessage({ s: "done", id: m.id, result: { text: r.text, truncated: !!r.truncated, modelTierApplied: r.modelTierApplied, ...(r.modelApplied ? { modelApplied: r.modelApplied } : {}) } } satisfies ToWorker),
        (err: unknown) => port.postMessage({ s: "fail", id: m.id, error: plainError(err) } satisfies ToWorker),
      )
      .finally(() => calls.delete(m.id));
  };

  port.addEventListener("message", on);
  port.start?.();
  let stopped = false;
  sample.then(
    (s) => {
      if (stopped) return;
      page = s;
      port.postMessage({ s: "ready", info: s ? s.info : null } satisfies ToWorker);
    },
    () => !stopped && port.postMessage({ s: "ready", info: null } satisfies ToWorker),
  );
  return () => {
    stopped = true;
    port.removeEventListener?.("message", on);
    for (const c of calls.values()) c.abort.abort();
    calls.clear();
  };
}

/** The worker's side: a `Sampler` whose calls go to `serveSampler` on the page. */
export function portSampler(port: Port, o: { pollMs?: number } = {}): { sampler: Sampler; info: Promise<PageSampleInfo | null> } {
  let ready!: (i: PageSampleInfo | null) => void;
  const info = new Promise<PageSampleInfo | null>((r) => (ready = r));
  let next = 0;
  const live = new Map<number, { opts: SamplerOptions; resolve: (r: SamplerResult) => void; reject: (e: SamplerError) => void }>();

  port.addEventListener("message", (e) => {
    const m = e.data as ToWorker;
    if (!isMsg(m)) return;
    if (m.s === "ready") return ready(m.info);
    const c = live.get(m.id);
    if (!c) return;
    switch (m.s) {
      case "text":
        c.opts.onText?.({ text: m.text, delta: m.delta });
        return;
      case "tool": {
        const tool = c.opts.tools?.find((t) => t.name === m.name);
        const reply = (r: { ok: true; value: unknown } | { ok: false; message: string }) => port.postMessage({ s: "tool_result", id: m.id, call: m.call, ...r } satisfies ToPage);
        if (!tool) return reply({ ok: false, message: `There is no tool called ${m.name}.` });
        tool.execute(m.input).then(
          (value) => reply({ ok: true, value }),
          (err: unknown) => reply({ ok: false, message: err instanceof Error ? err.message : String(err) }),
        );
        return;
      }
      case "done":
        live.delete(m.id);
        return c.resolve(m.result);
      case "fail":
        live.delete(m.id);
        return c.reject(m.error);
    }
  });
  port.start?.();

  const sampler: Sampler = async (input, opts): Promise<SamplerResult> => {
    const can = await info;
    if (!can) throw { code: "capability_disabled", message: "Claude is not available in this view." } satisfies SamplerError;
    if (opts.cancelled?.()) throw { code: "cancelled", message: "The call was stopped before it started." } satisfies SamplerError;
    const id = ++next;
    const tools = can.tools ? opts.tools?.slice(0, can.maxTools).map(({ name, description, inputSchema }) => ({ name, description, ...(inputSchema ? { inputSchema } : {}) })) : undefined;
    return new Promise<SamplerResult>((resolve, reject) => {
      let timer: ReturnType<typeof setInterval> | undefined;
      const settle = () => timer !== undefined && clearInterval(timer);
      live.set(id, {
        opts,
        resolve: (r) => (settle(), resolve(r)),
        reject: (err) => (settle(), reject(err)),
      });
      if (opts.cancelled) {
        timer = setInterval(() => {
          if (!opts.cancelled!() || !live.has(id)) return;
          live.delete(id);
          settle();
          port.postMessage({ s: "cancel", id } satisfies ToPage);
          reject({ code: "cancelled", message: "The call was stopped." } satisfies SamplerError);
        }, o.pollMs ?? 100);
      }
      port.postMessage({
        s: "call",
        id,
        input,
        o: {
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.modelTier ? { modelTier: opts.modelTier } : {}),
          ...(opts.effort ? { effort: opts.effort } : {}),
          // the platform refuses any `cache` but false alongside tools
          ...(opts.cache !== undefined && (opts.cache === false || !tools?.length) ? { cache: opts.cache } : {}),
          stream: !!opts.onText,
          ...(tools?.length ? { tools } : {}),
        },
      } satisfies ToPage);
    });
  };
  sampler.info = () => info;
  return { sampler, info };
}
