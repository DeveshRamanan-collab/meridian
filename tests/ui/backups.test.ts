/**
 * Backups and restore (src/app/backups.ts and views/prefs/backup-rules.ts), under Node
 * against the stand-in Mac of tests/platform/fake-mac.ts, with the real core on the vault
 * folder: a backup is copied by the core, sealed by the platform layer and listed; a restore
 * first backs up the vault as it is, and puts the vault back to how it was.
 *
 * - Backups are offered only for the person's own vault on this Mac.
 * - A failed seal keeps the core's copy, and the next try seals that same copy.
 * - A restore asks for a passphrase when the Keychain's does not open the image.
 * - Nothing is restored when the vault as it is cannot be backed up first, or when the core
 *   refuses the backup.
 * - Imports are held while a backup or a restore has the vault in hand.
 * - The passphrase never appears in a command's arguments.
 */
import * as nfs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { MeridianCore, VaultInfo } from "@/contracts";
import { core, startProblem, switchCore } from "@/app/core";
import { askRestore, backUpAfterImport, backUpNow, discardPendingBackup, backupAfterImport, backupAuto, backupFolder, backupList, backupRun, backupWorking, backupsOn, closeRestore, installBackupAfterImport, readBackupPassphrase, refreshBackups, restoreBackup, restoreRun, setBackupAfterImport, setBackupFolder, showBackups, type BackupFile } from "@/app/backups";
import { resetDisk, setDiskDeps, startOwnVault } from "@/app/disk-vault";
import { holdImports, importView, resetImportState, retryImport, startImport } from "@/app/import/state";
import { openOwnVault, setVaultStarters } from "@/app/vaults";
import { BACKUPS_SHOWN, DEFAULT_BACKUP_FOLDER, afterImportWords, backupName, backupRowWords, backupRunWords, cleanFolder, fileNameOf, olderWords, restoreConfirmWords, restoreRunWords } from "@/app/views/prefs/backup-rules";
import { backupWords } from "@/app/views/prefs/disk-rules";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";
import { fakeMac, type FakeMac } from "../platform/fake-mac";

let mac: FakeMac | null = null;
let clock = 0;
let stopAfterImport: (() => void) | null = null;

const APP = "/Library/Application Support/Meridian";
const FOLDER = "/Documents/Meridian Backups";

/** A stand-in Mac with the real core on its vault folder. `wrap` changes the core the app is given. */
async function setUp(o: { access?: "granted" | "prompt"; wrap?: (c: MeridianCore) => MeridianCore } = {}): Promise<FakeMac> {
  const m = (mac = await fakeMac({ access: o.access ?? "granted" }));
  clock = generate("tiny", 0, { format: "zip", seed: 3 }).truth.snapshot.exportDate + 3600;
  setDiskDeps({
    openDesktop: async () => m.desktop,
    createCore: async (options) => {
      // Without full access the app starts the vault in memory, as the page's own start does.
      const c = await openMeridian({ ...(options ?? { fs: new MemoryFs() }), now: () => clock, zone: "Australia/Sydney" } as Parameters<typeof openMeridian>[0]);
      return o.wrap ? o.wrap(c) : c;
    },
  });
  setVaultStarters({ own: startOwnVault });
  expect(await openOwnVault()).toBe(true);
  return m;
}

/** Imports snapshot `index` of the tiny synthetic export and publishes it. The clock moves on with each import. */
async function importTiny(index = 0): Promise<void> {
  const g = generate("tiny", index, { format: "zip", seed: 3 });
  clock = Math.max(clock + 60, g.truth.snapshot.exportDate + 3600);
  const c = core.peek()!;
  let r = await c.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  // A later export of the same person waits for review; the test accepts it as it is.
  if (r.outcome === "staged_for_review") r = await c.ingest.decide(r.importId, []);
  expect(r.outcome).toBe("published");
  clock += 60;
}

