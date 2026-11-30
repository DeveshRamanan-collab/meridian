/**
 * `desktop.os` and `desktop.shell` on the Node side. `os` answers from the mock's options,
 * never from this machine, so a report built from it is the same on every test run.
 * `shell` records what it was asked and moves trashed items into `~/.Trash` of the fake home.
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import { ErrnoError, fromNodeError } from "./errors";
import type { Files } from "./files";
import type { Host } from "./host";

const PROGRAM_EXTENSIONS = new Set([".app", ".command", ".sh", ".bash", ".zsh", ".scpt", ".workflow", ".exe", ".bat", ".cmd"]);

export class System {
  readonly opened: string[] = [];
  readonly shown: string[] = [];
  readonly trashed: { from: string; to: string }[] = [];
  private lastOpenAt = -Infinity;
  private opening = false;
  private readonly bootedAt = Date.now();

  constructor(
    private readonly host: Host,
    private readonly files: Files,
  ) {
    host.register("desktop.os.platform", () => this.platform);
    host.register("desktop.os.arch", () => this.arch);
    host.register("desktop.os.info", async () => {
      await host.need("full-access");
      return this.info();
    });
    for (const field of ["release", "hostname", "homedir", "tmpdir", "username", "cpus", "totalmem", "uptime"] as const) {
      host.register(`desktop.os.${field}`, async () => {
        await host.need("full-access");
        return this.info()[field];
      });
    }
    host.register("desktop.shell.openPath", ([p]) => this.openPath(p));
    host.register("desktop.shell.showItemInFolder", async ([p]) => {
      await host.need("full-access");
      this.shown.push(this.files.resolve(p));
    });
    host.register("desktop.shell.trashItem", ([p]) => this.trashItem(p));
  }

  get platform(): string {
    return this.host.desktopOptions.platform ?? "darwin";
  }

  get arch(): string {
    return this.host.desktopOptions.arch ?? "arm64";
  }

  info(): ClaudeDesktop.OsInfo {
    const os = this.host.desktopOptions.os ?? {};
    return {
      platform: this.platform,
      arch: this.arch,
      release: os.release ?? "25.1.0",
      hostname: os.hostname ?? "mock-mac.local",
      homedir: this.host.paths.home,
      tmpdir: this.host.paths.tmpdir,
      username: os.username ?? "tester",
      cpus: os.cpus ?? 12,
      totalmem: os.totalmem ?? 36 * 1024 ** 3,
      uptime: os.uptime ?? Math.round((Date.now() - this.bootedAt) / 1000) + 86_400,
    };
  }

  /** Opens a document. A program, script or app bundle is `EPERM`; a second call within a second is `EBUSY`. */
  private async openPath(p: unknown): Promise<void> {
    await this.host.need("full-access");
    const target = this.files.resolve(p);
    if (this.opening || Date.now() - this.lastOpenAt < 1000) {
      throw new ErrnoError("EBUSY", "another shell.openPath ran less than a second ago");
    }
    this.opening = true;
    try {
      const stats = await fsp.stat(target).catch((error) => {
        throw fromNodeError(error);
      });
      const executable = stats.isFile() && (stats.mode & 0o111) !== 0;
      if (executable || PROGRAM_EXTENSIONS.has(path.extname(target).toLowerCase())) {
        throw new ErrnoError("EPERM", "shell.openPath does not run programs, scripts or app bundles");
      }
      this.opened.push(target);
      this.lastOpenAt = Date.now();
    } finally {
      this.opening = false;
    }
  }

  private async trashItem(p: unknown): Promise<void> {
    await this.host.need("full-access");
    const from = this.files.resolve(p);
    try {
      await fsp.lstat(from);
      const trash = path.join(this.host.paths.home, ".Trash");
      await fsp.mkdir(trash, { recursive: true });
      const parsed = path.parse(from);
      let to = path.join(trash, parsed.base);
      for (let n = 2; await exists(to); n += 1) to = path.join(trash, `${parsed.name} ${n}${parsed.ext}`);
      try {
        await fsp.rename(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        await fsp.cp(from, to, { recursive: true });
        await fsp.rm(from, { recursive: true, force: true });
      }
      this.trashed.push({ from, to });
    } catch (error) {
      throw fromNodeError(error);
    }
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fsp.lstat(target);
    return true;
  } catch {
    return false;
  }
}
