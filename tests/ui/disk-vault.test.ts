/**
 * Keeping the vault on this Mac (src/app/disk-vault.ts and views/prefs/disk-rules.ts), under
 * Node against the stand-in Mac of tests/platform/fake-mac.ts: its `desktop.fs` is a real
 * temporary folder, so the vault folder really lands on disk, and its commands are scripted.
 * The core is the mock, started through a stub that records what it was started with.
 */
import * as nfs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import type { MeridianCore } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { core, startProblem, switchCore } from "@/app/core";
import { createEncryptedVolume, diskBusy, diskProblem, diskProblemWords, diskVault, keepOnThisMac, probeDisk, protectionOf, recheckProtection, resetDisk, setDiskDeps, startOwnVault, type DiskDeps, type DiskVault } from "@/app/disk-vault";
import { openOwnVault, setVaultStarters } from "@/app/vaults";
import { backupWords, diskOffer } from "@/app/views/prefs/disk-rules";
import { accessState, requestAccess } from "@/platform/desktop";
import type { StartOptions } from "@/workers/start";
import { fakeMac, type FakeMac } from "../platform/fake-mac";

type MacOptions = NonNullable<Parameters<typeof fakeMac>[0]>;

let mac: FakeMac | null = null;
/** What each core was started with, in order. `undefined` is a vault held in memory. */
let started: (StartOptions | undefined)[] = [];
let cores: MeridianCore[] = [];

/** A stand-in Mac wired to the app, with the mock core behind a stub that records its options. */
async function setUp(o: MacOptions = {}, more: Partial<DiskDeps> & { empty?: boolean } = {}): Promise<{ mac: FakeMac; options: MacOptions }> {
  mac = await fakeMac(o);
  const desktop = mac.desktop;
  const { empty = true, ...deps } = more;
  setDiskDeps({
    openDesktop: async () => desktop,
    createCore: async (options) => {
      started.push(options);
      const c = createMockMeridian({ empty, latencyMs: 0, timeScale: 0 });
      cores.push(c);
      return c;
    },
    ...deps,
  });
  setVaultStarters({ own: startOwnVault });
  return { mac, options: o };
}

afterEach(async () => {
  setVaultStarters(null);
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
  startProblem.value = null;
  resetDisk();
  started = [];
  cores = [];
  await mac?.cleanup();
  mac = null;
});

const VAULT = "/Library/Application Support/Meridian/vault/v2";

describe("where the person's own vault starts", () => {
  it("is held in memory where there is no Mac to keep it on", async () => {
    setDiskDeps({ openDesktop: async () => null, createCore: async (o) => (started.push(o), createMockMeridian({ empty: true, latencyMs: 0 })) });
    setVaultStarters({ own: startOwnVault });
    expect(await openOwnVault()).toBe(true);
    expect(started).toEqual([undefined]);
    expect(diskVault.value).toEqual({ kind: "none" });
  });

  it("is held in memory until full access is allowed, and asks nothing while starting", async () => {
    const { mac } = await setUp({ access: "prompt" });
    expect(await openOwnVault()).toBe(true);
    expect(started).toEqual([undefined]);
    expect(diskVault.value).toEqual({ kind: "ask", denied: false });
    expect(mac.spawned).toEqual([]);
    expect(await nfs.readdir(mac.home)).toEqual([]);
  });

  it("remembers a refusal, so the screen can say how to allow it", async () => {
    await setUp({ access: "denied" });
    await openOwnVault();
    expect(diskVault.value).toEqual({ kind: "ask", denied: true });
  });

  it("opens the vault folder in Application Support once access is allowed, and says what protects it", async () => {
    const { mac } = await setUp({ fileVault: "On" });
    expect(await openOwnVault()).toBe(true);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ location: "desktop", persistent: true, encrypted: "filevault", path: `${mac.home}${VAULT}` });
    expect(started[0]!.fs).toBeDefined();
    expect(started[0]!.backups).toBeDefined();
    expect((await nfs.stat(`${mac.home}${VAULT}`)).isDirectory()).toBe(true);
    expect(diskVault.value).toEqual({ kind: "on", fileVault: "on", volume: false });
    expect(protectionOf(diskVault.value)).toBe("filevault");
  });

  it("says so when FileVault is off or macOS does not answer", async () => {
    await setUp({ fileVault: "Off" });
    await openOwnVault();
    expect(started[0]).toMatchObject({ encrypted: "no" });
    expect(diskVault.value).toEqual({ kind: "on", fileVault: "off", volume: false });
    resetDisk();
    await mac!.cleanup();
    await setUp({ fileVault: "garbled" });
    await openOwnVault();
    expect(started[1]).toMatchObject({ encrypted: "unknown" });
    expect(protectionOf(diskVault.value)).toBe("unknown");
  });

  it("is in memory on a system that is not a Mac, even with access", async () => {
    await setUp({ platform: "win32" });
    await openOwnVault();
    expect(started).toEqual([undefined]);
    expect(diskVault.value).toEqual({ kind: "none" });
  });

  it("does not fall back to an empty vault in memory when the folder cannot be opened", async () => {
    await setUp(
      {},
      {
        openMacPlatform: async () =>
          ({
            openVault: async () => {
              throw new Error("EKEYCHAIN: the encrypted volume's passphrase is not in the Keychain");
            },
          }) as never,
      },
    );
    expect(await openOwnVault()).toBe(false);
    expect(started).toEqual([]);
    expect(core.value).toBeNull();
    expect(startProblem.value?.code).toBe("storage_unavailable");
    expect(startProblem.value?.message).toContain("is not in your Keychain");
    expect(startProblem.value?.message).toContain("The system said: the encrypted volume's passphrase is not in the Keychain");
  });
});

