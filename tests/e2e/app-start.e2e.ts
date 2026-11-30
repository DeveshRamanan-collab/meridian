/**
 * The built page from its real entry point (src/app/main.tsx), in a browser: it starts the
 * real core in a worker with an empty vault and offers the first-run setup; the demo vault
 * opens from the setup and can be left again; an import asked for while the demo is on
 * screen goes into the person's own vault, through the real core, to a receipt; Settings
 * previews a sleep-date rule on that vault before saving it; and where Claude cannot be
 * asked, nothing of Claude's is offered.
 *
 *   npm run e2e -- tests/e2e/app-start
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPage } from "../../scripts/build.mjs";
import { generate } from "../../tools/generate/index";
import { openArtifact, type ArtifactHandle } from "../harness";

let a: ArtifactHandle;
let dir: string;
let zipPath: string;
const problems: string[] = [];

const hud = () => a.page.evaluate(() => (document.querySelector(".hud-right") as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "");
const setupOpen = () => a.page.evaluate(() => !!document.querySelector(".ob-layer"));
const untilHud = (text: string) => a.page.waitForFunction((t: string) => (document.querySelector(".hud-right") as HTMLElement | null)?.innerText.includes(t), text, { timeout: 30_000 });

beforeAll(async () => {
  const built = await buildPage({ entry: "src/app/main.tsx", out: "tests/e2e/dist", title: "Meridian", file: "app-start.html", dev: false, manifest: { permissions: [] } });
  dir = await mkdtemp(path.join(os.tmpdir(), "meridian-app-start-"));
  zipPath = path.join(dir, "export.zip");
  await writeFile(zipPath, generate("tiny", 0, { format: "zip", seed: 3 }).bytes);
  a = await openArtifact({ pagePath: built.outFile, capabilities: {}, viewport: { width: 1280, height: 860 } });
  a.page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && problems.push(m.text()));
  a.page.on("pageerror", (e: unknown) => problems.push(String(e)));
});

afterAll(async () => {
  await a?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("the page from its real entry point", () => {
  it("starts the person's own vault on the real core, empty, and opens the first-run setup", async () => {
    await untilHud("No data yet");
    await a.page.waitForSelector(".ob-layer");
    expect(await a.page.evaluate(() => document.querySelector(".ob-title")?.textContent)).toContain("Apple Health");
    expect(await hud()).not.toContain("Demo data");
  });

  it("says the vault is held in memory, and does not call it demo data", async () => {
    await a.page.getByRole("button", { name: /^2\. / }).click();
    const rows = await a.page.evaluate(() => [...document.querySelectorAll(".ob-rows .pf-row")].map((r) => (r as HTMLElement).innerText.replace(/\s+/g, " ").trim()));
    expect(rows.join(" | ")).toContain("gone when the window closes");
    expect(rows.join(" | ")).not.toMatch(/demo/i);
    await a.page.getByRole("button", { name: /^1\. / }).click();
  });

  it("opens the demo vault from the setup, and leaves it again", async () => {
    await a.page.getByRole("button", { name: "Look around with demo data" }).click();
    await untilHud("Demo data");
    expect(await hud()).toContain("Leave demo");
    expect(await setupOpen()).toBe(false);
    await a.page.waitForFunction(() => (document.querySelector("main h1, main h2")?.textContent ?? "").length > 10);
    await a.page.getByRole("button", { name: "Leave demo" }).click();
    await untilHud("No data yet");
    expect(await hud()).not.toContain("Demo data");
    await a.page.waitForSelector(".ob-layer");
  });

  it("imports into the person's own vault when asked from the demo, through the real core", async () => {
    await a.page.getByRole("button", { name: "Look around with demo data" }).click();
    await untilHud("Demo data");
    await a.page.keyboard.press("Control+o");
    await untilHud("No data yet");
    await a.page.waitForSelector('[role="dialog"][aria-label="Import a Health export"]');
    expect(await setupOpen()).toBe(false);
    await a.page.setInputFiles('input[type="file"]', zipPath);
    await a.page.waitForFunction(() => /imported|Imported/.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 120_000 });
    const top = await hud();
    expect(top).not.toContain("Demo data");
    expect(top).not.toContain("No data yet");
    expect(top).toMatch(/Week \d+/);
  });

  it("previews a sleep-date rule on the real core before saving it, then applies it", async () => {
    await a.page.keyboard.press("Escape");
    await a.page.evaluate(() => (location.hash = "prefs"));
    await a.page.waitForSelector("#pf-time");
    const chosen = () => a.page.evaluate(() => [...document.querySelectorAll('#pf-time [aria-checked="true"]')].map((b) => b.textContent?.trim()));
    expect(await chosen()).toContain("The day you woke");
    await a.page.getByRole("radio", { name: "The day it began" }).click();
    await a.page.waitForSelector(".pf-preview-headline", { timeout: 60_000 });
    const panel = await a.page.evaluate(() => (document.querySelector(".pf-preview") as HTMLElement).innerText.replace(/\s+/g, " "));
    expect(panel).toMatch(/\d+ nights? would be counted on a different day\./);
    expect(panel).toContain("Nothing has been changed yet.");
    expect(await a.page.locator(".pf-preview-table tbody tr").count()).toBeGreaterThan(0);
    // Keeping it leaves the saved rule; choosing again and applying saves it.
    await a.page.getByRole("button", { name: "Keep it as it is" }).click();
    await a.page.waitForSelector(".pf-preview", { state: "detached" });
    expect(await chosen()).toContain("The day you woke");
    await a.page.getByRole("radio", { name: "The day it began" }).click();
    await a.page.waitForSelector(".pf-preview-headline", { timeout: 60_000 });
    await a.page.getByRole("button", { name: "Apply the change" }).click();
    await a.page.waitForSelector(".pf-preview", { state: "detached" });
    expect(await chosen()).toContain("The day it began");
    // The core has it too: going back to the old rule is now the change that gets previewed.
    await a.page.getByRole("radio", { name: "The day you woke" }).click();
    await a.page.waitForSelector(".pf-preview-headline", { timeout: 60_000 });
    expect(await a.page.evaluate(() => (document.querySelector(".pf-preview h3") as HTMLElement).innerText)).toBe("If a night belonged to the day you woke");
    await a.page.getByRole("button", { name: "Keep it as it is" }).click();
    expect(await chosen()).toContain("The day it began");
  });

  it("offers nothing of Claude's where Claude cannot be asked, and says that nothing was sent", async () => {
    // This page has no Claude capability, so the real core reports that Claude cannot be asked here.
    await a.page.evaluate(() => (location.hash = "evidence/claude"));
    await a.page.waitForSelector(".ev-ledger-status", { timeout: 30_000 });
    // The list arrives separately from Claude's availability; until it has, no count is shown.
    await a.page.waitForFunction(() => (document.querySelector(".ev-ledger") as HTMLElement | null)?.innerText.includes("0 calls"), undefined, { timeout: 30_000 });
    const sent = await a.page.evaluate(() => (document.querySelector(".ev-ledger") as HTMLElement).innerText.replace(/\s+/g, " "));
    expect(sent).toContain("Claude cannot be asked in this window");
    expect(sent).toContain("Nothing has been sent to Claude");
    // Ask answers on this Mac and does not offer a choice of who answers.
    await a.page.keyboard.press("/");
    await a.page.waitForSelector('.ask[data-open="1"]');
    const mode = await a.page.evaluate(() => (document.querySelector(".ask-mode") as HTMLElement).innerText.replace(/\s+/g, " "));
    expect(mode).toContain("Answered by the engine on this Mac");
    expect(await a.page.locator(".ask-mode [role=radio]").count()).toBe(0);
    await a.page.keyboard.press("Escape");
    // Settings says the same, and leads to the list.
    await a.page.evaluate(() => (location.hash = "prefs"));
    await a.page.waitForSelector("#pf-claude");
    expect(await a.page.evaluate(() => (document.querySelector("#pf-claude") as HTMLElement).innerText.replace(/\s+/g, " "))).toContain("Claude cannot be asked in this window");
  });

  it("logs no errors along the way", () => {
    expect(problems).toEqual([]);
  });
});
