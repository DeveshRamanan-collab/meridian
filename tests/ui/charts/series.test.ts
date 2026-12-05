import { describe, expect, it } from "vitest";
import type { SeriesSlice } from "../../../src/contracts";
import { aggregationLabel, barGap, binAt, binCenter, binStart, binValue, BRIDGE_SECONDS, bridgeBins, buildColumnIndex, describeStep, emptySpans, flatAcrossBins, MAX_BRIDGE, runs, selectValues, singleRadius, snapToColumn, sparkDotRadius, SNAP_PX, SNAP_TOUCH_PX, visibleBins, WHOLE_BAR_GAP, WHOLE_BIN_LIMIT } from "../../../src/ui/charts/series";
import { tableFromLayers, NO_DATA } from "../../../src/ui/charts/table";
import { formatValue, formatValueRange } from "../../../src/ui/format";
import type { Layer } from "../../../src/ui/charts/types";

/** A slice from per-bin sample lists; an empty list is a bin with count 0 and NaN values. */
export function slice(bins: number[][], step = 3600, t0 = 1_780_000_000): SeriesSlice {
  const n = bins.length;
  const s: SeriesSlice = {
    metric: "hr",
    snapshot: "s_test",
    t0,
    step,
    count: new Uint32Array(n),
    sum: new Float64Array(n).fill(NaN),
    min: new Float64Array(n).fill(NaN),
    max: new Float64Array(n).fill(NaN),
    last: new Float64Array(n).fill(NaN),
    coverage: new Float32Array(n),
    unit: "count/min",
    maturity: "recorded_event",
  };
  bins.forEach((b, i) => {
    if (b.length === 0) return;
    s.count[i] = b.length;
    s.sum[i] = b.reduce((a, v) => a + v, 0);
    s.min[i] = Math.min(...b);
    s.max[i] = Math.max(...b);
    s.last[i] = b[b.length - 1]!;
    s.coverage[i] = 1;
  });
  return s;
}

describe("value selection", () => {
  const s = slice([[60, 70, 80], [], [100], [50, 90]]);

  it("mean is sum divided by count", () => {
    expect(binValue(s, 0, "mean")).toBe(70);
    expect(binValue(s, 3, "mean")).toBe(70);
    expect(binValue(s, 2, "mean")).toBe(100);
  });

  it("reads sum, min, max and last from their own columns", () => {
    expect(binValue(s, 0, "sum")).toBe(210);
    expect(binValue(s, 0, "min")).toBe(60);
    expect(binValue(s, 0, "max")).toBe(80);
    expect(binValue(s, 3, "last")).toBe(90);
  });

  it("gives NaN for a bin with no samples and for a bin outside the slice", () => {
    expect(binValue(s, 1, "mean")).toBeNaN();
    expect(binValue(s, 1, "sum")).toBeNaN();
    expect(binValue(s, -1, "mean")).toBeNaN();
    expect(binValue(s, 4, "mean")).toBeNaN();
    expect([...selectValues(s, "mean")]).toEqual([70, NaN, 100, 70]);
  });

  it("finds bins by time", () => {
    expect(binAt(s, s.t0)).toBe(0);
    expect(binAt(s, s.t0 + 3599)).toBe(0);
    expect(binAt(s, s.t0 + 3600)).toBe(1);
    expect(binCenter(s, 2)).toBe(s.t0 + 9000);
    expect(visibleBins(s, 4, { start: s.t0 + 4000, end: s.t0 + 8000 })).toEqual([0, 3]);
  });
});

