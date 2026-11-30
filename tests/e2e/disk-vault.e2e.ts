/**
 * The built page as the installed Mac app, against the stand-in for the app's `desktop`
 * (tests/harness): the person's own vault starts in memory and nothing is asked; "Create
 * local vault" in the first-run setup asks for full access from the click and moves the
 * vault to its folder in Application Support, on the same step; an import lands there and is
 * still there after the app is opened again; with FileVault off, Settings offers the
 * encrypted volume while the vault is empty; a refusal leaves the vault in memory and says
 * so; with an import already in memory, the page says what would be left behind before it
 * asks; an export waiting in Downloads is found, offered, imported on the press, and
 * recognised when it turns up again under another name; and the vault is backed up into an
 * encrypted image from the keyboard and restored from it onto a clean install.
 *
 *   npm run e2e -- tests/e2e/disk-vault
 *
 * With MERIDIAN_SHOTS=<folder> each state is also saved as a picture, for looking at.
 * MERIDIAN_SHOT_THEME=light and MERIDIAN_SHOT_WIDTH=400 choose the theme and the width.
 */
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPage, DEFAULT_MANIFEST } from "../../scripts/build.mjs";
import { generate } from "../../tools/generate/index";
import { launchBrowser, openArtifact, type ArtifactHandle, type Browser, type DesktopMockOptions } from "../harness";

const SHOTS = process.env.MERIDIAN_SHOTS;
const THEME = process.env.MERIDIAN_SHOT_THEME === "light" ? "light" : "dark";
const WIDTH = Number(process.env.MERIDIAN_SHOT_WIDTH) || 1280;
const APP = "Library/Application Support/Meridian";

let browser: Browser;
let pagePath: string;
let dir: string;
let zipPath: string;
const problems: string[] = [];

async function open(desktop: DesktopMockOptions, home?: string): Promise<ArtifactHandle> {
  const a = await openArtifact({ pagePath, browser, capabilities: { desktop: {} }, desktop, home, viewport: { width: WIDTH, height: 860 }, colorScheme: THEME });
  // The stand-in answers a file that is not there with an HTTP error, which the browser logs by itself. That is not the page's error.
  a.page.on("console", (m: { type(): string; text(): string; location(): { url: string } }) => m.type() === "error" && !m.location().url.includes("/__artifact-mock__/") && problems.push(m.text()));
  a.page.on("pageerror", (e: unknown) => problems.push(String(e)));
  return a;
}

const text = (a: ArtifactHandle, selector: string) => a.page.evaluate((s: string) => (document.querySelector(s) as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "", selector);
const untilText = (a: ArtifactHandle, selector: string, part: string) => a.page.waitForFunction(([s, p]: string[]) => (document.querySelector(s!) as HTMLElement | null)?.innerText.includes(p!), [selector, part], { timeout: 20_000 });
const exists = (p: string) => fsp.access(p).then(() => true, () => false);
const shot = async (a: ArtifactHandle, name: string) => {
  if (!SHOTS) return;
  await fsp.mkdir(SHOTS, { recursive: true });
  // Let a layer or a screen finish arriving before it is pictured.
  await a.page.waitForTimeout(900);
  await a.page.screenshot({ path: path.join(SHOTS, `disk-${name}-${THEME}-${WIDTH}.png`) });
};

beforeAll(async () => {
  const built = await buildPage({ entry: "src/app/main.tsx", out: "tests/e2e/dist", title: "Meridian", file: "disk-vault.html", dev: false, manifest: DEFAULT_MANIFEST });
  pagePath = built.outFile;
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), "meridian-disk-vault-"));
  zipPath = path.join(dir, "export.zip");
  await fsp.writeFile(zipPath, generate("tiny", 0, { format: "zip", seed: 3 }).bytes);
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
  if (dir) await fsp.rm(dir, { recursive: true, force: true });
});

