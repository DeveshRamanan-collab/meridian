/**
 * `desktop.childProcess` and `desktop.pty` on the Node side. Commands run as real processes
 * on this machine with the fake home as HOME and working directory, and with the mock's
 * stub commands first on PATH, so macOS-only tools answer believably on Linux.
 *
 * Output reaches the page as a framed HTTP response body (see `protocol.ts`), which keeps
 * the order of stdout, stderr and the exit events and applies back-pressure for free.
 */

import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  FRAME_CONTROL,
  FRAME_STDERR,
  FRAME_STDOUT,
  type ProcessControl,
  type SpawnRequest,
} from "../protocol";
import { ErrnoError, einval, fromNodeError } from "./errors";
import type { Files } from "./files";
import { optionalObject, type Host } from "./host";

const KILL_SIGNALS = ["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"] as const;
const DEFAULT_EXEC_OUTPUT_CAP = 1024 * 1024;
/** How long `kill` or `stdin.write` waits for a spawn request still on its way from the page. */
const REGISTRATION_WAIT_MS = 5000;

interface Running {
  kind: "child" | "pty";
  child: ChildProcess;
  started: Promise<void>;
  exited: boolean;
}

export class Processes {
  private readonly running = new Map<string, Running>();
  private readonly finished = new Set<string>();
  private readonly waiters = new Map<string, (() => void)[]>();
  /** Spawn requests that have arrived but not started yet (waiting on a permission dialog). */
  private readonly arriving = new Set<string>();
  private readonly execChildren = new Set<ChildProcess>();
  private execCounter = 0;

  constructor(
    private readonly host: Host,
    private readonly files: Files,
  ) {
    host.register("desktop.childProcess.exec", ([command, options]) => this.exec(command, options));
    host.register("desktop.childProcess.stdin.write", async ([id, data]) => {
      const proc = await this.find(id, "child");
      await this.writeStdin(proc, data);
    });
    host.register("desktop.childProcess.stdin.end", async ([id]) => {
      const proc = await this.find(id, "child");
      await new Promise<void>((resolve) => proc.child.stdin?.end(resolve));
    });
    host.register("desktop.childProcess.kill", async ([id, signal]) => {
      const chosen = signal === undefined || signal === null ? "SIGTERM" : signal;
      if (!(KILL_SIGNALS as readonly unknown[]).includes(chosen)) {
        throw einval(`kill signal must be one of ${KILL_SIGNALS.join(", ")}`);
      }
      const proc = await this.find(id, "child");
      proc.child.kill(chosen as NodeJS.Signals);
    });
    host.register("desktop.pty.write", async ([id, data]) => {
      const proc = await this.find(id, "pty");
      await this.writeStdin(proc, data);
    });
    host.register("desktop.pty.resize", async ([id, cols, rows]) => {
      checkTerminalSize(cols, rows);
      await this.find(id, "pty");
    });
    host.register("desktop.pty.kill", async ([id]) => {
      const proc = await this.find(id, "pty");
      proc.child.kill("SIGHUP");
    });
    host.onPageLoad(() => this.killAll());
  }

  get runningCount(): number {
    return this.running.size + this.execChildren.size;
  }

  killAll(): void {
    for (const proc of this.running.values()) proc.child.kill("SIGKILL");
    for (const child of this.execChildren) child.kill("SIGKILL");
  }

