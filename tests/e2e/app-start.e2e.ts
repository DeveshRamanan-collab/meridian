/**
 * The built page from its real entry point (src/app/main.tsx), in a browser: it starts the
 * real core in a worker with an empty vault and offers the first-run setup; the demo vault
 * opens from the setup and can be left again; an import asked for while the demo is on
 * screen goes into the person's own vault, through the real core, to a receipt; Settings
 * previews a sleep-date rule on that vault before saving it; and where Claude cannot be
 * asked, nothing of Claude's is offered. Where Claude can be asked, an import is followed by
 * Claude's briefing of the newest week, unless "Brief each import" was turned off first.
 *
 *   npm run e2e -- tests/e2e/app-start
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildPage } from "../../scripts/build.mjs";
import { DAY_METRICS } from "@/derive/daymetrics";
import { generate } from "../../tools/generate/index";
import { openArtifact, type ArtifactHandle } from "../harness";
import type { SampleCall, SampleReply } from "../harness/types";

let a: ArtifactHandle;
let dir: string;
let zipPath: string;
/** An export with full weeks in it, so there is a week to brief. The tiny one has none. */
let weeksPath: string;
let pagePath: string;
const problems: string[] = [];

const hud = () => a.page.evaluate(() => (document.querySelector(".hud-right") as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "");
const setupOpen = () => a.page.evaluate(() => !!document.querySelector(".ob-layer"));
const untilHud = (text: string) => a.page.waitForFunction((t: string) => (document.querySelector(".hud-right") as HTMLElement | null)?.innerText.includes(t), text, { timeout: 30_000 });

beforeAll(async () => {
  const built = await buildPage({ entry: "src/app/main.tsx", out: "tests/e2e/dist", title: "Meridian", file: "app-start.html", dev: false, manifest: { permissions: [] } });
  pagePath = built.outFile;
  dir = await mkdtemp(path.join(os.tmpdir(), "meridian-app-start-"));
  zipPath = path.join(dir, "export.zip");
  await writeFile(zipPath, generate("tiny", 0, { format: "zip", seed: 3 }).bytes);
  weeksPath = path.join(dir, "weeks", "export.zip");
  await mkdir(path.dirname(weeksPath));
  await writeFile(weeksPath, generate("patterns", 0, { format: "zip", seed: 5 }).bytes);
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

// ───────────────────────────────────────────── pages of their own, with an export that has full weeks

const rounds: SampleCall[] = [];
const errors: string[] = [];
let h: ArtifactHandle | null = null;

/** The scripted Claude: a briefing that cites one of the facts it was given, or none when the week has none with a number. */
function claude(call: SampleCall): SampleReply {
  rounds.push(call);
  const facts = call.prompt.split("## Checked facts (cite these ids)\n")[1]?.split("\n## ")[0] ?? "";
  const fact = facts
    .split("\n")
    .map((l) => /^\[([^\]]+)\] ([^:;]+): ([^;]+)/.exec(l))
    .find((m) => m && /\d/.test(m[3]!) && !/\d/.test(m[2]!));
  if (!fact) return { text: JSON.stringify({ headline: "A steady week by the numbers Meridian checked.", changed: [] }) };
  const sentence = `Your ${fact[2]!.toLowerCase()} was ${fact[3]} [${fact[1]}].`;
  return { text: JSON.stringify({ headline: sentence, changed: [{ title: "From the facts", body: sentence, ids: [fact[1]], maturity: "calculated", confidence: "high" }] }) };
}

async function open(): Promise<ArtifactHandle> {
  rounds.length = 0;
  const page = await openArtifact({ pagePath, capabilities: { sample: {} }, sample: { handler: claude, consent: "granted" }, viewport: { width: 1280, height: 860 } });
  page.page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && errors.push(m.text()));
  page.page.on("pageerror", (e: unknown) => errors.push(String(e)));
  await page.page.waitForFunction(() => (document.querySelector(".hud-right") as HTMLElement | null)?.innerText.includes("No data yet"), undefined, { timeout: 30_000 });
  await page.page.waitForSelector(".ob-layer");
  return (h = page);
}

async function importExport(page: ArtifactHandle): Promise<void> {
  await page.page.keyboard.press("Control+o");
  await page.page.waitForSelector('[role="dialog"][aria-label="Import a Health export"]');
  await page.page.setInputFiles('input[type="file"]', weeksPath);
  await page.page.waitForFunction(() => /imported|Imported/.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 120_000 });
}

const author = (page: ArtifactHandle) => page.page.evaluate(() => (document.querySelector("main") as HTMLElement | null)?.innerText.replace(/\s+/g, " ") ?? "");

const closePage = async () => {
  await h?.close();
  h = null;
};