describe("gap segmentation", () => {
  it("breaks a line at NaN and at zero-count bins", () => {
    const s = slice([[1], [2], [], [4], [5], [], [], [8]]);
    expect(runs(selectValues(s, "mean"))).toEqual([
      { from: 0, to: 1 },
      { from: 3, to: 4 },
      { from: 7, to: 7 },
    ]);
    expect(runs([NaN, NaN])).toEqual([]);
    expect(runs([3, NaN, 5])).toEqual([
      { from: 0, to: 0 },
      { from: 2, to: 2 },
    ]);
  });

  it("can step over one or two empty bins, and never more than two", () => {
    const v = [1, NaN, 3, NaN, NaN, 6, 7, NaN, NaN, NaN, 11];
    expect(runs(v, 0, v.length - 1, 1)).toEqual([
      { from: 0, to: 2 },
      { from: 5, to: 6 },
      { from: 10, to: 10 },
    ]);
    expect(runs(v, 0, v.length - 1, 2)).toEqual([
      { from: 0, to: 6 },
      { from: 10, to: 10 },
    ]);
    expect(runs(v, 0, v.length - 1, 5)).toEqual(runs(v, 0, v.length - 1, MAX_BRIDGE));
    expect(MAX_BRIDGE).toBe(2);
  });

  it("crosses a space only where the device's rhythm explains it: ten minutes of empty five-minute bins, never an empty hour or day", () => {
    expect(BRIDGE_SECONDS).toBe(600);
    expect(bridgeBins(300)).toBe(2);
    expect(bridgeBins(60)).toBe(MAX_BRIDGE);
    expect(bridgeBins(600)).toBe(1);
    expect(bridgeBins(601)).toBe(0);
    expect(bridgeBins(3600)).toBe(0);
    expect(bridgeBins(86400)).toBe(0);
    expect(bridgeBins(0)).toBe(0);
    expect(bridgeBins(Number.NaN)).toBe(0);
    // The hatch starts where the line breaks: a space of three empty five-minute bins is the first that is marked.
    const bins = { t0: 0, step: 300 };
    const v = [1, NaN, NaN, 4, NaN, NaN, NaN, 8];
    expect(emptySpans(v, bins, bridgeBins(300) + 1)).toEqual([{ start: 4 * 300, end: 7 * 300 }]);
  });

  it("respects the window it is asked for", () => {
    expect(runs([1, 2, 3, 4, 5], 1, 3)).toEqual([{ from: 1, to: 3 }]);
  });

  it("reports empty spans as time ranges for the hatch", () => {
    const v = [1, NaN, NaN, 4, NaN];
    expect(emptySpans(v, { t0: 1000, step: 10 })).toEqual([
      { start: 1010, end: 1030 },
      { start: 1040, end: 1050 },
    ]);
    expect(emptySpans(v, { t0: 1000, step: 10 }, 2)).toEqual([{ start: 1010, end: 1030 }]);
  });
});

describe("pixel-column index and snapping", () => {
  const xs = [10, 30, 31, 100];
  const index = buildColumnIndex(xs, 120);

  it("stores the nearest point for every pixel column", () => {
    expect(index).toHaveLength(120);
    expect(index[0]).toBe(0);
    expect(index[19]).toBe(0);
    expect(index[21]).toBe(1);
    expect(index[31]).toBe(2);
    expect(index[64]).toBe(2);
    expect(index[66]).toBe(3);
    expect(index[119]).toBe(3);
    for (let c = 0; c < 120; c++) {
      const nearest = xs.reduce((best, x, k) => (Math.abs(x - (c + 0.5)) < Math.abs(xs[best]! - (c + 0.5)) ? k : best), 0);
      expect(Math.abs(xs[index[c]!]! - (c + 0.5))).toBe(Math.abs(xs[nearest]! - (c + 0.5)));
    }
  });

  it("snaps within 10 px for a pointer and 14 px for touch, and not beyond", () => {
    expect(snapToColumn(index, xs, 19.9, SNAP_PX)).toBe(0);
    expect(snapToColumn(index, xs, 88.5, SNAP_PX)).toBe(-1);
    expect(snapToColumn(index, xs, 88.5, SNAP_TOUCH_PX)).toBe(3);
    expect(snapToColumn(index, xs, 60, SNAP_TOUCH_PX)).toBe(-1);
    expect(snapToColumn(index, xs, -50, SNAP_PX)).toBe(-1);
    expect(snapToColumn(index, xs, 500, 1000)).toBe(3);
  });

  it("has nothing to snap to when there are no points", () => {
    const empty = buildColumnIndex([], 8);
    expect([...empty]).toEqual(new Array(8).fill(-1));
    expect(snapToColumn(empty, [], 4, SNAP_PX)).toBe(-1);
    expect(snapToColumn(buildColumnIndex([1], 0), [1], 0, SNAP_PX)).toBe(-1);
  });
});

describe("aggregation label", () => {
  it("names the bin width and what each bin shows", () => {
    expect(describeStep(60)).toBe("1-minute bins");
    expect(describeStep(300)).toBe("5-minute bins");
    expect(describeStep(86400)).toBe("1-day bins");
    expect(describeStep(604800)).toBe("1-week bins");
    expect(aggregationLabel(3600, "mean", true)).toBe("1-hour bins, mean, min–max envelope");
    expect(aggregationLabel(86400, "sum")).toBe("1-day bins, total");
  });
});

