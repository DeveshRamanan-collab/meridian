/**
 * What every F0 test shares: the context a test runs in, the shape of its result, the
 * scrubbing that keeps personal data out of the report, and a child-process helper.
 *
 * Privacy rule for the whole page: a result holds counts, sizes, timings, versions,
 * booleans and error codes. Anything that came from outside the page (an error message, a
 * command's output) passes through `scrub` before it is kept, and is shown with
 * `textContent` only.
 */

/** `external`: answered outside the Mac (test 12). */
export type Status = "waiting" | "running" | "passed" | "failed" | "skipped" | "external";

export interface ErrorInfo {
  /** `ENOENT`, `not_granted`, `TIMEOUT`... */
  code: string;
  /** The message with paths, quoted text and known personal strings removed. */
  message: string;
}

export interface TestResult {
  status: Status;
  /** One or two sentences in plain words, built only from measured numbers. */
  summary: string;
  data: Record<string, unknown>;
  error?: ErrorInfo;
  ms?: number;
}

/** What one test may use. Built by main.ts for each run. */
export interface LabContext {
  desktop: ClaudeDesktop;
  sample: typeof Claude.sample | null;
  tts: typeof Claude.tts | null;
  dictation: typeof Claude.dictation | null;
  downloads: typeof Claude.downloads | null;
  /** Which `claude.use()` names resolved a namespace in this view. */
  capabilities: Record<string, boolean>;
  /** The page's build id, as written to the launch log. */
  build: string;
  /** The same zip, if the person chose it with the optional file input (test 2 times File.slice on it). */
  pickedFile: File | null;
  /** The path in the field, as typed (`desktop.fs` reads `~/` itself). Only ever an argument. */
  zipPath: string;
  /**
   * The same path made absolute, for a command's argument list: a child process gets no
   * shell, so nothing expands `~` for it.
   */
  zipArg(): Promise<string>;
  /** The run's own folder under `os.tmpdir()`, made on first use. */
  tmp(): Promise<string>;
  /** Aborts when this test times out. */
  signal: AbortSignal;
  /** A progress line in the test's row while it runs. */
  progress(text: string): void;
  /** Results earlier tests left for later ones (never written to the report as such). */
  shared: Shared;
  /** Where the test may draw (test 10). */
  stage: HTMLElement;
}

export interface Shared {
  /** Test 2: the zip read whole with `fs.readFile`, or the code it failed with. */
  zipRead?: { ok: true; bytes: number } | { ok: false; code: string };
  /** Test 3: the name of the XML entry inside the zip. Kept in memory only. */
  xmlEntry?: string;
  /** Test 3: the uncompressed size the zip's directory declares for that entry. */
  xmlDeclaredBytes?: number;
  /** Test 2: the largest file read whole, and the size that first failed. */
  largestRead?: number;
  firstFailedRead?: number;
}

export interface TestDef {
  /** The number in PLAN.md section 3 ("3b" and "extras" are additions of the F0 brief). */
  id: string;
  title: string;
  /** What the test settles, in one line. */
  purpose: string;
  timeoutMs: number;
  /** Tests that need `"full-access"` are skipped, with the reason, when it is refused. */
  needsFullAccess: boolean;
  run(ctx: LabContext): Promise<Omit<TestResult, "ms">>;
}

// ----- scrubbing -----

/** Strings that must never reach the report: home path, user name, host name, temp path, the typed path. */
const secrets = new Set<string>();

export function addSecret(value: string | null | undefined): void {
  if (typeof value === "string" && value.trim().length >= 2) secrets.add(value);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Makes outside text safe to keep: known personal strings become placeholders, quoted text
 * and anything path-shaped become `<path>`, and only the first line, cut to 160
 * characters, survives.
 */
export function scrub(text: unknown): string {
  let out = String(text ?? "").split(/\r?\n/, 1)[0] ?? "";
  const ordered = [...secrets].sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    const pattern = /^[\w.-]+$/.test(secret)
      ? new RegExp(`\\b${escapeRegExp(secret)}\\b`, "gi")
      : new RegExp(escapeRegExp(secret), "gi");
    out = out.replace(pattern, "<private>");
  }
  out = out
    .replace(/'[^']*'|"[^"]*"|`[^`]*`|‘[^’]*’|“[^”]*”/g, "<text>")
    .replace(/(^|[\s(=:,[])~?\/[^\s,;)\]]*/g, "$1<path>")
    .replace(/<private>\S*/g, "<private>");
  return out.length > 160 ? `${out.slice(0, 157)}...` : out;
}

