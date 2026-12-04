/**
 * A stand-in for the installed app's `desktop` capability on a Mac, for tests under Node: its
 * `fs` is a real temporary folder (so the vault really lands on disk), and its child processes
 * are scripted stand-ins for `security`, `fdesetup`, `hdiutil` and `say` that keep their state in
 * memory and in that folder. Every spawn is recorded with its program, arguments and input, so
 * tests can check that no secret ever appears in a command's arguments.
 */
import { createHash } from "node:crypto";
import * as nfs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Desktop } from "@/platform/desktop";

export interface Spawned {
  program: string;
  args: string[];
  input: string;
}

type Program = (args: string[], input: string) => Promise<{ code: number; stdout?: string; stderr?: string }>;

export interface FakeMac {
  desktop: Desktop;
  /** Paths shown in Finder and moved to the Trash, in order. */
  revealed: string[];
  trashed: string[];
  home: string;
  spawned: Spawned[];
  keychain: Map<string, string>;
  /** Most commands that ran at the same time. */
  peak: number;
  /** What `say` spoke, with its arguments, in order. */
  spoken: { args: string[]; text: string }[];
  /** How long the stand-in `say` takes for each line. */
  sayMs: number;
  /** What the stand-in Calendar holds, and whether Automation was refused. */
  calendar: { events: { title: string; location: string; calendar: string; start: number; end: number; allDay: boolean; recurrence: string }[]; refused: boolean };
  programs: Record<string, Program>;
  cleanup(): Promise<void>;
}

/** What `say -v ?` prints on a Mac (a few lines of it). */
export const SAY_VOICES = [
  "Albert              en_US    # Hello! My name is Albert.",
  "Bad News            en_US    # Hello! My name is Bad News.",
  "Eddy (English (UK)) en_GB    # Hello! My name is Eddy.",
  "Paulina             es_MX    # Hola, me llamo Paulina.",
  "Samantha            en_US    # Hello! My name is Samantha.",
  "",
].join("\n");