  /**
   * The environment every child gets: nothing of this machine's but PATH. `openArtifact`
   * folds the stubs' own variables and, under `network: "blocked"`, a dead proxy into
   * `childProcess.env`.
   */
  environment(extra: Record<string, string> = {}): Record<string, string> {
    const { paths, desktopOptions } = this.host;
    const username = desktopOptions.os?.username ?? "tester";
    return {
      PATH: `${paths.binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: paths.home,
      TMPDIR: paths.tmpdir,
      USER: username,
      LOGNAME: username,
      SHELL: "/bin/sh",
      LANG: "C.UTF-8",
      ARTIFACT_MOCK_STATE: paths.stateDir,
      ...desktopOptions.childProcess?.env,
      ...extra,
    };
  }

  /**
   * `childProcess.spawn` and `pty.spawn`: starts the process and streams its life to the
   * page. A refusal (permission, bad arguments, no free slot) is one `error` frame, which is
   * how the contract says a refusal arrives.
   */
  async stream(request: SpawnRequest, response: ServerResponse): Promise<void> {
    const api = request.kind === "pty" ? "desktop.pty.spawn" : "desktop.childProcess.spawn";
    const call = this.host.record(this.host.logSeq(request.seq), api, [request.command, request.args, request.options]);
    response.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" });
    const control = (message: ProcessControl): void => {
      if (response.writableEnded) return;
      response.write(frame(FRAME_CONTROL, Buffer.from(JSON.stringify(message), "utf8")));
    };
    const slot = `process:${request.id}`;
    let child: ChildProcess;
    this.arriving.add(request.id);
    try {
      await this.host.need("full-access");
      const plan = this.plan(request);
      this.host.takeSlot(slot, "process");
      child = nodeSpawn(plan.command, plan.args, {
        cwd: plan.cwd,
        env: this.environment(plan.env),
        shell: plan.shell ? "/bin/sh" : false,
        stdio: "pipe",
      });
    } catch (error) {
      const errno = fromNodeError(error);
      this.host.settle(call, { error: errno });
      this.arriving.delete(request.id);
      this.markFinished(request.id);
      control({ type: "error", message: errno.message });
      response.end();
      return;
    }
    this.arriving.delete(request.id);

    let resolveStarted: () => void = () => {};
    const proc: Running = {
      kind: request.kind,
      child,
      exited: false,
      started: new Promise<void>((resolve) => (resolveStarted = resolve)),
    };
    this.running.set(request.id, proc);
    for (const wake of this.waiters.get(request.id) ?? []) wake();
    this.waiters.delete(request.id);

    const finish = (): void => {
      if (proc.exited) return;
      proc.exited = true;
      this.running.delete(request.id);
      this.markFinished(request.id);
      this.host.freeSlot(slot);
      resolveStarted();
      response.end();
    };

    child.once("spawn", () => {
      this.host.settle(call, { value: { pid: child.pid } });
      control({ type: "started", pid: child.pid ?? 0 });
      resolveStarted();
    });
    child.once("error", (error) => {
      const errno = fromNodeError(error);
      if (call.status === "pending") this.host.settle(call, { error: errno });
      control({ type: "error", message: errno.message });
      finish();
    });
    child.once("exit", (code, signal) => control({ type: "exit", code, signal }));
    child.once("close", (code, signal) => {
      control({ type: "close", code, signal });
      finish();
    });
    child.stdin?.on("error", () => {
      // The child closed its input first. `stdin.write` reports that to the page.
    });

    // Back-pressure: when the page reads slower than the child writes, both pipes pause
    // until the response drains (one listener at a time, however many writes hit the limit).
    let draining = false;
    const pipe = (stream: NodeJS.ReadableStream | null, type: number): void => {
      if (!stream) return;
      const settings = this.host.desktopOptions.childProcess ?? {};
      const decoder = new StringDecoder("utf8");
      const send = (text: string): void => {
        if (text === "" || response.writableEnded) return;
        if (!response.write(frame(type, Buffer.from(text, "utf8"))) && !draining) {
          draining = true;
          child.stdout?.pause();
          child.stderr?.pause();
          response.once("drain", () => {
            draining = false;
            child.stdout?.resume();
            child.stderr?.resume();
          });
        }
      };
      stream.on("data", (data: Buffer) => {
        const size = settings.chunkBytes && settings.chunkBytes > 0 ? settings.chunkBytes : data.length;
        for (let at = 0; at < data.length; at += size) {
          const piece = data.subarray(at, at + size);
          send(settings.decoding === "per-chunk" ? piece.toString("utf8") : decoder.write(piece));
        }
      });
      stream.on("end", () => send(decoder.end()));
    };
    pipe(child.stdout, FRAME_STDOUT);
    pipe(child.stderr, request.kind === "pty" ? FRAME_STDOUT : FRAME_STDERR);

    // The page reloaded or closed: its processes end with it.
    response.on("close", () => {
      if (!proc.exited) child.kill("SIGKILL");
    });
  }

  private plan(request: SpawnRequest): {
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, string>;
    shell: boolean;
  } {
    const options = optionalObject(request.options, "options");
    const args = request.args === undefined || request.args === null ? [] : request.args;
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
      throw einval("args must be an array of strings");
    }
    const env = optionalObject(options.env, "options.env");
    if (Object.values(env).some((v) => typeof v !== "string")) throw einval("options.env values must be strings");
    const cwd = options.cwd === undefined ? this.host.paths.home : this.files.resolve(options.cwd);
    if (request.kind === "pty") {
      const cols = options.cols ?? 80;
      const rows = options.rows ?? 24;
      checkTerminalSize(cols, rows);
      const file = request.command === undefined || request.command === null ? "/bin/sh" : request.command;
      if (typeof file !== "string" || file === "") throw einval("file must be a non-empty string");
      return {
        command: file,
        args: args as string[],
        cwd,
        env: { TERM: "dumb", COLUMNS: String(cols), LINES: String(rows), ...(env as Record<string, string>) },
        shell: false,
      };
    }
    if (typeof request.command !== "string" || request.command === "") {
      throw einval("command must be a non-empty string");
    }
    if (options.shell !== undefined && typeof options.shell !== "boolean") {
      throw einval("options.shell must be a boolean");
    }
    return {
      command: options.shell === true ? request.command : this.standIn(request.command),
      args: args as string[],
      cwd,
      env: env as Record<string, string>,
      shell: options.shell === true,
    };
  }

  /**
   * A program named by its full path in one of the system's folders (`/usr/bin/hdiutil`, as a
   * page that trusts nothing on PATH names it) runs the stand-in of the same name when there
   * is one, exactly as its bare name would. Any other path runs as given.
   */
  private standIn(command: string): string {
    const m = /^\/(?:usr\/)?s?bin\/([A-Za-z0-9._-]+)$/.exec(command);
    if (!m) return command;
    const stub = path.join(this.host.paths.binDir, m[1]!);
    return existsSync(stub) ? stub : command;
  }

  private async exec(command: unknown, rawOptions: unknown): Promise<{
    stdout: string;
    stderr: string;
    code: number | null;
    signal: string | null;
    truncated: boolean;
  }> {
    await this.host.need("full-access");
    if (typeof command !== "string" || command.trim() === "") throw einval("command must be a non-empty string");
    const options = optionalObject(rawOptions, "options");
    const timeout = options.timeout;
    if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout < 0)) {
      throw einval("options.timeout must be a number of milliseconds");
    }
    if (options.input !== undefined && typeof options.input !== "string") {
      throw einval("options.input must be a string");
    }
    const env = optionalObject(options.env, "options.env");
    if (Object.values(env).some((v) => typeof v !== "string")) throw einval("options.env values must be strings");
    const cwd = options.cwd === undefined ? this.host.paths.home : this.files.resolve(options.cwd);
    const cap = this.host.desktopOptions.childProcess?.execMaxOutputBytes ?? DEFAULT_EXEC_OUTPUT_CAP;

    const slot = `exec:${++this.execCounter}`;
    this.host.takeSlot(slot, "process");
    try {
      return await new Promise((resolve, reject) => {
        const child = nodeSpawn("/bin/sh", ["-c", command], {
          cwd,
          env: this.environment(env as Record<string, string>),
          stdio: "pipe",
        });
        this.execChildren.add(child);
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let collected = 0;
        let truncated = false;
        const collect = (into: Buffer[]) => (data: Buffer) => {
          if (truncated) return;
          const room = cap - collected;
          if (data.length > room) {
            into.push(data.subarray(0, room));
            collected = cap;
            truncated = true;
            child.kill("SIGTERM");
          } else {
            into.push(data);
            collected += data.length;
          }
        };
        child.stdout.on("data", collect(out));
        child.stderr.on("data", collect(err));
        child.stdin.on("error", () => {});
        child.stdin.end(typeof options.input === "string" ? options.input : undefined);
        const timer =
          typeof timeout === "number" && timeout > 0 ? setTimeout(() => child.kill("SIGTERM"), timeout) : null;
        child.once("error", (error) => {
          if (timer) clearTimeout(timer);
          this.execChildren.delete(child);
          reject(fromNodeError(error));
        });
        child.once("close", (code, signal) => {
          if (timer) clearTimeout(timer);
          this.execChildren.delete(child);
          resolve({
            stdout: Buffer.concat(out).toString("utf8"),
            stderr: Buffer.concat(err).toString("utf8"),
            code,
            signal,
            truncated,
          });
        });
      });
    } finally {
      this.host.freeSlot(slot);
    }
  }

  /** `kill`, `stdin.write` and `stdin.end` wait until the process has started. */
  private async find(id: unknown, kind: "child" | "pty"): Promise<Running> {
    if (typeof id !== "string") throw einval("process id must be a string");
    // A request still on its way gets a few seconds; one that has arrived and waits on a
    // permission dialog is waited for as long as the dialog stays up.
    while (!this.running.has(id) && !this.finished.has(id)) {
      const arriving = this.arriving.has(id);
      const woken = await new Promise<boolean>((resolve) => {
        const list = this.waiters.get(id) ?? [];
        list.push(() => resolve(true));
        this.waiters.set(id, list);
        if (!arriving) setTimeout(() => resolve(false), REGISTRATION_WAIT_MS);
      });
      if (!woken && !this.arriving.has(id)) break;
    }
    const proc = this.running.get(id);
    if (!proc || proc.kind !== kind) {
      throw new ErrnoError("ESRCH", kind === "pty" ? "the terminal has already exited" : "the child process has already exited");
    }
    await proc.started;
    if (proc.exited) {
      throw new ErrnoError("ESRCH", kind === "pty" ? "the terminal has already exited" : "the child process has already exited");
    }
    return proc;
  }

  private writeStdin(proc: Running, data: unknown): Promise<void> {
    if (typeof data !== "string") throw einval("data must be a string");
    const stdin = proc.child.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded) {
      throw new ErrnoError("EPIPE", "the process has closed its input");
    }
    return new Promise<void>((resolve, reject) => {
      stdin.write(data, "utf8", (error) => (error ? reject(fromNodeError(error)) : resolve()));
    });
  }

  private markFinished(id: string): void {
    this.finished.add(id);
    for (const wake of this.waiters.get(id) ?? []) wake();
    this.waiters.delete(id);
  }
}

function frame(type: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

function checkTerminalSize(cols: unknown, rows: unknown): void {
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
  if (!whole(cols) || cols < 2 || cols > 500) throw einval("cols must be a whole number from 2 to 500");
  if (!whole(rows) || rows < 1 || rows > 300) throw einval("rows must be a whole number from 1 to 300");
}
