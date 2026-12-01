/**
 * The Mac platform layer (src/platform) against a stand-in Mac: a real temporary folder for the
 * files and scripted `security`, `fdesetup` and `hdiutil` (tests/platform/fake-mac.ts).
 *
 * - The vault folder behaves as the in-memory vault the core is tested on, and stays inside its
 *   root.
 * - The real core imports into it, and a second core opened on the same folder sees the same
 *   vault (it persisted).
 * - A backup is sealed in an encrypted image, checked, and restored into an empty vault.
 * - Commands run as fixed programs with argument lists, at most four at once, and no secret ever
 *   appears in a command's arguments.
 */
import * as nfs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { CLOSE_GRACE_MS, Commands, MAX_RUNNING } from "@/platform/commands";
import { applyWindowOptions, errorCode, installState, requestInstall, WINDOW_OPTIONS, type Desktop } from "@/platform/desktop";
import { fileVaultState, parseFdesetup } from "@/platform/filevault";
import { mountPointIn } from "@/platform/hdiutil";
import { Keychain, newPassphrase } from "@/platform/keychain";
import { openMacPlatform } from "@/platform/mac";
import { DesktopVaultFs } from "@/platform/vaultfs";
import { MemoryFs, type VaultFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";
import { fakeMac, type FakeMac } from "./fake-mac";

const macs: FakeMac[] = [];
afterEach(async () => {
  for (const m of macs.splice(0)) await m.cleanup();
});
async function mac(o?: Parameters<typeof fakeMac>[0]) {
  const m = await fakeMac(o);
  macs.push(m);
  return m;
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | null) => (b === null ? null : new TextDecoder().decode(b));

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a rejection");
}

/** No recorded command's arguments contain any of `secrets`. */
function secretsStayOffArguments(m: FakeMac, secrets: string[]) {
  for (const s of m.spawned) for (const a of s.args) for (const x of secrets) expect(a.includes(x), `${s.program} ${s.args.join(" ")}`).toBe(false);
}

describe("the vault folder on the Mac", () => {
  it("behaves as the in-memory vault does", async () => {
    const m = await mac();
    const disk = new DesktopVaultFs(m.desktop.fs, "~/Library/Application Support/Meridian/vault/v2");
    const memory = new MemoryFs();
    const script = async (fs: VaultFs) => {
      const out: unknown[] = [];
      out.push(dec(await fs.readFile("HEAD")));
      await fs.writeFile("snapshots/a/b.json", enc("one"));
      await fs.appendFile("stores/logs.jsonl", enc("x\n"));
      await fs.appendFile("stores/logs.jsonl", enc("y\n"));
      out.push(dec(await fs.readFile("stores/logs.jsonl")));
      await fs.writeFile("HEAD.tmp", enc("snap-1"));
      await fs.rename("HEAD.tmp", "HEAD");
      out.push(dec(await fs.readFile("HEAD")), await fs.exists("HEAD.tmp"), await fs.exists("snapshots/a"));
      out.push(await fs.list(""), await fs.list("snapshots"), await fs.list("nowhere"), await fs.list("HEAD"));
      out.push(dec(await fs.readFile("snapshots")));
      await fs.writeFile("derived/s1/core.bin", enc("c"));
      await fs.remove("derived/s1");
      out.push(await fs.exists("derived/s1/core.bin"));
      out.push(errorCode(await rejection(fs.remove("snapshots/a"))));
      out.push(errorCode(await rejection(fs.readFile("../outside"))));
      return out;
    };
    const fromDisk = await script(disk);
    expect(fromDisk).toEqual(await script(memory));
    // the files really are on disk, under the root
    expect(await nfs.readFile(`${m.home}/Library/Application Support/Meridian/vault/v2/HEAD`, "utf8")).toBe("snap-1");
  });

  it("stays inside its root and leaves Finder's own files out", async () => {
    const m = await mac();
    expect(() => new DesktopVaultFs(m.desktop.fs, "relative/path")).toThrow(/EINVAL/);
    expect(() => new DesktopVaultFs(m.desktop.fs, "~/a/../b")).toThrow(/EINVAL/);
    const fs = new DesktopVaultFs(m.desktop.fs, "~/vault");
    await fs.writeFile("/etc/x", enc("1")); // a leading slash is still inside the root
    expect(await nfs.readFile(`${m.home}/vault/etc/x`, "utf8")).toBe("1");
    await nfs.writeFile(`${m.home}/vault/.DS_Store`, "finder");
    await nfs.writeFile(`${m.home}/vault/._x`, "finder");
    expect(await fs.list("")).toEqual(["etc"]);
  });
});

