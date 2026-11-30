/**
 * Exports that arrive in Downloads (src/app/downloads.ts and import/found-rules.ts), under
 * Node against the stand-in Mac of tests/platform/fake-mac.ts: its Downloads is a real
 * temporary folder, `shasum` really digests the file, and what is shown in Finder, notified
 * and badged is recorded. The core is the mock, told to say it is the real one.
 */
import { createHash } from "node:crypto";
import * as nfs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeridianCore } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { core, startProblem, switchCore } from "@/app/core";
import { resetDisk, setDiskDeps, startOwnVault } from "@/app/disk-vault";
import { dismissFound, dismissNothing, downloadsWatched, foundExport, importFound, importLatest, nothingInDownloads, showFound, watchDownloads, type FoundInDownloads } from "@/app/downloads";
import { fileWords, foundWords, nothingWords } from "@/app/import/found-rules";
import { closeImport, importOpen, importView, resetImportState } from "@/app/import/state";
import { openOwnVault, setVaultStarters } from "@/app/vaults";
import { fakeMac, type FakeMac } from "../platform/fake-mac";

let mac: FakeMac | null = null;
let stop: (() => void) | null = null;
const shown: string[] = [];
const badges: string[] = [];

/** The mock core, saying it is the person's own. `digest` puts an archive of that digest among its imports. */
function ownCore(o: { empty?: boolean; digest?: string } = {}): MeridianCore {
  const base = createMockMeridian({ empty: o.empty ?? false, latencyMs: 0, timeScale: 0 });
  const info = async () => {
    const i = await base.vault.info();
    return o.digest ? { ...i, snapshots: i.snapshots.map((s, k) => (k === 0 ? { ...s, archiveDigest: o.digest! } : s)) } : i;
  };
  return { ...base, mode: "real", vault: { ...base.vault, info } };
}

/** A stand-in Mac with the vault on disk and Downloads watched every few milliseconds. */
async function setUp(o: { core?: () => MeridianCore; access?: "granted" | "prompt" } = {}): Promise<FakeMac> {
  const m = (mac = await fakeMac({ access: o.access ?? "granted" }));
  const desktop = m.desktop as unknown as Record<string, unknown>;
  desktop.notification = { show: async (n: { body: string }) => void shown.push(n.body) };
  desktop.app = { dock: { setBadge: async (t: string) => (badges.push(t), true) } };
  await nfs.mkdir(`${m.home}/Downloads`);
  setDiskDeps({ openDesktop: async () => m.desktop, createCore: async () => (o.core ?? (() => ownCore({ empty: true })))() });
  setVaultStarters({ own: startOwnVault });
  stop = watchDownloads({ intervalMs: 10, settleMs: 0 });
  expect(await openOwnVault()).toBe(true);
  return m;
}

/** Puts an export in Downloads, last changed at `at` (UTC seconds), and returns its SHA-256. */
async function arrive(m: FakeMac, at: number, name = "export.zip", content = `export ${at}`): Promise<string> {
  const path = `${m.home}/Downloads/${name}`;
  // Written under another name and moved into place, so the watcher never sees it half-made with the wrong time.
  const partial = `${m.home}/Downloads/.arriving-${name}`;
  await nfs.writeFile(partial, content);
  await nfs.utimes(partial, at, at);
  await nfs.rename(partial, path);
  return createHash("sha256").update(content).digest("hex");
}

const found = () => vi.waitFor(() => expect(foundExport.value?.state).toBe("new"), { timeout: 2000, interval: 10 });
const settled = () => vi.waitFor(() => expect(importView.value.state).not.toBe("importing"), { timeout: 5000, interval: 10 });

afterEach(async () => {
  stop?.();
  stop = null;
  setVaultStarters(null);
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
  startProblem.value = null;
  resetImportState();
  resetDisk();
  showFound(null);
  shown.length = 0;
  badges.length = 0;
  await mac?.cleanup();
  mac = null;
});

