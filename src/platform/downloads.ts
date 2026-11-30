/**
 * Auto-import (PLAN.md 14, M3): Health exports that arrive in Downloads, usually by AirDrop from
 * the iPhone. While the app runs it looks once a minute for `export*.zip` newer than the last
 * import, waits until a file has stopped growing, and reports it once; the import itself starts
 * only when the person confirms. File names from Downloads are untrusted: only names of the
 * expected shape are considered, and they are used only as a file name inside that folder.
 */
import type { ImportInput } from "../contracts/clients";
import type { Commands } from "./commands";
import { errorCode, type DesktopFs } from "./desktop";

export interface FoundExport {
  /** Absolute path, or under the home folder as `~/...`. */
  path: string;
  name: string;
  bytes: number;
  /** Last modified, UTC seconds. */
  modifiedAt: number;
}

/** `export.zip`, `export 2.zip`, `export (1).zip`, `export-2026-11-30.zip`, in any case. */
export const EXPORT_NAME = /^export[^/\\\x00-\x1f]{0,120}\.zip$/i;

/** Exports in `folder` modified after `since` (UTC seconds), newest first. */
export async function findExports(fs: DesktopFs, folder: string, since = 0): Promise<FoundExport[]> {
  const dir = folder.replace(/\/+$/, "");
  let entries: ClaudeDesktop.DirEntry[];
  try {
    entries = await fs.readdir(dir);
  } catch (e) {
    if (errorCode(e) === "ENOENT" || errorCode(e) === "ENOTDIR") return [];
    throw e;
  }
  const out: FoundExport[] = [];
  for (const e of entries) {
    if (!e.isFile || !EXPORT_NAME.test(e.name)) continue;
    const path = `${dir}/${e.name}`;
    const st = await fs.stat(path).catch(() => null);
    if (!st?.isFile) continue;
    const modifiedAt = Math.floor(st.mtimeMs / 1000);
    if (modifiedAt > since) out.push({ path, name: e.name, bytes: st.size, modifiedAt });
  }
  return out.sort((a, b) => b.modifiedAt - a.modifiedAt || (a.name < b.name ? -1 : 1));
}

/**
 * Reads a found export for `core.ingest.importArchive`. A file over `desktop.fs`'s read cap
 * rejects `EFBIG`: then reveal it in Finder and ask the person to drop it on the window (lane A).
 */
export async function readExport(fs: DesktopFs, found: FoundExport): Promise<ImportInput> {
  const bytes = await fs.readFile(found.path);
  return { kind: "file", file: new Blob([bytes as Uint8Array<ArrayBuffer>]), name: found.name };
}

/** The SHA-256 of a file on disk, hex, from `shasum`, without reading it into the page. */
export async function fileDigest(commands: Commands, path: string): Promise<string> {
  if (!path.startsWith("/")) throw new Error(`EINVAL: shasum needs an absolute path ("${path}")`);
  const r = await commands.run("shasum", ["-a", "256", path], { timeoutMs: 10 * 60_000 });
  const m = /^([0-9a-f]{64})\s/.exec(r.stdout);
  if (r.code !== 0 || !m) throw new Error(`ESHASUM: could not read ${path} (exit ${r.code})`);
  return m[1]!;
}

export interface WatchOptions {
  folder: string;
  /** Only exports modified after this (UTC seconds), such as the last import's time. */
  since: () => number;
  /** Default one minute. */
  intervalMs?: number;
  /** A file is reported once it has kept its size for this long. Default 5 s. */
  settleMs?: number;
  now?: () => number;
}

/**
 * Looks for new exports every `intervalMs` and calls `onFound` once per file, after it kept its
 * size for `settleMs` (a file still arriving is looked at again then, not a minute later).
 * `check()` looks now; `stop()` stops looking.
 */
export function watchExports(fs: DesktopFs, o: WatchOptions, onFound: (f: FoundExport) => void): { check: () => Promise<void>; stop: () => void } {
  const seen = new Set<string>();
  const sizes = new Map<string, { bytes: number; since: number }>();
  const now = o.now ?? (() => Date.now());
  const settle = o.settleMs ?? 5000;
  let busy = false;
  let recheck: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const f of await findExports(fs, o.folder, o.since())) {
        const key = `${f.name}|${f.bytes}|${f.modifiedAt}`;
        if (seen.has(key)) continue;
        const was = sizes.get(f.path);
        if (!was || was.bytes !== f.bytes) {
          sizes.set(f.path, { bytes: f.bytes, since: now() });
          if (settle > 0) {
            // look again soon rather than at the next interval, so a new export is reported within a minute
            if (!stopped && recheck === undefined) recheck = setTimeout(() => ((recheck = undefined), void check()), settle + 100);
            continue;
          }
        } else if (now() - was.since < settle) continue;
        seen.add(key);
        sizes.delete(f.path);
        onFound(f);
      }
    } catch {
      // Downloads unreadable for now (permission withdrawn, folder moved): try again next time.
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void check(), o.intervalMs ?? 60_000);
  void check();
  return {
    check,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      if (recheck !== undefined) clearTimeout(recheck);
    },
  };
}