describe("Create local vault", () => {
  it("asks for access straight from the click, then opens the vault from its folder", async () => {
    const options: MacOptions = { access: "prompt", fileVault: "On" };
    let asked = 0;
    const { mac } = await setUp(options, {
      requestAccess: async (d) => {
        asked++;
        options.access = "granted";
        return requestAccess(d);
      },
    });
    await openOwnVault();
    expect(diskVault.value.kind).toBe("ask");
    const done = keepOnThisMac();
    // Nothing was awaited before the question: it was asked in the same task as the click.
    expect(asked).toBe(1);
    expect(diskBusy.value).toBe("access");
    expect(await done).toBe("opened");
    expect(diskBusy.value).toBeNull();
    expect(started).toHaveLength(2);
    expect(started[0]).toBeUndefined();
    expect(started[1]).toMatchObject({ location: "desktop", persistent: true, encrypted: "filevault", path: `${mac.home}${VAULT}` });
    expect(core.value).toBe(cores[1]);
    expect(diskVault.value).toEqual({ kind: "on", fileVault: "on", volume: false });
    expect(diskProblem.value).toBeNull();
  });

  it("leaves the vault in memory when the person says no, and says so", async () => {
    const options: MacOptions = { access: "prompt" };
    await setUp(options, {
      requestAccess: async (d) => {
        options.access = "denied";
        return requestAccess(d);
      },
    });
    await openOwnVault();
    const before = core.value;
    expect(await keepOnThisMac()).toBe("refused");
    expect(core.value).toBe(before);
    expect(started).toEqual([undefined]);
    expect(diskVault.value).toEqual({ kind: "ask", denied: true });
    // The row now says it was refused and how to allow it, so no second line repeats it.
    expect(diskProblem.value).toBeNull();
    expect(diskOffer(diskVault.value, { location: "memory", encrypted: "unknown", head: null }, false).create?.note).toContain("Full access was refused");
  });

  it("does nothing where there is no Mac", async () => {
    setDiskDeps({ openDesktop: async () => null, createCore: async () => createMockMeridian({ empty: true, latencyMs: 0 }) });
    setVaultStarters({ own: startOwnVault });
    await openOwnVault();
    expect(await keepOnThisMac()).toBe("unavailable");
  });

  it("says so when access is allowed but this is not a Mac", async () => {
    const options: MacOptions = { access: "prompt", platform: "win32" };
    await setUp(options, {
      requestAccess: async (d) => {
        options.access = "granted";
        return requestAccess(d);
      },
    });
    await openOwnVault();
    expect(await keepOnThisMac()).toBe("unavailable");
    expect(started).toEqual([undefined, undefined]);
    expect(diskProblem.value).toContain("not a Mac");
  });
});