describe("the real core on the Mac's vault folder", () => {
  it("imports, persists, seals a backup in an encrypted image and restores it into an empty vault", async () => {
    const m = await mac();
    const platform = (await openMacPlatform(m.desktop))!;
    expect(platform.home).toBe(m.home);
    const vault = await platform.openVault();
    expect(vault).toMatchObject({ encrypted: "filevault", location: "desktop", persistent: true, path: `${m.home}/Library/Application Support/Meridian/vault/v2` });

    const g = generate("patterns", 0, { format: "zip", seed: 3 });
    const now = () => g.truth.snapshot.exportDate + 3600;
    const core = await openMeridian({ ...vault, now, zone: "Australia/Sydney" });
    const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
    expect(r.outcome).toBe("published");
    const info = await core.vault.info();
    const exportDate = info.snapshots.find((x) => x.id === info.head)!.exportDate;
    const stepsQuery = { metric: "steps", range: { start: exportDate - 60 * 86400, end: exportDate }, step: 86400 } as const;
    const steps = [...(await core.query.series(stepsQuery)).sum];
    expect(steps.some((v) => v > 0)).toBe(true);
    const week = (await core.briefing.weeks())[0]!;
    const facts = await core.evidence.facts({ week });

    // a second core on the same folder sees the same vault
    const again = await openMeridian({ ...(await platform.openVault()), now, zone: "Australia/Sydney" });
    expect((await again.vault.info()).head).toBe(info.head);
    expect((await again.evidence.facts({ week })).map((f) => [f.id, f.value])).toEqual(facts.map((f) => [f.id, f.value]));
    // the second core reads the derived cache from disk; its receipts still name their sources
    let named = 0;
    for (const f of facts.slice(0, 12)) {
      const want = (await core.evidence.receipt(f.receipt)).sources;
      expect((await again.evidence.receipt(f.receipt)).sources, f.id).toEqual(want);
      named += want.length ? 1 : 0;
    }
    expect(named).toBeGreaterThan(0);

    // backup: the core writes a folder, the platform seals it and removes the unencrypted copy
    const b = await core.vault.backup().done;
    expect(await nfs.stat(`${m.home}/Library/Application Support/Meridian/backups/${b.path}/backup.json`)).toBeTruthy();
    // the destination folder is created when it is missing
    const sealed = await platform.sealBackup(b, "~/Backups/Meridian Backups");
    expect(sealed.image).toBe(`${m.home}/Backups/Meridian Backups/${b.path}.dmg`);
    expect(sealed.bytes).toBeGreaterThan(0);
    expect(await nfs.readdir(`${m.home}/Library/Application Support/Meridian/backups`)).toEqual([]);
    const pass = m.keychain.get("Meridian|backup-passphrase")!;
    expect(pass).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await platform.backupPassphrase()).toBe(pass);
    expect(errorCode(await rejection(platform.sealBackup(b, "~/Backups/Meridian Backups")))).toBe("ENOENT");
    // a copy that will not be sealed (after a failed seal, say) can be removed; nothing else can
    const unsealed = await core.vault.backup("meridian-unsealed").done;
    const backupsDir = `${m.home}/Library/Application Support/Meridian/backups`;
    expect(await nfs.readdir(backupsDir)).toEqual([unsealed.path]);
    await nfs.mkdir(`${backupsDir}/meridian-not-a-backup`);
    for (const bad of ["open-abc", "../vault", "", "meridian-not-a-backup"]) expect(errorCode(await rejection(platform.discardBackup(bad))), bad).toBe("EINVAL");
    await platform.discardBackup(unsealed.path);
    await platform.discardBackup(unsealed.path);
    await nfs.rmdir(`${backupsDir}/meridian-not-a-backup`);
    expect(await nfs.readdir(backupsDir)).toEqual([]);

    // the restore list: Meridian's images in a folder, newest first; nothing else, and nothing for a missing folder
    await nfs.writeFile(`${m.home}/Backups/Meridian Backups/meridian-20200101-000000.dmg`, "older");
    await nfs.utimes(`${m.home}/Backups/Meridian Backups/meridian-20200101-000000.dmg`, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
    await nfs.writeFile(`${m.home}/Backups/Meridian Backups/Installer.dmg`, "not a backup");
    await nfs.mkdir(`${m.home}/Backups/Meridian Backups/meridian-folder.dmg`);
    const listed = await platform.listBackups("~/Backups/Meridian Backups");
    expect(listed.map((x) => x.name)).toEqual([b.path, "meridian-20200101-000000"]);
    expect(listed[0]).toEqual({ image: sealed.image, name: b.path, bytes: sealed.bytes, modifiedAt: expect.any(Number) });
    expect(listed[1]!.modifiedAt).toBe(Date.parse("2020-01-01T00:00:00Z") / 1000);
    expect(await platform.listBackups("~/No Such Folder")).toEqual([]);

    // restore into an empty vault on the same Mac, from the image
    const fresh = await openMeridian({ fs: new DesktopVaultFs(m.desktop.fs, "~/restored/vault"), backups: vault.backups, now, zone: "Australia/Sydney" });
    const opened = await platform.openBackupImage(listed[0]!.image);
    const restored = await fresh.vault.restore(opened.source).done;
    await opened.close();
    expect(restored.head).toBe(info.head);
    expect((await fresh.evidence.facts({ week })).map((f) => [f.id, f.value])).toEqual(facts.map((f) => [f.id, f.value]));
    expect([...(await fresh.query.series(stepsQuery)).sum]).toEqual(steps);
    expect(await nfs.readdir(`${m.home}/Library/Application Support/Meridian/backups`)).toEqual([]);

    // on another Mac the passphrase is typed; a wrong one opens nothing
    expect((await rejection(platform.openBackupImage(sealed.image, "not-the-passphrase"))).message).toMatch(/EHDIUTIL/);

    expect(m.spawned.every((s) => s.program.startsWith("/usr/bin/"))).toBe(true);
    secretsStayOffArguments(m, [pass]);
  }, 120_000);
});

