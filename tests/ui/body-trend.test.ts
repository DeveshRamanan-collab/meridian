/**
 * Body, a measure's trend: the rules that read the core's answer and place it on the chart
 * (`views/body/trend-rules.ts`). They fit nothing: a line runs between the two ends given,
 * and what is carried on and its band stop where the numbers given stop. The last tests ask
 * the mock core, which runs the real trend code on invented data.
 */
import { describe, expect, it } from "vitest";
import type { MetricTrend } from "../../src/contracts";
import { createMockMeridian } from "../../src/contracts/mock";
import { SPANS, gutterFor, headingOf, headingWords, longerSpan, scaleWords, spanOf, trendDrawing, trendView, valueDomain, type TrendView } from "../../src/app/views/body/trend-rules";
import { parseIsoDate } from "../../src/util/tz";

const words = { value: (v: number) => `${v.toFixed(1)} kg`, tick: (v: number) => v.toFixed(1), date: (day: number) => `day ${day}` };
const size = { width: 360, height: 132 };
const none: TrendView = { from: 1, to: 3, days: [], later: [], line: null, level: null, ahead: [] };

/** Twelve weeks of a value weighed twice a week, a line falling through them, and four weeks carried on from the last day. */
function view(over: Partial<TrendView> = {}): TrendView {
  const days = Array.from({ length: 24 }, (_, i) => ({ day: 100 + Math.round(i * 3.5), value: 73 - i * 0.05 + (i % 2 ? 0.2 : -0.2) }));
  return {
    from: 100,
    to: 183,
    days,
    later: [],
    line: { start: { day: 100, value: 73 }, end: { day: 183, value: 71.8 }, clear: true },
    level: null,
    ahead: [0, 1, 2, 3, 4].map((w) => ({ day: 183 + w * 7, value: 71.8 - w * 0.1, low: 71.8 - w * 0.1 - 0.3 - 0.05 * w, high: 71.8 - w * 0.1 + 0.3 + 0.05 * w })),
    ...over,
  };
}

describe("the values a trend chart spans", () => {
  it("holds every day, both ends of the line, the usual value and what is carried on", () => {
    const [lo, hi] = valueDomain(view())!;
    expect(lo).toBeLessThan(71.4);
    expect(hi).toBeGreaterThan(73.15);
    const [, top] = valueDomain(view({ level: 80, ahead: [] }))!;
    expect(top).toBeGreaterThan(80);
  });

  it("lets the band reach half the days' own height past them and no further, so a wide band does not flatten the days", () => {
    // The lowest value drawn is the carried-on line's end (71.4) and the highest a day (73.15).
    const span = 73.15 - 71.4;
    const wide = valueDomain(view({ ahead: [{ day: 183, value: 71.8, low: 40, high: 110 }, { day: 211, value: 71.4, low: 40, high: 110 }] }))!;
    // The padding is 8% of the widened span on each side.
    expect(wide[0]).toBeCloseTo(71.4 - span / 2 - span * 2 * 0.08, 5);
    expect(wide[1]).toBeCloseTo(73.15 + span / 2 + span * 2 * 0.08, 5);
  });

  it("gives a level run of values some room, and has nothing to say with no days at all", () => {
    const flat = valueDomain({ ...none, days: [{ day: 1, value: 60 }, { day: 2, value: 60 }] })!;
    expect(flat[0]).toBeLessThan(60);
    expect(flat[1]).toBeGreaterThan(60);
    expect(valueDomain(none)).toBeNull();
    expect(trendDrawing(none, size, words)).toBeNull();
  });
});

