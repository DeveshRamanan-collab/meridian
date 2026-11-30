/**
 * The wire format between the two halves of the artifact runtime mock.
 *
 * The page half (tests/harness/page) is injected into Chromium before any page script and
 * defines `window.claude`. The Node half (tests/harness/host) owns everything that touches
 * the test machine: files, child processes, permission state, the scripted Claude. This
 * module is the only code both halves import, and it touches neither the DOM nor Node.
 *
 * Two channels carry requests from the page to Node:
 *   1. a Playwright binding (`HOST_BINDING`) for small JSON calls, and
 *   2. HTTP requests under `BULK_PREFIX` on the page's own origin for anything large or
 *      streamed: file contents, process output, saved downloads.
 * Node reaches the page by evaluating `window[EVENT_HOOK](kind, payload)`.
 */

export const HOST_BINDING = "__artifactMockCall";
export const EVENT_HOOK = "__artifactMockEvent";
export const BULK_PREFIX = "/__artifact-mock__";

/** The capabilities this mock implements. Any other declared name resolves `null`. */
export const MOCKED_CAPABILITIES = [
  "desktop",
  "sample",
  "tts",
  "dictation",
  "downloads",
  "permissions",
] as const;
export type MockedCapability = (typeof MOCKED_CAPABILITIES)[number];

export const DESKTOP_PERMISSIONS = [
  "notifications",
  "shortcuts",
  "overlay",
  "menu-bar",
  "full-access",
] as const;
export type DesktopPermission = (typeof DESKTOP_PERMISSIONS)[number];
export type PermissionState = "granted" | "prompt" | "denied" | "unavailable";

/** One call from the page. `seq` orders the call log; `api` is a dotted name such as `desktop.fs.stat`. */
export interface HostRequest {
  seq: number;
  api: string;
  args: unknown[];
}

/**
 * How a failure crosses the wire. `errno` failures become `Error("CODE: detail")` in the page,
 * as the `desktop` capability rejects. `coded` failures become plain `{code, message, ...extra}`
 * objects, as `sample`, `tts`, `dictation` and `downloads` reject.
 */
export interface WireError {
  style: "errno" | "coded";
  code: string;
  message: string;
  extra?: Record<string, unknown>;
}

export type HostResponse = { ok: true; value: unknown } | { ok: false; error: WireError };

/** A menu template with its functions replaced by ids the page keeps. */
export interface WireMenuItem {
  id: number;
  label?: string;
  role?: string;
  type?: string;
  accelerator?: string;
  checked?: boolean;
  enabled?: boolean;
  visible?: boolean;
  href?: string;
  hasClick: boolean;
  submenu?: WireMenuItem[];
  /** Keys the page passed that the contract does not list, so the host can refuse them. */
  unknownKeys?: string[];
}

export interface WireTrayOptions {
  icon?: string;
  iconIsTemplate?: boolean;
  title?: string;
  toolTip?: string;
  menu?: WireMenuItem[];
  hasClick: boolean;
  unknownKeys?: string[];
}

/** What a menu `click` handler receives. */
export interface MenuClickItem {
  label?: string;
  checked?: boolean;
  role?: string;
  opened?: boolean;
}

/** Frames of a process stream: one byte of type, four bytes of big-endian length, the payload. */
export const FRAME_STDOUT = 1;
export const FRAME_STDERR = 2;
export const FRAME_CONTROL = 3;

export type ProcessControl =
  | { type: "started"; pid: number }
  | { type: "error"; message: string }
  | { type: "exit"; code: number | null; signal: string | null }
  | { type: "close"; code: number | null; signal: string | null };

export interface SpawnRequest {
  seq: number;
  id: string;
  kind: "child" | "pty";
  command?: unknown;
  args?: unknown;
  options?: unknown;
}

export type ModelTier = "default" | "complex" | "quick";

export interface WireSampleTool {
  name: string;
  description: string;
  inputSchema?: unknown;
}