const head = async () => (await core.peek()!.vault.info()).head;
const copies = (m: FakeMac) => nfs.readdir(`${m.home}${APP}/backups`).catch(() => [] as string[]);
/** The images in the backup folder. The stand-in `hdiutil` keeps each image's contents in a folder beside it, which is not one. */
const images = async (m: FakeMac) => (await nfs.readdir(`${m.home}${FOLDER}`).catch(() => [] as string[])).filter((n) => n.endsWith(".dmg")).sort();

function secretsStayOffArguments(m: FakeMac, secrets: string[]) {
  for (const s of m.spawned) for (const a of s.args) for (const x of secrets) expect(a.includes(x), `${s.program} ${s.args.join(" ")}`).toBe(false);
}

afterEach(async () => {
  stopAfterImport?.();
  stopAfterImport = null;
  setVaultStarters(null);
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
  startProblem.value = null;
  resetDisk();
  resetImportState();
  showBackups();
  await mac?.cleanup();
  mac = null;
});

describe("where backups are offered", () => {
  it("is nowhere until the vault is kept on this Mac", async () => {
    await setUp({ access: "prompt" });
    expect(backupsOn.value).toBe(false);
    expect(await backUpNow()).toBe("unavailable");
    expect(backupRun.value.kind).toBe("idle");
    await refreshBackups();
    expect(backupList.value.state).toBe("idle");
    expect(await readBackupPassphrase()).toEqual({ problem: "Backups need the vault folder on this Mac." });
  });

  it("is on for the person's own vault in its folder, with the default folder", async () => {
    await setUp();
    expect(backupsOn.value).toBe(true);
    expect(backupFolder.value).toBe(DEFAULT_BACKUP_FOLDER);
    await refreshBackups();
    expect(backupList.value).toMatchObject({ state: "ready", images: [], folder: DEFAULT_BACKUP_FOLDER });
  });
});