describe("a trend chart's places", () => {
  it("runs from the first day at the left edge to the last carried-on day at the right, with the end of the recorded span marked between", () => {
    const d = trendDrawing(view(), size, words)!;
    expect(d.plot.right).toBe(352);
    expect(d.line!.x1).toBe(d.plot.left);
    expect(d.end!.x).toBe(d.plot.right);
    const now = d.plot.left + ((183 - 100) / (211 - 100)) * (d.plot.right - d.plot.left);
    expect(d.now).toBeCloseTo(now, 1);
    expect(d.line!.x2).toBeCloseTo(now, 1);
    expect(d.xTicks.map((t) => [t.words, t.anchor])).toEqual([
      ["day 100", "start"],
      ["day 183", "middle"],
      ["day 211", "end"],
    ]);
  });

  it("draws the line between the two ends it is given, falling when the values fall", () => {
    const d = trendDrawing(view(), size, words)!;
    expect(d.line!.y2).toBeGreaterThan(d.line!.y1);
    const up = trendDrawing(view({ line: { start: { day: 100, value: 71.8 }, end: { day: 183, value: 73 }, clear: true }, ahead: [] }), size, words)!;
    expect(up.line!.y2).toBeLessThan(up.line!.y1);
  });

  it("starts what is carried on at the last recorded day, with a band that already has its width there, and closes the band", () => {
    const d = trendDrawing(view(), size, words)!;
    expect(d.ahead!.startsWith(`M${d.line!.x2} ${d.line!.y2}`)).toBe(true);
    // One point for each week: along the top, back along the bottom.
    expect(d.ahead!.split("L")).toHaveLength(5);
    expect(d.band!.split("L")).toHaveLength(10);
    expect(d.band!.endsWith("Z")).toBe(true);
    const [, x0, top] = /^M([\d.]+) ([\d.]+)/.exec(d.band!)!.map(Number);
    expect(x0).toBe(d.now);
    expect(top).toBeLessThan(d.line!.y2);
    expect(d.end!.words).toBe("71.4 kg");
  });

  it("cuts a band that is wider than the chart at the chart's edge", () => {
    const d = trendDrawing(view({ ahead: [{ day: 183, value: 71.8, low: 40, high: 110 }, { day: 211, value: 71.4, low: 40, high: 110 }] }), size, words)!;
    const ys = [...d.band!.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...ys)).toBe(d.plot.top);
    expect(Math.max(...ys)).toBe(d.plot.bottom);
  });

  it("draws the usual value level across the span where that is what is carried on, apart from the fitted line", () => {
    const d = trendDrawing(
      view({ line: { start: { day: 100, value: 73 }, end: { day: 183, value: 71.8 }, clear: false }, level: 72.4, ahead: [0, 4].map((w) => ({ day: 183 + w * 7, value: 72.4, low: 71.9, high: 72.9 })) }),
      size,
      words,
    )!;
    expect(d.level).toEqual({ x1: d.plot.left, x2: d.now, y: expect.any(Number) });
    // What is carried on continues the level line, not the fitted one.
    expect(d.ahead!.startsWith(`M${d.now} ${d.level!.y}`)).toBe(true);
    expect(d.line!.y2).not.toBe(d.level!.y);
    expect(d.end!.y).toBe(d.level!.y);
  });

  it("gives every day with a value one dot, larger when there are few of them", () => {
    const days = [1, 2, 3, 6, 9, 10].map((day) => ({ day, value: 60 + day }));
    const few = trendDrawing({ ...none, from: 1, to: 10, days: [...days, { day: 7, value: Number.NaN }] }, size, words)!;
    expect(few.dots).toHaveLength(6);
    expect(few.dotRadius).toBe(3.2);
    expect(few.dense).toBe(false);
    const twiceAWeek = trendDrawing(view(), size, words)!;
    expect(twiceAWeek.dots).toHaveLength(24);
    expect(twiceAWeek.dotRadius).toBeGreaterThan(1.4);
    expect(twiceAWeek.dense).toBe(false);
  });

  it("joins the days with a thin line only where there is no fitted line, and never with fewer than two days", () => {
    const days = [1, 40, 200, 330].map((day, i) => ({ day, value: 60 + i }));
    const d = trendDrawing({ ...none, from: 1, to: 364, days }, size, words)!;
    expect(d.join!.split("L")).toHaveLength(4);
    expect(d.join!.startsWith(`M${d.dots[0]!.x} ${d.dots[0]!.y}`)).toBe(true);
    expect(d.line).toBeNull();
    expect(trendDrawing({ ...none, from: 1, to: 364, days: days.slice(0, 1) }, size, words)!.join).toBeNull();
    // With a line from the core, the days stay unjoined: the only lines are the trend and what is carried on.
    expect(trendDrawing(view(), size, words)!.join).toBeNull();
  });

  it("writes the scale more finely when whole numbers cannot tell its places apart", () => {
    const days = [{ day: 1, value: 17.1 }, { day: 300, value: 17.6 }];
    const whole = { ...words, tick: (v: number) => v.toFixed(0) };
    const coarse = trendDrawing({ ...none, from: 1, to: 364, days }, size, whole)!;
    expect(coarse.yTicks.length).toBeLessThan(2);
    const fine = trendDrawing({ ...none, from: 1, to: 364, days }, size, { ...whole, finer: [(v: number) => v.toFixed(1), (v: number) => v.toFixed(2)] })!;
    expect(fine.yTicks.length).toBeGreaterThanOrEqual(2);
    expect(new Set(fine.yTicks.map((t) => t.words)).size).toBe(fine.yTicks.length);
    for (const t of fine.yTicks) expect(t.words).toMatch(/^\d+\.\d$/);
    // Values that are all the same keep the one plain figure: a count of 1 is not written "0.98, 1.00, 1.02".
    const same = trendDrawing({ ...none, from: 1, to: 364, days: [{ day: 1, value: 1 }, { day: 300, value: 1 }] }, size, { ...whole, finer: [(v: number) => v.toFixed(2)] })!;
    expect(same.yTicks.map((t) => t.words)).toEqual(["1"]);
    // A scale that already reads apart is left as it is.
    expect(trendDrawing(view(), size, { ...words, finer: [(v: number) => v.toFixed(3)] })!.yTicks.every((t) => /^\d+\.\d$/.test(t.words))).toBe(true);
  });

  it("marks a year of daily values as dense, with the smallest dots, and still draws every day", () => {
    const days = Array.from({ length: 300 }, (_, i) => ({ day: i, value: 60 + Math.sin(i / 9) }));
    const d = trendDrawing({ ...none, from: 0, to: 364, days }, size, words)!;
    expect(d.dots).toHaveLength(300);
    expect(d.dotRadius).toBe(1.4);
    expect(d.dense).toBe(true);
  });

  it("ends at the last recorded day when nothing is carried on: no mark, no band, two dates", () => {
    const d = trendDrawing(view({ ahead: [] }), size, words)!;
    expect(d.now).toBeNull();
    expect(d.ahead).toBeNull();
    expect(d.band).toBeNull();
    expect(d.end).toBeNull();
    expect(d.line!.x2).toBe(d.plot.right);
    expect(d.xTicks.map((t) => t.words)).toEqual(["day 100", "day 183"]);
  });

  it("needs somewhere to carry a line to: one point at the last recorded day alone draws nothing", () => {
    const d = trendDrawing(view({ ahead: [{ day: 183, value: 71.8, low: 71.5, high: 72.1 }] }), size, words)!;
    expect(d.ahead).toBeNull();
    expect(d.band).toBeNull();
    expect(d.now).toBeNull();
  });

  it("places days recorded after the span beyond its mark", () => {
    const d = trendDrawing(view({ later: [{ day: 190, value: 71.9 }, { day: 197, value: 71.5 }] }), size, words)!;
    expect(d.later).toHaveLength(2);
    expect(d.later[0]!.x).toBeGreaterThan(d.now!);
    // With nothing carried on, the days after the span still widen the chart and mark where the span ends.
    const only = trendDrawing(view({ ahead: [], later: [{ day: 190, value: 71.9 }] }), size, words)!;
    expect(only.now).not.toBeNull();
    expect(only.later[0]!.x).toBe(only.plot.right);
  });

  it("writes the value where the carried-on line ends on the side with more room", () => {
    const falling = trendDrawing(view(), size, words)!;
    expect(falling.end!.above).toBe(true);
    const rising = trendDrawing(
      view({ line: { start: { day: 100, value: 71.8 }, end: { day: 183, value: 73 }, clear: true }, ahead: [{ day: 183, value: 73, low: 72.7, high: 73.3 }, { day: 211, value: 73.6, low: 73.2, high: 74 }] }),
      size,
      words,
    )!;
    expect(rising.end!.above).toBe(false);
  });

  it("writes the day the span ends to the left of its mark when the last day's words are close, and leaves it out when they would touch", () => {
    const ahead = (last: number) => [{ day: 183, value: 71.8, low: 71.5, high: 72.1 }, { day: last, value: 71.7, low: 71.4, high: 72 }];
    const near = trendDrawing(view({ ahead: ahead(205) }), size, words)!;
    expect(near.xTicks.map((t) => [t.words, t.anchor])).toEqual([
      ["day 100", "start"],
      ["day 183", "end"],
      ["day 205", "end"],
    ]);
    const touching = trendDrawing(view({ ahead: ahead(190) }), size, words)!;
    expect(touching.xTicks.map((t) => t.words)).toEqual(["day 100", "day 190"]);
    // The mark itself stays.
    expect(touching.now).not.toBeNull();
  });

  it("gives scale labels that all read differently, inside the chart", () => {
    const d = trendDrawing(view(), size, words)!;
    expect(d.yTicks.length).toBeGreaterThanOrEqual(2);
    expect(new Set(d.yTicks.map((t) => t.words)).size).toBe(d.yTicks.length);
    for (const t of d.yTicks) {
      expect(t.y).toBeGreaterThanOrEqual(d.plot.top);
      expect(t.y).toBeLessThanOrEqual(d.plot.bottom);
    }
  });

  it("keeps one gutter for short labels so charts in a row line up, and widens it only for long ones", () => {
    expect(gutterFor(["72.5", "73.0"])).toBe(gutterFor(["58", "60"]));
    expect(gutterFor(["11:40 pm"])).toBeGreaterThan(gutterFor(["58"]));
    expect(gutterFor(["a very long label indeed"])).toBe(68);
  });
});