describe("Claude's briefing after an import", () => {
  afterEach(closePage);

  it("asks Claude for the newest week once the import is published, with nothing pressed, and shows what Claude wrote", async () => {
    const page = await open();
    await page.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    // The import itself asked: nobody pressed "Ask Claude to write this week".
    await expect.poll(() => rounds.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(rounds[0]!.prompt).toContain("## Checked facts (cite these ids)");
    expect(rounds[0]!.options).toMatchObject({ model: "claude-fable-5-2" });
    await page.page.keyboard.press("Escape");
    await page.page.evaluate(() => (location.hash = "week"));
    await page.page.waitForFunction(() => (document.querySelector("main") as HTMLElement | null)?.innerText.includes("Written by Claude, numbers checked"), undefined, { timeout: 60_000 });
    // One briefing was asked for, and the list of what was sent holds it.
    const calls = rounds.filter((r) => r.round === 0).length;
    expect(calls).toBe(1);
    await page.page.evaluate(() => (location.hash = "evidence/claude"));
    await page.page.waitForFunction(() => (document.querySelector(".ev-ledger") as HTMLElement | null)?.innerText.includes("1 call"), undefined, { timeout: 30_000 });
  }, 240_000);

  it("asks nothing after an import when \"Brief each import\" was turned off in the setup", async () => {
    const page = await open();
    await page.page.getByRole("button", { name: /^5\. / }).click();
    const brief = page.page.getByRole("switch", { name: "Brief each import" });
    expect(await brief.getAttribute("aria-checked")).toBe("true");
    await brief.click();
    await page.page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Brief each import"]')?.getAttribute("aria-checked") === "false");
    expect(await page.page.evaluate(() => (document.querySelector(".ob-layer") as HTMLElement).innerText.replace(/\s+/g, " "))).toContain("Nothing is sent until you ask a question or ask Claude to write a briefing.");
    await page.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await page.page.keyboard.press("Escape");
    await page.page.evaluate(() => (location.hash = "week"));
    await page.page.waitForFunction(() => (document.querySelector("main") as HTMLElement | null)?.innerText.includes("Computed on this Mac"), undefined, { timeout: 60_000 });
    // Long enough for a briefing to have been asked for, had one been.
    await new Promise((r) => setTimeout(r, 1500));
    expect(rounds).toHaveLength(0);
    expect(await author(page)).toContain("Ask Claude to write this week");
    expect(await author(page)).not.toContain("Written by Claude");
  }, 240_000);
});

describe("the Log on the real core", () => {
  afterEach(closePage);

  it("writes a check-in, changes it with its first version kept, and takes a quick check-in from the keyboard", async () => {
    const page = await open();
    const p = page.page;
    // Nothing is imported: the log is the person's own and does not wait for an export.
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await p.evaluate(() => (location.hash = "log"));
    const form = p.locator(".lg-composer");
    await form.waitFor({ timeout: 30_000 });
    await p.waitForFunction(() => /Nothing written down in the last 14 days/.test((document.querySelector(".lg-journal") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 30_000 });
    const rows = (): Promise<string[]> => p.evaluate(() => [...document.querySelectorAll<HTMLElement>(".lg-row")].map((r) => r.innerText.replace(/\s+/g, " ").trim()));

    // Saving an empty form writes nothing and says what is missing.
    await form.getByRole("button", { name: /Save entry/ }).click();
    await expect.poll(() => form.locator(".lg-problem").innerText()).toContain("Pick a number from 0 to 10.");
    expect(await rows()).toEqual([]);

    await form.getByRole("button", { name: "Fog", exact: true }).click();
    await form.getByRole("radio", { name: "6", exact: true }).click();
    await form.locator("textarea").fill("After a short night <b>really</b>.");
    await form.getByRole("button", { name: /Save entry/ }).click();
    await expect.poll(() => form.locator(".lg-saved").innerText().catch(() => ""), { timeout: 30_000 }).toMatch(/Saved: Fog, 6 of 10, /);
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(1);
    const first = (await rows())[0]!;
    expect(first).toMatch(/Fog 6 of 10/);
    // The note is the person's text: shown as typed, never as markup.
    expect(first).toContain("After a short night <b>really</b>.");
    expect(await p.locator(".lg-row b").count()).toBe(0);
    expect(first).not.toMatch(/Written later|Changed/);
    expect(await p.locator(".lg-journal-head [role=status]").innerText()).toBe("1 entry in the last 14 days");

    // Change it: the same form, a new version on top, the first one still there.
    await p.locator(".lg-row").getByRole("button", { name: /^Change this entry: Fog, 6 of 10/ }).click();
    await expect.poll(() => form.getAttribute("aria-label")).toBe("Change an entry");
    await form.getByRole("radio", { name: "8", exact: true }).click();
    await form.getByRole("button", { name: /Save the change/ }).click();
    await expect.poll(async () => (await rows())[0] ?? "", { timeout: 30_000 }).toMatch(/Fog 8 of 10 .*Changed/);
    expect(await rows()).toHaveLength(1);
    await p.locator(".lg-row").getByRole("button", { name: "Show the earlier versions" }).click();
    await expect.poll(() => p.locator(".lg-history li").allInnerTexts(), { timeout: 30_000 }).toHaveLength(2);
    const versions = (await p.locator(".lg-history li").allInnerTexts()).map((t: string) => t.replace(/\s+/g, " "));
    expect(versions[0]).toMatch(/^First Fog, 6 of 10, /);
    expect(versions[1]).toMatch(/^Now Fog, 8 of 10, /);

    // The quick check-in: N opens it, a number key picks, Return saves, and the panel leaves.
    await p.locator("main").focus();
    await p.keyboard.press("n");
    const quick = p.locator(".quicklog-layer");
    await expect.poll(() => quick.getAttribute("data-open")).toBe("1");
    await p.keyboard.press("7");
    // 7 is also the key for Canvas: while the panel has the keyboard it stays the panel's.
    expect(await p.evaluate(() => location.hash)).toBe("#log");
    expect(await quick.getByRole("radio", { name: "7", exact: true }).getAttribute("aria-checked")).toBe("true");
    await p.keyboard.press("Enter");
    await expect.poll(() => quick.getAttribute("data-open"), { timeout: 30_000 }).toBe("0");
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(2);
    expect((await rows()).some((r) => /Energy 7 of 10/.test(r))).toBe(true);
    expect(await p.locator(".lg-journal-head [role=status]").innerText()).toBe("2 entries in the last 14 days");

    // It opens over any other screen too, and Escape puts it away without saving.
    await p.evaluate(() => (location.hash = "evidence"));
    await p.locator("main").focus();
    await p.keyboard.press("n");
    await expect.poll(() => quick.getAttribute("data-open")).toBe("1");
    await p.keyboard.press("3");
    await p.keyboard.press("Escape");
    await expect.poll(() => quick.getAttribute("data-open")).toBe("0");
    await p.evaluate(() => (location.hash = "log"));
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(2);
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

describe("soreness pins on the real core", () => {
  afterEach(closePage);

  it("places a pin on the body, saves it, changes it, and finds it again from the journal", async () => {
    const page = await open();
    const p = page.page;
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await p.evaluate(() => (location.hash = "body"));
    const atlas = p.locator(".body-canvas .atlas");
    await atlas.waitFor({ timeout: 30_000 });
    const status = () => p.evaluate(() => (document.querySelector(".body-stage-head [role=status]") as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "");
    const rows = (): Promise<string[]> => p.evaluate(() => [...document.querySelectorAll<HTMLElement>(".body-sore-row")].map((r) => r.innerText.replace(/\s+/g, " ").trim()));
    await expect.poll(status, { timeout: 30_000 }).toMatch(/Nothing is measured yet/);

    // S turns a click into a pin, from the moment the screen shows: its keys do not wait for the 3D body to be built.
    await p.locator("main").focus();
    await p.keyboard.press("s");
    await expect.poll(status).toBe("Click the body where it is sore. 0 soreness pins in the last 14 days.");
    expect(await p.getByRole("button", { name: "Log soreness", exact: true }).getAttribute("aria-pressed")).toBe("true");

    // A click on the middle of the torso, in the 3D body or on the flat map's front figure.
    const view = await atlas.getAttribute("data-view");
    const target = view === "3d" ? p.locator(".atlas-canvas") : p.locator(".atlas-map svg").first();
    if (view === "3d") await p.getByRole("button", { name: "Turn around" }).waitFor({ timeout: 30_000 });
    const box = (await target.boundingBox())!;
    await p.mouse.click(box.x + box.width / 2, box.y + box.height * 0.4);
    const form = p.locator(".body-pin");
    await form.waitFor({ timeout: 30_000 });
    const where = /^New soreness pin: (.+)$/.exec((await form.getAttribute("aria-label")) ?? "")?.[1] ?? "";
    expect(["Chest", "Abdomen"]).toContain(where);
    expect(await form.innerText()).toContain("The pin is where you clicked.");

    // The keyboard is on the numbers: 6 picks 6 and does not go to another screen.
    await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("radio");
    await p.keyboard.press("6");
    expect(await p.evaluate(() => location.hash)).toBe("#body");
    expect(await form.getByRole("radio", { name: "6", exact: true }).getAttribute("aria-checked")).toBe("true");
    await form.getByRole("button", { name: /Save pin/ }).click();
    await expect.poll(() => form.locator(".lg-problem").innerText()).toContain("Choose what it feels like.");
    await form.getByRole("button", { name: "Tight", exact: true }).click();
    await form.locator("input[type=text]").fill("After climbing <i>hard</i>");
    await form.getByRole("button", { name: /Save pin/ }).click();

    // The form closes and the region's panel lists the entry, its words as text.
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(1);
    expect(await form.count()).toBe(0);
    expect((await rows())[0]).toMatch(/^6 of 10 · tight .*After climbing <i>hard<\/i>/);
    expect(await p.locator(".body-sore-row i").count()).toBe(0);
    expect(await p.locator(".body-panel h2").innerText()).toBe(where);
    await expect.poll(status).toBe("Click the body where it is sore. 1 soreness pin in the last 14 days.");

    // Escape leaves pin mode; the pin stays on the body.
    await p.locator("main").focus();
    await p.keyboard.press("Escape");
    await expect.poll(status).toMatch(/^Nothing is measured yet\. .* 1 soreness pin (this week|in the last 14 days|from this week to today)\.$/);
    expect(await p.getByRole("button", { name: "Log soreness", exact: true }).getAttribute("aria-pressed")).toBe("false");

    // Changing it adds a version and never a second entry.
    await p.locator(".body-sore-row").getByRole("button", { name: /^Change this entry: 6 of 10 · tight/ }).click();
    await form.waitFor({ timeout: 30_000 });
    expect(await form.getAttribute("aria-label")).toBe(`Change a soreness pin: ${where}`);
    await form.getByRole("radio", { name: "3", exact: true }).click();
    await form.getByRole("button", { name: /Save the change/ }).click();
    await expect.poll(async () => (await rows())[0] ?? "", { timeout: 30_000 }).toMatch(/^3 of 10 · tight .*Changed/);
    expect(await rows()).toHaveLength(1);
    await p.locator(".body-sore-row").getByRole("button", { name: "Show the earlier versions" }).click();
    await expect.poll(() => p.locator(".body-sore-row .lg-history li").count(), { timeout: 30_000 }).toBe(2);

    // The core makes an episode of the region's entries: one, still open, with no session near it in a vault with no workouts.
    const episode = p.locator(".body-ep");
    const episodeText = async () => ((await episode.count()) === 1 ? (await episode.innerText()).replace(/\s+/g, " ") : "");
    await expect.poll(episodeText, { timeout: 30_000 }).toMatch(/Not marked as gone .*Peak 3 of 10 .*No session recorded just before it\./);

    // An entry of 0 at the same spot closes the episode.
    await p.locator(".body-sore-row").getByRole("button", { name: /^Log again at this spot: 3 of 10 · tight/ }).click();
    await form.waitFor({ timeout: 30_000 });
    await expect.poll(() => p.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("radio");
    await p.keyboard.press("0");
    await form.getByRole("button", { name: /Save pin/ }).click();
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(2);
    await expect.poll(episodeText, { timeout: 30_000 }).toMatch(/Gone within about an hour .*Peak 3 of 10/);

    // The journal lists the pin with its region's name and leads back to it on the body.
    await p.evaluate(() => (location.hash = "log"));
    const journal = p.locator(".lg-row", { hasText: `Soreness, ${where.toLowerCase()}` }).filter({ hasText: "3 of 10" });
    await journal.waitFor({ timeout: 30_000 });
    expect((await journal.innerText()).replace(/\s+/g, " ")).toMatch(/3 of 10 · tight/);
    await journal.getByRole("button", { name: /^Show on the body/ }).click();
    await expect.poll(() => p.evaluate(() => location.hash)).toBe("#body");
    await expect.poll(() => p.locator(".body-sore-row[data-on]").count(), { timeout: 30_000 }).toBe(1);
    expect(await p.locator(".body-panel h2").innerText()).toBe(where);

    // Withdrawing that entry takes its row away, and its episode with it: the entry of 0 that is left has nothing to close.
    await p.locator(".body-sore-row[data-on]").getByRole("button", { name: /^Withdraw this entry: 3 of 10 · tight/ }).click();
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(1);
    await expect.poll(() => episode.count(), { timeout: 30_000 }).toBe(0);
    const withdrawn = p.locator(".body-sore .lg-withdrawn");
    expect((await withdrawn.innerText()).replace(/\s+/g, " ")).toContain(`Soreness, ${where.toLowerCase()}, 3 of 10 · tight`);

    // Putting it back returns the row and the episode.
    await withdrawn.getByRole("button", { name: /^Put back/ }).click();
    await expect.poll(rows, { timeout: 30_000 }).toHaveLength(2);
    await expect.poll(episodeText, { timeout: 30_000 }).toMatch(/Gone within about an hour/);
    expect(await withdrawn.count()).toBe(0);
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

describe("the Timeline on the real core", () => {
  afterEach(closePage);

  it("draws your usual range behind the Timeline's lanes on the real core, and none once the lanes show hours", async () => {
    const page = await open();
    await page.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await page.page.keyboard.press("Escape");
    await page.page.evaluate(() => (location.hash = "timeline"));
    const started = Date.now();
    await page.page.waitForSelector('.tl-lane[data-band="drawn"]', { timeout: 60_000 });
    console.log(`timeline lanes with their usual range on the real core: first one drawn after ${Date.now() - started} ms`);
    const lanes = (): Promise<{ lane?: string; band: string | null; key: string | null; tip: string | null }[]> => page.page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".tl-lane[data-lane]")].map((l) => ({ lane: l.dataset.lane, band: l.dataset.band ?? null, key: (l.querySelector(".tl-label-band") as HTMLElement | null)?.innerText.trim() ?? null, tip: l.querySelector<HTMLElement>(".tl-label-band")?.dataset.tip ?? null })));
    await expect.poll(async () => (await lanes()).filter((l) => l.band === "drawn").length, { timeout: 30_000 }).toBeGreaterThan(1);
    for (const l of (await lanes()).filter((x) => x.band === "drawn")) {
      expect(l.key, l.lane).toBe("Usual range");
      // The description is the core's own, with when the band is drawn.
      expect(l.tip, l.lane).toMatch(/^Your normal: for each (day|week), the median of the .* It is drawn when a lane shows days or weeks\.$/);
    }
    // The window opens on the week in the top bar straight away, with no slide across the history.
    expect(await page.page.evaluate(() => (document.querySelector(".tl-hero-text [role=status]") as HTMLElement).innerText)).toContain("The lighter column is week");
    // A day on screen is drawn in hours or minutes, where a daily range would hide the day's own rhythm.
    // Values worked out once a night or a day (Time asleep, overnight HRV) have only day and week
    // levels (NOTES D18), so their lane still shows the day, and may keep its range.
    await page.page.getByRole("radio", { name: "Day", exact: true }).click();
    await expect.poll(async () => (await lanes()).filter((l) => l.band !== null && !(l.lane! in DAY_METRICS)).length, { timeout: 30_000 }).toBe(0);
    expect((await lanes()).filter((l) => !(l.lane! in DAY_METRICS)).length).toBeGreaterThan(1);
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

describe("the Body trends on the real core", () => {
  afterEach(closePage);

  it("draws a chart with the core's sentences for each measure of the whole body and of a region, and works them out again over a year", async () => {
    const page = await open();
    await page.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await page.page.keyboard.press("Escape");
    await page.page.evaluate(() => (location.hash = "body"));
    const started = Date.now();
    const settled = () =>
      page.page.waitForFunction(
        () => {
          const figures = [...document.querySelectorAll(".body-trend")];
          return figures.length > 0 && !document.querySelector(".body-trend-grid[data-stale]") && figures.every((f) => f.querySelectorAll(".body-trend-words p").length > 0);
        },
        undefined,
        { timeout: 60_000 },
      );
    await page.page.waitForSelector(".body-trends", { timeout: 60_000 });
    await settled();
    console.log(`body trends on the real core: the whole body's charts settled after ${Date.now() - started} ms`);
    const read = (): Promise<{ name: string; chip: string; dots: number; line: boolean; join: boolean; ahead: boolean; band: boolean; end: string; lines: string[] }[]> =>
      page.page.evaluate(() => {
        const words = (e: Element | null) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
        return [...document.querySelectorAll(".body-trend")].map((f) => ({
          name: words(f.querySelector(".body-trend-title")),
          chip: words(f.querySelector(".body-trend-heading")),
          dots: f.querySelectorAll(".bt-dot").length,
          line: !!f.querySelector(".bt-line"),
          join: !!f.querySelector(".bt-join"),
          ahead: !!f.querySelector(".bt-ahead"),
          band: !!f.querySelector(".bt-band"),
          end: words(f.querySelector(".bt-end")),
          lines: [...f.querySelectorAll(".body-trend-words p")].map(words),
        }));
      });
    /** What must hold for any chart, whatever the export holds: the picture and the core's sentences never disagree. */
    const check = (cells: Awaited<ReturnType<typeof read>>) => {
      expect(cells.length).toBeGreaterThan(0);
      for (const c of cells) {
        expect(c.lines[0], c.name).toMatch(/\.$/);
        // A line of the core's comes with its verdict in a word; no line, no verdict.
        expect(c.chip !== "", c.name).toBe(c.line);
        // Days are joined thinly only where the core drew no line.
        if (c.join) expect(c.line, c.name).toBe(false);
        // What is carried on always has its band and the value at its end, and that value is in the core's sentence.
        expect(c.band, c.name).toBe(c.ahead);
        if (c.ahead) expect(c.lines.join(" "), c.name).toContain(c.end);
        else expect(c.end, c.name).toBe("");
      }
    };
    expect(await page.page.evaluate(() => (document.querySelector(".body-trends h2")?.textContent ?? "").trim())).toBe("Whole body");
    const whole = await read();
    check(whole);
    console.log(`body trends on the real core: whole body ${JSON.stringify(whole.map((c) => [c.name, c.chip || "no line", c.dots, c.ahead]))}`);

    await page.page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".atlas-list-row")].find((r) => /Heart/.test(r.innerText))!.click());
    await page.page.waitForFunction(() => (document.querySelector(".body-trends h2")?.textContent ?? "").trim() === "Heart", undefined, { timeout: 30_000 });
    await settled();
    const heart = await read();
    check(heart);
    expect(heart.some((c) => c.dots > 0)).toBe(true);
    console.log(`body trends on the real core: heart ${JSON.stringify(heart.map((c) => [c.name, c.chip || "no line", c.dots, c.ahead]))}`);

    await page.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.body-trends [role="radio"]')].find((b) => (b.textContent ?? "").trim() === "1 year")!.click());
    await page.page.waitForFunction(() => document.querySelector('.body-trends [role="radio"][aria-checked="true"]')?.textContent?.trim() === "1 year");
    await page.page.waitForTimeout(400);
    await settled();
    check(await read());
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

describe("screens that come later", () => {
  afterEach(closePage);

  it("offers no Lab and no Canvas, and opens the Week at their addresses", async () => {
    const page = await open();
    const p = page.page;
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    const offered: string[] = await p.evaluate(() => [...document.querySelectorAll(".rail a[href^='#'], .rail button")].map((a) => a.getAttribute("aria-label") ?? a.textContent ?? ""));
    expect(offered.join(" | ")).toMatch(/Experiments/);
    expect(offered.join(" | ")).not.toMatch(/Lab|Canvas/);
    for (const address of ["lab", "canvas"]) {
      await p.evaluate((a: string) => (location.hash = a), address);
      await expect.poll(() => p.evaluate(() => document.querySelector(".hud-title")?.textContent)).toBe("Week");
      expect(await p.evaluate(() => !!document.querySelector(".view-soon"))).toBe(false);
    }
    // Their number keys do nothing in this version; Evidence keeps 8.
    await p.locator("main").focus();
    await p.keyboard.press("6");
    await p.keyboard.press("7");
    expect(await p.evaluate(() => document.querySelector(".hud-title")?.textContent)).toBe("Week");
    await p.keyboard.press("8");
    await expect.poll(() => p.evaluate(() => document.querySelector(".hud-title")?.textContent)).toBe("Evidence");
    // Search offers neither.
    const found = () => p.evaluate(() => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? "").join(" | "));
    await p.keyboard.press("Control+k");
    const search = p.getByRole("combobox");
    await search.fill("journal");
    await expect.poll(found).toMatch(/Quick capture and the journal/);
    for (const words of ["lab", "canvas", "pattern tools"]) {
      await search.fill(words);
      await expect.poll(found).not.toMatch(/Quick capture and the journal/);
      expect(await found()).not.toMatch(/Pattern tools|comparison board/);
    }
  }, 120_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

describe("What if? on the real core", () => {
  const zoneBefore = process.env.TZ;
  afterEach(async () => {
    await closePage();
    if (zoneBefore === undefined) delete process.env.TZ;
    else process.env.TZ = zoneBefore;
  });

  /** "+2 h 15 min" or "+45 min" as minutes. */
  const minutesOf = (text: string): number => {
    const m = /^([+−])(?:(\d+) h )?(\d+) min$/.exec(text.replace(/\s+/g, " ").trim());
    if (!m) return Number.NaN;
    return (m[1] === "−" ? -1 : 1) * (Number(m[2] ?? 0) * 60 + Number(m[3]));
  };

  it("lays out the usual week from an import, adds up the four-night example, keeps the sums in step with a night dragged by hand, reads the history and forecast again, and saves the plan", async () => {
    // The browser is in the zone the export was recorded in, as the person's own computer is: in any other zone every recorded week counts as travel.
    process.env.TZ = "Australia/Sydney";
    const page = await open();
    const p = page.page;
    expect(await p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe("Australia/Sydney");
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await p.keyboard.press("Escape");
    await p.evaluate(() => (location.hash = "whatif"));
    const started = Date.now();
    await p.waitForSelector('.wi-block[data-kind="sleep"]', { timeout: 60_000 });
    console.log(`what if on the real core: the usual week on the calendar after ${Date.now() - started} ms`);
    const lines = (answer: string): Promise<string> => p.evaluate((a: string) => [...document.querySelectorAll(`[data-answer="${a}"] .wi-lines li`)].map((l) => (l.textContent ?? "").replace(/\s+/g, " ").trim()).join(" | "), answer);
    const change = (): Promise<string> => p.evaluate(() => (document.querySelector('[data-answer="sums"] .wi-figure-change') as HTMLElement | null)?.textContent?.replace(/\s+/g, " ").trim() ?? "");
    const settled = (answer: string) => p.waitForFunction((a: string) => ((el) => !!el && el.getAttribute("aria-busy") !== "true" && !el.hasAttribute("data-stale"))(document.querySelector(`[data-answer="${a}"]`)), answer, { timeout: 120_000 });

    // The usual week comes from the weeks of the import, and nothing has changed yet.
    expect(await p.evaluate(() => document.querySelector(".wi-started")?.textContent ?? "")).toMatch(/Started from your usual week: typical bedtimes, wake times and workouts by weekday, from your last \d+ comparable weeks?\./);
    expect(await p.locator('.wi-block[data-kind="sleep"]').count()).toBeGreaterThanOrEqual(7);
    expect(await change()).toBe("no change");
    await expect.poll(() => lines("sums"), { timeout: 30_000 }).toMatch(/Sleep opportunity = \d+ h \d\d min this week\./);
    await settled("history");
    expect(await p.locator('[data-answer="history"] .wi-night').count()).toBe(0);

    // The plan's worked example (PLAN.md 21.1), from the keyboard: lights-out 45 minutes earlier on four nights is 3 hours more
    // sleep opportunity. The first night is chosen with a click, the others by focus; the sums are the core's once a block lands.
    const starts = p.locator('.wi-block[data-kind="sleep"]:has(.wi-edge[data-grip="start"])');
    const night = starts.nth(1);
    await night.click();
    expect(await night.getAttribute("data-chosen")).not.toBeNull();
    for (let i = 0; i < 3; i++) await p.keyboard.press("Alt+ArrowUp");
    await expect.poll(change, { timeout: 30_000 }).toBe("+45 min");
    for (const n of [2, 3, 4]) {
      await starts.nth(n).focus();
      expect(await starts.nth(n).getAttribute("data-chosen")).not.toBeNull();
      for (let i = 0; i < 3; i++) await p.keyboard.press("Alt+ArrowUp");
    }
    await expect.poll(change, { timeout: 30_000 }).toBe("+3 h 00 min");
    await expect.poll(() => lines("sums"), { timeout: 30_000 }).toContain("Change = +3 h 00 min (45 min × 4 nights).");

    // The history lists those four nights, each with the recorded nights most like it, and the forecast answers for the plan.
    await settled("history");
    const nightsListed: { name: string; nights: number }[] = await p.evaluate(() => [...document.querySelectorAll('[data-answer="history"] .wi-night')].map((n) => ({ name: n.querySelector(".wi-night-name")?.textContent ?? "", nights: n.querySelectorAll(".wi-analogues li").length })));
    expect(nightsListed).toHaveLength(4);
    for (const listed of nightsListed) {
      expect(listed.name).toMatch(/^\w{3} night, to \w{3} \d{1,2} \w{3}$/);
      expect(listed.nights).toBeGreaterThan(0);
    }
    expect(await p.evaluate(() => (document.querySelector('[data-answer="history"]') as HTMLElement).innerText)).toMatch(/From \d+ recorded nights, /);
    await settled("forecast");
    const outcomes: { earned?: string; name: string; chart: boolean }[] = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-answer="forecast"] .wi-outcome')].map((o) => ({ earned: o.dataset.earned, name: o.querySelector("h3")?.textContent ?? "", chart: !!o.querySelector(".wi-fc") })));
    console.log(`what if on the real core: forecast outcomes ${JSON.stringify(outcomes)}`);
    expect(outcomes.length).toBeGreaterThan(0);
    // No chart is drawn for an outcome whose forecast did not earn its place.
    expect(outcomes.filter((o) => o.earned === "no" && o.chart)).toEqual([]);

    // The same night dragged earlier by its top edge: the sums follow the hand, and the other two answers wait for the block to land.
    const edge = await night.locator('.wi-edge[data-grip="start"]').boundingBox();
    expect(edge).not.toBeNull();
    const x = edge!.x + edge!.width / 2;
    const y = edge!.y + edge!.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(x, y - i * 6);
    expect(await p.evaluate(() => document.documentElement.hasAttribute("data-plan-drag"))).toBe(true);
    const during = minutesOf(await change());
    expect(during).toBeGreaterThan(180);
    expect(during % 15).toBe(0);
    expect(await p.evaluate(() => document.querySelector('[data-answer="history"]')?.hasAttribute("data-stale"))).toBe(true);
    await p.mouse.up();
    expect(await p.evaluate(() => document.documentElement.hasAttribute("data-plan-drag"))).toBe(false);
    expect(minutesOf(await change())).toBe(during);
    await settled("history");
    await settled("forecast");
    await expect.poll(() => lines("sums"), { timeout: 30_000 }).toContain((await change()).replace(/\s+/g, " "));

    // One undo puts the dragged edge back; each night's three key presses were one step before it.
    await p.keyboard.press("Control+z");
    await expect.poll(change, { timeout: 30_000 }).toBe("+3 h 00 min");

    // Saving keeps the plan in the vault as a scenario, under the name the screen suggests.
    expect(await p.evaluate(() => document.querySelector(".wi-saved")?.textContent?.trim())).toBe("Not saved yet");
    await p.keyboard.press("Control+s");
    await p.waitForFunction(() => document.querySelector(".wi-saved")?.textContent?.trim() === "Saved", undefined, { timeout: 30_000 });
    await p.waitForSelector(".wi-scenario-list li[data-open]", { timeout: 30_000 });
    const row = await p.evaluate(() => (document.querySelector(".wi-scenario-list li[data-open]") as HTMLElement).innerText.replace(/\s+/g, " "));
    expect(row).toMatch(/^Plan for week \d+ /);
    expect(row).toContain("On screen");

    // The card under the calendar asks the real planner. One more hour of sleep opportunity comes back as blocks to change, outlined on
    // the calendar and taken as one step that Undo brings back; or, on a week with no room left, as the reason with what limits each night.
    const card = p.locator(".wi-find");
    const planned = minutesOf(await change());
    await card.getByRole("button", { name: "Find the smallest change" }).click();
    await p.waitForSelector(".wi-find .wi-edits tbody tr, .wi-find .wi-cannot", { timeout: 120_000 });
    console.log(`what if on the real core: one more hour of sleep opportunity ${(await card.locator(".wi-cannot").count()) === 0 ? `changes ${await card.locator(".wi-edits tbody tr").count()} block(s)` : "has no room"}`);
    if ((await card.locator(".wi-cannot").count()) === 0) {
      expect(await card.locator(".wi-result-title").innerText()).toBe("For 1 h 00 min more sleep opportunity");
      await p.waitForSelector(".wi-offer", { timeout: 30_000 });
      await card.getByRole("button", { name: "Make this change" }).click();
      await expect.poll(async () => minutesOf(await change()), { timeout: 30_000 }).toBe(planned + 60);
      expect(await p.locator(".wi-offer").count()).toBe(0);
      await card.locator(".wi-taken").getByRole("button", { name: "Undo" }).click();
      await expect.poll(async () => minutesOf(await change()), { timeout: 30_000 }).toBe(planned);
    } else {
      const why = (await card.locator(".wi-cannot").innerText()).trim();
      expect(why.length).toBeGreaterThan(20);
      expect(why).not.toContain("could not work this out");
      expect(await p.locator(".wi-offer").count()).toBe(0);
    }

    // Where half an hour of study on Wednesday would come from: three places, each with the planner's sums or the reason it cannot give the time.
    await card.getByRole("radio", { name: "Fit something in" }).click();
    await card.getByRole("button", { name: "See where the time comes from" }).click();
    await p.waitForSelector(".wi-find .wi-source", { timeout: 120_000 });
    expect(await card.locator(".wi-source-title").allInnerTexts()).toEqual(["From leisure", "From open time", "From that night"]);
    for (const place of await card.locator(".wi-source").all()) expect((await place.locator(".wi-source-sums li").count()) === 3 || (await place.getAttribute("data-cannot")) !== null).toBe(true);

    // The weeks that trade one thing for another, as a chart with the plan as it is at the ring.
    await card.getByRole("radio", { name: "Trade-offs" }).click();
    await card.getByRole("button", { name: "Show the trade-offs" }).click();
    await p.waitForSelector(".wi-find .wi-trade-chart, .wi-find .wi-cannot", { timeout: 120_000 });
    if ((await card.locator(".wi-trade-chart").count()) > 0) {
      expect(await card.locator(".wi-trade-now").count()).toBe(1);
      expect(await card.locator(".wi-trade-list > li").count()).toBe(await card.locator(".wi-trade-dot").count());
    } else expect(await card.locator(".wi-cannot").innerText()).not.toContain("could not work this out");
  }, 300_000);

  it("says why the usual week is empty when every recorded week counts as travel, and counts those weeks when asked", async () => {
    // A browser in another zone than the export's: every recorded day is a day away from home.
    process.env.TZ = "UTC";
    const page = await open();
    const p = page.page;
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await p.keyboard.press("Escape");
    await p.evaluate(() => (location.hash = "whatif"));
    await p.waitForSelector(".wi-started", { timeout: 60_000 });
    const words = () => p.evaluate(() => (document.querySelector(".wi-started p")?.textContent ?? "").replace(/\s+/g, " ").trim());
    await expect.poll(words, { timeout: 30_000 }).toMatch(/^Your usual week is empty: no comparable week was found in the 26 weeks before your last import\. 26 weeks were left out for travel\. Days recorded outside your time zone count as travel, so if every week is left out, check the time zone in Settings\.$/);
    expect(await p.locator(".wi-block").count()).toBe(0);
    await p.getByRole("button", { name: "Count travel and exam weeks" }).click();
    await p.waitForSelector('.wi-block[data-kind="sleep"]', { timeout: 60_000 });
    await expect.poll(words, { timeout: 30_000 }).toMatch(/^Started from your usual week: .* from your last 8 comparable weeks\. Weeks with travel or an exam tag are counted\. Outlined shapes/);
    expect(await p.getByRole("button", { name: "Leave out travel and exam weeks" }).count()).toBe(1);
  }, 300_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

// ───────────────────────────────────────────── one investigation, keys only (PLAN.md 30, F2 test 3)

describe("one investigation by keyboard alone, on the real core", () => {
  afterEach(closePage);

  it("follows a sentence on the Week to its evidence, to the Timeline with a range chosen by arrow keys, to a body region and its evidence, and back, with no pointer press", async () => {
    const page = await open();
    const p = page.page;
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await p.keyboard.press("Escape");
    // From here on only keys are pressed. Every pointer press on the page is counted, and none is expected.
    await p.evaluate(() => {
      const w = window as unknown as { presses: number };
      w.presses = 0;
      for (const type of ["pointerdown", "mousedown", "touchstart"]) window.addEventListener(type, () => w.presses++, true);
    });
    /** What has focus: its class, its name as a screen reader says it (the label, else the text), and whether it sits in the open drawer. */
    const focused = (): Promise<{ cls: string; name: string; drawer: boolean }> =>
      p.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        return { cls: e ? String(e.className) : "", name: (e?.getAttribute("aria-label") || e?.innerText || "").replace(/\s+/g, " ").trim(), drawer: !!e?.closest("aside.drawer[data-open='1']") };
      });
    /** Tab, or Shift+Tab, until the element with focus matches by class or by name. */
    const tabTo = async (what: RegExp, o: { back?: boolean; limit?: number } = {}) => {
      const limit = o.limit ?? 120;
      const passed: string[] = [];
      for (let i = 0; i < limit; i++) {
        await p.keyboard.press(o.back ? "Shift+Tab" : "Tab");
        const f = await focused();
        if (what.test(f.cls) || what.test(f.name)) return f;
        passed.push(f.name.slice(0, 40) || f.cls.slice(0, 40) || "(the page)");
      }
      // The names focus passed through say where it went instead: out of a drawer and round the page, or past a button that could not take it.
      throw new Error(`Nothing matching ${what} took focus within ${limit} presses of ${o.back ? "Shift+Tab" : "Tab"}. Focus passed: ${passed.join(" | ")}`);
    };
    const title = () => p.evaluate(() => document.querySelector(".hud-title")?.textContent ?? "");
    const trail = (): Promise<string[]> => p.evaluate(() => [...document.querySelectorAll(".crumbs .crumb")].map((c) => (c.textContent ?? "").trim()));
    const chosen = () => p.evaluate(() => document.querySelector(".tl-chosen .num")?.textContent ?? null);
    const drawerHead = () => p.evaluate(() => (document.querySelector("aside.drawer[data-open='1'] .drawer-head") as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? null);

    // 1. The Week: the first thing that changed, opened where it stands.
    await p.keyboard.press("1");
    await expect.poll(title).toBe("Week");
    await p.waitForSelector(".claim-open", { timeout: 60_000 });
    const claim = await tabTo(/\bclaim-open\b/);
    expect(claim.name).not.toBe("");
    await p.keyboard.press("Enter");
    await expect.poll(async () => (await focused()).drawer).toBe(true);
    const fact = (await drawerHead())!.replace(/^Evidence\s+/i, "");
    expect(fact).not.toBe("");

    // 2. From its evidence to the Timeline: the selection trail names the fact, and its week is the chosen range.
    // The button is in the drawer from the start and cannot be used until the fact has been read; a person waits for it before tabbing on.
    // Tab skips a button that is not ready, leaves the drawer after its last one, and goes round the page behind it.
    await p.waitForFunction(() => [...document.querySelectorAll<HTMLButtonElement>("aside.drawer[data-open='1'] button")].some((b) => b.textContent?.trim() === "Open in Timeline" && !b.disabled), undefined, { timeout: 30_000 });
    await tabTo(/^Open in Timeline$/, { limit: 40 });
    await p.keyboard.press("Enter");
    await expect.poll(title).toBe("Timeline");
    await p.waitForSelector(".tl-lane[data-lane]", { timeout: 60_000 });
    await expect.poll(async () => (await trail()).length).toBeGreaterThan(1);
    expect(await drawerHead()).toBeNull();

    // 3. A range chosen on a lane with Shift and the arrow keys.
    // The window glides to the fact's week on arrival; a person reaches the lane after it has stopped.
    const hero = () => p.evaluate(() => (document.querySelector(".tl-hero-text") as HTMLElement | null)?.innerText.replace(/\s+/g, " ") ?? "");
    for (let same = 0, last = ""; same < 3; ) {
      await p.waitForTimeout(300);
      const now = await hero();
      same = now === last ? same + 1 : 0;
      last = now;
    }
    await tabTo(/ over time$/);
    const before = await chosen();
    // Each press widens the range by one bin of the lane. The first presses are let go while the lane's bins are still being read.
    await expect.poll(async () => (await p.keyboard.press("Shift+ArrowRight"), chosen()), { timeout: 20_000, interval: 250 }).not.toBe(before);
    for (let i = 0; i < 2; i++) await p.keyboard.press("Shift+ArrowRight");
    const range = (await chosen())!;
    expect(range).toMatch(/\d/);

    // 4. That range sent to every screen: the trail gains it as a step, and the Body screen opens with the same trail.
    await tabTo(/^Focus every screen$/, { back: true, limit: 60 });
    await p.keyboard.press("Enter");
    await expect.poll(async () => (await trail()).join(" › ")).toContain(range);
    const kept = await trail();
    await p.keyboard.press("2");
    await expect.poll(title).toBe("Body");
    expect(await trail()).toEqual(kept);

    // 5. Down the region list to the first region whose value has a fact behind it, and into that fact's evidence.
    await tabTo(/\batlas-list\b/, { limit: 200 });
    let opened = false;
    for (let i = 0; i < 40 && !opened; i++) {
      await p.keyboard.press("ArrowDown");
      await p.keyboard.press("Enter");
      // The region's panel reads its values from the core; give each one a moment to arrive. (The whole-body panel, shown before any region is chosen, does not count.)
      opened = await p
        .waitForFunction(() => [...document.querySelectorAll('.body-panel:not([aria-label="Whole body"]) .body-metric-open')].some((b) => /Open the evidence\.\s*$/.test(b.textContent ?? "")), undefined, { timeout: 1_500 })
        .then(() => true, () => false);
    }
    expect(opened, "a region with a week fact").toBe(true);
    const value = await tabTo(/Open the evidence\.$/, { back: true, limit: 24 });
    await p.keyboard.press("Enter");
    await expect.poll(async () => (await focused()).drawer).toBe(true);
    expect(await drawerHead()).toMatch(/^Evidence \S/i);
    // Escape closes the drawer and puts focus back on the value it was opened from.
    await p.keyboard.press("Escape");
    await expect.poll(async () => (await focused()).name).toBe(value.name);
    expect(await drawerHead()).toBeNull();

    // 6. Back out of the selection a step at a time, then to the whole week, and home to the Week.
    const deep = (await trail()).length;
    await p.keyboard.press("Backspace");
    await expect.poll(async () => (await trail()).length).toBeLessThan(deep);
    await p.keyboard.press("Shift+Backspace");
    await expect.poll(async () => (await trail()).length).toBeLessThanOrEqual(1);
    await p.keyboard.press("1");
    await expect.poll(title).toBe("Week");
    expect(await p.evaluate(() => (window as unknown as { presses: number }).presses)).toBe(0);
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

// ───────────────────────────────────────────── Experiments (PLAN.md 10.6, A61 to A68)

describe("Experiments on the real core", () => {
  afterEach(closePage);

  it("designs a trial on an imported measure, locks the schedule that was shown, shows today's routine on the Week, takes the day's mark, and has nothing to read on day one", async () => {
    const page = await open();
    const p = page.page;
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await importExport(page);
    await p.keyboard.press("Escape");
    const title = () => p.evaluate(() => document.querySelector(".hud-title")?.textContent ?? "");
    const main = () => p.evaluate(() => (document.querySelector("main") as HTMLElement).innerText.replace(/\s+/g, " "));
    const next = () => p.getByRole("button", { name: "Continue", exact: true }).click();

    // No trial yet: how one works, and a way in.
    await p.keyboard.press("5");
    await expect.poll(title).toBe("Experiments");
    await p.waitForSelector(".ex-first", { timeout: 30_000 });
    await p.getByRole("button", { name: "Design a trial" }).click();

    // 1. A medicine is turned down in the core's words, and the plan cannot go on.
    await p.locator("textarea.ex-words").fill("Does 0.5 mg of melatonin help me fall asleep sooner?");
    await next();
    await p.waitForSelector(".ex-problems", { timeout: 15_000 });
    expect(await p.evaluate(() => (document.querySelector(".ex-problems") as HTMLElement).innerText)).toMatch(/Meridian will not run this one/);
    expect(await p.evaluate(() => document.querySelectorAll(".ex-conds input").length)).toBe(0);

    // 2. An everyday routine goes through: the question, the two routines, an outcome the export has, and the smallest difference that matters.
    const question = "Does a ten-minute walk after lunch change how long I sleep?";
    await p.locator("textarea.ex-words").fill(question);
    await next();
    await p.waitForSelector(".ex-conds input", { timeout: 15_000 });
    await p.locator(".ex-conds input").nth(0).fill("Walk after lunch");
    await p.locator(".ex-conds input").nth(1).fill("No walk");
    await next();
    await p.getByLabel("Find a rating or a measure").fill("asleep");
    await p.locator(".ex-outcome", { hasText: /^Time asleep$/ }).click();
    await p.locator('[aria-label="Which way is better"] [role="radio"]').first().click();
    await next();
    await p.waitForSelector(".ex-input-number", { timeout: 15_000 });
    await p.locator(".ex-input-number").fill("30");
    await next();

    // 3. The precision preview is the core's, from this vault's own nights; then the schedule, starting today.
    await p.waitForSelector(".ex-prec", { timeout: 60_000 });
    console.log(`experiments on the real core, precision step: ${(await main()).slice(0, 400)}`);
    await next();
    await p.waitForSelector('input[type="date"]', { timeout: 30_000 });
    const today: string = await p.evaluate(() => (document.querySelector('input[type="date"]') as HTMLInputElement).min);
    expect(today).toMatch(/^\d{4}-\d\d-\d\d$/);
    await p.locator('input[type="date"]').fill(today);
    await p.waitForSelector(".ex-cal", { timeout: 30_000 });
    /** Which routine each day has, in day order, as the calendar on screen draws it. */
    const days = (): Promise<string> => p.evaluate(() => [...document.querySelectorAll(".ex-cal .ex-day")].map((d) => /ex-day-(a|b)/.exec(d.className)?.[1] ?? "?").join(""));
    await expect.poll(async () => (await days()).length, { timeout: 30_000 }).toBe(28);
    // The first day was moved to today, so the days were drawn again; wait for that draw before reading them.
    await p.waitForFunction(() => !document.querySelector(".ex-cal-box.is-busy"), undefined, { timeout: 30_000 });
    const drawn = await days();
    expect(drawn).toMatch(/^[ab]{28}$/);
    console.log(`experiments on the real core, the schedule drawn: ${drawn}`);
    await next();

    // 4. Locked: the trial runs from today with the days that were on screen, and its record holds.
    await p.getByRole("button", { name: "Lock and start" }).click();
    await p.waitForSelector(".ex-today", { timeout: 30_000 });
    expect(await p.evaluate(() => document.querySelector("h1.ex-title")?.textContent)).toBe(question);
    expect(await main()).toMatch(/Day 1 of 28/);
    await expect.poll(main, { timeout: 15_000 }).toMatch(/The record holds/);
    const routine: string = await p.evaluate(() => (document.querySelector(".ex-today-label") as HTMLElement).innerText);
    expect(["Walk after lunch", "No walk"]).toContain(routine);
    expect(await days()).toBe(drawn);

    // 5. The Week carries today's routine; marking it there is the trial's mark.
    await p.keyboard.press("1");
    await expect.poll(title).toBe("Week");
    await p.waitForSelector(".week .ex-today", { timeout: 30_000 });
    expect(await p.evaluate(() => (document.querySelector(".week .ex-today-label") as HTMLElement).innerText)).toBe(routine);
    await p.locator(".week .ex-markbtn-done").click();
    await expect.poll(() => p.evaluate(() => document.querySelector(".week .ex-markbtn-done")?.getAttribute("aria-pressed"))).toBe("true");
    expect(await p.evaluate(() => (document.querySelector(".week .ex-today-state") as HTMLElement).innerText)).toMatch(/^Marked done/);

    // 6. The list has it as running, and its readout says in the core's words that there is nothing to read yet.
    await p.keyboard.press("5");
    await p.waitForSelector(".ex-trials", { timeout: 15_000 });
    expect(await main()).toMatch(/Running.*Day 1 of 28/);
    await p.getByRole("button", { name: "Readout so far" }).click();
    await p.waitForSelector(".ex .empty", { timeout: 30_000 });
    const readout = await main();
    console.log(`experiments on the real core, readout on day one: ${readout.slice(0, 300)}`);
    expect(readout).toMatch(/Nothing to read yet/);
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});

describe("Medications on the real core", () => {
  afterEach(closePage);

  it("adds a medicine to an empty vault, logs doses of it by hand, asks before a second one, changes a dose and removes one, and moves a medicine to “no longer taken”", async () => {
    const page = await open();
    const p = page.page;
    // Nothing is imported: medicines and doses are the person's own and do not wait for an export.
    await p.locator('.ob-layer [aria-label="Skip setup"]').click();
    await p.locator("main").focus();
    await p.keyboard.press("0");
    await expect.poll(() => p.evaluate(() => location.hash)).toBe("#meds");
    const slots = (): Promise<string[]> => p.evaluate(() => [...document.querySelectorAll<HTMLElement>(".md-slot")].map((li) => [li.querySelector(".md-slot-name")?.textContent ?? "", li.querySelector(".md-slot-words")?.textContent ?? ""].join(" | ").replace(/\s+/g, " ")));
    const stats = () => p.evaluate(() => (document.querySelector(".md-stats") as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "");

    // The first medicine, taken as needed. Its name is the person's text: shown as typed, never as markup.
    await p.getByRole("button", { name: "Add a medicine" }).click({ timeout: 30_000 });
    const medForm = p.getByRole("complementary", { name: "Add a medicine" });
    await expect.poll(() => p.evaluate(() => document.activeElement?.matches(".md-drawer input[type=text]") ?? false)).toBe(true);
    await p.keyboard.type("Iron <i>plus</i>");
    await medForm.getByPlaceholder("For example: 50 mcg").fill("24 mg");
    await medForm.getByRole("button", { name: "Tablet", exact: true }).click();
    await medForm.getByRole("radio", { name: "As needed" }).click();
    await medForm.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => p.locator(".md-med").allInnerTexts(), { timeout: 30_000 }).toHaveLength(1);
    const listed = (await p.locator(".md-med").allInnerTexts())[0]!.replace(/\s+/g, " ");
    expect(listed).toContain("Iron <i>plus</i>");
    expect(listed).toContain("24 mg · tablet");
    expect(listed).toContain("As needed");
    expect(await p.locator(".md i:not(.md-pip)").count()).toBe(0);
    await expect.poll(() => p.evaluate(() => (document.querySelector(".md-day") as HTMLElement | null)?.innerText ?? "")).toMatch(/No doses today so far/);
    // No dose is from Apple Health, and the screen does not speak of it beyond the line at its foot.
    expect(await p.locator(".md-source, .md-health").count()).toBe(0);

    // One press logs a dose at this moment.
    await p.locator(".md-asneeded").getByRole("button", { name: "Iron <i>plus</i>" }).click();
    await expect.poll(slots, { timeout: 30_000 }).toEqual(["Iron <i>plus</i> | Taken"]);
    expect(await stats()).toBe("1 outside a schedule");

    // The same press a moment later asks first, and writes the second dose only when told to.
    await p.locator(".md-asneeded").getByRole("button", { name: "Iron <i>plus</i>" }).click();
    const doseForm = p.getByRole("complementary", { name: "Log a dose" });
    await expect.poll(() => doseForm.locator(".md-form-near").innerText().catch(() => ""), { timeout: 30_000 }).toMatch(/A dose of Iron <i>plus<\/i> is already logged at .*, taken\. Is this a second dose\?/);
    expect(await slots()).toHaveLength(1);
    await doseForm.getByRole("button", { name: "Save as a second dose" }).click();
    await expect.poll(slots, { timeout: 30_000 }).toHaveLength(2);
    expect(await stats()).toBe("2 outside a schedule");

    // The pencil changes a dose: how many, and a note.
    await p.locator(".md-slot").first().getByRole("button", { name: /^Change this dose of Iron/ }).click();
    const change = p.getByRole("complementary", { name: "Change a dose" });
    await change.locator("input[inputmode=decimal]").fill("2");
    await change.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await slots()).filter((s) => s.endsWith("| Taken, 2 tablets")), { timeout: 30_000 }).toHaveLength(1);
    expect(await slots()).toHaveLength(2);

    // "Remove" takes a dose off the day.
    await p.locator(".md-slot").first().getByRole("button", { name: /^Change this dose of Iron/ }).click();
    await p.getByRole("complementary", { name: "Change a dose" }).getByRole("button", { name: "Remove" }).click();
    await expect.poll(slots, { timeout: 30_000 }).toHaveLength(1);
    expect(await stats()).toBe("1 outside a schedule");
    // The history has a row for the medicine, with the core's count of its doses.
    await expect.poll(() => p.locator(".md-grid-name").allInnerTexts(), { timeout: 30_000 }).toHaveLength(1);
    expect((await p.locator(".md-grid-name").allInnerTexts())[0]!.replace(/\s+/g, " ")).toMatch(/Iron <i>plus<\/i> 1 dose$/);

    // A second medicine at a set time (every day at 8:00 am). Its times count from the moment it is added, so a time
    // that passed earlier today is never held against the day as "not logged" (NOTES Rx6): whatever the clock says,
    // the only word today can have for it before a dose is "Due".
    await p.locator(".md-side").getByRole("button", { name: "Add", exact: true }).click();
    await expect.poll(() => p.evaluate(() => document.activeElement?.matches(".md-drawer input[type=text]") ?? false)).toBe(true);
    await p.keyboard.type("Preventer");
    await p.keyboard.press("Enter");
    await expect.poll(() => p.locator(".md-med").allInnerTexts(), { timeout: 30_000 }).toHaveLength(2);
    await expect.poll(() => p.locator(".md-grid-name").allInnerTexts(), { timeout: 30_000 }).toHaveLength(2);
    expect((await slots()).filter((s) => s.startsWith("Preventer |")).every((s) => s === "Preventer | Due 8:00 am")).toBe(true);
    expect(await stats()).not.toMatch(/not logged/);

    // A dose of it, logged through the form at this moment.
    await p.locator(".md-hero").getByRole("button", { name: "Log a dose" }).click();
    const log = p.getByRole("complementary", { name: "Log a dose" });
    await log.getByRole("button", { name: "Preventer", exact: true }).click();
    await log.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await slots()).filter((s) => s.startsWith("Preventer | Taken")), { timeout: 30_000 }).toHaveLength(1);

    // "No longer taking it" moves it out of the list.
    await p.locator(".md-med").filter({ hasText: "Preventer" }).getByRole("button", { name: "Change Preventer" }).click();
    await p.getByRole("complementary", { name: "Change a medicine" }).getByRole("button", { name: "No longer taking it" }).click();
    await expect.poll(() => p.locator("section > .md-meds > .md-med").count(), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => p.locator(".md-archived summary").innerText(), { timeout: 30_000 }).toBe("1 no longer taken");
    // What was logged stays on the record: the dose is still on the day, and the medicine keeps its row in the history, marked as no longer taken.
    expect((await slots()).filter((s) => s.startsWith("Preventer | Taken"))).toHaveLength(1);
    await expect.poll(async () => (await p.locator(".md-grid-name[data-stopped]").allInnerTexts()).map((t: string) => t.replace(/\s+/g, " ")), { timeout: 30_000 }).toEqual([expect.stringMatching(/^Preventer .* · no longer taken$/)]);
  }, 240_000);

  it("logs no errors along the way", () => {
    expect(errors).toEqual([]);
  });
});
