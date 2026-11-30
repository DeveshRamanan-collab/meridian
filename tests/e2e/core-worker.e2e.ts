/**
 * The core in a real browser worker (PLAN.md 15.2): the page starts the real core with
 * `createCore()`, imports a small synthetic export through it and reads it back, and the
 * numbers must equal those of the same core run in process under Node. Then the vault on the
 * page's side is reopened by a fresh worker, the demo vault replaces it, and calls on a
 * stopped core reject instead of hanging. A timer on the page records the longest gap between
 * its ticks during the import, which shows whether the page's thread stayed free.
 *
 *   npm run e2e -- tests/e2e/core-worker
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPage } from "../../scripts/build.mjs";
import { MemoryFs } from "../../src/store/fs";
import { openMeridian } from "../../src/workers/core/meridian";
import { generate } from "../../tools/generate/index";
import { openArtifact, type ArtifactHandle } from "../harness";

const ZONE = "Australia/Sydney";
const COLUMNS = ["steps", "energy.active", "hr.resting", "sleep.asleep"];

let pagePath: string;
let a: ArtifactHandle;
let zip: Uint8Array;

beforeAll(async () => {
  const built = await buildPage({ entry: "tests/e2e/core-worker.entry.ts", out: "tests/e2e/dist", title: "Core worker check", file: "core-worker.html", dev: false, manifest: { permissions: [] } });
  pagePath = built.outFile;
  zip = generate("tiny", 0, { format: "zip", seed: 3 }).bytes;
  a = await openArtifact({ pagePath, capabilities: {}, viewport: { width: 800, height: 600 } });
  await a.page.waitForFunction(() => !!(globalThis as { __meridianTest?: unknown }).__meridianTest);
});

afterAll(async () => {
  await a?.close();
});

/** What the page reports after importing through the worker. */
interface PageRun {
  mode: string;
  emptyHead: string | null;
  outcome: string;
  phases: string[];
  head: string | null;
  location: string;
  dates: string[];
  columns: Record<string, (number | null)[]>;
  vaultFiles: number;
  maxGapMs: number;
  reopened: { head: string | null; columns: Record<string, (number | null)[]> };
  backup: { path: string; files: string[]; restoredHead: string | null };
  demo: { mode: string; snapshots: number };
  stoppedCall: { code: string } | null;
}

