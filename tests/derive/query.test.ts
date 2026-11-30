import { describe, expect, it } from "vitest";
import { DEFAULT_DERIVE_SETTINGS, deriveFromScan, type Derived } from "@/derive/derive";
import { chooseStep, coverage, days, events, night, QueryError, raw, resolution, series, sleepSessions, workout, workouts } from "@/derive/query";
import { sourceIdFor } from "@/derive/sources";
import { scanBytes } from "@/ingest/scanner";
import { exportXml, HR, PHONE, SLEEP, STEPS, utc, WATCH, type RecSpec } from "../helpers/export";

const SYD = "Australia/Sydney";
const enc = new TextEncoder();
const PHONE_DEVICE =
  "&lt;&lt;HKDevice: 0x7a1&gt;, name:iPhone, manufacturer:Apple Inc., model:iPhone, hardware:iPhone17,1, software:26.1, creation date:2025-01-01 00:00:00 +0000&gt;";

/** Sydney wall-clock time in daylight time (+11:00) as UTC seconds. */
const syd = (local: string) => utc(`${local}+11:00`);
/** Sydney wall-clock time in standard time (+10:00) as UTC seconds. */
const sydStd = (local: string) => utc(`${local}+10:00`);

const sleepRec = (stage: string, from: string, to: string): RecSpec => ({
  type: SLEEP,
  device: null,
  unit: null,
  start: syd(from),
  end: syd(to),
  value: `HKCategoryValueSleepAnalysis${stage}`,
  meta: [["HKTimeZone", SYD]],
});

const RECORDS: RecSpec[] = [
  // Steps on 11 Nov: watch and phone overlap from 10:00 to 10:10; the phone alone at noon;
  // a watch record across midnight puts 30 steps on each day.
  { type: STEPS, unit: "count", start: syd("2026-11-11T10:00:00"), end: syd("2026-11-11T10:10:00"), value: 100 },
  { type: STEPS, unit: "count", source: PHONE, device: PHONE_DEVICE, start: syd("2026-11-11T10:00:00"), end: syd("2026-11-11T10:10:00"), value: 150 },
  { type: STEPS, unit: "count", source: PHONE, device: PHONE_DEVICE, start: syd("2026-11-11T12:00:00"), end: syd("2026-11-11T12:05:00"), value: 50 },
  { type: STEPS, unit: "count", start: syd("2026-11-11T23:59:30"), end: syd("2026-11-12T00:00:30"), value: 60 },
  // Heart rate overnight and during the run; one phone reading 3 s after a watch reading.
  { type: HR, unit: "count/min", start: syd("2026-11-11T00:00:00"), value: 50 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T02:00:00"), value: 52 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T05:00:00"), value: 54 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T07:05:10"), value: 150 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T07:05:20"), value: 154 },
  { type: HR, unit: "count/min", source: PHONE, device: PHONE_DEVICE, start: syd("2026-11-11T07:05:23"), value: 99 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T07:30:00"), value: 160 },
  // The night ending 11 Nov and an afternoon nap.
  sleepRec("AsleepCore", "2026-11-10T23:00:00", "2026-11-11T03:00:00"),
  sleepRec("AsleepREM", "2026-11-11T03:00:00", "2026-11-11T06:30:00"),
  sleepRec("AsleepCore", "2026-11-11T14:00:00", "2026-11-11T14:40:00"),
  // Steps either side of the October daylight-saving change (4 Oct 2026, 2 am → 3 am).
  { type: STEPS, unit: "count", start: sydStd("2026-10-03T12:00:00"), end: sydStd("2026-10-03T12:10:00"), value: 300 },
  { type: STEPS, unit: "count", start: syd("2026-10-05T12:00:00"), end: syd("2026-10-05T12:10:00"), value: 500 },
];

const d: Derived = deriveFromScan(
  scanBytes(
    enc.encode(
      exportXml({
        exportDate: syd("2026-11-20T09:00:00"),
        records: RECORDS,
        workouts: [{ activity: "Running", start: syd("2026-11-11T07:00:00"), end: syd("2026-11-11T07:40:00"), meta: [["HKTimeZone", SYD]] }],
      }),
    ),
  ),
  "s_test",
  DEFAULT_DERIVE_SETTINGS,
);

const W = sourceIdFor(WATCH);
const P = sourceIdFor(PHONE);
const total = (a: Float64Array) => a.reduce((s, v) => (v === v ? s + v : s), 0);

