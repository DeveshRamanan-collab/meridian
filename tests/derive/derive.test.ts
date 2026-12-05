import { describe, expect, it } from "vitest";
import { DayClock, zoneSegments } from "@/derive/clock";
import { DEFAULT_DERIVE_SETTINGS, deriveFromScan, metricInfo, type Derived } from "@/derive/derive";
import { buildLevels, sliceLevel } from "@/derive/pyramid";
import { sessionIds } from "@/derive/sleep";
import { scanBytes } from "@/ingest/scanner";
import { dayStartUtc, parseIsoDate } from "@/util/tz";
import { ENERGY, exportXml, HR, PHONE, SLEEP, STEPS, utc, WATCH, type RecSpec } from "../helpers/export";

const SYD = "Australia/Sydney";
const HRV = "HKQuantityTypeIdentifierHeartRateVariabilitySDNN";
const enc = new TextEncoder();
const PHONE_DEVICE =
  "&lt;&lt;HKDevice: 0x7a1&gt;, name:iPhone, manufacturer:Apple Inc., model:iPhone, hardware:iPhone17,1, software:26.1, creation date:2025-01-01 00:00:00 +0000&gt;";
const APP = "Example Sleep App";

/** Sydney wall-clock time (+11:00 in November) as UTC seconds. */
const syd = (local: string) => utc(`${local}+11:00`);
const sleepRec = (stage: string, from: string, to: string, source = WATCH): RecSpec => ({
  type: SLEEP,
  source,
  device: null,
  unit: null,
  start: syd(from),
  end: syd(to),
  value: `HKCategoryValueSleepAnalysis${stage}`,
  meta: [["HKTimeZone", SYD]],
});

function derive(records: RecSpec[], settings = DEFAULT_DERIVE_SETTINGS, workouts: Parameters<typeof exportXml>[0]["workouts"] = []): Derived {
  const scan = scanBytes(enc.encode(exportXml({ exportDate: syd("2026-11-20T09:00:00"), records, workouts })));
  return deriveFromScan(scan, "s_test", settings);
}

function col(d: Derived, id: string, date: string): number {
  const r = d.days.dates.indexOf(date);
  expect(r, `row for ${date}`).toBeGreaterThanOrEqual(0);
  const c = d.days.columns[id];
  expect(c, `column ${id}`).toBeDefined();
  return c![r]!;
}

const NIGHTS: RecSpec[] = [
  // Night ending 11 Nov: the watch, with a recorded awakening and a 20-minute gap.
  sleepRec("AsleepCore", "2026-11-10T23:00:00", "2026-11-11T01:00:00"),
  sleepRec("Awake", "2026-11-11T01:00:00", "2026-11-11T01:10:00"),
  sleepRec("AsleepDeep", "2026-11-11T01:10:00", "2026-11-11T03:00:00"),
  sleepRec("AsleepREM", "2026-11-11T03:20:00", "2026-11-11T06:30:00"),
  sleepRec("Awake", "2026-11-11T06:30:00", "2026-11-11T06:40:00"),
  // The same night from a sleep app: overridden by the watch.
  sleepRec("AsleepUnspecified", "2026-11-10T22:30:00", "2026-11-11T07:00:00", APP),
  // An afternoon nap.
  sleepRec("AsleepCore", "2026-11-11T14:00:00", "2026-11-11T14:40:00"),
  // Night ending 13 Nov: only the app recorded it.
  sleepRec("AsleepUnspecified", "2026-11-12T23:30:00", "2026-11-13T06:00:00", APP),
  // 14 Nov: a short sleep after midnight, a 90-minute gap, then a longer one: split sleep.
  sleepRec("AsleepCore", "2026-11-14T01:00:00", "2026-11-14T02:30:00"),
  sleepRec("AsleepCore", "2026-11-14T04:00:00", "2026-11-14T07:00:00"),
];

