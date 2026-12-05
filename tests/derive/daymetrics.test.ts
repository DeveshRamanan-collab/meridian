/**
 * Day-table columns served as metrics (NOTES D18): Time asleep,
 * overnight HRV and the other once-a-night values are listed by `query.metrics()` at day and week
 * steps, and `series` and `baselineBand` read them from the same day table `query.days()` serves,
 * on the real core with an invented export.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { MeridianCore } from "@/contracts";
import { MemoryFs } from "@/store/fs";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate, weekStartOf } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

vi.setConfig({ testTimeout: 120_000 });

const ZONE = "Australia/Sydney";
let core: MeridianCore;
let lastDay: number;

beforeAll(async () => {
  const g = generate("fortnight", 0, { format: "zip", seed: 3 });
  const now = g.truth.snapshot.exportDate + 3600;
  core = await openMeridian({ fs: new MemoryFs(), now: () => now, zone: ZONE });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  lastDay = localDayOf(ZONE, g.truth.snapshot.exportDate) - 1;
});

describe("day-table columns as metrics", () => {
  it("lists the nightly columns with day and week steps, beside the raw metrics", async () => {
    const ms = await core.query.metrics();
    const byId = new Map(ms.map((m) => [m.id, m]));
    const asleep = byId.get("sleep.asleep")!;
    expect(asleep).toMatchObject({ label: "Time asleep", family: "sleep", kind: "interval", unit: "min", resolutions: [86400, 604800], better: "higher" });
    expect(asleep.appleTypes).toEqual(["HKCategoryTypeIdentifierSleepAnalysis"]);
    expect(asleep.sources.length).toBeGreaterThan(0);
    expect(asleep.coverage90).toBeGreaterThan(0);
    expect(byId.get("sleep.onset")).toMatchObject({ kind: "derived", unit: "clock" });
    expect(byId.get("hrv.night")).toMatchObject({ kind: "derived", unit: "ms", family: "heart" });
    // raw metrics keep their own entry and levels
    expect(byId.get("steps")!.resolutions).toContain(3600);
    expect(ms.filter((m) => m.id === "sleep.asleep")).toHaveLength(1);
    // every listed metric can be drawn at its coarsest level
    for (const m of ms) expect(m.resolutions.length, m.id).toBeGreaterThan(0);
  });

  it("serves day bins equal to the day table, and week bins that add its days up", async () => {
    const from = lastDay - 27;
    const range = { start: dayStartUtc(ZONE, from), end: dayStartUtc(ZONE, lastDay + 1) };
    const t = await core.query.days({ from: isoDate(from), to: isoDate(lastDay), columns: ["sleep.asleep", "hrv.night"] });
    const steps = await core.query.series({ metric: "steps", range, step: 86400 });
    for (const id of ["sleep.asleep", "hrv.night"]) {
      const s = await core.query.series({ metric: id, range, step: 86400 });
      expect(s.step).toBe(86400);
      expect(s.count.length).toBe(28);
      // the same local days as a raw metric's day bins (travel days start at their own zone's midnight)
      expect(Array.from(s.starts!), id).toEqual(Array.from(steps.starts!));
      const col = t.columns[id]!;
      for (let i = 0; i < 28; i++) {
        if (Number.isFinite(col[i]!)) expect([s.count[i], s.sum[i]], `${id} ${t.dates[i]}`).toEqual([1, col[i]]);
        else expect(s.count[i], `${id} ${t.dates[i]}`).toBe(0);
      }
      const w = await core.query.series({ metric: id, range, step: 604800 });
      const first = weekStartOf(from, 0);
      const wt = await core.query.days({ from: isoDate(first), to: isoDate(first + 7 * w.count.length - 1), columns: [id] });
      for (let b = 0; b < w.count.length; b++) {
        const k0 = first + 7 * b;
        const vals = wt.dates.map((x, i) => [parseIsoDate(x), wt.columns[id]![i]!] as const).filter(([k, v]) => k >= k0 && k < k0 + 7 && Number.isFinite(v)).map(([, v]) => v);
        expect(w.count[b], `${id} week of ${isoDate(k0)}`).toBe(vals.length);
        if (vals.length) {
          expect(w.sum[b]).toBeCloseTo(vals.reduce((a, x) => a + x, 0), 9);
          expect(w.max[b]).toBe(Math.max(...vals));
        }
      }
    }
  });

  it("gives a usual range behind the lane, and refuses steps finer than a day", async () => {
    const range = { start: dayStartUtc(ZONE, lastDay - 13), end: dayStartUtc(ZONE, lastDay + 1) };
    const band = await core.query.baselineBand({ metric: "sleep.asleep", range, step: 86400 });
    expect(band.metric).toBe("sleep.asleep");
    expect(band.step).toBe(86400);
    const err = await core.query.series({ metric: "sleep.asleep", range, step: 3600 }).then(
      () => null,
      (e: { code: string; message: string }) => e,
    );
    expect(err).toMatchObject({ code: "invalid_query", message: "sleep.asleep has no level of 3600 seconds; available: 86400, 604800." });
    // with no step, a short range is read in days
    expect((await core.query.series({ metric: "sleep.onset", range })).step).toBe(86400);
  });
});