describe("the real core in a browser worker", () => {
  let run: PageRun;

  it("imports a synthetic export through the worker and answers queries", async () => {
    run = await a.page.evaluate(
      async ({ b64, zone, columns }: { b64: string; zone: string; columns: string[] }) => {
        type Core = import("../../src/contracts/clients").MeridianCore;
        const t = (globalThis as unknown as { __meridianTest: { createCore: (o?: unknown) => Promise<Core>; createDemoCore: () => Promise<Core>; stopCore: () => void; MemoryFs: new () => import("../../src/store/fs").VaultFs } }).__meridianTest;
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const fs = new t.MemoryFs();
        const plain = (cols: Record<string, Float64Array>) => Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, Array.from(v, (x) => (Number.isFinite(x) ? x : null))]));

        const core = await t.createCore({ fs, zone });
        const empty = await core.vault.info();

        let last = performance.now();
        let maxGapMs = 0;
        const timer = setInterval(() => {
          const now = performance.now();
          maxGapMs = Math.max(maxGapMs, now - last);
          last = now;
        }, 5);
        const phases: string[] = [];
        const h = core.ingest.importArchive({ kind: "file", file: new Blob([bytes]), name: "export.zip" });
        h.onProgress((p) => {
          if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
        });
        const r = await h.done;
        clearInterval(timer);

        const info = await core.vault.info();
        const head = info.snapshots.find((s) => s.id === info.head)!;
        const day = (sec: number) => new Date(sec * 1000).toLocaleDateString("en-CA", { timeZone: zone });
        const to = day(head.exportDate - 86400);
        const from = day(head.exportDate - 3 * 86400);
        const table = await core.query.days({ from, to, columns });
        const vaultFiles = (await fs.list("")).length;

        // A fresh worker opens the same vault from the page's side, with a backups folder there too.
        const backups = new t.MemoryFs();
        const again = await t.createCore({ fs, zone, backups });
        const info2 = await again.vault.info();
        const table2 = await again.query.days({ from, to, columns });
        const written = await again.vault.backup().done;
        const backupFiles = await backups.list(written.path);
        const restoredInto = await t.createCore({ fs: new t.MemoryFs(), zone, backups });
        const restored = await restoredInto.vault.restore(written.path).done;

        // The first cores were stopped when the next started: their calls reject at once.
        let stoppedCall: { code: string } | null = null;
        try {
          await core.vault.info();
        } catch (e) {
          stoppedCall = { code: (e as { code: string }).code };
        }

        const demo = await t.createDemoCore();
        const demoInfo = await demo.vault.info();
        t.stopCore();

        return {
          mode: core.mode,
          emptyHead: empty.head,
          outcome: r.outcome,
          phases,
          head: info.head,
          location: info.location,
          dates: table.dates,
          columns: plain(table.columns),
          vaultFiles,
          maxGapMs,
          reopened: { head: info2.head, columns: plain(table2.columns) },
          backup: { path: written.path, files: backupFiles, restoredHead: restored.head },
          demo: { mode: demo.mode, snapshots: demoInfo.snapshots.length },
          stoppedCall,
        };
      },
      { b64: Buffer.from(zip).toString("base64"), zone: ZONE, columns: COLUMNS },
    );

    expect(run.mode).toBe("real");
    expect(run.emptyHead).toBeNull();
    expect(run.outcome).toBe("published");
    expect(run.phases).toContain("scan");
    expect(run.phases).toContain("publish");
    expect(run.phases[run.phases.length - 1]).toBe("done");
    expect(run.head).not.toBeNull();
    expect(run.location).toBe("desktop");
    expect(run.dates.length).toBeGreaterThan(0);
    expect(run.vaultFiles).toBeGreaterThan(0);
    console.log(`core worker: import phases ${run.phases.join(" > ")}; longest gap between page timer ticks ${run.maxGapMs.toFixed(1)} ms`);
  });

  it("gives the same numbers as the same core run in process", async () => {
    const core = await openMeridian({ fs: new MemoryFs(), zone: ZONE });
    const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(zip)]), name: "export.zip" }).done;
    expect(r.outcome).toBe("published");
    const t = await core.query.days({ from: run.dates[0]!, to: run.dates[run.dates.length - 1]!, columns: COLUMNS });
    expect(t.dates).toEqual(run.dates);
    for (const c of COLUMNS) {
      const local = Array.from(t.columns[c]!, (x) => (Number.isFinite(x) ? x : null));
      expect(run.columns[c], c).toEqual(local);
    }
    expect(Object.values(run.columns).flat().some((x) => x !== null)).toBe(true);
  });

  it("keeps the page's thread free while the worker imports", () => {
    // Generous for a shared test machine; on a Mac the gap should stay near the timer's 5 ms.
    expect(run.maxGapMs).toBeLessThan(250);
  });

  it("reopens the vault on the page's side in a fresh worker", () => {
    expect(run.reopened.head).toBe(run.head);
    expect(run.reopened.columns).toEqual(run.columns);
  });

  it("writes a backup to the page's backups folder and restores it into an empty vault", () => {
    expect(run.backup.path).toMatch(/^meridian-\d{8}-\d{6}$/);
    expect(run.backup.files).toEqual(["backup.json", "files"]);
    expect(run.backup.restoredHead).toBe(run.head);
  });

  it("rejects calls on a stopped core instead of leaving them waiting", () => {
    expect(run.stoppedCall).toEqual({ code: "cancelled" });
  });

  it("starts the demo vault in its own worker", () => {
    expect(run.demo.mode).toBe("mock");
    expect(run.demo.snapshots).toBeGreaterThan(0);
  });
});