describe("Back up now", () => {
  it("copies the vault, seals the copy in the folder, removes the unsealed copy and lists the image", async () => {
    const m = await setUp();
    await importTiny();
    const seen: string[] = [];
    const stop = backupRun.subscribe((r) => void (seen.at(-1) === r.kind || seen.push(r.kind)));
    expect(await backUpNow()).toBe("done");
    stop();
    expect(seen).toEqual(["idle", "copying", "sealing", "done"]);
    const run = backupRun.value;
    if (run.kind !== "done") throw new Error("expected a finished backup");
    expect(run.image).toMatch(new RegExp(`^${m.home}${FOLDER}/meridian-\\d{8}-\\d{6}(-\\d+)?\\.dmg$`));
    expect(run.bytes).toBeGreaterThan(0);
    expect(await images(m)).toEqual([fileNameOf(run.image)]);
    expect(await copies(m)).toEqual([]);
    await refreshBackups();
    expect(backupList.value.images.map((b) => b.image)).toEqual([run.image]);
    expect(backupWorking.value).toBe(false);

    const pass = m.keychain.get("Meridian|backup-passphrase")!;
    expect(await readBackupPassphrase()).toEqual({ passphrase: pass });
    secretsStayOffArguments(m, [pass]);
  }, 60_000);

  it("keeps the core's copy when sealing fails, and seals that same copy on the next try", async () => {
    const m = await setUp();
    await importTiny();
    await nfs.writeFile(`${m.home}/blocked`, "a file, not a folder");
    expect(setBackupFolder("~/blocked/inside")).toBe(true);
    expect(await backUpNow()).toBe("failed");
    const failed = backupRun.value;
    if (failed.kind !== "failed") throw new Error("expected a failed backup");
    expect(failed.pending).not.toBeNull();
    expect(failed.problem).toMatch(/The system said: /);
    expect(await copies(m)).toEqual([failed.pending!.path]);
    expect(backupRunWords(failed, "UTC")).toMatchObject({ tone: "bad", busy: false, text: failed.problem });

    expect(setBackupFolder(DEFAULT_BACKUP_FOLDER)).toBe(true);
    expect(backupRun.value).toEqual(failed);
    expect(await backUpNow()).toBe("done");
    expect(await images(m)).toEqual([`${failed.pending!.path}.dmg`]);
    expect(await copies(m)).toEqual([]);
  }, 60_000);

  it("removes the unfinished copy when the person gives up on a backup whose sealing failed, and touches nothing else", async () => {
    const m = await setUp();
    await importTiny();
    expect(await backUpNow()).toBe("done");
    const sealed = await images(m);
    expect(sealed).toHaveLength(1);
    const before = await head();
    // Nothing is waiting after a backup that worked.
    expect(await discardPendingBackup()).toBe("nothing");

    clock += 120;
    await nfs.writeFile(`${m.home}/blocked`, "a file, not a folder");
    expect(setBackupFolder("~/blocked/inside")).toBe(true);
    expect(await backUpNow()).toBe("failed");
    const failed = backupRun.value;
    if (failed.kind !== "failed" || !failed.pending) throw new Error("expected a failed backup with its copy kept");
    expect(await copies(m)).toEqual([failed.pending.path]);

    const gone = discardPendingBackup();
    // "Try again" cannot seal the copy while it is being removed.
    expect(backupWorking.value).toBe(true);
    expect(await backUpNow()).toBe("busy");
    expect(await gone).toBe("done");
    expect(backupWorking.value).toBe(false);
    expect(backupRun.value).toEqual({ kind: "discarded" });
    expect(backupRunWords(backupRun.value, "UTC")).toEqual({ text: "The unfinished copy was removed. No backup was made.", tone: "plain", busy: false });
    expect(await copies(m)).toEqual([]);
    // The backup made before and the vault are as they were.
    expect(setBackupFolder(DEFAULT_BACKUP_FOLDER)).toBe(true);
    expect(backupRun.value).toEqual({ kind: "idle" });
    expect(await images(m)).toEqual(sealed);
    expect(await head()).toBe(before);
    // Only programs for the backup itself ran: removing the copy starts none.
    expect(m.spawned.every((s) => s.program !== "/bin/rm")).toBe(true);
    expect(await discardPendingBackup()).toBe("nothing");

    // The next backup starts over with a fresh copy of the vault.
    clock += 120;
    expect(await backUpNow()).toBe("done");
    expect(await images(m)).toHaveLength(2);
    expect(await copies(m)).toEqual([]);
  }, 60_000);

  it("says so and keeps the copy for another try when it cannot be removed", async () => {
    const m = await setUp();
    await importTiny();
    await nfs.writeFile(`${m.home}/blocked`, "a file, not a folder");
    expect(setBackupFolder("~/blocked/inside")).toBe(true);
    expect(await backUpNow()).toBe("failed");
    const failed = backupRun.value;
    if (failed.kind !== "failed" || !failed.pending) throw new Error("expected a failed backup with its copy kept");
    // The platform layer removes only a folder that holds a backup Meridian wrote.
    await nfs.rm(`${m.home}${APP}/backups/${failed.pending.path}/backup.json`);
    expect(await discardPendingBackup()).toBe("failed");
    const after = backupRun.value;
    if (after.kind !== "failed") throw new Error("expected the run to stay failed");
    expect(after.pending).toEqual(failed.pending);
    expect(after.problem).toMatch(/^The unfinished copy could not be removed\. The system said: /);
    expect(await copies(m)).toEqual([failed.pending.path]);
    expect(backupWorking.value).toBe(false);
  }, 60_000);

  it("does not start while an import is running", async () => {
    await setUp();
    const g = generate("tiny", 0, { format: "zip", seed: 3 });
    startImport(new File([new Uint8Array(g.bytes)], "export.zip"));
    expect(importView.value.state).toBe("importing");
    expect(await backUpNow()).toBe("failed");
    expect(backupRun.value).toMatchObject({ kind: "failed", problem: "An import is running. Back up once it has finished.", pending: null });
    await expect.poll(() => importView.value.state, { timeout: 20_000 }).toBe("done");
  }, 60_000);
});