/** One round of a `sample` call as the scripted Claude sees it. */
export interface WireSampleRound {
  callSeq: number;
  verb: "sample" | "json";
  input: string | { role: "user" | "assistant"; content: string }[];
  options: {
    model?: string;
    effort?: string;
    modelTier?: string;
    fast?: unknown;
    cache?: unknown;
    streaming: boolean;
    images: number;
    tools: WireSampleTool[];
  };
  round: number;
  mustAnswer: boolean;
  toolResults: WireToolResult[];
}

export interface WireToolResult {
  name: string;
  input: Record<string, unknown>;
  result: string;
  isError: boolean;
}

/** What the scripted Claude answers for one round, after the host has normalised it. */
export interface WireSampleReply {
  chunks: string[];
  toolCalls: { name: string; input: Record<string, unknown> }[];
  truncated: boolean;
  error?: { code: string; message: string; afterChunks: number | null; reason?: string };
  firstTextDelayMs: number;
  chunkDelayMs: number;
  modelTierApplied: ModelTier;
  modelApplied?: string;
}

export interface WireSampleResult {
  text: string;
  truncated: boolean;
  modelTierApplied: ModelTier;
  modelApplied?: string;
}

export interface DictationStep {
  partial?: string;
  final?: string;
}

/** Everything the page half needs to know at start-up. Plain JSON. */
export interface ShimConfig {
  bulkBase: string;
  /**
   * Where process streams go: the same data channel on extra ports. Chromium opens at most
   * six HTTP/1.1 connections to one host and port, so long-running processes on the page's
   * own port would starve file reads and each other.
   */
  streamBases: string[];
  /** Which capability names resolve a namespace. Everything else resolves `null`. */
  served: Record<string, boolean>;
  useDelayMs: number;
  /** How strictly "call it straight from a click" is enforced; see README. */
  gestureRule: "strict" | "transient" | "off";
  desktop: { mode: "installed" | "install-only"; platform: string };
  sample: {
    maxPromptBytes: number;
    tools: { maxCount: number } | null;
    images: { maxCount: number; maxInputBytes: number; mediaTypes: string[] } | null;
    modelTiers: string[] | null;
    maxRounds: number;
    toolTimeoutMs: number;
  };
  tts: {
    startDelayMs: number;
    lineMs: number;
    voices: string[];
    languages: string[] | null;
    outcome: { error: string; reason?: string } | null;
  };
  dictation: { startDelayMs: number; stepMs: number; script: DictationStep[] };
  web: { clipboard: "allow" | "deny"; online: boolean | null; theme: "light" | "dark" | null };
}

/** Sort keys so two option objects compare equal whatever order they were written in. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        sorted[k] = (v as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return v;
  });
}

/**
 * Normalises an accelerator such as `"CmdOrCtrl+Shift+E"` for comparison.
 * `platform` decides what `CmdOrCtrl` means. Returns `null` when the string is not an accelerator.
 */
export function parseAccelerator(
  accelerator: unknown,
  platform: string,
): { modifiers: string[]; key: string; id: string } | null {
  if (typeof accelerator !== "string" || accelerator.trim() === "") return null;
  const parts = accelerator.split("+").map((p) => p.trim());
  if (parts.some((p) => p === "")) {
    // "Ctrl++" style: a literal plus key. Accept only as the final key.
    if (!accelerator.endsWith("++")) return null;
    parts.splice(parts.length - 2, 2, "Plus");
  }
  const modifiers = new Set<string>();
  let key: string | null = null;
  for (const raw of parts) {
    const p = raw.toLowerCase();
    if (p === "cmdorctrl" || p === "commandorcontrol") {
      modifiers.add(platform === "darwin" ? "cmd" : "ctrl");
    } else if (p === "cmd" || p === "command" || p === "super" || p === "meta") {
      modifiers.add("cmd");
    } else if (p === "ctrl" || p === "control") {
      modifiers.add("ctrl");
    } else if (p === "alt" || p === "option" || p === "altgr") {
      modifiers.add("alt");
    } else if (p === "shift") {
      modifiers.add("shift");
    } else {
      if (key !== null) return null;
      key = p === "esc" ? "escape" : p;
    }
  }
  if (key === null) return null;
  const sorted = [...modifiers].sort();
  return { modifiers: sorted, key, id: [...sorted, key].join("+") };
}