describe("the encrypted volume", () => {
  it("is created while the vault is empty, holds the vault, and keeps the settings chosen so far", async () => {
    const { mac } = await setUp({ fileVault: "Off" });
    await openOwnVault();
    await cores[0]!.vault.updateSettings({ baselineDays: 60 });
    expect(await createEncryptedVolume()).toBe("opened");
    expect(started).toHaveLength(2);
    expect(started[1]).toMatchObject({ location: "desktop", persistent: true, encrypted: "volume", path: `${mac.home}/Library/Application Support/Meridian/Volume/vault/v2` });
    expect(diskVault.value).toEqual({ kind: "on", fileVault: "unknown", volume: true });
    expect(protectionOf(diskVault.value)).toBe("volume");
    expect((await cores[1]!.vault.settings()).baselineDays).toBe(60);
    // The passphrase is in the Keychain and was never an argument of a command.
    const passphrase = [...mac.keychain.values()][0]!;
    expect(passphrase.length).toBeGreaterThan(20);
    expect(mac.spawned.some((s) => s.program === "/usr/bin/hdiutil" && s.args[0] === "create")).toBe(true);
    expect(mac.spawned.every((s) => !s.args.join(" ").includes(passphrase))).toBe(true);
  });

  it("is not created over a vault that already has data", async () => {
    const { mac } = await setUp({ fileVault: "Off" }, { empty: false });
    await openOwnVault();
    expect(await createEncryptedVolume()).toBe("has_data");
    expect(started).toHaveLength(1);
    expect(mac.spawned.some((s) => s.program === "/usr/bin/hdiutil")).toBe(false);
    expect(diskProblem.value).toContain("already has data");
  });

  it("says what macOS said when the volume cannot be made, and leaves the vault as it is", async () => {
    const { mac } = await setUp({ fileVault: "Off" });
    await openOwnVault();
    mac.programs["/usr/bin/hdiutil"] = async () => ({ code: 1, stderr: "hdiutil: create failed - No space left on device" });
    const before = core.value;
    expect(await createEncryptedVolume()).toBe("failed");
    expect(core.value).toBe(before);
    expect(started).toHaveLength(1);
    expect(diskProblem.value).toMatch(/^macOS could not create or open the encrypted volume\. The system said: /);
    expect(diskProblem.value).toContain("No space left on device");
  });
});

describe("Check again", () => {
  it("opens the vault again when FileVault has been turned on since", async () => {
    const { options } = await setUp({ fileVault: "Off" });
    await openOwnVault();
    options.fileVault = "On";
    expect(await recheckProtection("no")).toBe("opened");
    expect(started).toHaveLength(2);
    expect(started[1]).toMatchObject({ encrypted: "filevault", path: started[0]!.path });
    expect(diskVault.value).toEqual({ kind: "on", fileVault: "on", volume: false });
  });

  it("leaves the vault alone when nothing has changed", async () => {
    await setUp({ fileVault: "Off" });
    await openOwnVault();
    const before = core.value;
    expect(await recheckProtection("no")).toBe("unchanged");
    expect(core.value).toBe(before);
    expect(started).toHaveLength(1);
  });

  it("looks without asking: a window still waiting for access is not prompted", async () => {
    const { mac } = await setUp({ access: "prompt" });
    expect(await probeDisk()).toEqual({ kind: "ask", denied: false });
    expect(await accessState(mac.desktop)).toBe("prompt");
    expect(mac.spawned).toEqual([]);
  });
});