const VITALS: RecSpec[] = [
  { type: HR, unit: "count/min", start: syd("2026-11-11T00:00:00"), value: 50 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T02:00:00"), value: 52 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T05:00:00"), value: 54 },
  { type: HR, unit: "count/min", start: syd("2026-11-11T12:00:00"), value: 90 }, // daytime
  { type: HRV, unit: "ms", start: syd("2026-11-11T02:00:00"), end: syd("2026-11-11T02:01:00"), value: 40 },
  { type: HRV, unit: "ms", start: syd("2026-11-11T04:00:00"), end: syd("2026-11-11T04:01:00"), value: 60 },
];

const STEP_RECORDS: RecSpec[] = [
  { type: STEPS, unit: "count", start: syd("2026-11-11T10:00:00"), end: syd("2026-11-11T10:10:00"), value: 100 },
  { type: STEPS, unit: "count", source: PHONE, device: PHONE_DEVICE, start: syd("2026-11-11T10:00:00"), end: syd("2026-11-11T10:10:00"), value: 150 },
  { type: STEPS, unit: "count", source: PHONE, device: PHONE_DEVICE, start: syd("2026-11-11T12:00:00"), end: syd("2026-11-11T12:05:00"), value: 50 },
  // Across midnight: half to each day.
  { type: STEPS, unit: "count", start: syd("2026-11-11T23:59:30"), end: syd("2026-11-12T00:00:30"), value: 60 },
  // Energy in kJ (the user's Health units), to check conversion into the day table.
  { type: ENERGY, unit: "kJ", start: syd("2026-11-11T10:00:00"), end: syd("2026-11-11T10:10:00"), value: 418.4 },
];

describe("sleep sessions", () => {
  const d = derive([...NIGHTS, ...VITALS, ...STEP_RECORDS]);
  const byDate = (date: string) => d.sleep.filter((x) => x.date === date);

  it("builds one night from the watch, with stages, awakenings and clock times", () => {
    const night = byDate("2026-11-11").find((x) => x.kind === "main")!;
    expect(night).toBeDefined();
    expect(night.asleepMin).toBeCloseTo(420, 9);
    expect(night.stagesMin).toEqual({ core: 120, deep: 110, rem: 190, awake: 20 });
    expect(night.inBedMin).toBeCloseTo(460, 9);
    expect(night.efficiency).toBeCloseTo(420 / 460, 12);
    expect(night.awakenings).toBe(2);
    expect(night.wasoMin).toBeCloseTo(30, 9);
    expect(night.onsetClock).toBeCloseTo(23 * 60, 9);
    expect(night.wakeClock).toBeCloseTo(1440 + 6 * 60 + 30, 9);
    expect(d.sources.byIndex(night.src).name).toBe(WATCH);
    expect(night.overridden.map((i) => d.sources.byIndex(i).name)).toEqual([APP]);
  });

  it("keeps naps separate and dates them by their start", () => {
    const nap = byDate("2026-11-11").find((x) => x.kind === "nap")!;
    expect(nap.asleepMin).toBeCloseTo(40, 9);
    expect(nap.onsetClock).toBeCloseTo(14 * 60, 9);
  });

  it("uses another source only for nights the primary did not record", () => {
    const night = byDate("2026-11-13");
    expect(night).toHaveLength(1);
    expect(d.sources.byIndex(night[0]!.src).name).toBe(APP);
    expect(night[0]!.asleepMin).toBeCloseTo(390, 9);
  });

  it("marks the shorter of two non-nap sessions on one date as split sleep", () => {
    const kinds = byDate("2026-11-14").map((x) => [x.kind, x.asleepMin]);
    expect(kinds).toEqual([
      ["split", 90],
      ["main", 180],
    ]);
    expect(sessionIds(byDate("2026-11-14"))).toEqual(["ev:sleep:2026-11-14:split", "ev:sleep:2026-11-14"]);
  });

  it("dates main sleep by its start under the start-date rule", () => {
    const s = derive(NIGHTS, { ...DEFAULT_DERIVE_SETTINGS, sleepDateRule: "start_date" });
    expect(s.sleep.find((x) => x.kind === "main" && x.asleepMin === 420)!.date).toBe("2026-11-10");
  });
});