describe("the installed app, with FileVault on", () => {
  let a: ArtifactHandle;
  beforeAll(async () => {
    a = await open({ permissions: { "full-access": "grant" } });
  });
  afterAll(() => a?.close());

  it("starts with the vault in memory and asks for nothing", async () => {
    await a.page.waitForSelector(".ob-layer");
    await a.page.getByRole("button", { name: "Set up Meridian" }).click();
    await untilText(a, ".ob-rows", "Keep the vault on this Mac");
    const rows = await text(a, ".ob-rows");
    expect(rows).toContain("In memory only");
    expect(rows).toContain("Claude asks you once");
    expect(a.prompts).toEqual([]);
    expect(await exists(path.join(a.home, APP))).toBe(false);
    await shot(a, "1-setup-in-memory");
  });

  it("asks for full access from the click, and moves the vault to its folder without leaving the step", async () => {
    await a.page.getByRole("button", { name: "Create local vault" }).click();
    await untilText(a, ".ob-rows", "In a folder on this Mac");
    expect(a.prompts).toEqual([{ kind: "desktop-permission", subject: "full-access", answer: "granted" }]);
    const rows = await text(a, ".ob-rows");
    expect(rows).toContain(`${APP}/vault/v2`);
    expect(rows).toContain("Protected by FileVault");
    expect(rows).not.toContain("Create local vault");
    expect(await text(a, ".ob-title")).toBe("Where your data is kept");
    expect((await fsp.stat(path.join(a.home, APP, "vault/v2"))).isDirectory()).toBe(true);
    await shot(a, "2-setup-on-this-mac");
  });

  it("keeps an import in that folder, and finds it again when the app is opened again", async () => {
    await a.page.keyboard.press("Escape");
    await a.page.keyboard.press("Control+o");
    await a.page.waitForSelector('[role="dialog"][aria-label="Import a Health export"]');
    await a.page.setInputFiles('input[type="file"]', zipPath);
    await a.page.waitForFunction(() => /imported/i.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 120_000 });
    const week = /Week \d+/.exec(await text(a, ".hud-right"))?.[0];
    expect(week).toBeDefined();
    expect(await text(a, ".hud-right")).not.toContain("No data yet");
    expect((await fsp.readdir(path.join(a.home, APP, "vault/v2"))).length).toBeGreaterThan(0);

    await a.reload();
    await a.page.waitForFunction(() => /imported/i.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 60_000 });
    // The week on screen is placed from the newest record, a moment after the vault answers.
    await untilText(a, ".hud-right", week!);
    expect(await text(a, ".hud-right")).not.toContain("No data yet");
    // The answer given once still stands: nothing was asked a second time, and no setup is offered over a vault with data.
    expect(a.prompts).toHaveLength(1);
    expect(await a.page.locator(".ob-layer").count()).toBe(0);

    await a.page.evaluate(() => (location.hash = "prefs"));
    await untilText(a, "#pf-vault", "In a folder on this Mac");
    const vault = await text(a, "#pf-vault");
    expect(vault).toContain("Protected by FileVault");
    expect(vault).toContain("1 snapshots kept");
    expect(vault).not.toContain("Create local vault");
    expect(vault).not.toContain("Create encrypted volume");
    await shot(a, "3-settings-filevault");
  });
});

