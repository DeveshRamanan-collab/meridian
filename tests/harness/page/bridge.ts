/**
 * Page half of the mock: how the injected code talks to the Node half, and how it knows
 * whether a call came "straight from a click". Runs inside Chromium; no Node here.
 */

import {
  EVENT_HOOK,
  HOST_BINDING,
  type HostRequest,
  type HostResponse,
  type ShimConfig,
  type WireError,
} from "../protocol";

type Binding = (request: HostRequest) => Promise<HostResponse>;
type EventHandler = (payload: unknown) => unknown;

let config: ShimConfig;
let seqCounter = 0;
const eventHandlers = new Map<string, EventHandler>();

export function initBridge(shimConfig: ShimConfig): void {
  config = shimConfig;
  (window as unknown as Record<string, unknown>)[EVENT_HOOK] = (kind: string, payload: unknown): unknown => {
    const handler = eventHandlers.get(kind);
    if (!handler) throw new Error(`artifact mock: the page has no handler for "${kind}"`);
    return handler(payload);
  };
  watchGestures();
}

export function getConfig(): ShimConfig {
  return config;
}

/** Every public runtime call takes the next number, which orders the test's call log. */
export function nextSeq(): number {
  seqCounter += 1;
  return seqCounter;
}

export function onHostEvent(kind: string, handler: EventHandler): void {
  eventHandlers.set(kind, handler);
}

/** `Error("CODE: detail")` for `desktop`; a plain `{code, message}` object for the rest. */
export function toRejection(error: WireError): unknown {
  if (error.style === "errno") return new Error(error.message);
  return { code: error.code, message: error.message, ...error.extra };
}

export function errno(code: string, detail: string): WireError {
  return { style: "errno", code, message: `${code}: ${detail}` };
}

export function coded(code: string, message: string, extra?: Record<string, unknown>): WireError {
  return { style: "coded", code, message, extra };
}

function binding(): Binding {
  const fn = (window as unknown as Record<string, unknown>)[HOST_BINDING];
  if (typeof fn !== "function") throw new Error("artifact mock: the host binding is missing");
  return fn as Binding;
}

/**
 * Arguments as they cross to Node. Arguments left out at the end stay left out, so the
 * host can tell `state()` from `state(null)`; an `undefined` elsewhere becomes `null`.
 */
export function wireArgs(args: unknown[]): unknown[] {
  let length = args.length;
  while (length > 0 && args[length - 1] === undefined) length -= 1;
  return args.slice(0, length).map((arg) => wireValue(arg));
}

/** One request to the Node half. A public `api` is logged there; a `$` name is internal. */
export async function hostCall<T>(api: string, args: unknown[], seq: number = nextSeq()): Promise<T> {
  const response = await binding()({ seq, api, args: wireArgs(args) });
  if (response.ok) return response.value as T;
  throw toRejection(response.error);
}

/**
 * Wraps a call the page half carries out itself, so it still appears in the test's call
 * log: once as begun, and again with how it ended.
 */
export function logged<T>(api: string, args: unknown[], work: (seq: number) => Promise<T> | T): Promise<T> {
  const seq = nextSeq();
  const send = binding();
  void send({ seq, api: "$log.begin", args: [api, wireArgs(args)] });
  const settle = (outcome: { value: unknown } | { error: WireError }): void => {
    void send({ seq, api: "$log.end", args: [outcome] });
  };
  return (async () => work(seq))().then(
    (value) => {
      settle({ value: wireValue(value) });
      return value;
    },
    (thrown: unknown) => {
      settle({ error: describeThrown(thrown) });
      throw thrown;
    },
  );
}

/** A rejection decided in the page half, logged like any other failed call. */
export function refuse<T>(api: string, args: unknown[], error: WireError): Promise<T> {
  return logged<T>(api, args, () => {
    throw toRejection(error);
  });
}

function describeThrown(thrown: unknown): WireError {
  if (thrown instanceof Error) {
    const match = /^([A-Z][A-Z0-9]+): /.exec(thrown.message);
    return { style: "errno", code: match ? match[1] : "ERROR", message: thrown.message };
  }
  const object = thrown as { code?: unknown; message?: unknown } | null;
  return {
    style: "coded",
    code: typeof object?.code === "string" ? object.code : "unknown",
    message: typeof object?.message === "string" ? object.message : String(thrown),
  };
}

/** What can cross to Node as JSON. Bytes and functions are named, not sent. */
export function wireValue(value: unknown, depth = 0): unknown {
  if (value === undefined) return null;
  if (typeof value === "function") return { $function: true };
  if (typeof value === "bigint" || typeof value === "symbol") return String(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof ArrayBuffer) return { $bytes: value.byteLength };
  if (ArrayBuffer.isView(value)) return { $bytes: value.byteLength };
  if (typeof Blob !== "undefined" && value instanceof Blob) return { $blob: value.size };
  if (typeof AbortSignal !== "undefined" && value instanceof AbortSignal) return { $signal: true };
  if (value instanceof Error) return { $error: value.message };
  if (depth >= 8) return "$deep";
  if (Array.isArray(value)) return value.map((item) => wireValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as object)) {
    out[key] = wireValue((value as Record<string, unknown>)[key], depth + 1);
  }
  return out;
}

