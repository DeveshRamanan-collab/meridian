import { afterEach, describe, expect, it, vi } from "vitest";
import type { BaselineBand, MetricInfo, TimeRange } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { BAND_LABEL, LENSES, LENS_LANES, MAX_BINS, SPANS, STAGES_LANE, STAGES_MAX_SPAN, activeSpan, addLane, aroundRange, bandFits, bandKey, bandShows, bandStep, contains, fetchRange, hasSleep, hatchesGaps, isLens, isSparse, knownLanes, laneFormat, laneMetrics, laneSpec, laneUnit, lensLanes, minBinPx, moveLane, nothingOnScreen, openingRange, pickStep, raiseLanes, removeLane, spanRange, spanWords, wantedLanes, windowClock, windowTitle } from "@/app/views/timeline/timeline-rules";

import { dayStartUtc, localDayOf, localToUtc, utcToLocal } from "@/util/tz";

const DAY = 86400;
const WEEK = 7 * DAY;

const metric = (id: string, family: MetricInfo["family"], over: Partial<MetricInfo> = {}): MetricInfo => ({ id, label: id, family, kind: "discrete", unit: "count/min", displayUnits: [], maturity: "recorded_event", appleTypes: [], first: 0, last: 100 * DAY, sources: [], coverage90: 0.5, resolutions: [300, 3600, 86400, 604800], ...over });

