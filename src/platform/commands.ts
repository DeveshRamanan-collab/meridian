/**
 * The Mac's own tools, run as fixed programs with argument lists (PLAN.md 14, 25): never a shell
 * string, never a program chosen from data. Each tool is named by its absolute path in `/usr/bin`,
 * so nothing on the person's PATH can stand in for it. Secrets (the Keychain's, a disk image's
 * passphrase) go on standard input only, never in arguments, where `ps` would show them. At most
 * four commands run at once; more wait their turn.
 */
import { errorCode, type Desktop } from "./desktop";

export const TOOLS = {
  fdesetup: "/usr/bin/fdesetup",
  hdiutil: "/usr/bin/hdiutil",
  security: "/usr/bin/security",
  shasum: "/usr/bin/shasum",
  unzip: "/usr/bin/unzip",
  ditto: "/usr/bin/ditto",
  say: "/usr/bin/say",
  osascript: "/usr/bin/osascript",
} as const;

export type Tool = keyof typeof TOOLS;

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  /** Written to standard input, then closed. */
  input?: string;
  /** Default 60 s; then the command is killed and the run rejects `ETIMEDOUT`. */
  timeoutMs?: number;
  /** Aborting kills the command (or keeps it from starting) and the run rejects `ECANCELED`. */
  signal?: AbortSignal;
}

export const MAX_RUNNING = 4;

/**
 * How long a refused write to standard input waits for the program's close. A program that
 * exited without reading its input closes at once; one that never got the input (the write was
 * refused while it still waits) would otherwise hang until the timeout.
 */
export const CLOSE_GRACE_MS = 1_000;

export class Commands {
  private running = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly desktop: Pick<Desktop, "childProcess">) {}

  /** Runs `tool` with `args`. Resolves with its exit code and output; rejects only when it cannot run. */
  async run(tool: Tool, args: readonly string[], o: RunOptions = {}): Promise<CommandResult> {
    const program = TOOLS[tool];
    if (!program) throw new Error(`EINVAL: ${String(tool)} is not one of Meridian's tools`);
    for (const a of args) if (typeof a !== "string" || a.includes("\0")) throw new Error("EINVAL: command arguments are plain strings");
    const waited = this.running >= MAX_RUNNING;
    if (waited) await new Promise<void>((go) => this.queue.push(go));
    if (o.signal?.aborted) {
      if (waited) this.queue.shift()?.(); // pass the turn on
      throw cancelled(program);
    }
    this.running++;
    try {
      return await this.spawn(program, [...args], o);
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  private spawn(program: string, args: string[], o: RunOptions): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = this.desktop.childProcess.spawn(program, args);
      let stdout = "";
      let stderr = "";
      let done = false;
      const finish = (f: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
        f();
      };
      const onAbort = () =>
        finish(() => {
          void child.kill("SIGKILL").catch(() => undefined);
          reject(cancelled(program));
        });
      o.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(
        () =>
          finish(() => {
            void child.kill("SIGKILL").catch(() => undefined);
            reject(new Error(`ETIMEDOUT: ${program} took longer than ${o.timeoutMs ?? 60_000} ms`));
          }),
        o.timeoutMs ?? 60_000,
      );
      child.stdout.on("data", (c) => (stdout += c));
      child.stderr.on("data", (c) => (stderr += c));
      child.on("error", (e: Error) => finish(() => reject(e)));
      child.on("close", (code: number | null) => finish(() => resolve({ code, stdout, stderr })));
      const fail = (e: unknown) =>
        finish(() => {
          void child.kill("SIGKILL").catch(() => undefined);
          reject(e);
        });
      const feed = async () => {
        if (o.input !== undefined) await child.stdin.write(o.input);
        await child.stdin.end();
      };
      feed().catch((e: unknown) => {
        // A program that exits without reading its input is not an error of ours: its close
        // follows at once and settles the run. If no close comes, the input never reached a
        // program that is still waiting for it, so the run fails now rather than at the timeout.
        if (errorCode(e) === "ESRCH" || errorCode(e) === "EPIPE") setTimeout(() => fail(e), CLOSE_GRACE_MS);
        else fail(e);
      });
    });
  }
}

function cancelled(program: string): Error {
  return new Error(`ECANCELED: ${program} was stopped`);
}