describe("day table", () => {
  const d = derive([...NIGHTS, ...VITALS, ...STEP_RECORDS]);

  it("sums resolved step minutes per local day and splits a record across midnight", () => {
    expect(col(d, "steps", "2026-11-11")).toBeCloseTo(100 + 50 + 30, 9);
    expect(col(d, "steps", "2026-11-12")).toBeCloseTo(30, 9);
    expect(col(d, "mix.watch_steps", "2026-11-11")).toBeCloseTo(130 / 180, 9);
  });

  it("converts energy into kilocalories", () => {
    expect(col(d, "energy.active", "2026-11-11")).toBeCloseTo(100, 9);
  });

  it("reports the night ending on each date, naps separately, and overnight vitals", () => {
    expect(col(d, "sleep.asleep", "2026-11-11")).toBeCloseTo(420, 9);
    expect(col(d, "sleep.naps", "2026-11-11")).toBe(1);
    expect(col(d, "sleep.nap_min", "2026-11-11")).toBeCloseTo(40, 9);
    expect(col(d, "sleep.asleep", "2026-11-14")).toBeCloseTo(270, 9);
    expect(col(d, "sleep.onset", "2026-11-11")).toBeCloseTo(1380, 9);
    expect(col(d, "sleep.midpoint", "2026-11-11")).toBeCloseTo((1380 + 1830) / 2, 9);
    expect(col(d, "hr.sleep", "2026-11-11")).toBe(52);
    expect(col(d, "hrv.night", "2026-11-11")).toBe(50);
    expect(col(d, "hrv.night_count", "2026-11-11")).toBe(2);
    expect(col(d, "hr", "2026-11-11")).toBeCloseTo((50 + 52 + 54 + 90) / 4, 9);
  });

  it("writes no data as NaN and missing coverage as zero", () => {
    expect(Number.isNaN(col(d, "steps", "2026-11-13"))).toBe(true);
    expect(col(d, "cov.sleep", "2026-11-12")).toBe(0);
    expect(col(d, "cov.sleep", "2026-11-13")).toBe(1);
  });

  it("describes every column and lists each metric in the registry", () => {
    for (const id of Object.keys(d.days.columns)) expect(d.days.info.some((c) => c.id === id)).toBe(true);
    const steps = metricInfo(d, "steps")!;
    expect(steps.unit).toBe("count");
    expect(steps.sources).toHaveLength(2);
    expect(steps.resolutions[0]).toBe(60);
  });
});

describe("levels across daylight saving", () => {
  it("measures the 23-hour day when clocks go forward against its real length", () => {
    const day = parseIsoDate("2026-10-04"); // Sydney: 2 am becomes 3 am
    const from = dayStartUtc(SYD, day);
    const to = dayStartUtc(SYD, day + 1);
    expect(to - from).toBe(23 * 3600);
    const t: number[] = [];
    for (let x = from; x < to; x += 300) t.push(x);
    const levels = buildLevels(Float64Array.from(t), new Float64Array(t.length).fill(60), t.length, { zone: SYD });
    const dayLevel = levels[2]!;
    expect(dayLevel.n).toBe(1);
    expect(dayLevel.count[0]).toBe(276);
    expect(dayLevel.coverage[0]).toBe(1); // every one of its 23 hours recorded
    expect(levels[1]!.n).toBe(23);
    const slice = sliceLevel(dayLevel, from - 86400, to + 86400, { zone: SYD });
    expect(Array.from(slice.count)).toEqual([0, 276, 0]);
    expect(Number.isNaN(slice.sum[0]!)).toBe(true);
    expect(slice.starts[1]).toBe(from);
  });
});