// ----- the data channel (HTTP on the page's own origin) -----

function bulkUrl(what: string, seq: number, args: unknown[], extra = ""): string {
  const encoded = encodeURIComponent(JSON.stringify(wireArgs(args)));
  return `${config.bulkBase}/${what}?seq=${seq}&args=${encoded}${extra}`;
}

async function failedBulk(response: Response): Promise<never> {
  const body = (await response.json().catch(() => null)) as { error?: WireError } | null;
  throw toRejection(body?.error ?? errno("EIO", `the mock's data channel answered ${response.status}`));
}

/** GET on the data channel; resolves the raw response, or rejects as the runtime would. */
export async function bulkGet(what: string, seq: number, args: unknown[]): Promise<Response> {
  const response = await fetch(bulkUrl(what, seq, args), { cache: "no-store" });
  if (!response.ok) await failedBulk(response);
  return response;
}

/** POST of bytes or text on the data channel; resolves the JSON value the host answered. */
export async function bulkPost<T>(what: string, seq: number, args: unknown[], body: BodyInit, extra = ""): Promise<T> {
  const response = await fetch(bulkUrl(what, seq, args, extra), { method: "POST", body, cache: "no-store" });
  if (!response.ok) await failedBulk(response);
  return ((await response.json()) as { value: T }).value;
}

const openStreams = new Map<string, number>();

/**
 * POST that answers with a framed stream (a process's life); the caller reads the body and
 * calls `release` when the stream has ended. Each stream goes to the least busy of the
 * stream ports, so many processes can run at once.
 */
export async function bulkStream(what: string, body: unknown): Promise<{ response: Response; release: () => void }> {
  const bases = config.streamBases.length > 0 ? config.streamBases : [config.bulkBase];
  const base = bases.reduce((best, next) => ((openStreams.get(next) ?? 0) < (openStreams.get(best) ?? 0) ? next : best));
  openStreams.set(base, (openStreams.get(base) ?? 0) + 1);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    openStreams.set(base, (openStreams.get(base) ?? 1) - 1);
  };
  try {
    const response = await fetch(`${base}/${what}`, { method: "POST", body: JSON.stringify(wireValue(body)), cache: "no-store" });
    return { response, release };
  } catch (error) {
    release();
    throw error;
  }
}

// ----- did this call come from the person? -----

const gesture = { ever: false, lastAt: -Infinity, inTask: false, token: 0 };
const GESTURE_EVENTS = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "keydown", "keyup", "touchend"];
const TRANSIENT_MS = 5000;

function markGesture(): void {
  gesture.ever = true;
  gesture.lastAt = performance.now();
  gesture.inTask = true;
  const token = ++gesture.token;
  // A task later the click is over: whatever runs then was awaited, not called from the click.
  setTimeout(() => {
    if (gesture.token === token) gesture.inTask = false;
  }, 0);
}

function watchGestures(): void {
  for (const type of GESTURE_EVENTS) {
    window.addEventListener(type, (event) => event.isTrusted && markGesture(), { capture: true });
  }
}

/**
 * Three strengths of "the person did something", as the contracts use them:
 * - `ever`: they have clicked or typed in the page since it loaded (`tts.speak`);
 * - `recent`: a click or key press a moment ago (`install.request`, `permissions.manage`);
 * - `now`: still inside that click's own handler, nothing awaited (`dictation.start`).
 * The mock's `gestureRule` option can relax `now` to `recent`, or switch the checks off.
 */
export function hadGesture(strength: "ever" | "recent" | "now"): boolean {
  if (config.gestureRule === "off") return true;
  if (strength === "ever") return gesture.ever;
  const recent = performance.now() - gesture.lastAt < TRANSIENT_MS;
  if (strength === "recent" || config.gestureRule === "transient") return recent;
  return gesture.inTask;
}

/** Runs a handler the person triggered outside the page: a menu or menu bar pick. */
export async function asPick<T>(work: () => T | Promise<T>): Promise<T> {
  markGesture();
  return work();
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Freezes a namespace and everything callable or object-like hanging off it. */
export function deepFreeze<T>(value: T): T {
  if ((typeof value !== "object" && typeof value !== "function") || value === null || Object.isFrozen(value)) return value;
  if (value instanceof Promise) return value;
  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    if (typeof value === "function" && (key === "caller" || key === "callee" || key === "arguments")) continue;
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}
