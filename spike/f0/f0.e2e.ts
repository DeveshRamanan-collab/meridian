/**
 * Meridian Lab (the F0 page) under the artifact runtime mock: the whole run against a fake
 * home holding a small synthetic export, then the fallbacks (a low read cap, full access
 * refused, Claude refused) and the view outside the installed app.
 *
 *   npm run e2e -- spike/f0
 *   F0_SCREENSHOTS=1 npm run e2e -- spike/f0     (also writes spike/f0/screenshots/)
 */

import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openArtifact, type ArtifactHandle, type OpenArtifactOptions, type SampleCall } from "../../tests/harness";
import { buildLab } from "./build.mjs";
import { fromBase64, makeProbe, PROBE_BASE64, PROBE_WASM, unwrapWasm } from "./probe.mjs";
import { buildFixture, FIXTURE_ENTRY_NAMES, type Fixture } from "./fixture";

const here = path.dirname(fileURLToPath(import.meta.url));
const MiB = 1024 * 1024;
const RUN_LIMIT_MS = 280_000;
const TEST_IDS = ["0", "1", "2", "3", "3b", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "extras"];
const CAPABILITIES = { desktop: {}, sample: {}, tts: {}, dictation: {}, downloads: true };
const USERNAME = "zoë-fixture";
const HOSTNAME = "Zoës-Fixture-Mac.local";
/** Files of the person's own that sit beside the export and in iCloud Drive: never named, never touched. */
const PRIVATE_FILES = { downloads: "Zoë private notes.txt", icloud: "Private Plan.pages" };
const ICLOUD = "Library/Mobile Documents/com~apple~CloudDocs";

let page: { page: string; probes: Record<string, string>; build: string };
let fixture: Fixture;
const scratch: string[] = [];

/** The scripted Claude: short answers, the tool loop and the needle in the filler prompt. */
function claude(call: SampleCall): string | { toolCalls: { name: string }[] } {
  if (call.options.tools.some((tool) => tool.name === "next_step")) {
    return call.mustAnswer ? "finished" : { toolCalls: [{ name: "next_step" }] };
  }
  if (call.prompt.includes("KESTREL")) return "40817";
  if (call.verb === "json") return '{"ok": true, "n": 3}';
  return "ready";
}

/** A fake home with the export in Downloads, one private file beside it and an iCloud Drive folder. */
async function makeHome(): Promise<string> {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), "f0-home-"));
  scratch.push(home);
  await fsp.mkdir(path.join(home, "Downloads"), { recursive: true });
  await fsp.writeFile(path.join(home, "Downloads", "export.zip"), fixture.zip);
  await fsp.writeFile(path.join(home, "Downloads", PRIVATE_FILES.downloads), "private");
  await fsp.mkdir(path.join(home, ICLOUD), { recursive: true });
  await fsp.writeFile(path.join(home, ICLOUD, PRIVATE_FILES.icloud), "private");
  return home;
}

function options(home: string, extra: Partial<OpenArtifactOptions> = {}): OpenArtifactOptions {
  return {
    pagePath: page.page,
    files: page.probes,
    capabilities: CAPABILITIES,
    home,
    sample: { handler: claude },
    tts: {},
    dictation: { script: [{ partial: "testing" }, { partial: "testing one" }, { final: "testing one two" }] },
    downloads: {},
    viewport: { width: 1280, height: 900 },
    colorScheme: "dark",
    ...extra,
    desktop: {
      os: { username: USERNAME, hostname: HOSTNAME },
      fs: { readCapBytes: 200 * MiB },
      childProcess: {
        chunkBytes: 4096,
        // curl answers as api.anthropic.com would without a key; port 11434 has nothing.
        commands: {
          curl: 'case "$*" in *api.anthropic.com*) printf 401 ;; *) echo "curl: (7) Failed to connect" >&2; printf 000; exit 7 ;; esac',
        },
      },
      ...extra.desktop,
    },
  };
}