describe("what the Mac said, in a sentence", () => {
  it("names the cause it knows and passes the system's own words on", () => {
    expect(diskProblemWords(new Error("EHDIUTIL: hdiutil attach exited 1: Authentication error"))).toBe("macOS could not create or open the encrypted volume. The system said: hdiutil attach exited 1: Authentication error");
    expect(diskProblemWords(new Error("EACCES: permission denied, mkdir"))).toMatch(/^Meridian is not allowed to use its folder in Application Support\./);
    expect(diskProblemWords(new Error("EWEIRD: something else"))).toBe("The vault folder could not be opened. The system said: something else");
    expect(diskProblemWords(null)).toBe("The vault folder could not be opened.");
    expect(diskProblemWords("plain words", "The volume could not be created.")).toBe("The volume could not be created. The system said: plain words");
  });
});

describe("what Settings and the first-run setup offer", () => {
  const memory = { location: "memory", encrypted: "unknown", head: null } as const;
  const disk = (encrypted: "filevault" | "volume" | "no" | "unknown", head: string | null = null) => ({ location: "desktop", encrypted, head }) as const;
  const ask: DiskVault = { kind: "ask", denied: false };
  const on: DiskVault = { kind: "on", fileVault: "off", volume: false };
  const nothing = { create: null, volume: null, recheck: null, blocked: null };

  it("offers nothing over the demo vault, in a browser, or while it is still looking", () => {
    expect(diskOffer(ask, memory, true)).toEqual(nothing);
    expect(diskOffer({ kind: "none" }, memory, false)).toEqual(nothing);
    expect(diskOffer({ kind: "checking" }, memory, false)).toEqual(nothing);
  });

  it("offers the vault folder while the vault is in memory, and warns about data that would be left behind", () => {
    const empty = diskOffer(ask, memory, false);
    expect(empty.create?.title).toBe("Keep the vault on this Mac");
    expect(empty.create?.note).toContain("Claude asks you once");
    expect(empty.create?.warning).toBeNull();
    expect(empty.volume).toBeNull();
    expect(empty.recheck).toBeNull();
    const full = diskOffer(ask, { ...memory, head: "snap-1" }, false);
    expect(full.create?.warning).toContain("is not moved");
    expect(diskOffer({ kind: "ask", denied: true }, memory, false).create?.note).toContain("Full access was refused");
  });

  it("offers FileVault and, only while the vault is empty, the encrypted volume", () => {
    const empty = diskOffer(on, disk("no"), false);
    expect(empty.create).toBeNull();
    expect(empty.recheck?.title).toBe("Turn on FileVault");
    expect(empty.recheck?.note).toContain("turn it on later");
    expect(empty.volume?.note).toContain("Keychain");
    const full = diskOffer(on, disk("no", "snap-1"), false);
    expect(full.volume).toBeNull();
    expect(full.recheck?.note).toContain("The vault stays where it is.");
  });

  it("offers only another look when macOS did not answer, and nothing once the vault is encrypted", () => {
    const unknown = diskOffer({ kind: "on", fileVault: "unknown", volume: false }, disk("unknown"), false);
    expect(unknown.recheck?.title).toBe("Ask macOS again");
    expect(unknown.volume).toBeNull();
    expect(diskOffer({ kind: "on", fileVault: "on", volume: false }, disk("filevault"), false)).toEqual(nothing);
    expect(diskOffer({ kind: "on", fileVault: "unknown", volume: true }, disk("volume"), false)).toEqual(nothing);
  });

  it("can press nothing while an import is running", () => {
    expect(diskOffer(ask, memory, false, true).blocked).toContain("An import is running");
    expect(diskOffer(on, disk("no"), false, true).blocked).toContain("An import is running");
    expect(diskOffer(ask, memory, false, false).blocked).toBeNull();
  });

  it("says what can be backed up from where the vault is", () => {
    expect(backupWords({ location: "memory", persistent: false }, ask, true)).toContain("demo");
    expect(backupWords({ location: "memory", persistent: false }, ask, false)).toContain("held in memory cannot be backed up");
    expect(backupWords({ location: "memory", persistent: false }, { kind: "none" }, false)).toContain("Mac app's own vault folder");
    expect(backupWords({ location: "desktop", persistent: true }, on, false)).toBeNull();
    expect(backupWords({ location: "desktop", persistent: true }, ask, false)).toContain("cannot reach right now");
  });
});