describe("the installed app, with FileVault off", () => {
  let a: ArtifactHandle;
  beforeAll(async () => {
    a = await open({ permissions: { "full-access": "granted" }, childProcess: { env: { ARTIFACT_MOCK_FILEVAULT: "off" } } });
  });
  afterAll(() => a?.close());

  it("opens the vault folder at once when access was allowed before, and says it is not encrypted", async () => {
    await a.page.waitForSelector(".ob-layer");
    await a.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await a.page.evaluate(() => (location.hash = "prefs"));
    await untilText(a, "#pf-vault", "In a folder on this Mac");
    const vault = await text(a, "#pf-vault");
    expect(vault).toContain("Not encrypted");
    expect(vault).toContain("Turn on FileVault");
    expect(vault).toContain("Or encrypt only the vault");
    expect(a.prompts).toEqual([]);
    await shot(a, "4-settings-not-encrypted");
  });

  it("says nothing has changed when FileVault is still off", async () => {
    await a.page.getByRole("button", { name: "Check again" }).click();
    await untilText(a, "body", "FileVault is still off");
    expect(await text(a, "#pf-vault")).toContain("Not encrypted");
  });

  it("creates the encrypted volume while the vault is empty and keeps the vault inside it", async () => {
    await a.page.getByRole("button", { name: "Create encrypted volume" }).click();
    await untilText(a, "#pf-vault", "In an encrypted volume");
    const vault = await text(a, "#pf-vault");
    expect(vault).toContain(`${APP}/Volume/vault/v2`);
    expect(vault).not.toContain("Create encrypted volume");
    expect(vault).not.toContain("Turn on FileVault");
    expect(await exists(path.join(a.home, APP, "Vault.sparsebundle"))).toBe(true);
    // The volume was made by the system's own tool, named by its full path. (That its passphrase is never an argument is checked in tests/ui/disk-vault.test.ts, where the Keychain can be read.)
    expect(a.callsTo("desktop.childProcess.spawn").some((c) => c.args[0] === "/usr/bin/hdiutil" && JSON.stringify(c.args[1]).includes("create"))).toBe(true);
    await shot(a, "5-settings-volume");
  });
});

describe("the installed app, when full access is refused", () => {
  let a: ArtifactHandle;
  beforeAll(async () => {
    a = await open({ permissions: { "full-access": "deny" } });
  });
  afterAll(() => a?.close());

  it("leaves the vault in memory and says so", async () => {
    await a.page.waitForSelector(".ob-layer");
    await a.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await a.page.evaluate(() => (location.hash = "prefs"));
    await untilText(a, "#pf-vault", "Keep the vault on this Mac");
    await a.page.getByRole("button", { name: "Create local vault" }).click();
    await untilText(a, "#pf-vault", "Full access was refused");
    const vault = await text(a, "#pf-vault");
    expect(vault).toContain("In memory only");
    expect(vault).toContain("allow full access for Meridian in the Claude app's permissions");
    expect(vault).toContain("Create local vault");
    expect(a.prompts).toEqual([{ kind: "desktop-permission", subject: "full-access", answer: "denied" }]);
    expect(await exists(path.join(a.home, APP))).toBe(false);
    await shot(a, "6-settings-refused");
  });
});

describe("the installed app, with an import already held in memory", () => {
  let a: ArtifactHandle;
  beforeAll(async () => {
    a = await open({ permissions: { "full-access": "grant" } });
  });
  afterAll(() => a?.close());

  it("says what would be left behind before it asks, and asks only on the second press", async () => {
    await a.page.waitForSelector(".ob-layer");
    await a.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await a.page.keyboard.press("Control+o");
    await a.page.waitForSelector('[role="dialog"][aria-label="Import a Health export"]');
    await a.page.setInputFiles('input[type="file"]', zipPath);
    await a.page.waitForFunction(() => /imported/i.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 120_000 });
    await a.page.keyboard.press("Escape");
    await a.page.evaluate(() => (location.hash = "prefs"));
    await untilText(a, "#pf-vault", "Keep the vault on this Mac");
    expect(await text(a, "#pf-vault")).toContain("1 snapshots kept");

    await a.page.getByRole("button", { name: "Create local vault" }).click();
    await untilText(a, "#pf-vault", "is not moved");
    expect(a.prompts).toEqual([]);
    await shot(a, "7-settings-confirm");
    await a.page.getByRole("button", { name: "Keep the vault in memory" }).click();
    expect(await text(a, "#pf-vault")).not.toContain("is not moved");
    expect(a.prompts).toEqual([]);

    await a.page.getByRole("button", { name: "Create local vault" }).click();
    await a.page.getByRole("button", { name: "Create it without that data" }).click();
    await untilText(a, "#pf-vault", "In a folder on this Mac");
    expect(a.prompts).toEqual([{ kind: "desktop-permission", subject: "full-access", answer: "granted" }]);
    const vault = await text(a, "#pf-vault");
    expect(vault).toContain("0 snapshots kept");
    expect(vault).not.toContain("is not moved");
  });
});