describe("an encrypted volume when FileVault is off", () => {
  it("is created with a Keychain passphrase, mounted, and holds the vault and its backups", async () => {
    const m = await mac({ fileVault: "Off" });
    const platform = (await openMacPlatform(m.desktop))!;
    expect(await platform.fileVault()).toBe("off");
    expect((await platform.openVault()).encrypted).toBe("no");
    expect(await platform.hasVolume()).toBe(false);
    await platform.createVolume();
    const v = await platform.openVault();
    expect(v.encrypted).toBe("volume");
    expect(v.path).toBe(`${m.home}/Library/Application Support/Meridian/Volume/vault/v2`);
    await v.fs.writeFile("HEAD", enc("x"));
    await v.backups.writeFile("b/backup.json", enc("{}"));
    const pass = m.keychain.get("Meridian|vault-passphrase")!;
    expect(pass.length).toBe(43);
    const create = m.spawned.find((s) => s.program === "/usr/bin/hdiutil" && s.args[0] === "create")!;
    expect(create.args).toEqual(["create", "-type", "SPARSEBUNDLE", "-fs", "APFS", "-size", "200g", "-encryption", "AES-256", "-stdinpass", "-volname", "Meridian", `${m.home}/Library/Application Support/Meridian/Vault.sparsebundle`]);
    expect(create.input).toBe(pass);
    secretsStayOffArguments(m, [pass]);
  });
});