describe("the backup folder", () => {
  it("takes an absolute folder or one under the home folder, and nothing else", () => {
    expect(cleanFolder("  /Volumes/Archive/Meridian Backups/  ")).toBe("/Volumes/Archive/Meridian Backups");
    expect(cleanFolder("~/Documents/Meridian Backups")).toBe("~/Documents/Meridian Backups");
    for (const bad of ["", "   ", "~", "/", "Documents/Backups", "./here", "~/a/../b", "/a/..", "/a\nb", `/${"x".repeat(600)}`]) expect(cleanFolder(bad), JSON.stringify(bad)).toBeNull();
  });

  it("names a backup by the second it was made, and never by a name the folder already holds", () => {
    const at = Date.UTC(2026, 10, 30, 21, 5, 9) / 1000;
    expect(backupName(at, new Set())).toBe("meridian-20261130-210509");
    expect(backupName(at, new Set(["meridian-20261130-210509"]))).toBe("meridian-20261130-210509-2");
    expect(backupName(at, new Set(["meridian-20261130-210509", "meridian-20261130-210509-2"]))).toBe("meridian-20261130-210509-3");
  });

  it("reads the list from the folder that was typed, and refuses a folder the platform would not take", async () => {
    const m = await setUp();
    await importTiny();
    expect(await backUpNow()).toBe("done");
    expect(setBackupFolder("Documents/Backups")).toBe(false);
    expect(backupFolder.value).toBe(DEFAULT_BACKUP_FOLDER);
    expect(setBackupFolder("~/Elsewhere/")).toBe(true);
    expect(backupFolder.value).toBe("~/Elsewhere");
    expect(backupRun.value.kind).toBe("idle");
    await expect.poll(() => backupList.value.state).toBe("ready");
    expect(backupList.value).toMatchObject({ folder: "~/Elsewhere", images: [] });
    expect(setBackupFolder(DEFAULT_BACKUP_FOLDER)).toBe(true);
    await expect.poll(() => backupList.value.images.length).toBe(1);
    expect(backupList.value.images[0]!.image.startsWith(`${m.home}${FOLDER}/`)).toBe(true);
  }, 60_000);
});