describe("coverage: how fully a bin was recorded, against how fully the measure usually is", () => {
  const day0 = parseIsoDate("2026-11-02"); // a Monday
  const at = (day: number, hour: number, minute = 0) => dayStartUtc(SYD, day) + hour * 3600 + minute * 60;
  const levelsOf = (t: number[]) => buildLevels(Float64Array.from(t), new Float64Array(t.length).fill(60), t.length, { zone: SYD });

  it("is 1 for a day recorded as usual and the share of its usual hours otherwise", () => {
    const t: number[] = [];
    for (let d = 0; d < 7; d++) for (let h = 0; h < (d === 3 ? 6 : 24); h++) t.push(at(day0 + d, h), at(day0 + d, h, 30));
    const [m5, h1, days, weeks] = levelsOf(t);
    expect(Array.from(days!.coverage)).toEqual([1, 1, 1, 0.25, 1, 1, 1]);
    expect(weeks!.coverage[0]).toBeCloseTo(6.25 / 7, 6);
    expect(new Set(m5!.coverage)).toEqual(new Set([1]));
    expect(new Set(h1!.coverage)).toEqual(new Set([1]));
  });

  it("is 1 on each day of a once-a-day reading, and counts the week's days against the usual week", () => {
    const t: number[] = [];
    for (let d = 0; d < 21; d++) if (d < 14 || d % 2 === 0) t.push(at(day0 + d, 7));
    const [, , days, weeks] = levelsOf(t);
    expect(new Set(days!.coverage)).toEqual(new Set([1]));
    expect(Array.from(weeks!.coverage).map((x) => +x.toFixed(4))).toEqual([1, 1, +(4 / 7).toFixed(4)]);
  });

  it("gives a weekly weigh-in full weeks", () => {
    const t = [0, 1, 2, 3].map((w) => at(day0 + 7 * w + 5, 8));
    expect(Array.from(levelsOf(t)[3]!.coverage)).toEqual([1, 1, 1, 1]);
  });
});

