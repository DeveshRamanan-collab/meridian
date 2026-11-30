import { describe, expect, it } from "vitest";
import { metricFor } from "@/derive/catalog";
import { replayRange, resolveCumulative } from "@/derive/cumulative";
import { resolveDiscrete } from "@/derive/discrete";
import { SampleBuilder, type Samples } from "@/derive/samples";
import { SourceCollector, sourceIdFor, TypeHint } from "@/derive/sources";
import { convert } from "@/derive/units";

function samples(type: string, rows: [t0: number, t1: number, v: number, src: number][]): Samples {
  const b = new SampleBuilder(metricFor(type, ""));
  for (const [t0, t1, v, src] of rows) b.push(t0, t1, v, src);
  return b.finish();
}

const STEPS = "HKQuantityTypeIdentifierStepCount";
const HR = "HKQuantityTypeIdentifierHeartRate";
const T = 1_780_000_020; // a whole minute

describe("unit conversion", () => {
  it("converts Apple's display units to canonical units", () => {
    expect(convert(4.184, "kJ", "kcal")).toBeCloseTo(1, 12);
    expect(convert(5.057, "km", "m")).toBeCloseTo(5057, 9);
    expect(convert(0.97, "%", "%")).toBeCloseTo(97, 12);
    expect(convert(98.6, "degF", "degC")).toBeCloseTo(37, 12);
    expect(convert(3.6, "km/hr", "m/s")).toBeCloseTo(1, 12);
    expect(convert(130, "cm", "m")).toBeCloseTo(1.3, 12);
    expect(convert(5.5, "mmol<180.15588000005408>/L", "mg/dL")).toBeCloseTo(99.09, 2);
    expect(Number.isNaN(convert(1, "furlong", "m"))).toBe(true);
  });
});

describe("source registry", () => {
  it("puts watches first, then phones, then scales, then apps, then other devices", () => {
    const c = new SourceCollector();
    const app = c.indexOf("Sleep App");
    const phone = c.indexOf("Example Phone");
    const watch = c.indexOf("Example Watch");
    const scale = c.indexOf("Example Scale");
    const machine = c.indexOf("Example Treadmill");
    for (let k = 0; k < 10; k++) {
      c.note(app, null, TypeHint.None, T, T);
      c.note(phone, "iPhone", TypeHint.None, T, T);
      c.note(watch, k < 5 ? "Watch" : null, TypeHint.None, T, T); // the watch writes some types without a device
      c.note(scale, null, TypeHint.Scale, T, T);
      c.note(machine, "com.apple.health.fitnessmachinemodel.treadmill", TypeHint.None, T, T);
    }
    const reg = c.freeze();
    const order = reg.infos().map((s) => [s.category, s.label]);
    expect(order).toEqual([
      ["watch", "Apple Watch"],
      ["phone", "iPhone"],
      ["scale", "Example Scale"],
      ["app", "Sleep App"],
      ["other", "Example Treadmill"],
    ]);
    expect(reg.byIndex(watch).id).toBe(sourceIdFor("Example Watch"));
    expect(reg.byIndex(watch).id).toMatch(/^src:[0-9a-f]{8}$/);
  });

  it("lets a saved order override the default", () => {
    const c = new SourceCollector();
    const phone = c.indexOf("Example Phone");
    const watch = c.indexOf("Example Watch");
    c.note(phone, "iPhone", TypeHint.None, T, T);
    c.note(watch, "Watch", TypeHint.None, T, T);
    const reg = c.freeze([sourceIdFor("Example Phone")]);
    expect(reg.rank[phone]).toBe(0);
    expect(reg.rank[watch]).toBe(1);
  });
});

describe("cumulative resolution (one-minute bins)", () => {
  // Source 0 is the watch (rank 0), source 1 the phone (rank 1).
  const rank = [0, 1];

  it("keeps the watch where both recorded and the phone where only it recorded", () => {
    const s = samples(STEPS, [
      [T, T + 120, 200, 0], // watch, minutes 0 and 1
      [T, T + 180, 300, 1], // phone, minutes 0, 1 and 2
    ]);
    const m = resolveCumulative(s, rank);
    expect(Array.from(m.minute)).toEqual([0, 1, 2].map((k) => T / 60 + k));
    expect(Array.from(m.value)).toEqual([100, 100, 100]);
    expect(Array.from(m.winner)).toEqual([0, 0, 1]);
    expect(Array.from(m.present)).toEqual([0b11, 0b11, 0b10]);
    expect(m.dropped).toBeCloseTo(200, 9);
  });

  it("splits a record over the minutes it spans in proportion to time", () => {
    const s = samples(STEPS, [[T + 30, T + 150, 120, 0]]); // 30 s, 60 s, 30 s
    const m = resolveCumulative(s, rank);
    expect(Array.from(m.value)).toEqual([30, 60, 30]);
  });

  it("puts an instant's whole value in its minute", () => {
    const s = samples(STEPS, [[T + 59, T + 59, 7, 1]]);
    const m = resolveCumulative(s, rank);
    expect(m.n).toBe(1);
    expect(m.value[0]).toBe(7);
  });

  it("carries a record across the 65,536-minute window edge and jumps over empty stretches", () => {
    const edge = T + 65_536 * 60; // the first window starts at T's minute
    const s = samples(STEPS, [
      [T, T + 60, 1, 0],
      [edge - 60, edge + 60, 10, 0], // straddles the edge
      [T + 400 * 86400, T + 400 * 86400 + 60, 3, 1], // far later, after an empty window
    ]);
    const m = resolveCumulative(s, rank);
    expect(Array.from(m.value)).toEqual([1, 5, 5, 3]);
    let total = 0;
    for (const v of m.value) total += v;
    expect(total).toBe(14);
  });

  it("replays a range under a switched priority, changing the total by the known amount (A83)", () => {
    const s = samples(STEPS, [
      [T, T + 600, 1000, 0], // watch: 100 a minute for 10 minutes
      [T, T + 600, 1200, 1], // phone: 120 a minute for the same 10 minutes
      [T + 600, T + 900, 300, 1], // phone alone for 5 more minutes
    ]);
    const watchFirst = replayRange(s, [0, 1], T, T + 900);
    const phoneFirst = replayRange(s, [1, 0], T, T + 900);
    expect(watchFirst.total).toBeCloseTo(1300, 9);
    expect(phoneFirst.total).toBeCloseTo(1500, 9);
    expect(phoneFirst.total - watchFirst.total).toBeCloseTo(200, 9);
    expect(watchFirst.bySource.get(0)).toBeCloseTo(1000, 9);
    expect(watchFirst.bySource.get(1)).toBeCloseTo(1500, 9);
    expect(watchFirst.winsBySource.get(1)).toBeCloseTo(300, 9);
  });
});

describe("discrete resolution (5-second rule)", () => {
  it("drops a lower-priority sample only when a better one is within 5 seconds", () => {
    const s = samples(HR, [
      [T, T, 60, 0], // watch
      [T + 3, T + 3, 62, 1], // phone, 3 s later: overridden
      [T + 30, T + 30, 70, 1], // phone alone: kept
      [T + 40, T + 40, 71, 0], // watch
      [T + 46, T + 46, 72, 1], // phone, 6 s later: kept
    ]);
    expect(Array.from(resolveDiscrete(s, [0, 1]))).toEqual([1, 0, 1, 1, 1]);
  });

  it("never drops two samples from the same source", () => {
    const s = samples(HR, [
      [T, T, 60, 1],
      [T + 1, T + 1, 61, 1],
    ]);
    expect(Array.from(resolveDiscrete(s, [0, 1]))).toEqual([1, 1]);
  });
});