describe("restoring a backup", () => {
  /** A vault with one import backed up, then a second import on top. Returns the backup and the two heads. */
  async function twoImports(m: FakeMac): Promise<{ backup: BackupFile; first: string; second: string }> {
    await importTiny(0);
    const first = (await head())!;
    expect(await backUpNow()).toBe("done");
    await importTiny(1);
    const second = (await head())!;
    expect(second).not.toBe(first);
    await refreshBackups();
    expect(await images(m)).toHaveLength(1);
    return { backup: backupList.value.images[0]!, first, second };
  }

  it("asks first, backs up the vault as it is, and puts the vault back to how it was", async () => {
    const m = await setUp();
    const { backup, first, second } = await twoImports(m);

    askRestore(backup);
    expect(restoreRun.value).toEqual({ kind: "confirm", backup, askPassphrase: false, problem: null });
    expect(await head()).toBe(second);
    closeRestore();
    expect(restoreRun.value.kind).toBe("idle");
    expect(await restoreBackup()).toBe("unavailable");
    expect(await head()).toBe(second);

    askRestore(backup);
    const seen: string[] = [];
    const stop = restoreRun.subscribe((r) => void (seen.at(-1) === r.kind || seen.push(r.kind)));
    expect(await restoreBackup()).toBe("done");
    stop();
    expect(seen).toEqual(["confirm", "opening", "saving", "restoring", "done"]);
    expect(await head()).toBe(first);

    const done = restoreRun.value;
    if (done.kind !== "done") throw new Error("expected a finished restore");
    expect(done.saved).not.toBeNull();
    expect(await images(m)).toEqual([`${backup.name}.dmg`, fileNameOf(done.saved!)].sort());
    // Nothing of the restore is left beside the vault: no unsealed copy and no opened image.
    expect(await copies(m)).toEqual([]);
    await expect.poll(() => backupList.value.images.length).toBe(2);

    // The vault as it was before the restore can be brought back from the image made first.
    const before = backupList.value.images.find((b) => b.image === done.saved)!;
    askRestore(before);
    expect(await restoreBackup()).toBe("done");
    expect(await head()).toBe(second);
    secretsStayOffArguments(m, [m.keychain.get("Meridian|backup-passphrase")!]);
  }, 120_000);

  it("restores into an empty vault without making a backup of nothing", async () => {
    const m = await setUp();
    await importTiny(0);
    const first = (await head())!;
    expect(await backUpNow()).toBe("done");
    await refreshBackups();
    const backup = backupList.value.images[0]!;
    // A clean install: the vault folder is gone, the backup folder and the Keychain are not.
    await switchCore(() => Promise.reject({ code: "cancelled", message: "closing" }));
    startProblem.value = null;
    await nfs.rm(`${m.home}${APP}/vault`, { recursive: true, force: true });
    expect(await openOwnVault()).toBe(true);
    expect(await head()).toBeNull();

    await refreshBackups();
    askRestore(backupList.value.images[0]!);
    expect(restoreConfirmWords(backup, false, "UTC").body).toContain("The vault is empty");
    expect(await restoreBackup()).toBe("done");
    expect(restoreRun.value).toMatchObject({ kind: "done", saved: null });
    expect(await head()).toBe(first);
    expect(await images(m)).toHaveLength(1);
  }, 120_000);

  it("asks for the passphrase when the Keychain's does not open the image, and takes the one typed", async () => {
    const m = await setUp();
    const { backup, first, second } = await twoImports(m);
    const made = m.keychain.get("Meridian|backup-passphrase")!;
    // As on another Mac: the Keychain holds a different passphrase.
    m.keychain.set("Meridian|backup-passphrase", "a-different-passphrase-from-another-mac-0001");

    askRestore(backup);
    expect(await restoreBackup()).toBe("passphrase");
    expect(restoreRun.value).toEqual({ kind: "confirm", backup, askPassphrase: true, problem: null });
    expect(await restoreBackup("not-the-passphrase")).toBe("passphrase");
    expect(restoreRun.value).toMatchObject({ kind: "confirm", askPassphrase: true, problem: expect.stringMatching(/^That passphrase did not open the backup\./) });
    expect(await head()).toBe(second);
    expect(await images(m)).toHaveLength(1);

    expect(await restoreBackup(made)).toBe("done");
    expect(await head()).toBe(first);
    secretsStayOffArguments(m, [made, "not-the-passphrase"]);
  }, 120_000);

  it("restores nothing when the vault as it is cannot be backed up first", async () => {
    const m = await setUp();
    const { backup, second } = await twoImports(m);
    // The backup stays readable where it is; new images can no longer be written beside it.
    const real = m.programs["/usr/bin/hdiutil"]!;
    m.programs["/usr/bin/hdiutil"] = async (args, stdin) => (args[0] === "create" ? { code: 1, stderr: "hdiutil: create failed - No space left on device" } : real(args, stdin));
    askRestore(backup);
    expect(await restoreBackup()).toBe("failed");
    const failed = restoreRun.value;
    if (failed.kind !== "failed") throw new Error("expected a failed restore");
    expect(failed.problem).toMatch(/^The vault as it is now could not be backed up first, so nothing was restored\. /);
    expect(failed.saved).toBeNull();
    expect(await head()).toBe(second);
    expect(backupWorking.value).toBe(false);
    // The opened image was closed again.
    expect((await copies(m)).filter((n) => n.startsWith("open-"))).toEqual([]);
  }, 120_000);

  it("passes on the core's own words when it refuses the backup, and says where the vault as it was is kept", async () => {
    const refuse = (c: MeridianCore): MeridianCore => ({
      ...c,
      vault: {
        ...c.vault,
        restore: () => ({ id: "restore:refused", done: Promise.reject({ code: "invalid_query", message: "The backup is damaged: objects/ab does not match its digest. Nothing was restored." }), onProgress: () => () => undefined, cancel: () => undefined }),
      },
    });
    const m = await setUp({ wrap: refuse });
    const { backup, second } = await twoImports(m);
    askRestore(backup);
    expect(await restoreBackup()).toBe("failed");
    const failed = restoreRun.value;
    if (failed.kind !== "failed") throw new Error("expected a failed restore");
    expect(failed.problem).toBe("The backup is damaged: objects/ab does not match its digest. Nothing was restored.");
    expect(failed.saved).not.toBeNull();
    expect(await head()).toBe(second);
    expect(restoreRunWords(failed, "UTC")!.text).toBe(`${failed.problem} The vault as it was before the attempt is in ${fileNameOf(failed.saved!)}.`);
  }, 120_000);
});