describe("the installed app, with an export waiting in Downloads", () => {
  let a: ArtifactHandle;
  let home: string;
  beforeAll(async () => {
    home = path.join(dir, "home");
    await fsp.mkdir(path.join(home, "Downloads"), { recursive: true });
    await fsp.copyFile(zipPath, path.join(home, "Downloads", "export.zip"));
    a = await open({ permissions: { "full-access": "granted" } }, home);
  });
  afterAll(() => a?.close());

  it("finds it once it has stopped changing, says so, and imports nothing by itself", async () => {
    await a.page.waitForSelector(".ob-layer");
    await a.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await a.page.waitForSelector(".hud-found", { timeout: 30_000 });
    expect(a.desktop.state().notifications.map((n) => n.body.replace(/\s/g, " "))).toEqual([expect.stringMatching(/^New Health export found in Downloads \(.+\)\. Open Meridian to import it\.$/)]);
    expect(a.desktop.state().dock.badge).toBe("1");
    expect(await text(a, ".hud-right")).toContain("No data yet");
    await shot(a, "8-export-found-top-bar");
  });

  it("offers it on the import screen and imports it on the press, leaving the file where it is", async () => {
    await a.page.locator(".hud-found").click();
    await untilText(a, ".import-found", "A new export is in Downloads");
    expect(await text(a, ".import-found")).toContain("export.zip");
    await shot(a, "9-export-found-card");
    await a.page.getByRole("button", { name: "Import it" }).click();
    await a.page.waitForFunction(() => /imported/i.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 120_000 });
    expect(await a.page.locator(".import-found").count()).toBe(0);
    expect(await a.page.locator(".hud-found").count()).toBe(0);
    expect(a.desktop.state().dock.badge).toBe("");
    expect(await exists(path.join(home, "Downloads", "export.zip"))).toBe(true);
    expect(await exists(path.join(home, ".Trash"))).toBe(false);
  });

  it("recognises the same archive under another name and does not import it twice", async () => {
    await a.page.keyboard.press("Escape");
    await fsp.copyFile(zipPath, path.join(home, "Downloads", "export 2.zip"));
    const later = Date.now() / 1000 + 3600;
    await fsp.utimes(path.join(home, "Downloads", "export 2.zip"), later, later);
    await a.page.keyboard.press("Control+k");
    await a.page.locator('[role="combobox"]').fill("latest export");
    await untilText(a, '[role="option"][aria-selected="true"]', "Import the latest export from Downloads");
    await a.page.locator('[role="combobox"]').press("Enter");
    await untilText(a, ".import-found", "This export is already in your vault");
    expect(await text(a, ".import-found")).toMatch(/export 2\.zip is the same archive that was imported .+\. Nothing was changed\./);
    expect(a.callsTo("desktop.childProcess.spawn").some((c) => c.args[0] === "/usr/bin/shasum")).toBe(true);
    await shot(a, "10-export-already");
    await a.page.locator(".import-found").getByRole("button", { name: "Close" }).click();
    expect(await a.page.locator(".import-found").count()).toBe(0);
    await a.page.keyboard.press("Control+i");
    await untilText(a, ".import-found", "This export is already in your vault");
    await a.page.evaluate(() => (location.hash = "prefs"));
    await a.page.keyboard.press("Escape");
    await untilText(a, "#pf-vault", "1 snapshots kept");
  });
});