describe("table rows from layers", () => {
  const s = slice([[60, 70, 80], [], [100, 104]]);
  const layers: Layer[] = [
    { kind: "band", lo: 58, hi: 66, color: "heart" },
    { kind: "line", series: s, color: "heart", envelope: true, label: "Heart rate" },
    { kind: "rings", points: [{ t: s.t0 + 2.5 * 3600, v: 102, label: "High" }], color: "watch" },
    { kind: "plan", blocks: [{ start: s.t0, end: s.t0 + 3600, label: "Easy run" }] },
  ];
  const bpm = (v: number) => formatValue(v, "count/min");

  it("has one row per bin and one column per thing drawn", () => {
    const t = tableFromLayers(layers, { zone: "Australia/Sydney" });
    expect(t.columns.map((c) => c.label)).toEqual(["Time", "Your normal", "Heart rate", "Lowest to highest", "Samples", "Unusual for you"]);
    expect(t.columns[2]!.maturity).toBe("recorded_event");
    expect(t.rows).toHaveLength(3);
    expect(t.rows[0]!.slice(1)).toEqual([`${bpm(58)}–${bpm(66)}`, bpm(70), `${bpm(60)}–${bpm(80)}`, "3", ""]);
    expect(t.rows[2]!.slice(1)).toEqual([`${bpm(58)}–${bpm(66)}`, bpm(102), `${bpm(100)}–${bpm(104)}`, "2", `${bpm(102)} (High)`]);
  });

  it("places a band's values by the band's own bin starts when it has them, and leaves out bins with no band", () => {
    // Three local days around a daylight-saving change: 24, 23 and 24 hours long.
    const day = 86400;
    const starts = Float64Array.from([s.t0, s.t0 + day, s.t0 + 2 * day - 3600]);
    const daily: Layer[] = [{ kind: "band", lo: Float64Array.from([50, NaN, 52]), hi: Float64Array.from([60, NaN, 64]), t0: s.t0, step: day, starts, color: "heart", label: "Usual range" }];
    const t = tableFromLayers(daily, { zone: "UTC" });
    expect(t.columns.map((c) => c.label)).toEqual(["Time", "Usual range"]);
    // A band on its own has no series to take a unit from, so the values are bare.
    expect(t.rows.map((r) => r[1])).toEqual(["50–60", "52–64"]);
    // The third day's row is the one that starts an hour early, not the one a fixed step would give.
    const fixed = tableFromLayers([{ ...daily[0]!, starts: undefined } as Layer], { zone: "UTC" });
    expect(t.rows[1]![0]).not.toBe(fixed.rows[1]![0]);
  });

  it("says No data for an empty bin instead of leaving it out or writing zero", () => {
    const t = tableFromLayers(layers);
    expect(t.rows[1]![2]).toBe(NO_DATA);
    expect(t.rows[1]![4]).toBe("0");
  });

  it("lists plans as spans, keeps only rows in range and honours a custom format", () => {
    const t = tableFromLayers(layers, { range: { start: s.t0 + 3600, end: s.t0 + 7200 }, format: (v) => `${v}!` });
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]![2]).toBe(NO_DATA);
    expect(t.spans).toEqual([]);
    const all = tableFromLayers(layers, { format: (v) => `${v}!` });
    expect(all.rows[0]![2]).toBe("70!");
    expect(all.spans).toHaveLength(1);
    expect(all.spans[0]).toMatchObject({ kind: "Planned", label: "Easy run" });
  });
});

describe("bins with their own start times", () => {
  // Three local days around the start of daylight saving: 24 h, 23 h, 24 h.
  const DAY = 86400;
  const bins = { t0: 0, step: DAY, starts: Float64Array.from([0, DAY, 2 * DAY - 3600]) };

  it("places each bin at its start, not at t0 + i * step", () => {
    expect(binStart(bins, 2)).toBe(2 * DAY - 3600);
    expect(binCenter(bins, 1)).toBe(DAY + (DAY - 3600) / 2);
  });

  it("finds the bin that holds a moment, on both sides of the short day", () => {
    expect(binAt(bins, DAY - 1)).toBe(0);
    expect(binAt(bins, 2 * DAY - 3601)).toBe(1);
    expect(binAt(bins, 2 * DAY - 3600)).toBe(2);
  });

  it("continues at the nominal step before the first and after the last start", () => {
    expect(binStart(bins, -1)).toBe(-DAY);
    expect(binStart(bins, 3)).toBe(3 * DAY - 3600);
    expect(binAt(bins, -1)).toBe(-1);
    expect(binAt(bins, 3 * DAY - 3600)).toBe(3);
  });

  it("hatches an empty short day at its real width", () => {
    expect(emptySpans([1, NaN, 2], bins)).toEqual([{ start: DAY, end: 2 * DAY - 3600 }]);
  });
});

