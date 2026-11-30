/**
 * Builds the folder of stub commands that goes first on every child process's PATH.
 *
 * `stubs/bin` holds stand-ins for commands only macOS has (`say`, `hdiutil`, `security`...):
 * always installed. `stubs/fallback` holds stand-ins for common tools (`unzip`, `sqlite3`,
 * `shasum`, `curl`, `split`): installed only when this machine lacks the real one, or when a
 * test forces it. A test can also supply the text of any command through `commands`.
 *
 * The stub sources need no executable bit: each is installed as a two-line wrapper that
 * runs it with `sh` or with this process's own `node`.
 */

import { constants, promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STUBS_DIR = fileURLToPath(new URL("../stubs/", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface StubReport {
  /** Command name to where it came from: `"stub"`, `"fallback"` or `"test"`. */
  installed: Record<string, "stub" | "fallback" | "test">;
  /** Extra environment the stubs read. */
  env: Record<string, string>;
}

export async function installStubs(
  binDir: string,
  options: { commands?: Record<string, string>; forceFallbackStubs?: string[] },
): Promise<StubReport> {
  await fsp.mkdir(binDir, { recursive: true });
  const installed: StubReport["installed"] = {};

  for (const file of await listStubs("bin")) {
    await installWrapper(binDir, path.join(STUBS_DIR, "bin", file));
    installed[commandName(file)] = "stub";
  }
  // TODO(handover): stubs/fallback is empty. The planned stand-ins (sqlite3 through
  // node:sqlite, unzip through fflate, shasum, curl, split) are not written, so on a machine
  // without the real tool the command is simply missing (ENOENT from spawn).
  for (const file of await listStubs("fallback")) {
    const name = commandName(file);
    if (options.forceFallbackStubs?.includes(name) || !(await onPath(name))) {
      await installWrapper(binDir, path.join(STUBS_DIR, "fallback", file));
      installed[name] = "fallback";
    }
  }
  for (const [name, text] of Object.entries(options.commands ?? {})) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`commands: "${name}" is not a command name`);
    const script = text.startsWith("#!") ? text : `#!/bin/sh\n${text}`;
    await fsp.writeFile(path.join(binDir, name), script, { mode: 0o755 });
    installed[name] = "test";
  }
  return { installed, env: { ARTIFACT_MOCK_REPO: REPO_ROOT } };
}

/** The stub sources in one folder. A folder that does not exist (git keeps no empty folders) has none. */
async function listStubs(folder: "bin" | "fallback"): Promise<string[]> {
  try {
    const files = await fsp.readdir(path.join(STUBS_DIR, folder));
    return files.filter((file) => /\.(sh|mjs)$/.test(file)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function commandName(file: string): string {
  return file.replace(/\.(sh|mjs)$/, "");
}

async function installWrapper(binDir: string, source: string): Promise<void> {
  const runner = source.endsWith(".mjs") ? process.execPath : "/bin/sh";
  const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;
  const wrapper = `#!/bin/sh\nexec ${quote(runner)} ${quote(source)} "$@"\n`;
  await fsp.writeFile(path.join(binDir, commandName(path.basename(source))), wrapper, { mode: 0o755 });
}

async function onPath(name: string): Promise<boolean> {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      await fsp.access(path.join(dir, name), constants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}