describe("watching Downloads", () => {
  it("does not look while the vault is in memory", async () => {
    const m = await setUp({ access: "prompt" });
    await arrive(m, 2_000_000_000);
    await new Promise((r) => setTimeout(r, 60));
    expect(downloadsWatched.value).toBe(false);
    expect(foundExport.value).toBeNull();
  });

  it("offers a new export once, with a notification and a badge, and imports nothing by itself", async () => {
    const m = await setUp();
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    await arrive(m, 1_900_000_000);
    await found();
    expect(foundExport.value!.file).toMatchObject({ name: "export.zip", path: `${m.home}/Downloads/export.zip`, modifiedAt: 1_900_000_000 });
    expect(shown).toHaveLength(1);
    // Sizes and times are written with spaces that do not break, which \s matches.
    expect(shown[0]).toMatch(/^New Health export found in Downloads \(\d+\sB\)\. Open Meridian to import it\.$/);
    expect(badges).toEqual(["1"]);
    await new Promise((r) => setTimeout(r, 60));
    expect(shown).toHaveLength(1);
    expect(importView.value.state).toBe("idle");
    expect(importOpen.value).toBe(false);
  });

  it("ignores files that are not exports and exports older than the last import", async () => {
    const m = await setUp({ core: () => ownCore() });
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    const last = (await core.value!.vault.info()).snapshots.reduce((t, s) => Math.max(t, s.importedAt), 0);
    await arrive(m, last - 3600);
    await arrive(m, last + 3600, "holiday.zip");
    await arrive(m, last + 3600, "export.zip.download");
    await new Promise((r) => setTimeout(r, 80));
    expect(foundExport.value).toBeNull();
    await arrive(m, last + 3600, "export 2.zip");
    await found();
    expect(foundExport.value!.file.name).toBe("export 2.zip");
  });

  it("puts the offer away on Not now, clears the badge, and does not offer the same file again", async () => {
    const m = await setUp();
    await arrive(m, 1_900_000_000);
    await found();
    dismissFound();
    expect(foundExport.value).toBeNull();
    expect(badges).toEqual(["1", ""]);
    await new Promise((r) => setTimeout(r, 60));
    expect(foundExport.value).toBeNull();
  });

  it("stops and forgets the offer when another vault takes over", async () => {
    const m = await setUp();
    await arrive(m, 1_900_000_000);
    await found();
    await switchCore(async () => createMockMeridian({ latencyMs: 0, timeScale: 0 }));
    expect(foundExport.value).toBeNull();
    expect(downloadsWatched.value).toBe(false);
  });
});

describe("importing the export that was found", () => {
  it("reads it and starts the import through the usual path", async () => {
    const m = await setUp();
    await arrive(m, 1_900_000_000);
    await found();
    await importFound();
    expect(foundExport.value).toBeNull();
    expect(importOpen.value).toBe(true);
    expect(importView.value.fileName).toBe("export.zip");
    await settled();
    expect(importView.value.state).toBe("done");
    expect(importView.value.receipt?.outcome).toBe("published");
    expect(badges[badges.length - 1]).toBe("");
    expect(m.trashed).toEqual([]);
  });

  it("does not read an archive that is already in the vault, and says when it was imported", async () => {
    const content = "the same archive as before";
    const digest = createHash("sha256").update(content).digest("hex");
    const m = await setUp({ core: () => ownCore({ digest }) });
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    const info = await core.value!.vault.info();
    const last = info.snapshots.reduce((t, s) => Math.max(t, s.importedAt), 0);
    await arrive(m, last + 60, "export.zip", content);
    await found();
    await importFound();
    expect(foundExport.value).toMatchObject({ state: "already", importedAt: info.snapshots[0]!.importedAt });
    expect(importView.value.state).toBe("idle");
    expect(importOpen.value).toBe(false);
    expect(m.spawned.some((s) => s.program === "/usr/bin/shasum" && s.args[2] === `${m.home}/Downloads/export.zip`)).toBe(true);
    expect(badges[badges.length - 1]).toBe("");
  });

  it("shows an export that is too large in Finder instead, to be dropped on the window", async () => {
    const m = await setUp();
    await arrive(m, 1_900_000_000);
    await found();
    const fs = m.desktop.fs as unknown as { readFile: (p: string) => Promise<Uint8Array> };
    fs.readFile = async () => {
      throw new Error("EFBIG: file is larger than the read limit");
    };
    await importFound();
    expect(foundExport.value?.state).toBe("too_big");
    expect(m.revealed).toEqual([`${m.home}/Downloads/export.zip`]);
    expect(importView.value.state).toBe("idle");
  });

  it("says what the system said when the file cannot be read, and can be tried again", async () => {
    const m = await setUp();
    await arrive(m, 1_900_000_000);
    await found();
    const fs = m.desktop.fs as unknown as { readFile: (p: string) => Promise<Uint8Array> };
    const real = fs.readFile;
    fs.readFile = async () => {
      throw new Error("EBUSY: resource busy or locked");
    };
    await importFound();
    expect(foundExport.value).toMatchObject({ state: "failed", problem: "The system said: resource busy or locked" });
    fs.readFile = real;
    await importFound();
    expect(foundExport.value).toBeNull();
    await settled();
    expect(importView.value.state).toBe("done");
  });
});