describe("series", () => {
  it("chooses the coarsest step that still gives the bins asked for", () => {
    expect(chooseStep(90 * 86400, 600, true)).toBe(3600);
    expect(chooseStep(3 * 365 * 86400, 600, true)).toBe(86400);
    expect(chooseStep(3600, 60, true)).toBe(60);
    expect(chooseStep(3600, 60, false)).toBe(300);
  });

  it("reads resolved one-minute steps for a short range", () => {
    const s = series(d, { metric: "steps", range: { start: syd("2026-11-11T09:30:00"), end: syd("2026-11-11T12:30:00") }, targetBins: 120 });
    expect(s.step).toBe(60);
    expect(s.count.length).toBe(180);
    expect(total(s.sum)).toBeCloseTo(150, 9); // 100 from the watch in the overlap, 50 from the phone at noon
    const at10 = (syd("2026-11-11T10:00:00") - s.t0) / 60;
    expect(s.sum[at10]).toBeCloseTo(10, 9);
    expect(s.starts![at10]).toBe(syd("2026-11-11T10:00:00"));
    expect(s.unit).toBe("count");
  });

  it("places day bins at their real starts across a daylight-saving change", () => {
    const s = series(d, { metric: "steps", range: { start: sydStd("2026-10-03T00:00:00"), end: syd("2026-10-06T00:00:00") }, step: 86400 });
    expect(s.count.length).toBe(3);
    expect(Array.from(s.starts!)).toEqual([sydStd("2026-10-03T00:00:00"), sydStd("2026-10-04T00:00:00"), syd("2026-10-05T00:00:00")]);
    expect(s.starts![2]! - s.starts![1]!).toBe(23 * 3600);
    expect([s.sum[0], s.sum[2]]).toEqual([300, 500]);
    expect(s.count[1]).toBe(0);
  });

  it("refuses an unknown metric with a not-found error", () => {
    expect(() => series(d, { metric: "no.such", range: { start: 0, end: 1 } })).toThrow(QueryError);
  });
});

describe("raw points", () => {
  it("marks a heart-rate reading overridden within 5 seconds and can leave it out", () => {
    const range = { start: syd("2026-11-11T07:00:00"), end: syd("2026-11-11T07:40:00") };
    const all = raw(d, { metric: "hr", range });
    expect(Array.from(all.v)).toEqual([150, 154, 99, 160]);
    expect(Array.from(all.kept)).toEqual([1, 1, 0, 1]);
    expect(all.sources[all.source[2]!]).toBe(P);
    const resolved = raw(d, { metric: "hr", range, resolved: true });
    expect(Array.from(resolved.v)).toEqual([150, 154, 160]);
    expect(resolved.nextCursor).toBeNull();
  });

  it("marks cumulative records by whether their source won their minutes", () => {
    const r = raw(d, { metric: "steps", range: { start: syd("2026-11-11T09:00:00"), end: syd("2026-11-11T13:00:00") } });
    expect(r.sources.map((s) => (s === W ? "watch" : "phone"))).toEqual(["watch", "phone"]);
    expect(Array.from(r.v)).toEqual([100, 150, 50]);
    expect(Array.from(r.kept)).toEqual([1, 0, 1]);
    expect(Array.from(r.dur)).toEqual([600, 600, 300]);
  });
});

describe("days, nights and events", () => {
  it("slices the day table by date and column", () => {
    const t = days(d, { from: "2026-11-10", to: "2026-11-12", columns: ["steps", "sleep.asleep"] });
    expect(t.dates).toEqual(["2026-11-10", "2026-11-11", "2026-11-12"]);
    expect(Object.keys(t.columns)).toEqual(["steps", "sleep.asleep"]);
    expect(t.columns.steps![1]).toBeCloseTo(180, 9);
    expect(t.info.map((c) => c.id)).toEqual(["steps", "sleep.asleep"]);
    expect(() => days(d, { from: "2026-11-10", to: "2026-11-12", columns: ["nope"] })).toThrow(QueryError);
  });

  it("returns sleep sessions in the contract's shape with stable ids", () => {
    const s = sleepSessions(d, { from: "2026-11-11", to: "2026-11-11" });
    expect(s.map((x) => [x.id, x.kind])).toEqual([
      ["ev:sleep:2026-11-11", "main"],
      ["ev:nap:2026-11-11", "nap"],
    ]);
    expect(s[0]!.asleepMin).toBeCloseTo(450, 9);
    expect(s[0]!.primarySource).toBe(W);
    expect(s[0]!.intervals[0]!.source).toBe(W);
    expect(s[0]!.onsetClock).toBe(23 * 60);
    expect(sleepSessions(d, { from: "2026-11-11", to: "2026-11-11", includeNaps: false })).toHaveLength(1);
  });

  it("builds a night with its nap and overnight vitals from the day table", () => {
    const n = night(d, "2026-11-11");
    expect(n.session?.id).toBe("ev:sleep:2026-11-11");
    expect(n.naps.map((x) => x.id)).toEqual(["ev:nap:2026-11-11"]);
    expect(n.overnight.hrMedian).toBe(52);
    expect(n.overnight.hrvMedian).toBeNull();
    expect(night(d, "2026-11-15").session).toBeNull();
  });

  it("lists the day's events in time order and filters by kind", () => {
    const range = { start: syd("2026-11-10T12:00:00"), end: syd("2026-11-12T00:00:00") };
    const e = events(d, { range });
    expect(e.map((x) => x.kind)).toEqual(["sleep", "workout", "nap"]);
    expect(e[0]!.label).toBe("Sleep, 7 h 30 min asleep");
    expect(e[1]!.label).toBe("Running, 40 min");
    expect(events(d, { range, kinds: ["workout"] }).map((x) => x.id)).toEqual([d.workouts[0]!.id]);
  });
});