describe("commands", () => {
  it("run only Meridian's tools, by absolute path, with argument lists", async () => {
    const m = await mac();
    const c = new Commands(m.desktop);
    expect((await rejection(c.run("sh" as never, ["-c", "rm -rf ~"]))).message).toMatch(/EINVAL/);
    expect((await rejection(c.run("security", ["a\0b"]))).message).toMatch(/EINVAL/);
    const r = await c.run("fdesetup", ["status"]);
    expect(r).toEqual({ code: 0, stdout: "FileVault is On.\n", stderr: "" });
    expect(m.spawned).toEqual([{ program: "/usr/bin/fdesetup", args: ["status"], input: "" }]);
  });

  it("run at most four at once and time out", async () => {
    const m = await mac();
    m.programs["/usr/bin/shasum"] = () => new Promise((r) => setTimeout(() => r({ code: 0, stdout: "ok" }), 30));
    const c = new Commands(m.desktop);
    const all = await Promise.all(Array.from({ length: 10 }, () => c.run("shasum", ["-a", "256", "/x"])));
    expect(all.every((r) => r.stdout === "ok")).toBe(true);
    expect(m.peak).toBe(MAX_RUNNING);
    m.programs["/usr/bin/ditto"] = () => new Promise(() => undefined);
    expect((await rejection(c.run("ditto", ["-x"], { timeoutMs: 20 }))).message).toMatch(/^ETIMEDOUT/);
  });

  it("fail soon when standard input is refused, but not when a program exits without reading it", async () => {
    // A child whose input write is refused; it closes on its own after `closeAfterMs`, or never.
    const kills: string[] = [];
    const child = (closeAfterMs: number | null, refusal: string) => {
      const on: Record<string, ((...a: unknown[]) => void)[]> = {};
      if (closeAfterMs !== null) setTimeout(() => on.close?.forEach((f) => f(0, null)), closeAfterMs);
      return {
        pid: Promise.resolve(7),
        stdout: { on: () => undefined },
        stderr: { on: () => undefined },
        stdin: {
          write: async () => {
            throw new Error(refusal);
          },
          end: async () => undefined,
        },
        on: (ev: string, f: (...a: unknown[]) => void) => void (on[ev] ??= []).push(f),
        kill: async (signal: string) => void kills.push(signal),
      };
    };
    let next = child(null, "");
    const c = new Commands({ childProcess: { spawn: () => next } } as unknown as Desktop);
    const t0 = Date.now();
    next = child(null, "ESRCH: the child process has already exited");
    expect((await rejection(c.run("security", ["find-generic-password"], { input: "secret" }))).message).toMatch(/^ESRCH/);
    expect(Date.now() - t0).toBeLessThan(CLOSE_GRACE_MS + 2_000);
    expect(kills).toEqual(["SIGKILL"]);
    next = child(20, "EPIPE: broken pipe");
    expect(await c.run("security", ["find-generic-password"], { input: "secret" })).toEqual({ code: 0, stdout: "", stderr: "" });
    next = child(null, "EACCES: not allowed");
    expect((await rejection(c.run("security", ["x"], { input: "secret" }))).message).toMatch(/^EACCES/);
    expect(kills).toEqual(["SIGKILL", "SIGKILL"]);
  });
});

describe("the Keychain", () => {
  it("keeps secrets off command arguments and reads them back", async () => {
    const m = await mac();
    const k = new Keychain(new Commands(m.desktop));
    expect(await k.get("api-key")).toBeNull();
    const key = "sk-ant-api03-ABCdef_123-xyz";
    await k.set("api-key", key);
    expect(await k.get("api-key")).toBe(key);
    await k.set("api-key", `${key}-2`);
    expect(await k.get("api-key")).toBe(`${key}-2`);
    await k.delete("api-key");
    await k.delete("api-key");
    expect(await k.get("api-key")).toBeNull();
    expect((await rejection(k.set("api-key", 'has"quote'))).message).toMatch(/EINVAL/);
    expect((await rejection(k.set("api-key", "has space in it"))).message).toMatch(/EINVAL/);
    expect((await rejection(k.get("ssh-key" as never))).message).toMatch(/EINVAL/);
    secretsStayOffArguments(m, [key]);
    const p = newPassphrase();
    expect(p).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newPassphrase()).not.toBe(p);
  });
});

