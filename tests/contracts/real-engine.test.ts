/**
 * The real core keeps its newest statistics results in the vault (NOTES S27): a receipt an
 * answer cites still opens, and reproduces, after the app restarts.
 */
import { describe, expect, it } from "vitest";
import type { EngineMethod } from "@/contracts/clients";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { ENGINE_RESULTS_PATH, realEngine } from "@/workers/core/engine";
import { makeReal } from "./real-core";

const METHODS: EngineMethod[] = ["changepoints", "baseline", "trend", "matched_days", "within_between", "lag_scan", "counterexamples", "cohort_count"];

describe("statistics results across a restart", () => {
  it("open and reproduce from the vault in a core opened later", async () => {
    const fs = new MemoryFs();
    const a = await makeReal(7, { fs });
    const r = await a.engine.run("changepoints", {}).done;
    const receipt = await a.evidence.receipt(r.id);
    const b = await openMeridian({ fs, now: () => Date.now() / 1000, zone: "Australia/Sydney" });
    expect(await b.evidence.receipt(r.id)).toEqual(receipt);
    expect((await b.evidence.reproduce(r.id)).identical).toBe(true);
    // a torn last line (a crash while writing) loses nothing before it
    await fs.appendFile(ENGINE_RESULTS_PATH, new TextEncoder().encode('{"id":"r:engine:chan'));
    const c = await openMeridian({ fs, now: () => Date.now() / 1000, zone: "Australia/Sydney" });
    expect(await c.evidence.receipt(r.id)).toEqual(receipt);
  }, 120_000);

  it("keep only the newest results, and the file stays bounded", async () => {
    const fs = new MemoryFs();
    const keep3 = { engine: (ctx: Parameters<typeof realEngine>[0]) => realEngine(ctx, { keep: 3 }) };
    const a = await makeReal(7, { fs, ...keep3 });
    const ids: string[] = [];
    for (const m of METHODS) ids.push((await a.engine.run(m, {}).done).id);
    expect(new Set(ids).size).toBe(METHODS.length);
    const lines = new TextDecoder().decode((await fs.readFile(ENGINE_RESULTS_PATH))!).trim().split("\n");
    expect(lines.length).toBeLessThanOrEqual(6);
    const b = await openMeridian({ fs, now: () => Date.now() / 1000, zone: "Australia/Sydney", ...keep3 });
    for (const id of ids.slice(-3)) expect((await b.evidence.receipt(id)).id).toBe(id);
    for (const id of ids.slice(0, -3)) await expect(b.evidence.receipt(id)).rejects.toMatchObject({ code: "not_found" });
  }, 120_000);

  it("are those of the vault restored, not of the vault before", async () => {
    const fs = new MemoryFs();
    const backups = new MemoryFs();
    const a = await makeReal(7, { fs, backups });
    const kept = await a.engine.run("baseline", {}).done;
    const backup = await a.vault.backup().done;
    const later = await a.engine.run("trend", {}).done;
    expect((await a.evidence.receipt(later.id)).id).toBe(later.id);
    await a.vault.restore(backup.path).done;
    expect((await a.evidence.receipt(kept.id)).id).toBe(kept.id);
    await expect(a.evidence.receipt(later.id)).rejects.toMatchObject({ code: "not_found" });
  }, 120_000);
});