describe("days that follow travel", () => {
  const COLOMBO = "Asia/Colombo"; // +05:30, no daylight saving
  const obs = [
    { start: syd("2026-11-01T23:00:00"), end: syd("2026-11-02T07:00:00"), zone: SYD },
    { start: syd("2026-11-05T04:30:00"), end: syd("2026-11-05T12:30:00"), zone: COLOMBO },
    { start: syd("2026-11-08T04:30:00"), end: syd("2026-11-08T12:30:00"), zone: COLOMBO },
    { start: syd("2026-11-12T23:00:00"), end: syd("2026-11-13T07:00:00"), zone: SYD },
  ];

  it("gives days abroad the zone you were in, with longer and shorter days at the switches", () => {
    const clock = new DayClock(SYD, zoneSegments(SYD, obs));
    const d6 = parseIsoDate("2026-11-06");
    expect(clock.zoneOfDay(d6)).toBe(COLOMBO);
    expect(clock.dayStart(d6)).toBe(dayStartUtc(COLOMBO, d6));
    let longer = 0;
    let shorter = 0;
    for (let d = parseIsoDate("2026-10-30"); d < parseIsoDate("2026-11-16"); d++) {
      const len = clock.dayLength(d);
      expect(len).toBeGreaterThan(0);
      if (len > 86400) longer++;
      if (len < 86400) shorter++;
    }
    expect([longer, shorter]).toEqual([1, 1]);
    // 11:30 pm in Colombo is 5 am the next day in Sydney; it belongs to the Colombo day.
    const late = utc("2026-11-06T23:30:00+05:30");
    expect(clock.day(late)).toBe(d6);
    expect(clock.secondOfDay(late)).toBe(23.5 * 3600);
  });

  it("keeps the last zone to the end of the data when the export shows you were still there", () => {
    const abroad = obs.filter((o) => o.zone === COLOMBO);
    const exportAt = abroad[abroad.length - 1]!.end + 2 * 86400;
    const back = zoneSegments(SYD, abroad);
    expect(back[back.length - 1]!.to).toBe(abroad[abroad.length - 1]!.end);
    const stayed = zoneSegments(SYD, abroad, { at: exportAt, offsetMinutes: 330 });
    expect(stayed[stayed.length - 1]!.to).toBe(Infinity);
    const home = zoneSegments(SYD, abroad, { at: exportAt, offsetMinutes: 660 }); // Sydney summer time
    expect(home[home.length - 1]!.to).toBe(abroad[abroad.length - 1]!.end);
    const unknown = zoneSegments(SYD, abroad, { at: exportAt, offsetMinutes: NaN });
    expect(unknown[unknown.length - 1]!.to).toBe(abroad[abroad.length - 1]!.end);
    // days after the last observation keep Colombo's midnight, so none is 30 hours long
    const clock = new DayClock(SYD, stayed);
    const last = clock.day(abroad[abroad.length - 1]!.end);
    for (let d = last; d < last + 3; d++) expect(clock.dayLength(d)).toBe(86400);
  });

  it("is the home calendar when nothing says you travelled", () => {
    const clock = new DayClock(SYD, zoneSegments(SYD, obs.filter((o) => o.zone === SYD)));
    for (let d = parseIsoDate("2026-09-30"); d < parseIsoDate("2026-10-10"); d++) expect(clock.dayStart(d)).toBe(dayStartUtc(SYD, d));
  });

  it("puts steps taken late at night abroad on the local day, or on the Sydney day when travel is off", () => {
    const records: RecSpec[] = [
      ...obs.map((o) => ({ ...sleepRec("AsleepCore", "2026-11-01T00:00:00", "2026-11-01T01:00:00"), start: o.start, end: o.end, meta: [["HKTimeZone", o.zone]] as [string, string][] })),
      { type: STEPS, unit: "count", start: utc("2026-11-06T23:30:00+05:30"), end: utc("2026-11-06T23:40:00+05:30"), value: 500 },
    ];
    const abroad = derive(records);
    expect(col(abroad, "steps", "2026-11-06")).toBe(500);
    expect(abroad.zones.map((z) => z.zone)).toEqual([COLOMBO]);
    const home = derive(records, { ...DEFAULT_DERIVE_SETTINGS, followTravel: false });
    expect(col(home, "steps", "2026-11-07")).toBe(500);
    expect(home.zones).toEqual([]);
  });
});