/** The last pass over the whole report text before it is written or copied. */
export function scrubReportText(json: string): string {
  let out = json;
  const ordered = [...secrets].sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    const escaped = escapeRegExp(JSON.stringify(secret).slice(1, -1));
    const pattern = /^[\w.-]+$/.test(secret) ? new RegExp(`\\b${escaped}\\b`, "g") : new RegExp(escaped, "g");
    out = out.replace(pattern, "<private>");
  }
  return out;
}

/**
 * Reads the code out of anything a call rejected with: `Error("EPERM: ...")` from `desktop`,
 * `{code, message}` from `sample`, `tts`, `dictation` and `downloads`, or a DOMException.
 */
export function errorInfo(error: unknown): ErrorInfo {
  if (error instanceof Error) {
    const match = /^([A-Z][A-Z0-9_]+): /.exec(error.message);
    if (match) return { code: match[1], message: scrub(error.message.slice(match[0].length)) };
    const named = error.name && error.name !== "Error" ? error.name : "ERROR";
    return { code: named, message: scrub(error.message) };
  }
  const object = error as { code?: unknown; message?: unknown } | null;
  if (object && typeof object.code === "string") {
    return { code: object.code, message: scrub(object.message ?? "") };
  }
  return { code: "ERROR", message: scrub(error) };
}

export function codeOf(error: unknown): string {
  return errorInfo(error).code;
}

// ----- time and numbers -----

export function now(): number {
  return performance.now();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Rejects with a TIMEOUT error when `ms` passes first. */
export function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`TIMEOUT: ${what} took longer than ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export const MiB = 1024 * 1024;

export function round(value: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function mibPerSecond(bytes: number, ms: number): number {
  return ms > 0 ? round(bytes / MiB / (ms / 1000), 1) : 0;
}

export function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${round(ms / 1000, 2)} s`;
}

export function mib(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MiB) return `${round(bytes / 1024, 1)} KiB`;
  return `${round(bytes / MiB, 1)} MiB`;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

/** UTF-8 byte length of a string and its count of U+FFFD, in one pass. */
export function measureText(text: string): { utf8: number; replacements: number; maxCode: number } {
  let utf8 = 0;
  let replacements = 0;
  let maxCode = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > maxCode) maxCode = c;
    if (c < 0x80) utf8 += 1;
    else if (c < 0x800) utf8 += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        utf8 += 4;
        i += 1;
        continue;
      }
      utf8 += 3;
    } else {
      if (c === 0xfffd) replacements += 1;
      utf8 += 3;
    }
  }
  return { utf8, replacements, maxCode };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 12): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ----- child processes -----

export interface CommandResult {
  /** Exit code, or null when the process was killed or never started. */
  code: number | null;
  signal: string | null;
  ms: number;
  stdout: string;
  stderr: string;
  /** True when the page killed it at its time limit. */
  timedOut: boolean;
  /** The `error` event: a refusal (EPERM, EAGAIN) or a program that could not start (ENOENT). */
  error?: ErrorInfo;
  /** Set when the bare name was not found and a full path in a standard folder ran instead. */
  program?: string;
}

export interface CommandOptions {
  /** Written to standard input, then input is closed. Input is always closed. */
  stdin?: string;
  timeoutMs?: number;
  cwd?: string;
  /** Called with every stdout chunk; when given, stdout is not collected. */
  onStdout?: (chunk: string) => void;
  /** Collect at most this many characters of each stream. Default 64 KiB. */
  keepChars?: number;
  signal?: AbortSignal;
}

