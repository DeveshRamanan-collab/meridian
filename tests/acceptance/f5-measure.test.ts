/**
 * F5 acceptance tests for measuring better (PLAN.md section 30, F5; 19.15 and 22.6), run against
 * the real core through its contract on the "patterns" synthetic export, with an invented
 * afternoon fog rating logged through `core.logs.add`:
 *
 * - planted bad-day-only ratings are flagged (A86): fog that jumps after short nights, rated on
 *   90% of bad afternoons and 15% of the others, reads as "mostly difficult ones"; the same fog
 *   rated on random days, or every day, does not;
 * - the fog scenario suggests ordinary-day ratings (A70): the projection recommends rating at
 *   3 pm on days fixed in advance, ordinary days as well as difficult ones, never more of the same;
 * - a weigh-in plan shows its coverage gain (X12): on the export's own weigh-ins (about two a
 *   week) each extra weekly weigh-in adds a day in seven of coverage and narrows the interval.
 *
 * The generator's own planted mood bias is drawn independently of every measure, so no check on
 * the measures can see it; the last test says so (NOTES N16).
 */
import { describe, expect, it, vi } from "vitest";
import type { MeridianCore } from "@/contracts";
import type { RecordingBiasResult, ValueOfInformationResult } from "@/contracts/engine";
import { MemoryFs } from "@/store/fs";
import { createRng } from "@/util/random";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

vi.setConfig({ testTimeout: 180_000 });

const ZONE = "Australia/Sydney";

async function start(): Promise<{ core: MeridianCore; g: ReturnType<typeof generate>; first: number; last: number }> {
  const g = generate("patterns", 0, { format: "zip", seed: 5 });
  const clock = { now: g.truth.snapshot.exportDate + 3600 };
  const core = await openMeridian({ fs: new MemoryFs(), now: () => clock.now, zone: ZONE });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  const last = localDayOf(ZONE, g.truth.snapshot.exportDate) - 1;
  return { core, g, first: parseIsoDate("2026-01-05"), last };
}

/**
 * Invented afternoon fog: about 6 after a well-recorded night under 6 hours, about 2 otherwise.
 * `rated` decides which afternoons get a rating at 3 pm. Returns the number of short nights.
 */
async function logFog(core: MeridianCore, first: number, last: number, rated: (fog: number, rng: ReturnType<typeof createRng>) => boolean): Promise<number> {
  const t = await core.query.days({ from: isoDate(first), to: isoDate(last), columns: ["sleep.asleep", "cov.sleep"] });
  const rng = createRng("acceptance-fog");
  let short = 0;
  for (const [i, date] of t.dates.entries()) {
    const asleep = t.columns["sleep.asleep"]![i]!;
    const isShort = Number.isFinite(asleep) && t.columns["cov.sleep"]![i]! >= 0.6 && asleep < 360;
    if (isShort) short++;
    const fog = Math.max(0, Math.min(10, Math.round((isShort ? 5.5 : 2) + 1.2 * rng.normal())));
    if (!rated(fog, rng)) continue;
    const at = dayStartUtc(ZONE, parseIsoDate(date)) + 15 * 3600;
    await core.logs.add({ kind: "rating", key: "fog", value: fog, refersTo: { start: at, end: at + 3600 }, lane: "app", recordedAt: at + 30 });
  }
  return short;
}