describe("workouts", () => {
  const stats = [
    `<WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="2026-11-11 07:00:00 +1100" endDate="2026-11-11 07:40:00 +1100" sum="1255.2" unit="kJ"/>`,
    `<WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="2026-11-11 07:00:00 +1100" endDate="2026-11-11 07:40:00 +1100" sum="6.5" unit="km"/>`,
    `<WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="2026-11-11 07:00:00 +1100" endDate="2026-11-11 07:40:00 +1100" average="150" minimum="110" maximum="171" unit="count/min"/>`,
    `<WorkoutEvent type="HKWorkoutEventTypePause" date="2026-11-11 07:20:00 +1100"/>`,
  ];
  const d = derive(STEP_RECORDS, DEFAULT_DERIVE_SETTINGS, [
    { activity: "Running", start: syd("2026-11-11T07:00:00"), end: syd("2026-11-11T07:40:00"), children: stats, meta: [["HKTimeZone", SYD]] },
    // The same run logged by another app, starting a minute later: merged into the watch's.
    { activity: "Running", start: syd("2026-11-11T07:01:00"), end: syd("2026-11-11T07:39:00"), source: "Example Run App" },
    { activity: "TraditionalStrengthTraining", start: syd("2026-11-12T18:00:00"), end: syd("2026-11-12T18:45:00") },
  ]);

  it("reads statistics in canonical units and merges the same session from two apps", () => {
    expect(d.workouts).toHaveLength(2);
    const run = d.workouts[0]!;
    expect(run.activity).toBe("running");
    expect(run.label).toBe("Running");
    expect(run.energyKcal).toBeCloseTo(300, 9);
    expect(run.distanceM).toBeCloseTo(6500, 9);
    expect([run.avgHr, run.maxHr]).toEqual([150, 171]);
    expect(run.events).toEqual([{ type: "pause", at: syd("2026-11-11T07:20:00") }]);
    expect(run.mergedFrom).toHaveLength(1);
    expect(run.indoor).toBe(false);
    expect(d.workouts[1]!.label).toBe("Traditional strength training");
  });

  it("adds workout and non-workout step columns", () => {
    expect(col(d, "workout.count", "2026-11-11")).toBe(1);
    expect(col(d, "workout.min", "2026-11-11")).toBeCloseTo(40, 6);
    expect(col(d, "workout.kcal", "2026-11-11")).toBeCloseTo(300, 9);
    expect(col(d, "steps.nonworkout", "2026-11-11")).toBeCloseTo(180, 9);
  });

  it("adds minutes by kind and when the day's last workout and last strength workout ended (NOTES LC2)", () => {
    expect(col(d, "workout.cardio.min", "2026-11-11")).toBeCloseTo(40, 6);
    expect(col(d, "workout.strength.min", "2026-11-11")).toBe(0);
    expect(col(d, "workout.end", "2026-11-11")).toBeCloseTo(7 * 60 + 40, 6);
    expect(col(d, "workout.strength.end", "2026-11-11")).toBeNaN();
    expect(col(d, "workout.strength.min", "2026-11-12")).toBeCloseTo(45, 6);
    expect(col(d, "workout.cardio.min", "2026-11-12")).toBe(0);
    expect(col(d, "workout.end", "2026-11-12")).toBeCloseTo(18 * 60 + 45, 6);
    expect(col(d, "workout.strength.end", "2026-11-12")).toBeCloseTo(18 * 60 + 45, 6);
    const late = derive(STEP_RECORDS, DEFAULT_DERIVE_SETTINGS, [
      { activity: "FunctionalStrengthTraining", start: syd("2026-11-12T19:30:00"), end: syd("2026-11-12T20:30:00") },
      { activity: "Yoga", start: syd("2026-11-12T23:30:00"), end: syd("2026-11-13T00:20:00") },
    ]);
    expect(col(late, "workout.strength.end", "2026-11-12")).toBeCloseTo(20 * 60 + 30, 6);
    // a workout that ends after midnight belongs to the day it started, past 1440
    expect(col(late, "workout.end", "2026-11-12")).toBeCloseTo(24 * 60 + 20, 6);
    expect(col(late, "workout.strength.min", "2026-11-12")).toBeCloseTo(60, 6);
    expect(col(late, "workout.cardio.min", "2026-11-12")).toBe(0);
  });
});

describe("derive from the vault", () => {
  it("gives the same day table from stored buckets as from the scan", async () => {
    const { MemoryFs } = await import("@/store/fs");
    const { Vault } = await import("@/store/vault");
    const { importArchive } = await import("@/store/importer");
    const { deriveSnapshot } = await import("@/derive/derive");
    const xml = enc.encode(exportXml({ exportDate: syd("2026-11-20T09:00:00"), records: [...NIGHTS, ...VITALS, ...STEP_RECORDS] }));
    const vault = await Vault.open(new MemoryFs());
    const receipt = await importArchive(vault, { source: { size: xml.length, read: async (o, l) => xml.subarray(o, o + l) }, name: "export.xml", importedAt: 1_800_000_000 });
    const fromVault = await deriveSnapshot(vault, receipt.snapshot!);
    const fromScan = deriveFromScan(scanBytes(xml), receipt.snapshot!);
    expect(fromVault.days.dates).toEqual(fromScan.days.dates);
    for (const id of Object.keys(fromScan.days.columns)) expect(Array.from(fromVault.days.columns[id]!), id).toEqual(Array.from(fromScan.days.columns[id]!));
    expect(fromVault.sleep.map((x) => [x.date, x.kind, x.asleepMin])).toEqual(fromScan.sleep.map((x) => [x.date, x.kind, x.asleepMin]));
  });
});