describe("the installed app, backing up and restoring", () => {
  let a: ArtifactHandle;
  let week: string;
  let image: string;
  const folder = () => path.join(a.home, "Documents/Meridian Backups");
  const imagesIn = async (dir: string) => (await fsp.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".dmg"));
  const spawnedArguments = () => a.callsTo("desktop.childProcess.spawn").map((c) => [c.args[0] as string, c.args[1] as string[]] as const);
  beforeAll(async () => {
    a = await open({ permissions: { "full-access": "granted" } });
  });
  afterAll(() => a?.close());

  it("backs the vault up from the keyboard into an encrypted image, and lists it", async () => {
    await a.page.waitForSelector(".ob-layer");
    await a.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await a.page.keyboard.press("Control+o");
    await a.page.waitForSelector('[role="dialog"][aria-label="Import a Health export"]');
    await a.page.setInputFiles('input[type="file"]', zipPath);
    await a.page.waitForFunction(() => /imported/i.test((document.querySelector(".hud-right") as HTMLElement | null)?.innerText ?? ""), undefined, { timeout: 120_000 });
    await a.page.keyboard.press("Escape");
    week = /Week \d+/.exec(await text(a, ".hud-right"))![0];

    await a.page.keyboard.press("Control+Shift+b");
    await untilText(a, "#pf-backups", "Backed up");
    const images = await imagesIn(folder());
    expect(images).toHaveLength(1);
    expect(images[0]).toMatch(/^meridian-\d{8}-\d{6}\.dmg$/);
    image = images[0]!;
    await untilText(a, ".pf-backup-list", image);
    const create = spawnedArguments().find(([program, args]) => program === "/usr/bin/hdiutil" && args[0] === "create" && args.includes("-srcfolder"));
    expect(create?.[1]).toEqual(expect.arrayContaining(["-encryption", "AES-256", "-stdinpass"]));
    // The unsealed copy the core wrote is gone once the image has been checked.
    expect(await fsp.readdir(path.join(a.home, APP, "backups"))).toEqual([]);
    await a.page.locator(".pf-backup-list").scrollIntoViewIfNeeded();
    await shot(a, "11-settings-backed-up");
  });

  it("shows the passphrase only when asked, and never hands it to a command as an argument", async () => {
    expect(await a.page.locator(".pf-secret").count()).toBe(0);
    await a.page.getByRole("button", { name: "Show passphrase" }).click();
    await a.page.waitForSelector(".pf-secret");
    const pass = await text(a, ".pf-secret");
    expect(pass).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await a.page.getByRole("button", { name: "Hide" }).click();
    expect(await a.page.locator(".pf-secret").count()).toBe(0);
    expect(spawnedArguments().some(([, args]) => args.some((x) => x.includes(pass)))).toBe(false);
  });

  it("restores the backup onto a clean install, after asking", async () => {
    // A clean install: the vault folder is gone; the backup folder and the Keychain are still there.
    await fsp.rm(path.join(a.home, APP, "vault"), { recursive: true, force: true });
    await a.reload();
    await untilText(a, ".hud-right", "No data yet");
    await a.page.waitForTimeout(600);
    if (await a.page.locator(".ob-layer").count()) await a.page.locator('.ob-layer [aria-label="Skip setup"]').click();
    await a.page.evaluate(() => (location.hash = "prefs"));
    await untilText(a, ".pf-backup-list", image);
    expect(await text(a, "#pf-vault")).toContain("0 snapshots kept");

    await a.page.getByRole("button", { name: "Restore…" }).click();
    await untilText(a, "#pf-backups", "The vault is empty, so nothing is replaced.");
    expect(await text(a, "#pf-vault")).toContain("0 snapshots kept");
    await a.page.locator(".pf-disk-confirm").scrollIntoViewIfNeeded();
    await shot(a, "12-restore-question");

    await a.page.getByRole("button", { name: "Restore this backup" }).click();
    await untilText(a, "#pf-backups", "Restored the backup");
    expect(await text(a, "#pf-backups")).toMatch(/The vault holds 1 snapshot; the latest was imported /);
    await untilText(a, "#pf-vault", "1 snapshots kept");
    await untilText(a, ".hud-right", week);
    expect(await text(a, ".hud-right")).not.toContain("No data yet");
    // An empty vault had nothing to back up first, and the opened image was closed again.
    expect(await imagesIn(folder())).toEqual([image]);
    expect(await fsp.readdir(path.join(a.home, APP, "backups"))).toEqual([]);
    await shot(a, "13-restored");
  });
});

describe("along the way", () => {
  it("logged no errors, and the stand-in reported no fault of its own", () => {
    expect(problems).toEqual([]);
  });
});