describe("what the platform can tell", () => {
  it("reads FileVault's state, and says unknown when it cannot", async () => {
    expect(parseFdesetup("FileVault is On.\n")).toBe("on");
    expect(parseFdesetup("FileVault is Off, but will be enabled after the next restart.\n")).toBe("off");
    expect(parseFdesetup("Encryption in progress: Percent completed = 40\nFileVault is On.\n")).toBe("on");
    expect(parseFdesetup("")).toBe("unknown");
    expect(await fileVaultState(new Commands((await mac({ fileVault: "garbled" })).desktop))).toBe("unknown");
    const broken = await mac();
    delete broken.programs["/usr/bin/fdesetup"];
    expect(await fileVaultState(new Commands(broken.desktop))).toBe("unknown");
  });

  it("reads hdiutil's mount point", () => {
    expect(mountPointIn("<dict><key>mount-point</key>\n\t<string>/Users/a/Meridian &amp; Co/Volume</string></dict>")).toBe("/Users/a/Meridian & Co/Volume");
    expect(mountPointIn("<dict></dict>")).toBeNull();
  });

  it("is there only in the Mac app with full access", async () => {
    expect(await openMacPlatform(null)).toBeNull();
    expect(await openMacPlatform((await mac({ access: "prompt" })).desktop)).toBeNull();
    expect(await openMacPlatform((await mac({ platform: "win32" })).desktop)).toBeNull();
    const m = await mac();
    expect(await openMacPlatform({ ...m.desktop, fs: undefined } as never)).toBeNull();
    expect(await openMacPlatform(m.desktop)).not.toBeNull();
  });

  it("offers the install outside the installed window, from a click", async () => {
    expect(await installState(null)).toBe("unavailable");
    const asked: string[] = [];
    const outside = (state: string, answer: string | Error) =>
      ({
        install: {
          state: async () => state,
          request: async () => {
            asked.push("request");
            if (answer instanceof Error) throw answer;
            return answer;
          },
        },
      }) as unknown as Desktop;
    expect(await installState(outside("available", "installed"))).toBe("available");
    expect(await requestInstall(outside("available", "installed"))).toBe("installed");
    expect(await requestInstall(outside("available", "cancelled"))).toBe("cancelled");
    expect(await requestInstall(outside("available", new Error("ENOTSUP: not from a click")))).toBe("failed");
    expect(await requestInstall(null)).toBe("unavailable");
    expect(asked).toHaveLength(3);
    const broken = { install: { state: async () => Promise.reject(new Error("EIO")) } } as unknown as Desktop;
    expect(await installState(broken)).toBe("unavailable");
  });

  it("sets the same window options on every load and says when they apply", async () => {
    const calls: unknown[] = [];
    const win = (applied: "now" | "next_open", reloading = false) =>
      ({
        window: {
          setOptions: async (o: unknown) => {
            calls.push(o);
            return { applied, reloading, options: o };
          },
        },
      }) as unknown as Desktop;
    expect(await applyWindowOptions(win("now"))).toEqual({ applied: "now", reloading: false });
    expect(await applyWindowOptions(win("next_open"))).toEqual({ applied: "next_open", reloading: false });
    expect(await applyWindowOptions(win("now", true))).toEqual({ applied: "now", reloading: true });
    expect(await applyWindowOptions(null)).toEqual({ applied: "unavailable", reloading: false });
    const refusing = { window: { setOptions: async () => Promise.reject(new Error("ENOTSUP")) } } as unknown as Desktop;
    expect(await applyWindowOptions(refusing)).toEqual({ applied: "unavailable", reloading: false });
    // byte for byte the same options each time, as PLAN.md 14 gives them
    expect(new Set(calls.map((c) => JSON.stringify(c))).size).toBe(1);
    expect(calls[0]).toEqual({
      titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 }, dragHeight: 44,
      vibrancy: "under-window", visualEffectState: "followWindow",
      width: 1440, height: 900, minWidth: 1100, minHeight: 720, backgroundColor: "#05070D",
    });
    expect(Object.isFrozen(WINDOW_OPTIONS)).toBe(true);
  });
});