/** Clicks Run all tests and waits for the run to end. */
async function runAll(artifact: ArtifactHandle): Promise<string> {
  await artifact.page.click("#run-all");
  await artifact.page.waitForFunction(
    () => document.getElementById("run-status")?.textContent?.startsWith("Finished") === true,
    undefined,
    { timeout: RUN_LIMIT_MS, polling: 250 },
  );
  return (await artifact.page.textContent("#run-status")) ?? "";
}

interface ReportShape {
  kind: string;
  build: string;
  finished: boolean;
  zipPathIsDefault: boolean;
  results: Record<string, { status: string; summary: string; data: Record<string, unknown>; error?: { code: string } }>;
}

/** No personal string anywhere in the text: paths, names, and anything from the export. */
function expectNothingPrivate(text: string, artifact: ArtifactHandle): void {
  const forbidden = [
    artifact.home,
    artifact.sandboxRoot,
    artifact.tmpdir,
    path.basename(artifact.home),
    USERNAME,
    HOSTNAME,
    HOSTNAME.replace(/\.local$/, ""),
    PRIVATE_FILES.downloads,
    PRIVATE_FILES.icloud,
    "export.zip",
    ...FIXTURE_ENTRY_NAMES,
    ...fixture.privateStrings,
  ];
  for (const value of forbidden) expect(text.includes(value), `the report contains "${value}"`).toBe(false);
}

async function tempFoldersLeft(artifact: ArtifactHandle): Promise<string[]> {
  return (await fsp.readdir(artifact.tmpdir)).filter((name) => name.startsWith("meridian-f0-"));
}

async function readReport(artifact: ArtifactHandle): Promise<{ text: string; report: ReportShape }> {
  const text = await fsp.readFile(path.join(artifact.home, "Downloads/Meridian/f0-report.json"), "utf8");
  return { text, report: JSON.parse(text) as ReportShape };
}

beforeAll(async () => {
  page = await buildLab();
  fixture = buildFixture();
}, 120_000);

afterAll(async () => {
  for (const dir of scratch) await fsp.rm(dir, { recursive: true, force: true });
});