describe("workouts", () => {
  it("lists workouts in range and builds a 30-second heart-rate curve from resolved readings", () => {
    const list = workouts(d, { range: { start: syd("2026-11-11T00:00:00"), end: syd("2026-11-12T00:00:00") } });
    expect(list).toHaveLength(1);
    expect(list[0]!.source).toBe(W);
    const w = workout(d, list[0]!.id);
    expect(Array.from(w.hrCurve.t)).toEqual([syd("2026-11-11T07:05:15"), syd("2026-11-11T07:30:15")]);
    expect(Array.from(w.hrCurve.v)).toEqual([152, 160]); // the phone's 99 was overridden
    expect(() => workout(d, "ev:workout:000000000000")).toThrow(QueryError);
  });
});

describe("coverage map and duplicate-resolution inspector", () => {
  it("counts samples per local hour, overall and by source", () => {
    const c = coverage(d, { metric: "steps", from: "2026-11-11", to: "2026-11-11", bySource: true });
    expect(c.days).toBe(1);
    expect(c.hours[10]).toBe(2);
    expect(c.hours[12]).toBe(1);
    expect(c.hours[23]).toBe(1);
    expect(c.bySource![W]![10]).toBe(1);
    expect(c.bySource![P]![12]).toBe(1);
  });

  it("replays a day of steps minute by minute with each source's own total", () => {
    const r = resolution(d, { metric: "steps", date: "2026-11-11" });
    expect(r.resolvedTotal).toBeCloseTo(180, 9);
    expect(r.totalsBySource[W]).toBeCloseTo(130, 9);
    expect(r.totalsBySource[P]).toBeCloseTo(200, 9);
    const first = r.bins.find((b) => b.start === syd("2026-11-11T10:00:00"))!;
    expect(first.present.sort()).toEqual([W, P].sort());
    expect(first.winner).toBe(W);
    expect(first.value).toBeCloseTo(10, 9);
    expect(r.bins.at(-1)!.start).toBe(syd("2026-11-11T23:59:00"));
  });

  it("explains discrete resolution sample by sample", () => {
    const r = resolution(d, { metric: "hr", date: "2026-11-11" });
    const phone = r.bins.find((b) => b.value === 99)!;
    expect(phone.winner).toBeNull();
    expect(phone.present.sort()).toEqual([W, P].sort());
    expect(r.resolvedTotal).toBe(6);
  });
});

describe("switching source priority in the inspector (A83)", () => {
  it("changes the day's total by the known amount without touching the saved order", () => {
    const watchFirst = resolution(d, { metric: "steps", date: "2026-11-11" });
    const phoneFirst = resolution(d, { metric: "steps", date: "2026-11-11", priority: [P] });
    // In the 10 overlapping minutes the phone counted 150 steps against the watch's 100.
    expect(phoneFirst.resolvedTotal - watchFirst.resolvedTotal).toBeCloseTo(50, 9);
    expect(phoneFirst.bins.find((b) => b.start === syd("2026-11-11T10:00:00"))!.winner).toBe(P);
    expect(resolution(d, { metric: "steps", date: "2026-11-11" }).resolvedTotal).toBeCloseTo(180, 9);
  });

  it("lets the phone's heart-rate reading win when the phone comes first", () => {
    const r = resolution(d, { metric: "hr", date: "2026-11-11", priority: [P] });
    expect(r.bins.find((b) => b.value === 99)!.winner).toBe(P);
    expect(r.bins.find((b) => b.value === 154)!.winner).toBeNull();
  });
});
