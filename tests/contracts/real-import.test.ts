/**
 * The real core's import end to end: the snapshot is derived and its facts worked out before it
 * is published, and the receipt names the days the watch recorded much less than usual.
 */
import { describe, expect, it } from "vitest";
import type { ImportPhase } from "@/contracts/types";
import { DERIVE_VERSION } from "@/derive/derive";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

type Gen = ReturnType<typeof generate>;

async function importInto(core: Awaited<ReturnType<typeof openMeridian>>, g: Gen) {
  const phases: ImportPhase[] = [];
  const h = core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" });
  h.onProgress((p) => {
    if (phases.at(-1) !== p.phase) phases.push(p.phase);
  });
  return { r: await h.done, phases };
}

describe("the real core's import", () => {
  it("derives the snapshot and its facts before publishing, and names the night the watch was charging", async () => {
    const g = generate("fortnight", 0, { format: "zip", seed: 3 });
    const fs = new MemoryFs();
    const core = await openMeridian({ fs, now: () => g.truth.snapshot.exportDate + 3600, zone: "Australia/Sydney" });
    const { r, phases } = await importInto(core, g);
    expect(r.outcome).toBe("published");
    expect(phases.slice(phases.indexOf("stage"))).toEqual(["stage", "derive", "facts", "publish", "done"]);
    expect(r.versions.derive).toBe(DERIVE_VERSION);
    expect(g.truth.planted.watchOffNights).toHaveLength(1);
    expect(r.thinCoverageDays).toEqual(g.truth.planted.watchOffNights);
    expect(r.headline).toMatch(/the watch recorded much less than usual on one day\.$/);
    // the derived cache was written during the import, so the first screen reads it
    expect((await fs.list("derived")).length).toBe(1);
  });

  it("names a day whose records have not synced yet, and stops naming it once they have", async () => {
    const week8 = generate("two-exports", 0, { format: "zip", seed: 3 });
    const week9 = generate("two-exports", 1, { format: "zip", seed: 3 });
    let now = week8.truth.snapshot.exportDate + 3600;
    const core = await openMeridian({ fs: new MemoryFs(), now: () => now, zone: "Australia/Sydney" });
    const a = (await importInto(core, week8)).r;
    const [sync1, sync2] = week9.truth.planted.lateSync;
    expect(week8.truth.planted.lateSync[0]!.visible).toBe(false);
    expect(a.thinCoverageDays).toEqual(expect.arrayContaining([...week8.truth.planted.watchOffNights, sync1!.date]));
    now = week9.truth.snapshot.exportDate + 3600;
    const staged = (await importInto(core, week9)).r;
    expect(staged.outcome).toBe("staged_for_review");
    const b = await core.ingest.decide(staged.importId, []);
    expect(b.outcome).toBe("published");
    expect(sync1!.visible).toBe(true);
    expect(sync2!.visible).toBe(false);
    expect(b.thinCoverageDays).toContain(sync2!.date);
    expect(b.thinCoverageDays).not.toContain(sync1!.date);
  });
});