/**
 * Runs one fixed program with an argument array through `childProcess.spawn`, never a
 * shell. Resolves when the process has closed (or failed to start, or was killed at its
 * time limit); never rejects.
 */
export async function runCommand(
  desktop: ClaudeDesktop,
  command: string,
  args: string[],
  options: CommandOptions = {},
): Promise<CommandResult> {
  const first = await runOnce(desktop, command, args, options);
  // A Mac app's children may get a short PATH; macOS keeps these tools in /usr/bin and /usr/sbin.
  if (first.error?.code !== "ENOENT" || command.includes("/")) return first;
  for (const folder of ["/usr/bin", "/usr/sbin", "/bin"]) {
    const retry = await runOnce(desktop, `${folder}/${command}`, args, options);
    if (retry.error?.code !== "ENOENT") return { ...retry, program: `${folder}/${command}` };
  }
  return first;
}

function runOnce(
  desktop: ClaudeDesktop,
  command: string,
  args: string[],
  options: CommandOptions,
): Promise<CommandResult> {
  const keep = options.keepChars ?? 64 * 1024;
  const started = now();
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const finish = (code: number | null, signal: string | null, error?: ErrorInfo): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ code, signal, ms: Math.round(now() - started), stdout, stderr, timedOut, error });
    };
    let child: ClaudeDesktop.ChildProcess;
    try {
      child = desktop.childProcess.spawn(command, args, options.cwd ? { cwd: options.cwd } : undefined);
    } catch (error) {
      finish(null, null, errorInfo(error));
      return;
    }
    const kill = (): void => {
      timedOut = true;
      child.kill("SIGKILL").catch(() => undefined);
      // A process that ignores the kill still lets the test go on.
      setTimeout(() => finish(null, "SIGKILL"), 3000);
    };
    const onAbort = (): void => kill();
    options.signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(kill, options.timeoutMs ?? 30_000);
    child.stdout.on("data", (chunk) => {
      if (options.onStdout) options.onStdout(chunk);
      else if (stdout.length < keep) stdout += chunk.slice(0, keep - stdout.length);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < keep) stderr += chunk.slice(0, keep - stderr.length);
    });
    child.on("error", (error: Error) => finish(null, null, errorInfo(error)));
    child.on("close", (code: number | null, signal: string | null) => finish(code, signal));
    const input = options.stdin === undefined ? Promise.resolve() : child.stdin.write(options.stdin);
    input.then(() => child.stdin.end()).catch(() => undefined);
  });
}

/** The parts of a command result that may go in the report. */
export function commandSummary(result: CommandResult): Record<string, unknown> {
  const out: Record<string, unknown> = { exitCode: result.code, ms: result.ms };
  if (result.signal) out.signal = result.signal;
  if (result.timedOut) out.timedOut = true;
  if (result.error) out.error = result.error;
  if (result.program) out.program = result.program;
  if (result.code !== 0 && result.stderr.trim()) out.stderrFirstLine = scrub(result.stderr.trim());
  return out;
}

/** "ran" when the command exited 0, else a short reason. */
export function outcome(result: CommandResult): string {
  if (result.error) return `could not start (${result.error.code})`;
  if (result.timedOut) return "stalled and was stopped";
  if (result.code === 0) return "ran";
  return `exited ${result.code ?? result.signal}`;
}

// ----- desktop helpers -----

/** Joins a folder and a name. Paths from the runtime use "/" on macOS. */
export function join(folder: string, name: string): string {
  return folder.endsWith("/") ? folder + name : `${folder}/${name}`;
}

/** A path as `desktop.fs` reads it (`~/` and relative paths start at home), made absolute. */
export async function absolutePath(desktop: ClaudeDesktop, typed: string): Promise<string> {
  if (typed.startsWith("/")) return typed;
  const home = await desktop.os.homedir();
  if (typed === "~") return home;
  return join(home, typed.startsWith("~/") ? typed.slice(2) : typed);
}

/** "1 entry", "3 entries". */
export function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}
