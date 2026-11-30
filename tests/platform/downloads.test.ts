/**
 * Auto-import (src/platform/downloads.ts, PLAN.md 14, M3) against a stand-in Mac: exports in
 * Downloads are found by name and age, reported once each after they stop growing, read and
 * imported by the real core, digested with `shasum` without reading them into the page, and
 * moved to the Trash only when they are exports in Downloads.
 */
import { createHash } from "node:crypto";
import * as nfs from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { EXPORT_NAME, findExports, type FoundExport } from "@/platform/downloads";
import { openMacPlatform } from "@/platform/mac";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";
import { fakeMac, type FakeMac } from "./fake-mac";

const macs: FakeMac[] = [];
afterEach(async () => {
  for (const m of macs.splice(0)) await m.cleanup();
});
async function mac() {
  const m = await fakeMac();
  macs.push(m);
  await nfs.mkdir(`${m.home}/Downloads`);
  return m;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function put(m: FakeMac, name: string, data: string | Uint8Array, ageSeconds = 0) {
  const p = `${m.home}/Downloads/${name}`;
  await nfs.writeFile(p, data);
  if (ageSeconds) {
    const t = Date.now() / 1000 - ageSeconds;
    await nfs.utimes(p, t, t);
  }
  return p;
}

describe("finding exports in Downloads", () => {
  it("takes only export zips, newer than the last import, newest first", async () => {
    const m = await mac();
    await put(m, "export.zip", "a", 30);
    await put(m, "Export (1).zip", "bb", 10);
    await put(m, "export-old.zip", "c", 10 * 86400);
    await put(m, "notes.zip", "d");
    await put(m, "export.xml", "e");
    await put(m, ".export.zip", "f");
    await nfs.mkdir(`${m.home}/Downloads/export-folder.zip`);
    const since = Math.floor(Date.now() / 1000) - 86400;
    const found = await findExports(m.desktop.fs, "~/Downloads", since);
    expect(found.map((f) => [f.name, f.bytes])).toEqual([
      ["Export (1).zip", 2],
      ["export.zip", 1],
    ]);
    expect(found[0]!.path).toBe("~/Downloads/Export (1).zip");
    expect(await findExports(m.desktop.fs, "~/Nowhere")).toEqual([]);
    expect(EXPORT_NAME.test("export 2.zip")).toBe(true);
    expect(EXPORT_NAME.test("export/../x.zip")).toBe(false);
    expect(EXPORT_NAME.test("export\n.zip")).toBe(false);
  });

  it("reports each export once, after it stops growing", async () => {
    const m = await mac();
    const platform = (await openMacPlatform(m.desktop))!;
    const reported: FoundExport[] = [];
    const watch = platform.watchExports(() => 0, (f) => reported.push(f), { intervalMs: 40, settleMs: 60 });
    try {
      const p = await put(m, "export.zip", "part");
      await wait(30);
      await nfs.appendFile(p, "-more");
      await wait(30);
      expect(reported).toEqual([]); // still arriving
      await wait(700);
      expect(reported.map((f) => [f.name, f.bytes])).toEqual([["export.zip", 9]]);
      await put(m, "export 2.zip", "second");
      await wait(700);
      expect(reported.map((f) => f.name)).toEqual(["export.zip", "export 2.zip"]);
    } finally {
      watch.stop();
    }
  });

  it("reads an export for the real core, digests it with shasum, and trashes only exports in Downloads", async () => {
    const m = await mac();
    const platform = (await openMacPlatform(m.desktop))!;
    const g = generate("tiny", 0, { format: "zip", seed: 4 });
    await put(m, "export.zip", g.bytes);
    const [found] = await platform.findExports();
    expect(found!.bytes).toBe(g.bytes.length);
    const digest = await platform.exportDigest(found!);
    expect(digest).toBe(createHash("sha256").update(g.bytes).digest("hex"));
    expect(m.spawned.at(-1)).toEqual({ program: "/usr/bin/shasum", args: ["-a", "256", `${m.home}/Downloads/export.zip`], input: "" });

    const core = await openMeridian({ fs: new MemoryFs(), now: () => g.truth.snapshot.exportDate + 3600, zone: "Australia/Sydney" });
    const r = await core.ingest.importArchive(await platform.readExport(found!)).done;
    expect(r.outcome).toBe("published");
    expect(r.archiveDigest).toBe(digest);

    await platform.revealInFinder(found!.path);
    expect(m.revealed).toEqual([`${m.home}/Downloads/export.zip`]);
    await expect(platform.trashExport({ ...found!, path: "~/Documents/export.zip" })).rejects.toThrow(/EINVAL/);
    await expect(platform.trashExport({ ...found!, name: "notes.zip", path: "~/Downloads/notes.zip" })).rejects.toThrow(/EINVAL/);
    await platform.trashExport(found!);
    expect(m.trashed).toEqual([`${m.home}/Downloads/export.zip`]);
    expect(await platform.findExports()).toEqual([]);
  });
});

describe("telling the person", () => {
  it("notifies only with the permission, and badges the Dock", async () => {
    const { notify, setBadge } = await import("@/platform/desktop");
    const shown: string[] = [];
    let state = "prompt";
    const desktop = {
      permissions: { state: async () => state },
      notification: { show: async (o: { body: string }) => void shown.push(o.body) },
      app: { dock: { setBadge: async (t: string) => t.length <= 24 } },
    } as never;
    expect(await notify(desktop, "New Health export found in Downloads (612 MB)")).toBe(false);
    state = "granted";
    expect(await notify(desktop, "x".repeat(400))).toBe(true);
    expect(shown).toEqual(["x".repeat(300)]);
    expect(await notify(null, "hi")).toBe(false);
    expect(await setBadge(desktop, "1")).toBe(true);
    expect(await setBadge(null, "1")).toBe(false);
  });
});