describe("F5 acceptance: measuring better", () => {
  it("flags fog rated mostly on bad days, and suggests ordinary-day ratings", async () => {
    const { core, first, last } = await start();
    const short = await logFog(core, first, last, (fog, rng) => rng.next() < (fog >= 5 ? 0.9 : 0.15));
    expect(short).toBeGreaterThanOrEqual(15);

    // A86: the planted bad-day-only ratings are flagged
    const rb = await core.engine.run<RecordingBiasResult>("recording_bias", { column: "log.fog" }).done;
    expect(rb.result).toMatchObject({ column: "log.fog", worse: "higher", verdict: "mostly_bad_days", flagged: true });
    expect(rb.result.shift.low).toBeGreaterThan(0);
    expect(rb.result.coverage).toBeLessThan(0.5);
    expect(rb.summary).toMatch(/^You rated afternoon fog on \d+ of \d+ days \(\d+%\)\. Judging from your .*, the days you rated were mostly difficult ones: /);
    expect(rb.summary).toContain("so an average of your ratings makes those days look worse than they were.");
    expect((await core.evidence.reproduce(rb.id)).identical).toBe(true);

    // A70: the fog scenario suggests ordinary-day ratings
    const v = await core.engine.run<ValueOfInformationResult>("value_of_information", { outcome: "log.fog", driver: "short_sleep" }).done;
    const r = v.result;
    // the projection shows the very check above (same window, a year by default, and same interval)
    expect(r.recordingBias).toEqual({ verdict: "mostly_bad_days", shift: rb.result.shift.estimate, low: rb.result.shift.low, high: rb.result.shift.high });
    expect(r.recording.exposed!).toBeGreaterThan(2 * r.recording.other!);
    expect(r.lines[1]).toContain(" if the days behind it were typical ones.");
    expect(r.best).toMatch(/^days_[1-7]$/);
    const best = r.plans.find((p) => p.id === r.best)!;
    expect(best.removesBias).toBe(true);
    expect(r.measureNext.question).toBe("Is afternoon fog different after nights under 6 h asleep than after longer nights?");
    expect(r.measureNext.smallestInput).toMatch(/^A ten-second rating of afternoon fog at 3 pm .*for the next 4 weeks, .*ordinary days .*as well as difficult ones\.$/);
    expect(r.lines).toContain(
      "Judging from your other measures, the days you rated were mostly difficult ones, so more of the same would keep describing that kind of day however precise it got. The plans that fix the days in advance are judged on their own new entries alone.",
    );
    expect(v.summary.startsWith("Is afternoon fog different after nights under 6 h asleep than after longer nights? ")).toBe(true);
    const receipt = await core.evidence.receipt(v.id);
    expect(receipt.query).toMatchObject({ method: "value_of_information" });
    expect((await core.evidence.reproduce(v.id)).identical).toBe(true);
  });

  it("does not flag the same fog rated on random afternoons", async () => {
    const { core, first, last } = await start();
    await logFog(core, first, last, (_fog, rng) => rng.next() < 0.25);
    const rb = await core.engine.run<RecordingBiasResult>("recording_bias", { column: "log.fog" }).done;
    expect(rb.result.coverage).toBeGreaterThan(0.15);
    expect(rb.result.coverage).toBeLessThan(0.35);
    expect(rb.result.flagged).toBe(false);
    expect(rb.result.verdict).toBe("no_clear_bias");
    expect(rb.summary).not.toContain("mostly difficult ones");
    const v = await core.engine.run<ValueOfInformationResult>("value_of_information", { outcome: "log.fog", driver: "short_sleep" }).done;
    expect(v.result.recordingBias!.verdict).toBe("no_clear_bias");
    expect(v.result.lines.join(" ")).not.toContain("mostly difficult ones");
  });

  it("does not flag the same fog rated every afternoon", async () => {
    const { core, first, last } = await start();
    await logFog(core, first, last, () => true);
    const rb = await core.engine.run<RecordingBiasResult>("recording_bias", { column: "log.fog" }).done;
    expect(rb.result.flagged).toBe(false);
    expect(rb.result.verdict).toBe("no_clear_bias");
    expect(rb.summary).toContain("With every day rated, the choice of days cannot have moved the average.");
    const v = await core.engine.run<ValueOfInformationResult>("value_of_information", { outcome: "log.fog", driver: "short_sleep" }).done;
    expect(v.result.recordingBias!.verdict).toBe("no_clear_bias");
    expect(v.result.lines.join(" ")).not.toContain("mostly difficult ones");
    // rated every day, the short-night difference is already pinned down
    expect(v.result.now!.estimate).toBeGreaterThan(2.5);
    expect(v.result.now!.answered).toBe(true);
    expect(v.result.best).toBeNull();
  });

  it("plans weigh-ins with the coverage each one adds", async () => {
    const { core } = await start();
    const v = await core.engine.run<ValueOfInformationResult>("value_of_information", { outcome: "weight", driver: "none" }).done;
    const r = v.result;
    expect(r).toMatchObject({ outcome: "weight", unit: "kg", estimand: "trend", question: "Is weight changing over the next 4 weeks?", meaningful: 0.8 });
    const asNow = r.plans.find((p) => p.id === "as_now")!;
    // the export's scale is used on about two days a week (Tuesdays and Saturdays)
    expect(asNow.entriesPerWeek).toBeGreaterThan(1.5);
    expect(asNow.entriesPerWeek).toBeLessThan(2.8);
    const ladder = r.plans.filter((p) => p.id.startsWith("days_"));
    expect(ladder).toHaveLength(7);
    for (const [i, p] of ladder.entries()) {
      expect(p.coverage).toBeCloseTo((i + 1) / 7, 2);
      if (i > 0) {
        expect(p.marginal!.coverage).toBeCloseTo(1 / 7, 2);
        expect(p.halfWidth!).toBeLessThan(ladder[i - 1]!.halfWidth!);
      }
    }
    const best = r.plans.find((p) => p.id === r.best)!;
    expect(best.coverage).toBeGreaterThan(asNow.coverage);
    expect(best.halfWidth!).toBeLessThan(asNow.halfWidth!);
    expect(r.lines.join(" ")).toMatch(/Each extra weigh-in a week covers one more day in seven: going from about [\d.]+ to \d a week takes the share of days covered from \d+% to \d+% and the 95% interval from about ±[\d.]+ kg to ±[\d.]+ kg\./);
    expect(r.measureNext.smallestInput).toMatch(/^Weigh yourself in the morning /);
  });

  it("cannot see the generator's mood bias, which no measure reflects, and says so", async () => {
    const { core, g } = await start();
    // the generator logs mood on 90% of days rated 3 or lower and 35% of the others, and draws mood independently of everything
    expect(g.truth.planted.patterns.recordingBias).toMatchObject({ pBad: 0.9, pGood: 0.35 });
    for (const l of g.truth.logs.filter((x) => x.name === "mood")) await core.logs.add({ kind: "rating", key: "mood", value: l.value, refersTo: { start: l.time, end: l.time }, lane: "app" });
    const rb = await core.engine.run<RecordingBiasResult>("recording_bias", { column: "log.mood" }).done;
    expect(rb.result.worse).toBe("lower");
    expect(rb.result.flagged).toBe(false);
    expect(rb.summary).toContain("This check sees only what your measures show; days rated for reasons they do not reflect would not show here.");
  });
});