describe("Timeline: lenses and lanes", () => {
  it("has seven lenses, each named, and knows a lens id from anything else", () => {
    expect(LENSES.map((l) => l.id)).toEqual(["mine", "sleep", "heart", "movement", "body", "environment", "logs"]);
    expect(LENSES.every((l) => l.label.length > 0)).toBe(true);
    expect(isLens("heart")).toBe(true);
    expect(isLens("nonsense")).toBe(false);
    expect(isLens(undefined)).toBe(false);
  });

  it("opens a lens on its leading metrics, then the rest of its families by how well they were recorded", () => {
    const metrics = [metric("hr.walking", "heart", { coverage90: 0.2 }), metric("hr.recovery", "heart", { coverage90: 0.9 }), metric("hr.resting", "heart"), metric("hr", "heart"), metric("steps", "activity")];
    expect(lensLanes("heart", metrics)).toEqual(["hr", "hr.resting", "hr.recovery", "hr.walking"]);
    expect(lensLanes("movement", metrics)).toEqual(["steps"]);
    expect(lensLanes("environment", metrics)).toEqual([]);
  });

  it("leaves out a metric that has no records and never opens more lanes than the limit", () => {
    const many = Array.from({ length: 12 }, (_, i) => metric(`heart.extra${i}`, "heart"));
    expect(lensLanes("heart", many)).toHaveLength(LENS_LANES);
    expect(lensLanes("heart", many, 3)).toHaveLength(3);
    expect(lensLanes("heart", [metric("hr", "heart", { first: null, last: null })])).toEqual([]);
  });

  it("starts the Sleep lens with the night-by-night stages, and My lanes with a spread across families", () => {
    const metrics = [metric("sleep.asleep", "sleep"), metric("hr.resting", "heart"), metric("steps", "activity"), metric("weight", "body")];
    expect(lensLanes("sleep", metrics)).toEqual([STAGES_LANE, "sleep.asleep"]);
    expect(lensLanes("mine", metrics)).toEqual(["sleep.asleep", "hr.resting", "steps"]);
    expect(lensLanes("sleep", [])).toEqual([]);
  });

  it("adds, removes and moves a lane without changing the list it was given", () => {
    const lanes = ["a", "b", "c"];
    expect(addLane(lanes, "d")).toEqual(["a", "b", "c", "d"]);
    expect(addLane(lanes, "b")).toEqual(lanes);
    expect(removeLane(lanes, "b")).toEqual(["a", "c"]);
    expect(moveLane(lanes, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveLane(lanes, "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveLane(lanes, "a", -1)).toEqual(lanes);
    expect(moveLane(lanes, "c", 1)).toEqual(lanes);
    expect(moveLane(lanes, "missing", 1)).toEqual(lanes);
    expect(lanes).toEqual(["a", "b", "c"]);
  });

  it("puts the metrics chosen elsewhere at the top, in their order, adding any that were not shown", () => {
    expect(raiseLanes(["a", "b", "c"], ["c", "x"])).toEqual(["c", "x", "a", "b"]);
    expect(raiseLanes(["a", "b"], [])).toEqual(["a", "b"]);
    expect(raiseLanes(["a", "b"], ["b", "b"])).toEqual(["b", "a"]);
  });

  it("drops a remembered lane whose metric this snapshot does not have, but keeps the stages lane", () => {
    expect(knownLanes(["hr", STAGES_LANE, "gone"], [metric("hr", "heart")])).toEqual(["hr", STAGES_LANE]);
  });

  it("writes a share of a whole as a percentage, so its axis does not read 0.9 on every tick", () => {
    const efficiency = laneFormat(metric("sleep.efficiency", "sleep", { unit: "none", displayUnits: ["%"] }))!;
    expect([0.9, 0.92, 0.925, 0.9190210249671484, 1].map(efficiency)).toEqual(["90%", "92%", "92.5%", "91.9%", "100%"]);
    // A plain number without a unit, and every metric with one, is written by its unit as before.
    expect(laneFormat(metric("mix", "activity", { unit: "none", displayUnits: [] }))).toBeUndefined();
    expect(laneFormat(metric("spo2", "breathing", { unit: "%", displayUnits: ["%"] }))).toBeUndefined();
    expect(laneFormat(metric("hr", "heart"))).toBeUndefined();
  });

  it("writes a breathing rate in breaths a minute, never as a pulse", () => {
    const text = (s: string | undefined) => s?.replace(/\s/g, " ");
    const resp = metric("resp", "breathing");
    // Counted a minute, as a pulse is: written by its unit alone it read "15 bpm" under the pointer and "bpm" beside its name.
    expect(laneUnit(resp)).toBe("breaths/min");
    const breaths = laneFormat(resp)!;
    expect(text(breaths(14.52))).toBe("14.5 breaths/min");
    // The axis leaves the unit to the lane's name, and a low and a high say it once.
    expect([13, 14.5].map(breaths.axis!)).toEqual(["13.0", "14.5"]);
    expect(text(breaths.range!(13.96, 15.04))).toBe("14.0–15.0 breaths/min");
    expect(laneUnit(metric("hr", "heart"))).toBe("bpm");
    // Minutes and metres are said by the axis; a count has no unit to say.
    expect(laneUnit(metric("sleep.asleep", "sleep", { unit: "min" }))).toBeUndefined();
    expect(laneUnit(metric("distance", "activity", { unit: "m" }))).toBeUndefined();
    expect(laneUnit(metric("steps", "activity", { unit: "count" }))).toBeUndefined();
  });

  describe("the sleep intervals as they were recorded", () => {
    // The real core lists the raw intervals as a metric named "sleep", whose bins count intervals. It is never a lane.
    const raw = metric("sleep", "sleep", { kind: "interval", unit: "min", coverage90: 1 });
    const recorded = [raw, metric("mindful.min", "mind"), metric("hr.resting", "heart"), metric("steps", "activity")];

    it("are not a lane of their own in any lens, nor among the lanes that can be added", () => {
      expect(laneMetrics(recorded).map((m) => m.id)).toEqual(["mindful.min", "hr.resting", "steps"]);
      for (const lens of LENSES) expect(lensLanes(lens.id, recorded), lens.id).not.toContain("sleep");
    });

    it("are drawn by the stages lane, which the Sleep lens opens with when there are nights", () => {
      expect(hasSleep(recorded)).toBe(true);
      expect(lensLanes("sleep", recorded)).toEqual([STAGES_LANE]);
      expect(lensLanes("sleep", [raw, metric("sleep.asleep", "sleep")])).toEqual([STAGES_LANE, "sleep.asleep"]);
      // A vault with a pulse and no nights has no stages to draw.
      expect(hasSleep([metric("hr.resting", "heart")])).toBe(false);
      expect(lensLanes("sleep", [metric("hr.resting", "heart")])).toEqual([]);
      expect(hasSleep([metric("sleep", "sleep", { first: null, last: null })])).toBe(false);
    });

    it("drop out of a lane list kept from before", () => {
      expect(knownLanes(["sleep", "hr.resting", STAGES_LANE], recorded)).toEqual(["hr.resting", STAGES_LANE]);
    });

    it("lead with the stages lane when chosen on another screen", () => {
      expect(wantedLanes(["sleep", "hr.resting"], recorded)).toEqual([STAGES_LANE, "hr.resting"]);
      expect(wantedLanes(["sleep"], [metric("hr.resting", "heart")])).toEqual([]);
      expect(wantedLanes(["gone", "steps", "steps"], recorded)).toEqual(["steps"]);
      expect(raiseLanes(["steps", "hr.resting"], wantedLanes(["sleep"], recorded))).toEqual([STAGES_LANE, "steps", "hr.resting"]);
    });
  });
});

describe("Timeline: how a lane is drawn", () => {
  it("draws things that add up as bars of the bin's total, and readings as a line with the lowest-to-highest envelope", () => {
    for (const kind of ["cumulative", "interval", "category"] as const) expect(laneSpec({ kind, unit: "count" })).toEqual({ draw: "bars", value: "sum", envelope: false });
    expect(laneSpec({ kind: "discrete", unit: "count/min" })).toEqual({ draw: "line", value: "mean", envelope: true });
  });

  it("draws a once-a-day derived value, a rating or a clock time as a plain line", () => {
    expect(laneSpec({ kind: "derived", unit: "%" }).envelope).toBe(false);
    expect(laneSpec({ kind: "discrete", unit: "score" })).toEqual({ draw: "line", value: "mean", envelope: false });
    expect(laneSpec({ kind: "discrete", unit: "clock" }).envelope).toBe(false);
  });

  it("calls a lane sparse only when fewer than a quarter of its bins hold a sample", () => {
    expect(isSparse(Uint32Array.from([1, 0, 0, 0, 0, 0, 0, 0]))).toBe(true);
    expect(isSparse(Uint32Array.from([1, 0, 0, 0]))).toBe(false);
    expect(isSparse(Uint32Array.from([3, 2, 0, 5]))).toBe(false);
    expect(isSparse(new Uint32Array(0))).toBe(false);
  });

  it("hatches empty bins finer than a day unless the lane is sparse, and empty days only where most days have a value", () => {
    const hour = Uint32Array.from([1, 1, 0, 0, 0, 1, 0, 0]);
    // Three of eight five-minute or hourly bins hold a sample: not sparse, so the spaces are hatched.
    expect(hatchesGaps(300, hour)).toBe(true);
    expect(hatchesGaps(3600, hour)).toBe(true);
    expect(hatchesGaps(3600, Uint32Array.from([1, 0, 0, 0, 0, 0, 0, 0]))).toBe(false);
    // The same three of eight as days (a weigh-in a few times a week): the spaces are how it is recorded.
    expect(hatchesGaps(86400, hour)).toBe(false);
    expect(hatchesGaps(604800, hour)).toBe(false);
    // A daily value with a day missing: the missing day is news.
    expect(hatchesGaps(86400, Uint32Array.from([1, 1, 1, 0, 1, 1, 1]))).toBe(true);
  });

  it("says nothing was recorded only when the slice covers the screen and holds no sample there", () => {
    const hour = 3600;
    const t0 = 1_780_000_000;
    const slice = (count: number[], starts?: number[]) => ({ t0, step: hour, count: Uint32Array.from(count), starts: starts ? Float64Array.from(starts) : undefined });
    const hours = (a: number, b: number) => ({ start: t0 + a * hour, end: t0 + b * hour });
    // Six empty hours on screen, inside a slice of eight.
    expect(nothingOnScreen(slice([0, 0, 0, 0, 0, 0, 0, 0]), hours(1, 7))).toBe(true);
    // A sample off screen does not count; one on screen does, even in a bin that is only partly on screen.
    expect(nothingOnScreen(slice([2, 0, 0, 0, 0, 0, 0, 5]), hours(1, 7))).toBe(true);
    expect(nothingOnScreen(slice([0, 0, 0, 1, 0, 0, 0, 0]), hours(1, 7))).toBe(false);
    expect(nothingOnScreen(slice([2, 0, 0, 0, 0, 0, 0, 0]), hours(0.5, 7))).toBe(false);
    // A slice that stops short of either end of the screen is not evidence: it may still be loading.
    expect(nothingOnScreen(slice([0, 0, 0, 0]), hours(1, 7))).toBe(false);
    expect(nothingOnScreen(slice([0, 0, 0, 0]), hours(-2, 3))).toBe(false);
    expect(nothingOnScreen(slice([]), hours(0, 1))).toBe(false);
    expect(nothingOnScreen(slice([0, 0]), { start: t0 + hour, end: t0 + hour })).toBe(false);
    // Bins of unequal length (a daylight-saving day) are placed by their own starts.
    const starts = [t0, t0 + 23 * hour, t0 + 47 * hour];
    const days = { t0, step: 24 * hour, count: Uint32Array.from([0, 0, 4]), starts: Float64Array.from(starts) };
    expect(nothingOnScreen(days, { start: t0, end: t0 + 47 * hour })).toBe(true);
    expect(nothingOnScreen(days, { start: t0, end: t0 + 48 * hour })).toBe(false);
  });
});

describe("Timeline: your usual range behind a lane", () => {
  const band = (low: number[], high: number[], o: Partial<BaselineBand> = {}): BaselineBand => ({
    metric: "hr.resting",
    snapshot: "s1",
    unit: "count/min",
    t0: 0,
    step: 86400,
    starts: Float64Array.from(low, (_, i) => i * 86400),
    center: Float64Array.from(low, (v, i) => (v + high[i]!) / 2),
    low: Float64Array.from(low),
    high: Float64Array.from(high),
    windowDays: 28,
    words: "Your normal: the core's own description.",
    ...o,
  });

  it("is asked for at day and week bins only", () => {
    expect(bandStep(86400)).toBe(86400);
    expect(bandStep(604800)).toBe(604800);
    for (const finer of [60, 300, 3600]) expect(bandStep(finer)).toBeNull();
  });

  it("is drawn only with the bins it was made for: the same metric, snapshot and step", () => {
    const b = band([52, 53], [57, 58]);
    expect(bandFits(b, { metric: "hr.resting", snapshot: "s1", step: 86400 })).toBe(true);
    expect(bandFits(b, { metric: "hr.resting", snapshot: "s1", step: 604800 })).toBe(false);
    expect(bandFits(b, { metric: "hrv.sdnn", snapshot: "s1", step: 86400 })).toBe(false);
    expect(bandFits(b, { metric: "hr.resting", snapshot: "s2", step: 86400 })).toBe(false);
    expect(bandFits(null, { metric: "hr.resting", snapshot: "s1", step: 86400 })).toBe(false);
  });

  it("shows once any bin has both edges, and not for early history that has none", () => {
    expect(bandShows(band([NaN, 52], [NaN, 57]))).toBe(true);
    expect(bandShows(band([NaN, NaN], [NaN, NaN]))).toBe(false);
    expect(bandShows(band([52], [NaN]))).toBe(false);
    expect(bandShows(band([], []))).toBe(false);
  });

  it("is named on the lane with the core's own description, and says when it is drawn", () => {
    const key = bandKey(86400, band([52], [57]))!;
    expect(key).toMatchObject({ label: "Usual range", drawn: true });
    expect(key.tip).toBe("Your normal: the core's own description. It is drawn when a lane shows days or weeks.");
    expect(BAND_LABEL).toBe("Usual range");
  });

  it("says there is none yet where nothing in the window has enough history, and nothing at finer bins or before the band is read", () => {
    const none = bandKey(604800, band([NaN], [NaN], { step: 604800 }))!;
    expect(none).toMatchObject({ label: "No usual range yet", drawn: false });
    expect(none.tip).toMatch(/^Your normal: the core's own description\. Nothing in this window has that much history before it\./);
    expect(bandKey(3600, band([52], [57]))).toBeNull();
    expect(bandKey(86400, null)).toBeNull();
    // The band could not be worked out: the lane is still drawn, and says so.
    expect(bandKey(86400, null, true)).toMatchObject({ label: "Usual range not available", drawn: false });
    expect(bandKey(300, null, true)).toBeNull();
  });
});

describe("Timeline: the level of detail", () => {
  const levels = [60, 300, 3600, 86400, 604800];

  it("picks the finest level whose bins are still wide enough to see", () => {
    expect(pickStep(DAY, 1000, levels, 2.5)).toBe(300);
    expect(pickStep(WEEK, 1000, levels, 2.5)).toBe(3600);
    expect(pickStep(42 * DAY, 1000, levels, 2.5)).toBe(86400);
    expect(pickStep(3 * 365 * DAY, 1000, levels, 2.5)).toBe(604800);
    expect(pickStep(3600, 1000, levels, 2.5)).toBe(60);
  });

  it("gives bars more room than a line, so the same window can sit one level coarser", () => {
    const bars = minBinPx({ draw: "bars", value: "sum", envelope: false });
    const line = minBinPx({ draw: "line", value: "mean", envelope: true });
    expect(bars).toBeGreaterThan(line);
    expect(pickStep(DAY, 1000, levels, line)).toBe(300);
    expect(pickStep(DAY, 1000, levels, bars)).toBe(3600);
  });

  it("only ever answers with a level the metric has", () => {
    expect(pickStep(DAY, 1000, [86400, 604800], 2.5)).toBe(86400);
    expect(pickStep(50 * 365 * DAY, 300, [86400, 604800], 5)).toBe(604800);
    expect(pickStep(DAY, 1000, [604800, 86400], 2.5)).toBe(86400);
    expect(pickStep(0, 1000, levels, 2.5)).toBe(604800);
    expect(pickStep(DAY, 0, levels, 2.5)).toBe(604800);
    expect(pickStep(DAY, 1000, [], 2.5)).toBe(86400);
  });

  it("uses a finer level on a wider lane", () => {
    expect(pickStep(30 * DAY, 400, levels, 2.5)).toBe(86400);
    expect(pickStep(30 * DAY, 2000, levels, 2.5)).toBe(3600);
  });
});

describe("Timeline: what is asked of the core", () => {
  const extent: TimeRange = { start: 0, end: 600 * DAY };

  it("asks for the window and about as much again on each side, on whole bins", () => {
    const range = { start: 300 * DAY + 1234, end: 307 * DAY + 1234 };
    const ask = fetchRange(range, 3600, extent);
    expect(ask.start).toBeLessThanOrEqual(range.start - 3 * DAY);
    expect(ask.end).toBeGreaterThanOrEqual(range.end + 3 * DAY);
    expect(ask.start % 3600).toBe(0);
    expect(ask.end % 3600).toBe(0);
    expect(contains(ask, range)).toBe(true);
  });

  it("asks for the same slice after a small pan or a nudge of the zoom, so the answer comes from the cache", () => {
    const base = fetchRange({ start: 300 * DAY, end: 307 * DAY }, 3600, extent);
    expect(fetchRange({ start: 300 * DAY + 3 * 3600, end: 307 * DAY + 3 * 3600 }, 3600, extent)).toEqual(base);
    expect(fetchRange({ start: 300 * DAY + 3600, end: 307 * DAY - 3600 }, 3600, extent)).toEqual(base);
  });

  it("never asks for more than the largest read, and keeps the window inside it", () => {
    const range = { start: 100 * DAY, end: 100 * DAY + 4000 * 60 };
    const ask = fetchRange(range, 60, { start: 0, end: 600 * DAY });
    expect((ask.end - ask.start) / 60).toBeLessThanOrEqual(MAX_BINS);
    expect(contains(ask, range)).toBe(true);
  });

  it("does not ask for time outside the data, beyond one bin at each end", () => {
    const ask = fetchRange({ start: 0, end: 600 * DAY }, 86400, extent);
    expect(ask.start).toBeGreaterThanOrEqual(extent.start - DAY);
    expect(ask.end).toBeLessThanOrEqual(extent.end + DAY);
    const early = fetchRange({ start: 0, end: 7 * DAY }, 3600, extent);
    expect(early.start).toBeGreaterThanOrEqual(-3600);
  });

  it("falls back to the whole data when the window lies outside it", () => {
    expect(fetchRange({ start: 900 * DAY, end: 910 * DAY }, 86400, extent)).toEqual(extent);
  });
});

describe("Timeline: the window", () => {
  const extent: TimeRange = { start: 0, end: 500 * DAY };

  it("has six preset lengths, from a day to everything", () => {
    expect(SPANS.map((s) => s.id)).toEqual(["day", "week", "month", "quarter", "year", "all"]);
    expect(SPANS.at(-1)!.seconds).toBeNull();
  });

  it("zooms to a preset around the anchor, keeping it at the same place on screen", () => {
    const range = { start: 100 * DAY, end: 200 * DAY };
    const anchor = 175 * DAY;
    const week = spanRange("week", range, extent, anchor);
    expect(week.end - week.start).toBe(WEEK);
    expect((anchor - week.start) / WEEK).toBeCloseTo(0.75, 6);
    const centred = spanRange("month", range, extent);
    expect((centred.start + centred.end) / 2).toBeCloseTo(150 * DAY, 3);
  });

  it("keeps a preset window inside the data, and shows everything when the preset is longer than the data", () => {
    const atEnd = spanRange("week", { start: 400 * DAY, end: 500 * DAY }, extent, 499.9 * DAY);
    expect(atEnd.end).toBeLessThanOrEqual(extent.end);
    expect(atEnd.end - atEnd.start).toBe(WEEK);
    const atStart = spanRange("month", { start: 0, end: 100 * DAY }, extent, 0);
    expect(atStart.start).toBe(0);
    expect(spanRange("all", { start: 10, end: 20 }, extent)).toEqual(extent);
    expect(spanRange("year", { start: 10, end: 20 }, { start: 0, end: 200 * DAY })).toEqual({ start: 0, end: 200 * DAY });
  });

  it("keeps the week in the top bar whole when a preset has room for it", () => {
    // The week sits at the right edge of a long window: anchored at its middle, a month would end in the middle of the week.
    const week = { start: 480 * DAY, end: 487 * DAY };
    const range = { start: 0, end: 487 * DAY + DAY / 2 };
    const cut = spanRange("month", range, extent, 483.5 * DAY);
    expect(cut.end).toBeLessThan(week.end);
    const whole = spanRange("month", range, extent, 483.5 * DAY, { keep: week });
    expect(whole.end - whole.start).toBe(30 * DAY);
    expect(whole.start).toBeLessThanOrEqual(week.start);
    expect(whole.end).toBeGreaterThanOrEqual(week.end);
    // A week is exactly the week; a day has no room for it and follows the anchor.
    expect(spanRange("week", range, extent, 483.5 * DAY, { keep: week })).toEqual(week);
    const day = spanRange("day", range, extent, 483.5 * DAY, { keep: week });
    expect(day.end - day.start).toBe(DAY);
    expect(day.start).toBeLessThanOrEqual(483.5 * DAY);
    expect(day.end).toBeGreaterThanOrEqual(483.5 * DAY);
  });

  it("shows whole days when it is given the days", () => {
    const days = { dayOf: (t: number) => Math.floor(t / DAY), startOf: (d: number) => d * DAY };
    // A window that starts at 3 pm: a day is the day that holds the anchor, midnight to midnight.
    const range = { start: 100 * DAY + 15 * 3600, end: 109 * DAY + 15 * 3600 };
    expect(spanRange("day", range, extent, 104 * DAY + 20 * 3600, { days })).toEqual({ start: 104 * DAY, end: 105 * DAY });
    // Longer presets start at the nearest midnight, so the anchor moves by half a day at most.
    const month = spanRange("month", range, extent, 105 * DAY, { days });
    expect(month.start % DAY).toBe(0);
    expect(month.end - month.start).toBe(30 * DAY);
    const loose = spanRange("month", range, extent, 105 * DAY);
    expect(Math.abs(month.start - loose.start)).toBeLessThanOrEqual(DAY / 2);
    // With the week kept as well, the week is whole and so are the days.
    const week = { start: 105 * DAY, end: 112 * DAY };
    const kept = spanRange("month", { start: 0, end: 112 * DAY + 3600 }, extent, 108.5 * DAY, { keep: week, days });
    expect(kept.start % DAY).toBe(0);
    expect(kept.start).toBeLessThanOrEqual(week.start);
    expect(kept.end).toBeGreaterThanOrEqual(week.end);
    // Still inside the data at both ends.
    expect(spanRange("week", { start: 400 * DAY, end: 500 * DAY }, extent, 499.9 * DAY, { days })).toEqual({ start: extent.end - WEEK, end: extent.end });
    expect(spanRange("day", { start: 0, end: 100 * DAY }, extent, 0, { days })).toEqual({ start: 0, end: DAY });
  });

  it("cuts days where the display zone does, clock changes included", () => {
    const zone = "Australia/Sydney";
    const days = { dayOf: (t: number) => localDayOf(zone, t), startOf: (d: number) => dayStartUtc(zone, d) };
    const far = { start: localToUtc(zone, 2025, 1, 1), end: localToUtc(zone, 2027, 1, 1) };
    // Sunday 4 October 2026 has 23 hours in Sydney.
    const noon = localToUtc(zone, 2026, 10, 4, 12);
    const day = spanRange("day", { start: noon - 5 * DAY, end: noon + 5 * DAY }, far, noon, { days });
    expect(day).toEqual({ start: localToUtc(zone, 2026, 10, 4), end: localToUtc(zone, 2026, 10, 5) });
    expect(day.end - day.start).toBe(23 * 3600);
    expect(activeSpan(day, far)).toBe("day");
    const week = spanRange("week", { start: noon - 20 * DAY, end: noon + 20 * DAY }, far, noon, { days });
    expect(utcToLocal(zone, week.start).hour).toBe(0);
    expect(utcToLocal(zone, week.end).hour).toBe(0);
    expect(activeSpan(week, far)).toBe("week");
  });

  it("marks the preset the window is showing, and none when it is in between", () => {
    expect(activeSpan({ start: 10 * DAY, end: 17 * DAY }, extent)).toBe("week");
    expect(activeSpan({ start: 10 * DAY, end: 17.05 * DAY }, extent)).toBe("week");
    expect(activeSpan({ start: 10 * DAY, end: 22 * DAY }, extent)).toBeNull();
    expect(activeSpan(extent, extent)).toBe("all");
    for (const s of SPANS) expect(activeSpan(spanRange(s.id, { start: 200 * DAY, end: 300 * DAY }, extent), extent)).toBe(s.id);
  });

  it("titles the window with days only, and gives a short window its clock times apart", () => {
    const zone = "Australia/Sydney";
    const at = (d: number, h = 0, m = 0) => localToUtc(zone, 2026, 11, d, h, m);
    // A whole day, and any window inside one day, is that day.
    expect(windowTitle({ start: at(26), end: at(27) }, zone)).toBe("Thu 26 Nov 2026");
    expect(windowClock({ start: at(26), end: at(27) }, zone)).toBe("");
    expect(windowTitle({ start: at(26, 9), end: at(26, 15, 30) }, zone)).toBe("Thu 26 Nov 2026");
    // The space before "am" is a thin one; any space will do here.
    const plain = (text: string) => text.replace(/\s/g, " ");
    expect(plain(windowClock({ start: at(26, 9), end: at(26, 15, 30) }, zone))).toBe("9:00 am to 3:30 pm");
    // A day's worth across two days keeps a short title; the times go under it.
    const across = { start: at(25, 23, 56), end: at(26, 23, 56) };
    expect(windowTitle(across, zone)).toBe("25 Nov to 26 Nov 2026");
    expect(plain(windowClock(across, zone))).toBe("11:56 pm to 11:56 pm");
    // Longer windows are two dates, with the first year only when it differs.
    expect(windowTitle({ start: localToUtc(zone, 2026, 10, 27), end: at(27) }, zone)).toBe("27 Oct to 26 Nov 2026");
    expect(windowClock({ start: localToUtc(zone, 2026, 10, 27), end: at(27) }, zone)).toBe("");
    expect(windowTitle({ start: localToUtc(zone, 2025, 5, 16), end: at(30, 12) }, zone)).toBe("16 May 2025 to 30 Nov 2026");
    // The title is never longer than two dates, whatever the window.
    for (const span of [600, 3600, 5 * 3600, 20 * 3600, 30 * 3600, 3 * DAY, 400 * DAY]) expect(windowTitle({ start: at(25, 23, 56), end: at(25, 23, 56) + span }, zone).length).toBeLessThanOrEqual("16 May 2025 to 30 Nov 2026".length);
  });

  it("opens on six weeks ending with the week on screen, pulled inside the data", () => {
    const week = { start: 400 * DAY, end: 407 * DAY };
    expect(openingRange(week, extent)).toEqual({ start: 365 * DAY, end: 407 * DAY });
    expect(openingRange({ start: 0, end: WEEK }, extent)).toEqual({ start: 0, end: 42 * DAY });
    expect(openingRange({ start: 497 * DAY, end: 504 * DAY }, extent)).toEqual({ start: 458 * DAY, end: 500 * DAY });
    expect(openingRange(week, { start: 390 * DAY, end: 410 * DAY })).toEqual({ start: 390 * DAY, end: 410 * DAY });
  });

  it("zooms to a chosen range with a little room on each side", () => {
    const around = aroundRange({ start: 100 * DAY, end: 110 * DAY }, extent);
    expect(around.start).toBeCloseTo(98.5 * DAY, 3);
    expect(around.end).toBeCloseTo(111.5 * DAY, 3);
    expect(aroundRange({ start: 0, end: 10 * DAY }, extent).start).toBe(0);
    expect(aroundRange({ start: 900 * DAY, end: 910 * DAY }, extent)).toEqual(extent);
  });

  it("says how much time is on screen in the largest unit that reads well", () => {
    expect(spanWords(42 * DAY)).toBe("42 days");
    expect(spanWords(DAY)).toBe("24 hours");
    expect(spanWords(6 * 3600)).toBe("6 hours");
    expect(spanWords(3600)).toBe("60 minutes");
    expect(spanWords(20)).toBe("1 minute");
    expect(spanWords(3 * 365 * DAY)).toBe("3 years");
    expect(spanWords(2.5 * 365 * DAY)).toBe("2.5 years");
  });

  it("draws sleep stages night by night only up to about four months", () => {
    expect(STAGES_MAX_SPAN).toBe(120 * DAY);
  });
});

describe("Timeline: remembered arrangement", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function withStorage(start?: string): Map<string, string> {
    const kept = new Map<string, string>();
    if (start !== undefined) kept.set("meridian.timeline", start);
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    return kept;
  }

  it("remembers the lens and each lens's lanes, and forgets a lens's lanes on reset", async () => {
    const kept = withStorage();
    const state = await import("@/app/views/timeline/state");
    expect(state.lens.value).toBe("mine");
    state.setLens("heart");
    state.arrange("heart", ["hr", "hrv.sdnn"]);
    expect(JSON.parse(kept.get("meridian.timeline")!)).toEqual({ lens: "heart", arranged: { heart: ["hr", "hrv.sdnn"] } });
    state.arrange("heart", null);
    expect(state.arranged.value.heart).toBeUndefined();
    expect(JSON.parse(kept.get("meridian.timeline")!)).toEqual({ lens: "heart", arranged: {} });
  });

  it("reads back what it stored and ignores anything that is not a lens or a list of names", async () => {
    withStorage(JSON.stringify({ lens: "sleep", arranged: { sleep: ["sleep.asleep", 7, null], nonsense: ["x"], heart: "hr" } }));
    const state = await import("@/app/views/timeline/state");
    expect(state.lens.value).toBe("sleep");
    expect(state.arranged.value).toEqual({ sleep: ["sleep.asleep"] });
  });

  it("starts from the defaults when storage holds something else or cannot be read", async () => {
    withStorage("not json");
    const broken = await import("@/app/views/timeline/state");
    expect(broken.lens.value).toBe("mine");
    expect(broken.arranged.value).toEqual({});
    vi.resetModules();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const blocked = await import("@/app/views/timeline/state");
    expect(() => blocked.setLens("logs")).not.toThrow();
    expect(blocked.lens.value).toBe("logs");
  });

  it("keeps one shared window while the zone and the data stay the same, and starts a new one when they change", async () => {
    withStorage();
    const state = await import("@/app/views/timeline/state");
    const extent = { start: 0, end: 500 * DAY };
    const opening = { start: 400 * DAY, end: 442 * DAY };
    const link = state.timelineLink("Australia/Sydney", extent, opening);
    expect(link.range.value).toEqual(opening);
    link.range.value = { start: 100 * DAY, end: 107 * DAY };
    expect(state.timelineLink("Australia/Sydney", extent, opening)).toBe(link);
    expect(state.timelineLink("Australia/Sydney", extent, opening).range.value).toEqual({ start: 100 * DAY, end: 107 * DAY });
    const moved = state.timelineLink("Europe/Paris", extent, opening);
    expect(moved).not.toBe(link);
    expect(moved.range.value).toEqual(opening);
    expect(state.timelineLink("Europe/Paris", { start: 0, end: 507 * DAY }, opening)).not.toBe(moved);
  });
});

describe("Timeline: against the mock core", () => {
  const widths = [320, 900, 1600];
  const spans = [DAY, WEEK, 42 * DAY, 365 * DAY];

  it("opens every lens on lanes the vault has", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const metrics = await c.query.metrics();
    const ids = new Set(metrics.map((m) => m.id));
    for (const lens of LENSES) {
      const lanes = lensLanes(lens.id, metrics);
      expect(lanes.length, lens.id).toBeGreaterThan(0);
      expect(lanes.length, lens.id).toBeLessThanOrEqual(LENS_LANES);
      expect(new Set(lanes).size).toBe(lanes.length);
      for (const l of lanes) expect(l === STAGES_LANE || ids.has(l), `${lens.id}: ${l}`).toBe(true);
      if (lens.families.length > 0) for (const l of lanes) if (l !== STAGES_LANE) expect(lens.families, l).toContain(metrics.find((m) => m.id === l)!.family);
    }
  });

  it("reads a lane's usual range bin for bin with the lane at day and week steps, and the core refuses it at finer ones", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const metrics = (await c.query.metrics()).filter((m) => m.first != null && m.last != null);
    const byId = new Map(metrics.map((m) => [m.id, m]));
    let drawn = 0;
    for (const id of lensLanes("mine", metrics)) {
      const m = byId.get(id)!;
      const extent = { start: m.first!, end: m.last! };
      for (const step of [86400, 604800] as const) {
        if (!m.resolutions.includes(step)) continue;
        const ask = fetchRange({ start: extent.end - 42 * DAY, end: extent.end }, step, extent);
        const [series, band] = await Promise.all([c.query.series({ metric: m.id, range: ask, step }), c.query.baselineBand({ metric: m.id, range: ask, step })]);
        expect(bandFits(band, series), `${id} at ${step}`).toBe(true);
        // One band value per bin of the lane, at the same starts, so the two are drawn on the same bins.
        expect(band.low.length, id).toBe(series.count.length);
        expect(Array.from(band.starts), id).toEqual(Array.from(series.starts ?? Float64Array.from(series.count, (_, i) => series.t0 + i * step)));
        for (let i = 0; i < band.low.length; i++) if (Number.isFinite(band.low[i]!)) expect(band.high[i]!, `${id} bin ${i}`).toBeGreaterThanOrEqual(band.low[i]!);
        const key = bandKey(series.step, band);
        expect(key?.tip, id).toContain(band.words);
        if (key?.drawn) drawn++;
      }
      await expect(c.query.baselineBand({ metric: m.id, range: { start: extent.end - DAY, end: extent.end }, step: 3600 as never })).rejects.toMatchObject({ code: "invalid_query" });
    }
    expect(drawn).toBeGreaterThan(4);
  });

  it("has no lanes to offer on an empty vault, where the core says nothing has been imported", async () => {
    const c = createMockMeridian({ empty: true, latencyMs: 0, timeScale: 0 });
    await expect(c.query.metrics()).rejects.toMatchObject({ code: "no_snapshot" });
    for (const lens of LENSES) expect(lensLanes(lens.id, [])).toEqual([]);
  });

  it("asks only for levels the core accepts, for every metric at every zoom and lane width", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const metrics = (await c.query.metrics()).filter((m) => m.first != null && m.last != null);
    expect(metrics.length).toBeGreaterThan(20);
    for (const m of metrics) {
      const extent = { start: m.first!, end: m.last! };
      const steps = new Set<number>();
      for (const span of spans) for (const width of widths) steps.add(pickStep(span, width, m.resolutions, minBinPx(laneSpec(m))));
      for (const step of steps) {
        expect(m.resolutions, `${m.id} at ${step}`).toContain(step);
        const range = { start: extent.end - Math.min(42 * DAY, step * 200), end: extent.end };
        const ask = fetchRange(range, step, extent);
        const slice = await c.query.series({ metric: m.id, range: ask, step: step as 60 | 300 | 3600 | 86400 | 604800 });
        expect(slice.step, m.id).toBe(step);
        expect(slice.count.length, m.id).toBeLessThanOrEqual(MAX_BINS + 2);
      }
    }
  });

  it("refuses a level the metric does not have, which is why the lane never asks for one", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const metrics = await c.query.metrics();
    const daily = metrics.find((m) => !m.resolutions.includes(300))!;
    await expect(c.query.series({ metric: daily.id, range: { start: daily.last! - DAY, end: daily.last! }, step: 300 })).rejects.toMatchObject({ code: "invalid_query" });
  });

  it("keeps the day's highest and lowest heart rate when five-minute bins are folded into hours", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const hr = (await c.query.metrics()).find((m) => m.id === "hr")!;
    const start = Math.floor((hr.last! - 3 * DAY) / DAY) * DAY;
    const range = { start, end: start + DAY };
    const fine = await c.query.series({ metric: "hr", range, step: 300 });
    const hours = await c.query.series({ metric: "hr", range, step: 3600 });
    expect(hours.t0).toBe(fine.t0);
    let samples = 0;
    for (let h = 0; h < hours.count.length; h++) {
      let lo = Infinity;
      let hi = -Infinity;
      let n = 0;
      for (let i = h * 12; i < h * 12 + 12 && i < fine.count.length; i++) {
        if (fine.count[i]! === 0) continue;
        lo = Math.min(lo, fine.min[i]!);
        hi = Math.max(hi, fine.max[i]!);
        n += fine.count[i]!;
      }
      expect(hours.count[h], `hour ${h}`).toBe(n);
      if (n === 0) continue;
      expect(hours.min[h], `hour ${h}`).toBe(lo);
      expect(hours.max[h], `hour ${h}`).toBe(hi);
      samples += n;
    }
    expect(samples).toBeGreaterThan(100);
  });
});
