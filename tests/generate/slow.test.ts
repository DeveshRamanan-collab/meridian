/**
 * Speed and memory of the large presets. Slow (about 30 s), so only with MERIDIAN_SLOW=1:
 *
 *   MERIDIAN_SLOW=1 npx vitest run tests/generate/slow.test.ts
 *
 * Budgets from the brief: at least 40 MB/s of XML, and memory that does not grow with the
 * length of the history. Live memory is read after a forced garbage collection, because the
 * resident size of a process that is not under pressure mostly shows when V8 chose to collect.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { buildWorld, getPreset, renderSnapshot } from "../../tools/generate/index";

const SLOW = process.env.MERIDIAN_SLOW === "1";

setFlagsFromString("--expose_gc");
const gc = runInNewContext("gc") as () => void;

interface Run {
  mb: number;
  seconds: number;
  mbPerSecond: number;
  peakRssMb: number;
  /** Live heap after a forced collection, in MB, at each sample. */
  liveMb: number[];
}

function measure(name: string, limitMb = Infinity): Run & { truth: ReturnType<typeof renderSnapshot>["truth"] | null } {
  const p = getPreset(name);
  const world = buildWorld(p.options);
  gc();
  const t0 = performance.now();
  const r = renderSnapshot(world, p.snapshots, 0);
  let bytes = 0;
  let peak = 0;
  let k = 0;
  let pause = 0;
  let nextSample = 100e6;
  const liveMb: number[] = [];
  for (const c of r.xml()) {
    bytes += c.length;
    if ((++k & 31) === 0) peak = Math.max(peak, process.memoryUsage().rss);
    if (bytes >= nextSample) {
      // Sampling live memory costs a collection; leave that time out of the speed.
      const g0 = performance.now();
      gc();
      liveMb.push(Math.round(process.memoryUsage().heapUsed / 1e6));
      pause += performance.now() - g0;
      nextSample += 250e6;
    }
    if (bytes >= limitMb * 1e6) break;
  }
  const seconds = (performance.now() - t0 - pause) / 1000;
  peak = Math.max(peak, process.memoryUsage().rss);
  const mb = bytes / 1e6;
  return { mb, seconds, mbPerSecond: mb / seconds, peakRssMb: Math.round(peak / 1e6), liveMb, truth: limitMb === Infinity ? r.truth : null };
}

describe.skipIf(!SLOW)("large presets (MERIDIAN_SLOW=1)", () => {
  it("year: about 400 MB of XML at 40 MB/s or more, about 2,100 records a day", () => {
    const run = measure("year");
    const t = run.truth!;
    const perDay = t.counts.records.total / t.days.length;
    console.log(
      `year: ${run.mb.toFixed(0)} MB of XML in ${run.seconds.toFixed(1)} s = ${run.mbPerSecond.toFixed(0)} MB/s; peak RSS ${run.peakRssMb} MB; ` +
        `live heap ${run.liveMb.join(" → ")} MB; ${t.counts.records.total} records (${perDay.toFixed(0)} a day), ` +
        `${t.counts.elements.InstantaneousBeatsPerMinute} beats, ${t.counts.elements.MetadataEntry} metadata entries`,
    );
    expect(run.mbPerSecond).toBeGreaterThanOrEqual(40);
    expect(run.mb).toBeGreaterThan(300);
    expect(run.mb).toBeLessThan(550);
    expect(perDay).toBeGreaterThan(1800);
    expect(perDay).toBeLessThan(2600);
    // Grouping by type over the whole history keeps every day's plan (365 of them).
    expect(run.peakRssMb).toBeLessThan(700);
  });

  it("decade, cut after 1.5 GB: 40 MB/s or more and flat memory", () => {
    const run = measure("decade", 1500);
    console.log(`decade (first 1.5 GB): ${run.mb.toFixed(0)} MB of XML in ${run.seconds.toFixed(1)} s = ${run.mbPerSecond.toFixed(0)} MB/s; peak RSS ${run.peakRssMb} MB; live heap ${run.liveMb.join(" → ")} MB`);
    expect(run.mbPerSecond).toBeGreaterThanOrEqual(40);
    // Flat: after the first chunks, live memory grows by less than 10 MB over the next 1.25 GB.
    expect(run.liveMb.at(-1)! - run.liveMb[1]!).toBeLessThan(10);
    expect(run.peakRssMb).toBeLessThan(700);
  });
});