describe("words on a trend chart", () => {
  it("writes the scale short, and keeps what a bare number would not say", () => {
    expect(scaleWords(72.46, "kg")).toBe("72.5");
    expect(scaleWords(58, "count/min", "heart")).toBe("58");
    expect(scaleWords(14.52, "count/min", "breathing")).toBe("14.5");
    expect(scaleWords(450, "min")).toBe("7h 30m");
    expect(scaleWords(1420, "clock")).toMatch(/^11:40\s?pm$/);
    expect(scaleWords(0.92, "none")).toBe("92%");
    expect(scaleWords(96.4, "%")).toBe("96.4%");
  });

  it("offers no span the core would never carry a line on from", () => {
    expect(SPANS.map((s) => s.label)).toEqual(["3 months", "6 months", "1 year"]);
    // The core carries a line at most a third of its span.
    for (const s of SPANS) expect(s.ahead).toBeLessThanOrEqual(s.days / 3);
    expect(spanOf("1y").days).toBe(364);
  });
});

describe("the core's answer, read for the chart", () => {
  const item = (over: Partial<MetricTrend> = {}): MetricTrend => ({
    metric: "weight",
    label: "Weight",
    unit: "kg",
    from: "2026-09-07",
    to: "2026-11-29",
    days: 3,
    expectedDays: 84,
    points: [
      { date: "2026-09-07", value: 73 },
      { date: "2026-10-10", value: 72.4 },
      { date: "2026-11-29", value: 71.8 },
    ],
    later: [],
    baseline: 72.4,
    fit: { start: { date: "2026-09-07", value: 73 }, end: { date: "2026-11-29", value: 71.8 }, slopePerWeek: { estimate: -0.1, low: -0.15, high: -0.05, level: 0.95 }, clear: true, p: 0.001 },
    projection: {
      level: 0.8,
      horizonDays: 28,
      carries: "line",
      points: [
        { date: "2026-11-29", value: 71.8, low: 71.4, high: 72.2 },
        { date: "2026-12-27", value: 71.4, low: 70.9, high: 71.9 },
      ],
      check: { days: 8, inside: 7, horizonDays: 28 },
    },
    withheld: { fit: null, projection: null },
    lines: [],
    method: "",
    ...over,
  });

  it("turns dates into day numbers and changes no value", () => {
    const v = trendView(item());
    expect(v.from).toBe(parseIsoDate("2026-09-07"));
    expect(v.to).toBe(parseIsoDate("2026-11-29"));
    expect(v.days.map((d) => d.value)).toEqual([73, 72.4, 71.8]);
    expect(v.line).toEqual({ start: { day: v.from, value: 73 }, end: { day: v.to, value: 71.8 }, clear: true });
    expect(v.level).toBeNull();
    expect(v.ahead).toEqual([
      { day: v.to, value: 71.8, low: 71.4, high: 72.2 },
      { day: v.to + 28, value: 71.4, low: 70.9, high: 71.9 },
    ]);
  });

  it("draws the usual value only where that is what is carried on", () => {
    const flat = item({ projection: { ...item().projection!, carries: "level", points: [{ date: "2026-11-29", value: 72.4, low: 72, high: 72.8 }, { date: "2026-12-27", value: 72.4, low: 71.9, high: 72.9 }] } });
    expect(trendView(flat).level).toBe(72.4);
    expect(trendView(item({ projection: null })).level).toBeNull();
    expect(trendView(item({ projection: null })).ahead).toEqual([]);
    expect(trendView(item({ fit: null, projection: null })).line).toBeNull();
  });

  it("says which way a measure is heading only from the core's verdict and the two ends of its line", () => {
    expect(headingOf(item())).toBe("falling");
    expect(headingOf(item({ fit: { ...item().fit!, start: { date: "2026-09-07", value: 70 } } }))).toBe("rising");
    expect(headingOf(item({ fit: { ...item().fit!, clear: false } }))).toBe("unclear");
    expect(headingOf(item({ fit: null }))).toBeNull();
    expect(headingWords("unclear", "kg")).toBe("No clear trend");
    expect(headingWords("rising", "kg")).toBe("Rising");
    // A time of day moves later or earlier.
    expect(headingWords("rising", "clock")).toBe("Later");
    expect(headingWords("falling", "clock")).toBe("Earlier");
    expect(headingWords("level", "clock")).toBe("Level");
  });

  it("offers the next longer span only under a chart the core drew no line on", () => {
    const sparse = item({ fit: null, projection: null });
    expect(longerSpan(sparse, "3m")?.label).toBe("6 months");
    expect(longerSpan(sparse, "6m")?.label).toBe("1 year");
    expect(longerSpan(sparse, "1y")).toBeNull();
    expect(longerSpan(item(), "3m")).toBeNull();
    // A column that never gets a line (how much of a day was recorded) is not offered one.
    expect(longerSpan({ ...sparse, metric: "cov.wear" }, "3m")).toBeNull();
  });
});

