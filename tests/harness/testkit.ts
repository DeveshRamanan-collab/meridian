/**
 * Helpers for the mock's own self-tests (`tests/harness/*.e2e.ts`): a tiny fixture page and
 * a way to run a snippet in it and get back either its value or how it failed.
 */

import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ArtifactHandle } from "./types";

export const FIXTURE_PERMISSIONS = ["full-access", "notifications", "menu-bar", "shortcuts"];

/**
 * A fixture page: one button whose click runs `window.onGo` (set by the test) and keeps its
 * outcome in `window.lastGo`, so a test can make a call "straight from a click".
 */
export function fixtureFragment(options: { title?: string; permissions?: string[] } = {}): string {
  const permissions = JSON.stringify({ permissions: options.permissions ?? FIXTURE_PERMISSIONS });
  return [
    `<title>${options.title ?? "Mock Fixture"}</title>`,
    "<style>:root{--bg:#fff}body{background:var(--bg)}</style>",
    '<button id="go">Go</button>',
    '<p id="out"></p>',
    `<script type="application/json" id="claude-artifacts-manifest">${permissions}</script>`,
    "<script>",
    "  window.clicks = 0;",
    '  document.getElementById("go").addEventListener("click", () => {',
    "    window.clicks += 1;",
    '    if (typeof window.onGo !== "function") return;',
    "    try {",
    "      window.lastGo = Promise.resolve(window.onGo()).then(",
    "        (value) => ({ ok: true, value }),",
    "        (error) => ({ ok: false, error: error instanceof Error ? { message: error.message } : error }),",
    "      );",
    "    } catch (error) {",
    "      window.lastGo = Promise.resolve({ ok: false, error: { message: String(error && error.message) } });",
    "    }",
    "  });",
    "</script>",
    "",
  ].join("\n");
}

/** Writes a fragment into a new temporary folder and returns its path. */
export async function writeFixture(fragment = fixtureFragment(), files: Record<string, string | Uint8Array> = {}): Promise<{
  dir: string;
  pagePath: string;
  files: Record<string, string>;
}> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "mock-fixture-"));
  const pagePath = path.join(dir, "page.html");
  await fsp.writeFile(pagePath, fragment);
  const published: Record<string, string> = {};
  for (const [name, body] of Object.entries(files)) {
    const local = path.join(dir, name);
    await fsp.mkdir(path.dirname(local), { recursive: true });
    await fsp.writeFile(local, body);
    published[name] = local;
  }
  return { dir, pagePath, files: published };
}

export type Outcome<T = unknown> = { ok: true; value: T } | { ok: false; error: { message?: string; code?: string; [key: string]: unknown } };

/**
 * Runs the body of an async function in the page and returns its outcome. A `desktop`
 * rejection comes back as `{message}` (an Error), the others as their plain `{code, message}`.
 */
export function run<T = unknown>(artifact: ArtifactHandle, body: string): Promise<Outcome<T>> {
  return artifact.page.evaluate(
    `(async () => {
      try {
        return { ok: true, value: await (async () => { ${body} })() };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? { message: error.message, name: error.name } : error };
      }
    })()`,
  ) as Promise<Outcome<T>>;
}

/** Sets `window.onGo` to the body of a function, clicks Go, and returns the outcome. */
export async function runOnClick<T = unknown>(artifact: ArtifactHandle, body: string): Promise<Outcome<T>> {
  await artifact.page.evaluate(`window.onGo = () => { ${body} };`);
  await artifact.page.evaluate("window.lastGo = undefined");
  await artifact.page.click("#go");
  await artifact.page.waitForFunction("window.lastGo !== undefined");
  return artifact.page.evaluate("window.lastGo") as Promise<Outcome<T>>;
}

/** The value of a successful outcome; fails the test with the error otherwise. */
export function value<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`expected success, got ${JSON.stringify(outcome.error)}`);
  return outcome.value;
}

/** The error of a failed outcome; fails the test with the value otherwise. */
export function failure(outcome: Outcome): { message?: string; code?: string; [key: string]: unknown } {
  if (outcome.ok) throw new Error(`expected a failure, got ${JSON.stringify(outcome.value)}`);
  return outcome.error;
}