describe("Import the latest export from Downloads", () => {
  it("looks now and imports the newest one", async () => {
    const m = await setUp();
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    stop?.();
    stop = watchDownloads({ intervalMs: 60_000, settleMs: 60_000 });
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    await arrive(m, 1_900_000_000, "export.zip");
    await arrive(m, 1_900_000_500, "export 2.zip");
    expect(await importLatest()).toBe("importing");
    expect(importView.value.fileName).toBe("export 2.zip");
    await settled();
    expect(importView.value.state).toBe("done");
  });

  it("opens the import screen and says so when there is nothing new", async () => {
    await setUp();
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    expect(await importLatest()).toBe("none");
    expect(importOpen.value).toBe(true);
    expect(importView.value.state).toBe("idle");
    expect(nothingInDownloads.value).toEqual({ since: 0 });
    dismissNothing();
    expect(nothingInDownloads.value).toBeNull();
  });

  it("drops the note that there was nothing new when the import screen closes or an export arrives", async () => {
    const m = await setUp();
    await vi.waitFor(() => expect(downloadsWatched.value).toBe(true));
    await importLatest();
    expect(nothingInDownloads.value).not.toBeNull();
    closeImport();
    expect(nothingInDownloads.value).toBeNull();
    await importLatest();
    expect(nothingInDownloads.value).not.toBeNull();
    await arrive(m, 1_900_000_000);
    await vi.waitFor(() => expect(foundExport.value?.state).toBe("new"));
    expect(nothingInDownloads.value).toBeNull();
  });

  it("only opens the import screen where Downloads is not watched", async () => {
    expect(await importLatest()).toBe("unavailable");
    expect(importOpen.value).toBe(true);
  });
});

describe("the offer in words", () => {
  const file = { path: "~/Downloads/export.zip", name: "export.zip", bytes: 612_400_000, modifiedAt: 1_796_029_200 };
  const of = (state: FoundInDownloads["state"], more: Partial<FoundInDownloads> = {}): FoundInDownloads => ({ file, state, problem: null, ...more });

  it("names the file, its size and when it changed", () => {
    expect(fileWords(of("new"), "Australia/Sydney")).toMatch(/^export\.zip · 584\sMB · changed Mon 30 Nov, 8:00\spm$/);
    const w = foundWords(of("new"), "Australia/Sydney");
    expect(w).toMatchObject({ title: "A new export is in Downloads", primary: "Import it", busy: false, secondary: "Not now" });
  });

  it("holds the button while it checks and reads", () => {
    expect(foundWords(of("checking"), "UTC")).toMatchObject({ busy: true, secondary: null, detail: "Checking whether this export has been imported before." });
    expect(foundWords(of("reading"), "UTC")).toMatchObject({ busy: true, secondary: null, detail: "Reading the export from Downloads." });
  });

  it("says when the same archive was imported, and offers nothing more to do", () => {
    const w = foundWords(of("already", { importedAt: 1_796_029_200 }), "UTC");
    expect(w.title).toBe("This export is already in your vault");
    expect(w.detail).toMatch(/^export\.zip is the same archive that was imported Mon 30 Nov, 9:00\sam\. Nothing was changed\.$/);
    expect(foundWords(of("already"), "UTC").detail).toBe("export.zip is the same archive that was imported before. Nothing was changed.");
    expect(w.primary).toBeNull();
    expect(w.secondary).toBe("Close");
  });

  it("says what it looks for when there is nothing new", () => {
    expect(nothingWords(0, "UTC")).toEqual({ title: "There is no new export in Downloads", detail: "Meridian looks for a ZIP named like export.zip in your Downloads folder. You can also drop a file on this window." });
    expect(nothingWords(1_796_029_200, "Australia/Sydney").detail).toMatch(/named like export\.zip that changed after your last import \(Mon 30 Nov, 8:00\spm\)\. You can also drop a file on this window\.$/);
  });

  it("sends a file that is too large to Finder, and passes on why a read failed", () => {
    expect(foundWords(of("too_big"), "UTC")).toMatchObject({ primary: "Show it in Finder again", secondary: "Close" });
    expect(foundWords(of("failed", { problem: "The system said: resource busy" }), "UTC")).toMatchObject({ detail: "The system said: resource busy", primary: "Try again" });
    expect(foundWords(of("failed"), "UTC").detail).toBe("Try again, or drop the file on this window.");
  });
});