describe("trends of the demo vault, from the mock core", () => {
  it("answers for weight and the other measures in one call, each with its days, its sentences, and a band that never narrows", async () => {
    const core = await createMockMeridian();
    const answer = await core.forecasts.trends({ metrics: ["weight", "bodyfat", "hr.resting", "hrv.night"], spanDays: 364, horizonDays: 84 });
    expect(answer.items.map((t) => t.metric)).toEqual(["weight", "bodyfat", "hr.resting", "hrv.night"]);
    for (const t of answer.items) {
      const v = trendView(t);
      expect(v.days.length).toBe(t.days);
      expect(t.lines.length).toBeGreaterThan(0);
      const d = trendDrawing(v, size, { value: String, tick: (x) => x.toFixed(1), date: String });
      expect(d).not.toBeNull();
      if (v.ahead.length) {
        // The first carried-on point is the last recorded day itself.
        expect(v.ahead[0]!.day).toBe(v.to);
        const widths = v.ahead.map((a) => a.high - a.low);
        for (let i = 1; i < widths.length; i++) expect(widths[i]!).toBeGreaterThanOrEqual(widths[i - 1]! - 1e-9);
        expect(d!.end!.x).toBe(d!.plot.right);
      } else expect(d!.end).toBeNull();
    }
    // Over a year the demo's weight has a clear trend, and it is carried on along its line.
    const weight = answer.items[0]!;
    expect(weight.fit?.clear).toBe(true);
    expect(weight.projection?.carries).toBe("line");
    expect(trendView(weight).level).toBeNull();
  });

  it("returns the days recorded after a past week, for the hollow dots", async () => {
    const core = await createMockMeridian();
    const answer = await core.forecasts.trends({ metrics: ["hr.resting"], to: "2026-10-04", spanDays: 84, horizonDays: 28 });
    const v = trendView(answer.items[0]!);
    expect(v.later.length).toBeGreaterThan(0);
    expect(v.later[0]!.day).toBeGreaterThan(v.to);
    expect(trendDrawing(v, size, { value: String, tick: String, date: String })!.now).not.toBeNull();
  });
});