export async function fakeMac(o: { fileVault?: "On" | "Off" | "garbled"; platform?: string; access?: ClaudeDesktop.PermissionState } = {}): Promise<FakeMac> {
  const home = await nfs.mkdtemp(join(tmpdir(), "meridian-mac-"));
  const at = (p: string) => (p.startsWith("~/") ? join(home, p.slice(2)) : p);
  const spawned: Spawned[] = [];
  const keychain = new Map<string, string>();
  const images = new Map<string, { passphrase: string; contents: string }>();
  let running = 0;

  const arg = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;
  const copyDir = (from: string, to: string) => nfs.cp(from, to, { recursive: true });

  const programs: Record<string, Program> = {
    // osascript -l JavaScript -e <script> <from> <to>: the stand-in runs the script's filter on its own events
    "/usr/bin/osascript": async (args) => {
      if (args[0] !== "-l" || args[1] !== "JavaScript" || args[2] !== "-e" || args.length !== 6) return { code: 1, stderr: "osascript: unexpected arguments" };
      if (mac.calendar.refused) return { code: 1, stderr: "execution error: Not authorized to send Apple events to Calendar. (-1743)" };
      const [from, to] = [Number(args[4]), Number(args[5])];
      return { code: 0, stdout: JSON.stringify(mac.calendar.events.filter((e) => e.start < to && (e.end > from || e.recurrence))) + "\n" };
    },
    "/usr/bin/say": async (args, input) => {
      if (args.length === 2 && args[0] === "-v" && args[1] === "?") return { code: 0, stdout: SAY_VOICES };
      if (args[args.length - 2] !== "-f" || args[args.length - 1] !== "-") return { code: 1, stderr: "say: expected -f -" };
      const v = args.indexOf("-v");
      if (v >= 0 && !SAY_VOICES.split("\n").some((l) => l.startsWith(`${args[v + 1]} `))) return { code: 1, stderr: `Voice \`${args[v + 1]}' not found.` };
      mac.spoken.push({ args: [...args], text: input });
      await new Promise((r) => setTimeout(r, mac.sayMs));
      return { code: 0 };
    },
    "/usr/bin/security": async (args, input) => {
      if (args[0] === "-i") {
        const m = /^add-generic-password -U -s (\S+) -a (\S+) -w "([^"]*)"\n$/.exec(input);
        if (!m) return { code: 1, stderr: "bad command" };
        keychain.set(`${m[1]}|${m[2]}`, m[3]!);
        return { code: 0 };
      }
      const key = `${arg(args, "-s")}|${arg(args, "-a")}`;
      if (args[0] === "find-generic-password") return keychain.has(key) ? { code: 0, stdout: `${keychain.get(key)}\n` } : { code: 44, stderr: "The specified item could not be found in the keychain." };
      if (args[0] === "delete-generic-password") return keychain.delete(key) ? { code: 0 } : { code: 44 };
      return { code: 2 };
    },
    "/usr/bin/shasum": async (args) => {
      if (args[0] !== "-a" || args[1] !== "256") return { code: 1 };
      const file = args[2]!;
      const data = await nfs.readFile(file).catch(() => null);
      if (!data) return { code: 1, stderr: `shasum: ${file}: No such file or directory` };
      return { code: 0, stdout: `${createHash("sha256").update(data).digest("hex")}  ${file}\n` };
    },
    "/usr/bin/fdesetup": async () => (o.fileVault === "garbled" ? { code: 0, stdout: "?\n" } : { code: 0, stdout: `FileVault is ${o.fileVault ?? "On"}.\n` }),
    "/usr/bin/hdiutil": async (args, input) => {
      const target = args[args.length - 1]!;
      if (args[0] === "create") {
        if (!args.includes("-stdinpass") || !input) return { code: 1, stderr: "no passphrase" };
        if (await exists(target)) return { code: 1, stderr: "File exists" };
        const contents = `${target}.contents`;
        if (args.includes("-srcfolder")) await copyDir(arg(args, "-srcfolder"), contents);
        else await nfs.mkdir(contents, { recursive: true });
        await nfs.writeFile(target, "fake image\n");
        images.set(target, { passphrase: input, contents });
        return { code: 0 };
      }
      if (args[0] === "attach") {
        const img = images.get(target);
        if (!img) return { code: 1, stderr: "no such image" };
        if (img.passphrase !== input) return { code: 1, stderr: "Authentication error" };
        const mp = arg(args, "-mountpoint");
        await nfs.rm(mp, { recursive: true, force: true });
        await nfs.symlink(img.contents, mp);
        return { code: 0, stdout: `<plist><dict><key>system-entities</key><array><dict><key>mount-point</key><string>${mp.replace(/&/g, "&amp;")}</string></dict></array></dict></plist>` };
      }
      if (args[0] === "detach") {
        await nfs.unlink(target);
        await nfs.mkdir(target);
        return { code: 0 };
      }
      return { code: 1 };
    },
  };

  const fs: ClaudeDesktop.Fs = {
    readFile: (async (p: string, enc?: "utf8" | "base64") => {
      const b = await nfs.readFile(at(p));
      return enc ? b.toString(enc) : new Uint8Array(b);
    }) as ClaudeDesktop.Fs["readFile"],
    writeFile: (p, data, enc) => nfs.writeFile(at(p), typeof data === "string" ? Buffer.from(data, enc ?? "utf8") : data),
    appendFile: (p, data, enc) => nfs.appendFile(at(p), typeof data === "string" ? Buffer.from(data, enc ?? "utf8") : data),
    readdir: async (p) => (await nfs.readdir(at(p), { withFileTypes: true })).map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory(), isSymbolicLink: e.isSymbolicLink() })),
    stat: async (p) => statOf(await nfs.stat(at(p))),
    lstat: async (p) => statOf(await nfs.lstat(at(p))),
    exists: (p) => exists(at(p)),
    mkdir: async (p, opt) => void (await nfs.mkdir(at(p), opt)),
    rm: (p, opt) => nfs.rm(at(p), opt),
    rmdir: (p) => nfs.rmdir(at(p)),
    rename: (a, b) => nfs.rename(at(a), at(b)),
    copyFile: (a, b) => nfs.copyFile(at(a), at(b)),
    realpath: (p) => nfs.realpath(at(p)),
  };

  const revealed: string[] = [];
  const trashed: string[] = [];
  const mac: FakeMac = {
    home,
    revealed,
    trashed,
    spawned,
    keychain,
    peak: 0,
    spoken: [],
    sayMs: 0,
    calendar: { events: [], refused: false },
    programs,
    cleanup: () => nfs.rm(home, { recursive: true, force: true }),
    desktop: {
      fs,
      shell: {
        showItemInFolder: async (p: string) => void revealed.push(p),
        trashItem: async (p: string) => {
          await nfs.mkdir(join(home, ".Trash"), { recursive: true });
          await nfs.rename(at(p), join(home, ".Trash", p.split("/").pop()!));
          trashed.push(p);
        },
        openPath: async () => undefined,
      },
      os: {
        platform: async () => o.platform ?? "darwin",
        homedir: async () => home,
      },
      permissions: {
        state: (async () => o.access ?? "granted") as unknown as ClaudeDesktop.Permissions["state"],
        request: async () => ({ "full-access": o.access ?? "granted" }) as Record<ClaudeDesktop.Permission, ClaudeDesktop.PermissionState>,
      },
      childProcess: {
        spawn: (program: string, args: string[] = []) => {
          const record: Spawned = { program, args: [...args], input: "" };
          spawned.push(record);
          const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
          const emit = (ev: string, ...a: unknown[]) => (listeners[ev] ?? []).forEach((f) => f(...a));
          const on = (ev: string, f: (...a: unknown[]) => void) => void (listeners[ev] ??= []).push(f);
          let ended!: () => void;
          const inputDone = new Promise<void>((r) => (ended = r));
          let killed = false;
          running++;
          mac.peak = Math.max(mac.peak, running);
          void (async () => {
            await inputDone;
            const run = programs[program];
            if (!run) {
              running--;
              return emit("error", new Error(`ENOENT: spawn ${program}`));
            }
            const r = await run(record.args, record.input);
            running--;
            if (killed) return;
            if (r.stdout) emit("stdout", r.stdout);
            if (r.stderr) emit("stderr", r.stderr);
            emit("close", r.code, null);
          })();
          return {
            pid: Promise.resolve(1234),
            stdout: { on: (_: "data", f: (c: string) => void) => on("stdout", f as never) },
            stderr: { on: (_: "data", f: (c: string) => void) => on("stderr", f as never) },
            stdin: {
              write: async (d: string) => void (record.input += d),
              end: async () => ended(),
            },
            on: on as never,
            kill: async () => {
              killed = true;
              emit("close", null, "SIGKILL");
            },
          };
        },
      },
    } as unknown as Desktop,
  };
  return mac;
}

async function exists(p: string): Promise<boolean> {
  return nfs.access(p).then(
    () => true,
    () => false,
  );
}

function statOf(s: import("node:fs").Stats): ClaudeDesktop.Stats {
  return { size: s.size, mode: s.mode, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, birthtimeMs: s.birthtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink() };
}