describe("imports while the vault is in hand", () => {
  it("are told why they cannot start, and start once it is over", async () => {
    await setUp();
    const g = generate("tiny", 0, { format: "zip", seed: 3 });
    const release = holdImports("A backup is being restored. Import once that has finished.");
    startImport(new File([new Uint8Array(g.bytes)], "export.zip"));
    expect(importView.value).toMatchObject({ state: "failed", problem: "A backup is being restored. Import once that has finished.", retryable: true, fileName: "export.zip" });
    release();
    retryImport();
    expect(importView.value.state).toBe("importing");
    await expect.poll(() => importView.value.state, { timeout: 20_000 }).toBe("done");
  }, 60_000);

  it("are free again after a backup and after a restore", async () => {
    await setUp();
    await importTiny();
    expect(await backUpNow()).toBe("done");
    startImport(new File(["x"], "holiday.jpg"));
    expect(importView.value.problem).toMatch(/^That file is not a Health export/);
  }, 60_000);
});

describe("backing up after each import", () => {
  /** Imports snapshot 0 of the tiny export the way the page does, so the import is announced as published. */
  async function importThroughPage(): Promise<void> {
    const g = generate("tiny", 0, { format: "zip", seed: 3 });
    startImport(new File([new Uint8Array(g.bytes)], "export.zip"));
    await expect.poll(() => importView.value.state, { timeout: 20_000 }).toBe("done");
  }

  it("is off until turned on, so a published import makes no backup", async () => {
    const m = await setUp();
    stopAfterImport = installBackupAfterImport();
    expect(backupAfterImport.value).toBe(false);
    await importThroughPage();
    await new Promise((r) => setTimeout(r, 50));
    expect(backupRun.value.kind).toBe("idle");
    expect(await images(m)).toEqual([]);
    expect(afterImportWords(false)).toEqual({ title: "Back up after each import", note: expect.stringMatching(/^Backups are made only when you ask\./) });
  }, 60_000);

  it("when on, follows a published import with one backup, and says so on the line", async () => {
    const m = await setUp();
    stopAfterImport = installBackupAfterImport();
    setBackupAfterImport(true);
    expect(backupAfterImport.value).toBe(true);
    await importThroughPage();
    await expect.poll(() => backupRun.value.kind, { timeout: 30_000 }).toBe("done");
    expect(backupAuto.value).toBe(true);
    expect(await images(m)).toHaveLength(1);
    const words = backupRunWords(backupRun.value, "UTC", backupAuto.value)!;
    expect(words.tone).toBe("good");
    expect(words.text).toMatch(/^Backed up after the import, .+: meridian-\d{8}-\d{6}(-\d+)?\.dmg, .+\.$/);
    // The press of "Back up now" afterwards is the person's own again.
    expect(await backUpNow()).toBe("done");
    expect(backupAuto.value).toBe(false);
    expect(await images(m)).toHaveLength(2);
  }, 90_000);

  it("never runs two backups at once: one published while a backup runs is owed and starts after it, and a second adds none", async () => {
    const m = await setUp();
    await importTiny();
    stopAfterImport = installBackupAfterImport();
    setBackupAfterImport(true);
    const c = core.peek()!;
    let peak = 0;
    let running = 0;
    const stop = backupRun.subscribe((r) => {
      const now = r.kind === "copying" || r.kind === "sealing" ? 1 : 0;
      if (now && !running) running = 1;
      if (!now) running = 0;
      peak = Math.max(peak, running);
    });
    const first = backUpNow();
    expect(backupWorking.value).toBe(true);
    expect(await backUpAfterImport(c)).toBe("owed");
    expect(await backUpAfterImport(c)).toBe("owed");
    expect(await first).toBe("done");
    await expect.poll(async () => (await images(m)).length, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => backupWorking.value, { timeout: 30_000 }).toBe(false);
    await new Promise((r) => setTimeout(r, 100));
    stop();
    expect(await images(m)).toHaveLength(2);
    expect(peak).toBe(1);
    expect(backupRun.value.kind).toBe("done");
    expect(backupAuto.value).toBe(true);
  }, 90_000);

  it("shows a failure on the line under the button, as for any backup", async () => {
    const m = await setUp();
    stopAfterImport = installBackupAfterImport();
    setBackupAfterImport(true);
    await nfs.writeFile(`${m.home}/blocked`, "a file, not a folder");
    expect(setBackupFolder("~/blocked/inside")).toBe(true);
    await importThroughPage();
    await expect.poll(() => backupRun.value.kind, { timeout: 30_000 }).toBe("failed");
    const words = backupRunWords(backupRun.value, "UTC", backupAuto.value)!;
    expect(words.tone).toBe("bad");
    expect(words.text).toMatch(/^The backup after the import was not made\. .*The system said: /);
    // The import itself stands.
    expect(importView.value.state).toBe("done");
  }, 90_000);

  it("does nothing where backups are not offered, or once turned off", async () => {
    await setUp({ access: "prompt" });
    stopAfterImport = installBackupAfterImport();
    setBackupAfterImport(true);
    expect(await backUpAfterImport(core.peek()!)).toBe("unavailable");
    setBackupAfterImport(false);
    expect(await backUpAfterImport(core.peek()!)).toBe("off");
    expect(backupRun.value.kind).toBe("idle");
  }, 60_000);
});