describe("a value that belongs to its whole bin", () => {
  const DAY_S = 86400;
  const t0 = 1_780_000_000;
  const days = (n: number) => ({ start: t0, end: t0 + n * DAY_S });

  it("is drawn flat across its bin while fewer than four bins are on screen", () => {
    expect(WHOLE_BIN_LIMIT).toBe(4);
    // The Timeline's Day zoom, and a pinch to a few hours or a few days.
    expect(flatAcrossBins(true, DAY_S, days(1))).toBe(true);
    expect(flatAcrossBins(true, DAY_S, days(0.25))).toBe(true);
    expect(flatAcrossBins(true, DAY_S, days(3.9))).toBe(true);
    // From four bins up the line runs through the middles of the bins: the Week zoom is seven days.
    expect(flatAcrossBins(true, DAY_S, days(4))).toBe(false);
    expect(flatAcrossBins(true, DAY_S, days(7))).toBe(false);
    expect(flatAcrossBins(true, 7 * DAY_S, days(21))).toBe(true);
    expect(flatAcrossBins(true, 7 * DAY_S, days(28))).toBe(false);
  });

  it("never applies to a layer that did not ask for it, or to a step that is not a length of time", () => {
    expect(flatAcrossBins(false, DAY_S, days(1))).toBe(false);
    expect(flatAcrossBins(undefined, DAY_S, days(1))).toBe(false);
    expect(flatAcrossBins(true, 0, days(1))).toBe(false);
    expect(flatAcrossBins(true, NaN, days(1))).toBe(false);
  });

  it("keeps the gap between ordinary bars as it was: none, then one or two pixels, then three tenths of the bin less four", () => {
    expect([2, 4, 8, 20, 24, 100, 1000].map((pitch) => barGap(pitch))).toEqual([0, 1, 2, 2, 3, 26, 296]);
  });

  it("stops a whole bin's gap at forty pixels, so a day's bar covers its day at the Day zoom", () => {
    expect(WHOLE_BAR_GAP).toBe(40);
    // Narrow and middling bins are the same with and without the mark.
    for (const pitch of [2, 4, 8, 20, 24, 100, 146]) expect(barGap(pitch, true), `pitch ${pitch}`).toBe(barGap(pitch));
    expect(barGap(160, true)).toBe(40);
    expect(barGap(1000, true)).toBe(40);
    expect(barGap(4000, true)).toBe(40);
  });
});

describe("the dot for a value with no neighbour", () => {
  it("is the weight of the line where bins are packed, and grows with the room to 2.5 px", () => {
    expect(singleRadius(0.4)).toBe(1.5);
    expect(singleRadius(1.5)).toBe(1.5);
    expect(singleRadius(2)).toBeCloseTo(1.8, 9);
    expect(singleRadius(3.7)).toBe(2.5);
    expect(singleRadius(120)).toBe(2.5);
    expect(singleRadius(NaN)).toBe(1.5);
  });

  it("is smaller on a sparkline: from the weight of its line to 1.25 px, under the 2.75 px dot of the last value", () => {
    expect(sparkDotRadius(1)).toBe(0.75);
    expect(sparkDotRadius(2)).toBeCloseTo(0.9, 9);
    expect(sparkDotRadius(3.3)).toBe(1.25);
    expect(sparkDotRadius(96)).toBe(1.25);
    expect(sparkDotRadius(NaN)).toBe(0.75);
  });

  it("never lets two dots two bins apart overlap", () => {
    for (const pitch of [0.5, 1, 1.5, 1.7, 2, 2.5, 3, 10]) {
      if (pitch >= 1.5) expect(2 * singleRadius(pitch), `pitch ${pitch}`).toBeLessThanOrEqual(2 * pitch);
    }
  });
});

describe("a low and a high value as one phrase", () => {
  const text = (lo: number, hi: number, unit: Parameters<typeof formatValueRange>[2]) => formatValueRange(lo, hi, unit).replace(/\s/g, " ");

  it("writes the unit once where it is a plain suffix, and both ends the same way", () => {
    expect(text(54, 56, "count/min")).toBe("54–56 bpm");
    expect(text(7204, 9812, "count")).toBe("7,204–9,812");
    expect(text(12, 15, "%")).toBe("12–15%");
    expect(text(77.8, 78.74, "kg")).toBe("77.8–78.7 kg");
    // The finer end decides the decimals for both.
    expect(text(9.5, 10, "score")).toBe("9.5–10.0");
    expect(text(850, 920, "m")).toBe("850–920 m");
    expect(text(1200, 3400, "m")).toBe("1.20–3.40 km");
  });

  it("keeps both ends whole where one unit would not read: durations, clock times and a distance that changes unit", () => {
    expect(text(370, 512, "min")).toBe("6h 10m–8h 32m");
    expect(text(45, 75, "min")).toBe("45m–1h 15m");
    expect(text(850, 1200, "m")).toBe("850 m–1.20 km");
    expect(text(1380, 1425, "clock")).toBe(`${formatValue(1380, "clock")}–${formatValue(1425, "clock")}`.replace(/\s/g, " "));
  });

  it("writes a dash for an end that is missing", () => {
    expect(text(NaN, 56, "count/min")).toBe("—–56 bpm");
  });
});
