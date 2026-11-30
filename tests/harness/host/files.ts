/**
 * `desktop.fs` on the Node side. Every path is resolved against the fake home and then
 * confined to the mock's sandbox, so a page under test cannot read or change this machine.
 */

import { createReadStream, promises as fsp, realpathSync, type Stats } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { ErrnoError, einval, fromNodeError } from "./errors";
import { optionalObject, stringArg, type Host } from "./host";

export class Files {
  /** Real paths of the folders the page may touch. */
  private roots: string[] = [];

  constructor(private readonly host: Host) {
    const fs = (name: string): string => `desktop.fs.${name}`;
    host.register(fs("readdir"), ([p]) => this.gate(() => this.readdir(p)));
    host.register(fs("stat"), ([p]) => this.gate(async () => shapeStats(await fsp.stat(this.resolve(p)))));
    host.register(fs("lstat"), ([p]) => this.gate(async () => shapeStats(await fsp.lstat(this.resolve(p)))));
    host.register(fs("exists"), ([p]) => this.gate(() => this.exists(p)));
    host.register(fs("mkdir"), ([p, options]) =>
      this.gate(async () => {
        const recursive = optionalObject(options, "options").recursive === true;
        await fsp.mkdir(this.resolve(p), { recursive });
      }),
    );
    host.register(fs("rm"), ([p, options]) =>
      this.gate(async () => {
        const o = optionalObject(options, "options");
        const target = this.resolve(p);
        if (this.roots.includes(target)) throw new ErrnoError("EPERM", "the mock will not remove its own root folder");
        await fsp.rm(target, { recursive: o.recursive === true, force: o.force === true });
      }),
    );
    host.register(fs("rmdir"), ([p]) => this.gate(() => fsp.rmdir(this.resolve(p))));
    host.register(fs("rename"), ([from, to]) => this.gate(() => fsp.rename(this.resolve(from), this.resolve(to))));
    host.register(fs("copyFile"), ([from, to]) =>
      this.gate(() => fsp.copyFile(this.resolve(from), this.resolve(to))),
    );
    host.register(fs("realpath"), ([p]) => this.gate(() => fsp.realpath(this.resolve(p))));
  }

  async init(): Promise<void> {
    const { home, tmpdir, sandboxRoot } = this.host.paths;
    const real = await Promise.all([home, tmpdir, sandboxRoot].map((dir) => fsp.realpath(dir)));
    this.roots = [...new Set(real)];
  }

  /**
   * Turns a path from the page into a real path: `~/` and relative paths start at the fake
   * home; an absolute path must already be inside the sandbox. Symbolic links are followed
   * as far as the path exists, so a link pointing out of the sandbox is refused too.
   */
  resolve(input: unknown): string {
    const given = stringArg(input, "path");
    if (given === "" || given.includes("\0")) throw einval("path is empty or holds a NUL");
    const home = this.roots[0];
    let full: string;
    if (given === "~") full = home;
    else if (given.startsWith("~/")) full = path.join(home, given.slice(2));
    else if (path.isAbsolute(given)) full = given;
    else full = path.join(home, given);
    full = path.resolve(full);
    if (!this.inside(full) || !this.inside(this.realOfExistingPart(full))) {
      throw new ErrnoError("EACCES", `permission denied, '${given}' is outside the mock's sandbox`);
    }
    return full;
  }

  /** Streams a file to the page. Called by the HTTP side for `fs.readFile`. */
  async sendFile(rawPath: unknown, encoding: unknown, response: ServerResponse): Promise<number> {
    await this.host.need("full-access");
    if (encoding !== undefined && encoding !== "utf8" && encoding !== "base64") {
      throw einval(`encoding must be "utf8" or "base64"`);
    }
    const target = this.resolve(rawPath);
    let stats: Stats;
    try {
      stats = await fsp.stat(target);
    } catch (error) {
      throw fromNodeError(withSyscall(error, "open"));
    }
    if (stats.isDirectory()) throw new ErrnoError("EISDIR", "illegal operation on a directory, read");
    const cap = this.host.desktopOptions.fs?.readCapBytes;
    if (cap !== undefined && stats.size > cap) {
      throw new ErrnoError("EFBIG", `file too large, read '${target}' (${stats.size} bytes is over the ${cap} byte cap)`);
    }
    if (encoding === "base64") {
      const text = (await fsp.readFile(target)).toString("base64");
      response.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      response.end(text);
      return stats.size;
    }
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(stats.size),
      "cache-control": "no-store",
    });
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(target);
      stream.on("error", reject);
      response.on("close", () => stream.destroy());
      stream.on("end", resolve);
      stream.pipe(response);
    });
    return stats.size;
  }

  /** Writes or appends bytes the page sent. Called by the HTTP side. */
  async receiveFile(rawPath: unknown, body: Buffer, encoding: unknown, append: boolean): Promise<void> {
    await this.host.need("full-access");
    if (encoding !== undefined && encoding !== "utf8" && encoding !== "base64") {
      throw einval(`encoding must be "utf8" or "base64"`);
    }
    const target = this.resolve(rawPath);
    const bytes = encoding === "base64" ? Buffer.from(body.toString("latin1"), "base64") : body;
    try {
      if (append) await fsp.appendFile(target, bytes);
      else await fsp.writeFile(target, bytes);
    } catch (error) {
      throw fromNodeError(error);
    }
  }

  private async gate<T>(work: () => T | Promise<T>): Promise<T> {
    await this.host.need("full-access");
    try {
      return await work();
    } catch (error) {
      throw fromNodeError(error);
    }
  }

  private async readdir(p: unknown): Promise<ClaudeDesktop.DirEntry[]> {
    const entries = await fsp.readdir(this.resolve(p), { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  }

  private async exists(p: unknown): Promise<boolean> {
    let target: string;
    try {
      target = this.resolve(p);
    } catch (error) {
      if (error instanceof ErrnoError && error.code === "EACCES") return false;
      throw error;
    }
    try {
      await fsp.stat(target);
      return true;
    } catch {
      return false;
    }
  }

  private inside(candidate: string): boolean {
    return this.roots.some((root) => candidate === root || candidate.startsWith(root + path.sep));
  }

  /** The real path of the longest part of `full` that exists, with the rest appended. */
  private realOfExistingPart(full: string): string {
    let existing = full;
    const rest: string[] = [];
    for (;;) {
      try {
        return path.join(realpathSync(existing), ...rest.reverse());
      } catch {
        const parent = path.dirname(existing);
        if (parent === existing) return full;
        rest.push(path.basename(existing));
        existing = parent;
      }
    }
  }
}

function shapeStats(stats: Stats): ClaudeDesktop.Stats {
  return {
    size: stats.size,
    mode: stats.mode,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    birthtimeMs: stats.birthtimeMs,
    isFile: stats.isFile(),
    isDirectory: stats.isDirectory(),
    isSymbolicLink: stats.isSymbolicLink(),
  };
}

/** `stat` failed before the read began; report it as the `open` it would have been. */
function withSyscall(error: unknown, syscall: string): unknown {
  const e = error as { message?: string };
  if (typeof e?.message === "string") e.message = e.message.replace(/, stat /, `, ${syscall} `);
  return error;
}