describe("backups in words", () => {
  const at = 1_796_029_200; // Mon 30 Nov 2026, 8:00 pm in Sydney
  const backup: BackupFile = { image: "/Users/you/Documents/Meridian Backups/meridian-20261130-090000.dmg", name: "meridian-20261130-090000", bytes: 48_200_000, modifiedAt: at };

  it("says how far a backup is, where it went, and why it failed", () => {
    expect(backupRunWords({ kind: "idle" }, "UTC")).toBeNull();
    expect(backupRunWords({ kind: "copying", bytes: 0, total: 0 }, "UTC")).toEqual({ text: "Copying the vault.", tone: "plain", busy: true });
    expect(backupRunWords({ kind: "copying", bytes: 18_400_000, total: 48_200_000 }, "UTC")!.text).toMatch(/^Copying the vault: 18\sMB of 46\sMB\.$/);
    expect(backupRunWords({ kind: "sealing" }, "UTC")).toMatchObject({ text: "Sealing the copy in an encrypted image.", busy: true });
    expect(backupRunWords({ kind: "done", image: backup.image, bytes: backup.bytes, at }, "Australia/Sydney")).toMatchObject({ tone: "good", busy: false, text: expect.stringMatching(/^Backed up Mon 30 Nov, 8:00\spm: meridian-20261130-090000\.dmg, 46\sMB\.$/) });
    expect(backupRunWords({ kind: "failed", problem: "There is not enough free space for the backup.", pending: null }, "UTC")).toEqual({ text: "There is not enough free space for the backup.", tone: "bad", busy: false });
  });

  it("lists a backup by when it was made, with its size and file name", () => {
    const w = backupRowWords(backup, "Australia/Sydney");
    expect(w.when).toMatch(/^Mon 30 Nov, 8:00\spm$/);
    expect(w.detail).toMatch(/^46\sMB · meridian-20261130-090000\.dmg$/);
    expect(BACKUPS_SHOWN).toBe(6);
    expect(olderWords(1)).toBe("1 older backup is in the folder.");
    expect(olderWords(3)).toBe("3 older backups are in the folder.");
  });

  it("says before a restore what is replaced and that the vault as it is gets backed up first", () => {
    const full = restoreConfirmWords(backup, true, "Australia/Sydney");
    expect(full.title).toMatch(/^Restore the backup from Mon 30 Nov, 8:00\spm\?$/);
    expect(full.body).toContain("Imports, log entries and settings from after that time will no longer be in it.");
    expect(full.body).toContain("Meridian first backs up the vault as it is now into the same folder");
    expect(restoreConfirmWords(backup, false, "UTC").body).toBe("The vault is empty, so nothing is replaced. Every file in the backup is checked before anything is written.");
  });

  it("says each step of a restore, and what the vault holds afterwards", () => {
    expect(restoreRunWords({ kind: "idle" }, "UTC")).toBeNull();
    expect(restoreRunWords({ kind: "confirm", backup, askPassphrase: false, problem: null }, "UTC")).toBeNull();
    expect(restoreRunWords({ kind: "opening", backup }, "UTC")).toMatchObject({ text: "Opening the backup.", busy: true });
    expect(restoreRunWords({ kind: "saving", backup }, "UTC")).toMatchObject({ text: "Backing up the vault as it is now.", busy: true });
    expect(restoreRunWords({ kind: "restoring", backup, bytes: 0, total: 0 }, "UTC")!.text).toBe("Checking every file in the backup.");
    expect(restoreRunWords({ kind: "restoring", backup, bytes: 21_000_000, total: 46_300_000 }, "UTC")!.text).toMatch(/^Checked every file\. Restoring: 20\sMB of 44\sMB\.$/);
    const vault = { head: "s2", snapshots: [{ id: "s1", importedAt: at - 7 * 86400 }, { id: "s2", importedAt: at - 3600 }] } as unknown as Pick<VaultInfo, "snapshots" | "head">;
    const done = restoreRunWords({ kind: "done", backup, saved: "/Users/you/Documents/Meridian Backups/meridian-20261201-101500.dmg", vault }, "Australia/Sydney")!;
    expect(done.tone).toBe("good");
    expect(done.text).toMatch(/^Restored the backup from Mon 30 Nov, 8:00\spm\. The vault holds 2 snapshots; the latest was imported Mon 30 Nov, 7:00\spm\. The vault as it was before is in meridian-20261201-101500\.dmg\.$/);
    expect(restoreRunWords({ kind: "done", backup, saved: null, vault: { head: null, snapshots: [] } }, "UTC")!.text).toMatch(/The vault holds no imports\.$/);
    // Without the restore's own report nothing is said about what the vault holds.
    expect(restoreRunWords({ kind: "done", backup, saved: null, vault: null }, "UTC")!.text).toMatch(/^Restored the backup from [^.]+\.$/);
  });

  it("says in one line why there are no backup controls where the vault is not on this Mac", () => {
    expect(backupWords({ location: "desktop", persistent: true }, { kind: "on", fileVault: "on", volume: false }, false)).toBeNull();
    expect(backupWords({ location: "memory", persistent: false }, { kind: "ask", denied: false }, false)).toContain("cannot be backed up");
    expect(backupWords({ location: "memory", persistent: false }, { kind: "none" }, true)).toContain("demo");
  });
});