describe("Meridian Lab, the F0 page", () => {
  it("is a publishable fragment with the right title, manifest and side-padding tag", async () => {
    const html = await fsp.readFile(page.page, "utf8");
    expect(html.startsWith('<title>Meridian Lab</title>\n<meta name="claude:viewport-fit-sides" content="cover">\n<style>')).toBe(true);
    expect(html).toContain(
      '<script type="application/json" id="claude-artifacts-manifest">{"permissions":["full-access","notifications","menu-bar","shortcuts"]}</script>',
    );
    expect(html).toContain("padding-left: max(16px, env(safe-area-inset-left, 0px))");
    expect(html).toContain("padding-right: max(16px, env(safe-area-inset-right, 0px))");
    expect(html).not.toMatch(/https?:\/\/(?!api\.anthropic\.com|localhost:11434)[a-z]/i);
    expect(html).not.toContain("setOptions(");
    expect(html).not.toContain("innerHTML");
    expect(html).not.toContain("/home/");
    // The host refuses .bin and .glb, so the probe travels as WebAssembly and as base64 text.
    expect(Object.keys(page.probes).sort()).toEqual([PROBE_BASE64, PROBE_WASM].sort());
    const wasm = new Uint8Array(await fsp.readFile(page.probes[PROBE_WASM]!));
    expect(WebAssembly.validate(wasm)).toBe(true);
    expect(Buffer.from(unwrapWasm(wasm)).equals(Buffer.from(makeProbe()))).toBe(true);
    const base64 = await fsp.readFile(page.probes[PROBE_BASE64]!, "utf8");
    expect(Buffer.from(fromBase64(base64)).equals(Buffer.from(makeProbe()))).toBe(true);
  });

  it("runs every test against a synthetic export and writes a clean report", async () => {
    const home = await makeHome();
    const artifact = await openArtifact(options(home));
    try {
      expect(artifact.title).toBe("Meridian Lab");
      expect(artifact.warnings).toEqual([]);
      // Nothing that needs a permission runs on load.
      expect(artifact.prompts).toEqual([]);
      expect(artifact.callsTo(/^desktop\.(fs|childProcess|os\.info)/)).toEqual([]);

      const finished = await runAll(artifact);
      expect(finished).toMatch(/^Finished in .*Report written to Downloads\/Meridian\/f0-report\.json\./);

      const { text, report } = await readReport(artifact);
      expect(report.kind).toBe("meridian-f0-report");
      expect(report.build).toBe(page.build);
      expect(report.finished).toBe(true);
      expect(report.zipPathIsDefault).toBe(true);
      for (const id of TEST_IDS) {
        expect(report.results[id], `result for test ${id}`).toBeDefined();
        expect(["passed", "failed", "skipped", "external"]).toContain(report.results[id].status);
      }
      const statuses = Object.fromEntries(TEST_IDS.map((id) => [id, report.results[id].status]));
      console.log("F0 statuses:", JSON.stringify(statuses));
      for (const id of TEST_IDS) console.log(`  ${id}: ${report.results[id].status}: ${report.results[id].summary}`);

      // What the mock can answer for, it should pass.
      for (const id of ["0", "1", "2", "3", "3b", "4", "5", "6", "7", "8", "9", "11", "13", "14", "extras"]) {
        expect(report.results[id].status, `test ${id}: ${report.results[id].summary}`).toBe("passed");
      }
      expect(report.results["12"].status).toBe("external");
      expect(report.results.cleanup.data).toMatchObject({ tempFolderMade: true, tempFolderRemoved: true });

      // Test 3: the XML went through string chunks intact, multi-byte names and all.
      const stream = report.results["3"].data as { stream?: { replacementChars?: number; reencodesToDeclaredSize?: boolean } };
      expect(stream.stream).toMatchObject({ replacementChars: 0, reencodesToDeclaredSize: true });
      // Test 3b: the real scanner saw every record of the fixture.
      expect((report.results["3b"].data.scan as { records: number }).records).toBe(fixture.records);
      expect((report.results["3b"].data.read as { split: boolean }).split).toBe(false);

      expectNothingPrivate(text, artifact);
      expect(await tempFoldersLeft(artifact)).toEqual([]);
      // iCloud Drive: the probe is gone and the person's own file is untouched.
      await expect(fsp.readFile(path.join(home, ICLOUD, PRIVATE_FILES.icloud), "utf8")).resolves.toBe("private");
      await expect(fsp.stat(path.join(home, ICLOUD, "Meridian/f0-probe.txt"))).rejects.toThrow();
      await expect(fsp.readFile(path.join(home, "Downloads", PRIVATE_FILES.downloads), "utf8")).resolves.toBe("private");
      expect(Buffer.compare(await fsp.readFile(path.join(home, "Downloads/export.zip")), Buffer.from(fixture.zip))).toBe(0);

      // The launch log has this launch, written on the run because the load had no access yet.
      const launches = (await fsp.readFile(path.join(home, "Downloads/Meridian/f0-launches.jsonl"), "utf8")).trim().split("\n");
      expect(launches).toHaveLength(1);
      expect(JSON.parse(launches[0])).toMatchObject({ build: page.build, when: "run", onLine: true });

      // The extras were set up and taken down again; the menu works from outside the page.
      const state = artifact.desktop.state();
      expect(state.applicationMenu?.[0]).toMatchObject({ label: "Lab" });
      expect(state.tray).toBeNull();
      expect(state.shortcuts).toEqual([]);
      expect(state.dock.icon?.width).toBe(256);
      expect(state.notifications).toHaveLength(1);
      expect(artifact.callsTo("desktop.window.setOptions")).toEqual([]);

      // Copy report puts the same report on the clipboard.
      await artifact.page.click("#copy-report");
      await artifact.waitForCall("web.clipboard.writeText");
      expect(JSON.parse(artifact.clipboardText ?? "null")).toMatchObject({ kind: "meridian-f0-report", finished: true });
      await artifact.clickMenu("Lab", "Copy Report");

      // Test dictation, from its own button: counts only, never the words.
      await artifact.page.click("#test-dictation");
      await artifact.page.waitForFunction(() => document.querySelector('[data-test="9"] .extra')?.textContent?.includes("Listened"), undefined, {
        timeout: 20_000,
      });
      // The report on the page is refreshed once the file write after the dictation is done.
      await artifact.page.waitForFunction(() => document.getElementById("report-text")?.textContent?.includes('"9d"'));
      const after = await readReport(artifact);
      expect(after.report.results["9d"]).toMatchObject({ status: "passed", data: { finalPhrases: 1 } });
      expect(after.text).not.toContain("testing one");

      expect(artifact.pageErrors).toEqual([]);
      expect(artifact.mockErrors).toEqual([]);

      if (process.env.F0_SCREENSHOTS) await screenshots(artifact);

      // A second launch with access already granted logs itself on load.
      await artifact.reload({ online: false });
      await artifact.page.waitForFunction(() => /launches logged so far/.test(document.querySelector('[data-test="14"] .result')?.textContent ?? ""));
      const second = (await fsp.readFile(path.join(home, "Downloads/Meridian/f0-launches.jsonl"), "utf8")).trim().split("\n");
      expect(second).toHaveLength(2);
      expect(JSON.parse(second[1])).toMatchObject({ when: "load", onLine: false });
      expect(await artifact.page.textContent('[data-test="14"] .result')).toContain("2 launches logged so far, 1 offline.");
    } finally {
      await artifact.close();
    }
  }, 300_000);

  it("reads the zip in pieces cut by split when it is over the read cap", async () => {
    const artifact = await openArtifact(options(await makeHome(), { desktop: { fs: { readCapBytes: 100 * 1024 } } }));
    try {
      await runAll(artifact);
      const { text, report } = await readReport(artifact);
      // A cap under 1 MiB is a finding Meridian could not live with, so test 2 fails on it.
      expect(report.results["2"].status).toBe("failed");
      expect(report.results["2"].summary).toContain("stopped: 1 MiB failed with EFBIG");
      const read = report.results["3b"].data.read as { split: boolean; partBytes: number; parts: number };
      expect(report.results["3b"].status, report.results["3b"].summary).toBe("passed");
      expect(read).toMatchObject({ split: true, partBytes: 64 * 1024 });
      expect(read.parts).toBe(Math.ceil(fixture.zip.length / (64 * 1024)));
      expect((report.results["3b"].data.scan as { records: number }).records).toBe(fixture.records);
      expectNothingPrivate(text, artifact);
      expect(await tempFoldersLeft(artifact)).toEqual([]);
      expect(artifact.mockErrors).toEqual([]);
    } finally {
      await artifact.close();
    }
  }, 300_000);

  it("falls back to Copy report and Save report file when full access is refused", async () => {
    const artifact = await openArtifact(options(await makeHome(), { desktop: { permissions: { "full-access": "deny" } } }));
    try {
      const finished = await runAll(artifact);
      expect(finished).toContain("could not be written to a file");
      expect(artifact.prompts).toContainEqual({ kind: "desktop-permission", subject: "full-access", answer: "denied" });
      await expect(fsp.stat(path.join(artifact.home, "Downloads/Meridian"))).rejects.toThrow();
      expect(await artifact.page.isVisible("#save-report")).toBe(true);

      await artifact.page.click("#save-report");
      await artifact.waitForCall("downloads.save");
      const saved = await fsp.readFile(path.join(artifact.downloadsDir, "f0-report.json"), "utf8");
      const report = JSON.parse(saved) as ReportShape;
      for (const id of TEST_IDS) expect(report.results[id], `result for test ${id}`).toBeDefined();
      for (const id of ["2", "3", "3b", "7", "8", "11", "13"]) {
        expect(report.results[id].status).toBe("skipped");
        expect(report.results[id].summary).toContain("Full access was not allowed");
      }
      expectNothingPrivate(saved, artifact);

      await artifact.page.click("#copy-report");
      await artifact.waitForCall("web.clipboard.writeText");
      expect(JSON.parse(artifact.clipboardText ?? "null")).toMatchObject({ kind: "meridian-f0-report" });
      expect(artifact.pageErrors).toEqual([]);
      expect(artifact.mockErrors).toEqual([]);
    } finally {
      await artifact.close();
    }
  }, 300_000);

  it("skips the Claude calls when the viewer refuses Claude, and shows the clipboard fallback", async () => {
    const artifact = await openArtifact(options(await makeHome(), { sample: { handler: claude, consent: "deny" }, clipboard: "deny" }));
    try {
      await runAll(artifact);
      const { report } = await readReport(artifact);
      expect(report.results["4"].status).toBe("skipped");
      expect(report.results["4"].summary).toContain("not_granted");
      expect(artifact.callsTo("sample")).toHaveLength(1);
      await artifact.page.click("#copy-report");
      await artifact.page.waitForSelector("#copy-fallback:not([hidden])");
      expect(JSON.parse((await artifact.page.inputValue("#copy-fallback")) || "null")).toMatchObject({ kind: "meridian-f0-report" });
      expect(artifact.mockErrors).toEqual([]);
    } finally {
      await artifact.close();
    }
  }, 300_000);

  it("outside the installed app shows one line and the Install as app button", async () => {
    const artifact = await openArtifact(options(await makeHome(), { desktop: { installed: false } }));
    try {
      await artifact.page.waitForSelector("text=Install as app");
      await artifact.page.click("text=Install as app");
      await artifact.page.waitForSelector("text=Installing.");
      expect(artifact.prompts).toContainEqual({ kind: "install", subject: "Install as app", answer: "installed" });
      if (process.env.F0_SCREENSHOTS) {
        await artifact.page.screenshot({ path: path.join(here, "screenshots", "install-dark-1280.png") });
      }
    } finally {
      await artifact.close();
    }
    const saved = await openArtifact(options(await makeHome(), { runtime: false }));
    try {
      await saved.page.waitForSelector("text=This page works only in its desktop app.");
      expect(saved.pageErrors).toEqual([]);
    } finally {
      await saved.close();
    }
  }, 120_000);
});

/** The finished page in both themes at 1280 x 900 and 400 x 800. */
async function screenshots(artifact: ArtifactHandle): Promise<void> {
  const dir = path.join(here, "screenshots");
  await fsp.mkdir(dir, { recursive: true });
  await fsp.mkdir(path.join(here, "dist", "screenshots"), { recursive: true });
  for (const scheme of ["dark", "light"] as const) {
    await artifact.page.emulateMedia({ colorScheme: scheme });
    for (const [width, height] of [
      [1280, 900],
      [400, 800],
    ]) {
      await artifact.page.setViewportSize({ width, height });
      await artifact.page.evaluate(() => window.scrollTo(0, 0));
      await artifact.page.screenshot({ path: path.join(dir, `finished-${scheme}-${width}.png`) });
      // Whole-page captures are for review only: too large to commit, so they go in dist/.
      await artifact.page.screenshot({ path: path.join(here, "dist", "screenshots", `finished-${scheme}-${width}-full.png`), fullPage: true });
    }
  }
  await artifact.page.emulateMedia({ colorScheme: "dark" });
  await artifact.page.setViewportSize({ width: 1280, height: 900 });
}
