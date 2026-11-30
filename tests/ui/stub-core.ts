/**
 * A tiny stand-in for the core, for UI previews only, until the full mock
 * (`createMockMeridian` in src/contracts/mock) is merged. It answers the handful of calls
 * the app frame makes and rejects everything else with a clear error, so a screen that
 * reaches further shows its error state instead of hanging.
 *
 * All values are invented. Delete this file when the previews use the real mock.
 */
import type { Briefing, CoreError, DayTable, EvidenceReceipt, Fact, ImportReceipt, IsoDate, IsoWeek, MeridianCore, MetricInfo, ReceiptId, Settings, SnapshotInfo, SourceInfo, VaultInfo } from "@/contracts";
import { isoDate, parseIsoDate } from "@/util/tz";

const NOW = Date.UTC(2026, 10, 30, 3, 12) / 1000;
const DAY = 86400;

const snapshot = (id: string, importedAt: number, records: number): SnapshotInfo => ({
  id,
  status: "published",
  exportDate: importedAt - 600,
  importedAt,
  archiveDigest: "0".repeat(64),
  recordCount: records,
  typeCount: 41,
  firstRecord: NOW - 900 * DAY,
  lastRecord: importedAt - 900,
  versions: { importer: "stub", derive: "stub" },
});

const metric = (id: string, label: string, family: MetricInfo["family"], unit: MetricInfo["unit"], kind: MetricInfo["kind"] = "discrete"): MetricInfo => ({
  id,
  label,
  family,
  kind,
  unit,
  displayUnits: [unit],
  maturity: "device_estimate",
  appleTypes: [],
  first: NOW - 900 * DAY,
  last: NOW - 3600,
  sources: ["src:1"],
  coverage90: 0.9,
  resolutions: [60, 3600, 86400],
});

/**
 * Invented daily values. `week` holds the seven days ending on 29 Nov 2026 (NaN is a day that
 * was not recorded) and agrees with the invented facts below; earlier days wobble around
 * `usual`. Sleep clock values are minutes from the midnight before the wake date.
 */
const DAILY: Record<string, { usual: number; spread: number; week: number[] }> = {
  "hrv.sdnn": { usual: 44, spread: 5, week: [45, 49, 46, NaN, 48, 47, 47] },
  "resp.rate": { usual: 14.1, spread: 0.4, week: [14.3, NaN, 14.1, NaN, NaN, 14.2, NaN] },
  "sleep.onset": { usual: 1454, spread: 16, week: [1498, 1492, 1441, NaN, 1505, NaN, 1489] },
  "hr.resting": { usual: 58, spread: 1.6, week: [57, 56, 55, 56, 57, 55, 56] },
  steps: { usual: 9310, spread: 1900, week: [10210, 8140, 11630, 7420, 9980, 12040, 6940] },
  "sleep.asleep": { usual: 26400, spread: 1500, week: [24300, 25080, 27660, NaN, 23700, NaN, 26100] },
};
const WEEK_END = parseIsoDate("2026-11-29");
const wobble = (i: number, salt: number): number => {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};

export function createStubCore(opts: { empty?: boolean; weeks?: number } = {}): MeridianCore {
  const snaps = opts.empty ? [] : [snapshot("s_stub_1", NOW - 7 * DAY, 1_204_311), snapshot("s_stub_2", NOW - 2 * 3600, 1_212_870)];
  const info: VaultInfo = { location: "memory", persistent: false, head: snaps[snaps.length - 1]?.id ?? null, snapshots: snaps, encrypted: "unknown" };
  const settings: Settings = {
    displayZone: "Australia/Sydney",
    weekStart: 1,
    sleepDateRule: "wake_date",
    napWindow: { earliestMin: 600, latestMin: 1080, maxHours: 3 },
    units: {},
    sourcePriority: [],
    baselineDays: 28,
    fullDataMode: true,
    goals: ["sleep", "energy_fog", "training"],
    reducedMotion: "system",
  };
  const weeks: IsoWeek[] = [];
  if (!opts.empty) for (let w = 49 - (opts.weeks ?? 30); w <= 48; w++) weeks.push(`2026-W${String(w).padStart(2, "0")}`);
  const metrics: MetricInfo[] = opts.empty
    ? []
    : [
        metric("hr.resting", "Resting heart rate", "heart", "count/min"),
        metric("hrv.sdnn", "Heart rate variability", "heart", "ms"),
        metric("sleep.asleep", "Time asleep", "sleep", "s", "interval"),
        metric("sleep.onset", "Sleep onset", "sleep", "clock", "derived"),
        metric("steps", "Steps", "activity", "count", "cumulative"),
        metric("resp.rate", "Respiratory rate", "breathing", "count/min"),
      ];

  const head = info.head ?? "s_none";
  const versions = { importer: "stub", derive: "stub", method: "stub", formula: "stub" };
  const fact = (id: string, label: string, value: string, raw: number, unit: Fact["unit"], kind: Fact["kind"], more: Partial<Fact> = {}): Fact => ({
    id,
    label,
    value,
    raw,
    unit,
    kind,
    n: { nights: 7, of: 7 },
    coverage: 0.94,
    sources: ["Watch (invented)"],
    exclusions: [],
    snapshot: head,
    versions,
    receipt: "r:" + id.slice(2),
    scope: { week: "2026-W48" },
    ...more,
  });
  const facts: Fact[] = [
    fact("f:sleep.onset.week.median", "Median sleep onset", "12:52 am", 1492, "clock", "device_estimate", {
      metric: "sleep.onset",
      meaningful: true,
      direction: "up",
      n: { nights: 5, of: 7 },
      coverage: 0.71,
      comparison: { baseline: "12:14 am", baselineRaw: 1454, window: "previous 28 days", rule: "median of nightly onsets", delta: "38 min later", z: 1.9 },
      exclusions: ["2 nights without sleep stages"],
    }),
    fact("f:hr.resting.week.mean", "Resting heart rate", "56 bpm", 56, "count/min", "device_estimate", {
      metric: "hr.resting",
      n: { days: 7, of: 7 },
      meaningful: true,
      direction: "down",
      comparison: { baseline: "58 bpm", baselineRaw: 58, window: "previous 28 days", rule: "mean of daily values", delta: "2 bpm lower", z: -1.4 },
    }),
    fact("f:steps.week.mean", "Steps per day", "9,480", 9480, "count", "device_estimate", {
      metric: "steps",
      n: { days: 7, of: 7 },
      meaningful: false,
      direction: "flat",
      comparison: { baseline: "9,310", baselineRaw: 9310, window: "previous 28 days", rule: "mean of daily totals", delta: "170 more" },
    }),
    fact("f:hrv.sdnn.week.mean", "Heart rate variability", "47 ms", 47, "ms", "device_estimate", {
      metric: "hrv.sdnn",
      n: { days: 6, of: 7 },
      coverage: 0.86,
      direction: "up",
      comparison: { baseline: "44 ms", baselineRaw: 44, window: "previous 28 days", rule: "mean of nightly values", delta: "3 ms higher", z: 0.8 },
    }),
    fact("f:resp.rate.week.mean", "Respiratory rate asleep", "14.2 breaths/min", 14.2, "count/min", "device_estimate", {
      metric: "resp.rate",
      n: { nights: 3, of: 7 },
      coverage: 0.43,
      direction: "flat",
      comparison: { baseline: "14.1 breaths/min", baselineRaw: 14.1, window: "previous 28 days", rule: "mean of nightly values", delta: "0.1 more", z: 0.2 },
    }),
    fact("f:assoc.late-workout.onset", "Sleep onset after late workouts", "24 min later", 1440, "s", "association", {
      metric: "sleep.onset",
      n: { nights: 31, of: 214 },
      coverage: 0.88,
      comparison: { baseline: "other evenings", baselineRaw: 0, window: "last 12 months", rule: "matched on weekday and bedtime caffeine", delta: "24 min later" },
    }),
    fact("f:sleep.asleep.2026-11-25", "Time asleep on Wed 25 Nov", "7 h 41 min", 27660, "s", "device_estimate", { metric: "sleep.asleep", scope: { date: "2026-11-25" }, n: { nights: 1 } }),
    fact("f:plan.sleep.opportunity", "Planned sleep opportunity", "7 h 30 min", 27000, "s", "exact_arithmetic", { n: {}, coverage: null, sources: ["Your saved plan"] }),
    fact("f:sleep.asleep.week.mean", "Time asleep per night", "6 h 58 min", 25080, "s", "device_estimate", { metric: "sleep.asleep", n: { nights: 5, of: 7 }, coverage: 0.71 }),
  ];
  const factById = new Map(facts.map((f) => [f.id, f]));
  const receiptFor = (id: ReceiptId): EvidenceReceipt => {
    const f = factById.get("f:" + id.slice(2));
    const days = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const cov = [0.98, 0.96, 1, 0.12, 0.94, 0.08, 0.97];
    return {
      id,
      factId: f?.id,
      title: f?.label ?? "Evidence",
      formulaWords: f?.comparison ? `${f.comparison.rule}, compared with the ${f.comparison.window}` : "The value as recorded",
      formulaSymbols: f?.comparison ? "median(onsetᵢ), i ∈ nights of the week" : undefined,
      sources: [
        { label: "Watch (invented)", records: 412 },
        { label: "Phone (invented)", records: 38 },
      ],
      recordCount: 450,
      distinctDays: f?.n.nights ?? f?.n.days ?? 7,
      coverageByDay: days.map((date, i) => ({ date, coverage: cov[i]! })),
      exclusions: (f?.exclusions ?? []).map((reason) => ({ reason, count: 2 })),
      snapshot: head,
      versions,
      query: { metric: f?.metric, week: "2026-W48" },
    };
  };
  const briefing: Briefing = {
    week: "2026-W48",
    snapshot: head,
    origin: "deterministic",
    headline: "Sleep shifted later, training held steady, and two nights were thinly recorded.",
    coverageNote: "Your watch recorded sleep stages on 5 of 7 nights, so sleep comparisons this week are less certain.",
    changed: [
      {
        title: "You fell asleep later",
        body: "Your median sleep onset was 12:52 am [f:sleep.onset.week.median], which is 38 min later than your usual 12:14 am over the previous 28 days. Five of seven nights were recorded.",
        ids: ["f:sleep.onset.week.median"],
        maturity: "device_estimate",
        contraryExample: { date: "2026-11-25", body: "On Wednesday you were asleep earlier and slept 7 h 41 min [f:sleep.asleep.2026-11-25].", ids: ["f:sleep.asleep.2026-11-25"] },
        chart: { metric: "sleep.onset", from: "2026-10-26", to: "2026-11-29", overlay: "baseline" },
        confidence: "medium",
      },
      {
        title: "Resting heart rate eased down",
        body: "Resting heart rate averaged 56 bpm [f:hr.resting.week.mean], 2 bpm lower than the previous 28 days. All seven days were recorded.",
        ids: ["f:hr.resting.week.mean"],
        maturity: "device_estimate",
        chart: { metric: "hr.resting", from: "2026-10-26", to: "2026-11-29", overlay: "baseline" },
        confidence: "high",
      },
      {
        title: "Late workouts are linked with later sleep",
        body: "On evenings with a workout ending after 8 pm, sleep onset was linked with being 24 min later [f:assoc.late-workout.onset] than on matched evenings without one. This is an association across 31 evenings, not a test.",
        ids: ["f:assoc.late-workout.onset"],
        maturity: "association",
        confidence: "low",
      },
    ],
    heldUp: [
      { insightId: "i:steps-stable", status: "supported", body: "Your steps stayed in their usual range again: 9,480 a day [f:steps.week.mean].", ids: ["f:steps.week.mean"] },
      { insightId: "i:late-workout", status: "replicated", body: "The late-workout pattern showed up for a third month running [f:assoc.late-workout.onset].", ids: ["f:assoc.late-workout.onset"] },
      { insightId: "i:weekend-lie-in", status: "weakened", body: "Weekend sleep was no longer than weekday sleep this week, which weakens the lie-in pattern.", ids: [] },
    ],
    planVsActual: { body: "You planned a sleep opportunity of 7 h 30 min [f:plan.sleep.opportunity] a night and were asleep for 6 h 58 min [f:sleep.asleep.week.mean] on the nights that were recorded.", ids: ["f:plan.sleep.opportunity", "f:sleep.asleep.week.mean"] },
    measureNext: [
      { question: "Does caffeine after 2 pm move your sleep onset?", smallestInput: "Log your last coffee each day for two weeks", why: "Late caffeine is the main thing that could explain the later nights and it is not recorded yet.", ids: [] },
      { question: "Were Thursday and Saturday really short nights?", smallestInput: "Wear the watch to bed on those nights", why: "Two nights had no sleep stages, so the week's sleep figures rest on five nights.", ids: [] },
    ],
    experimentSuggestion: { question: "Does finishing workouts before 7 pm bring sleep onset earlier?", conditions: ["Workout ends before 7 pm", "Workout ends after 8 pm"], outcome: "Sleep onset time", durationDays: 28 },
    questionsForYou: ["Was anything different about Thursday night?", "Did you travel or change time zone this week?"],
    removed: [],
    createdAt: NOW - 3600,
  };
  const receipt: ImportReceipt = {
    importId: "imp_stub_2",
    snapshot: head,
    previous: snaps[0]?.id ?? null,
    outcome: "published",
    refusalReasons: [],
    archiveDigest: "0".repeat(64),
    archiveName: "export.zip",
    exportDate: NOW - 2 * 3600 - 600,
    durationMs: 9400,
    mbPerSecond: 182,
    recordsScanned: 1_212_870,
    malformedSkipped: 0,
    changes: [
      { id: "g1", cls: "new", type: "HKQuantityTypeIdentifierHeartRate", metric: "hr", count: 8112, range: { start: NOW - 7 * DAY, end: NOW }, sources: ["Watch (invented)"], summary: "8,112 new heart rate readings", ambiguous: false },
      { id: "g2", cls: "new", type: "HKCategoryTypeIdentifierSleepAnalysis", metric: "sleep.asleep", count: 214, range: { start: NOW - 7 * DAY, end: NOW }, sources: ["Watch (invented)"], summary: "214 new sleep intervals", ambiguous: false },
      { id: "g3", cls: "late_addition", type: "HKQuantityTypeIdentifierStepCount", metric: "steps", count: 37, range: { start: NOW - 12 * DAY, end: NOW - 9 * DAY }, sources: ["Phone (invented)"], summary: "37 step records arrived late for 18 to 21 Nov", ambiguous: false },
      { id: "g4", cls: "revision", type: "HKCategoryTypeIdentifierSleepAnalysis", metric: "sleep.asleep", count: 14, range: { start: NOW - 18 * DAY, end: NOW - 17 * DAY }, sources: ["Watch (invented)"], summary: "14 sleep intervals on 12 Nov were revised", ambiguous: false },
    ],
    newSources: [],
    thinCoverageDays: ["2026-11-26", "2026-11-28"],
    affectedDays: { from: "2026-11-12", to: "2026-11-29", count: 11 },
    versions,
    headline: "8,559 new records, 37 late additions and 14 revisions. Eleven days were recalculated.",
  };
  const reject = (what: string) => Promise.reject({ code: "not_found", message: `Nothing is recorded for ${what}` } satisfies CoreError);

  const implemented: Record<string, Record<string, unknown>> = {
    ingest: { receipts: async () => (opts.empty ? [] : [receipt]), onImported: () => () => {} },
    evidence: {
      facts: async (q: { week?: IsoWeek }) => (q.week && q.week !== "2026-W48" ? [] : facts),
      fact: async (id: string) => factById.get(id) ?? reject(id),
      receipt: async (id: string) => (opts.empty ? reject(id) : receiptFor(id)),
      reproduce: async (id: string) => ({ receipt: id, identical: true, before: "12:52 am", after: "12:52 am" }),
    },
    vault: {
      info: async () => info,
      settings: async () => settings,
      updateSettings: async (patch: Partial<Settings>) => Object.assign(settings, patch),
      setViewSnapshot: async () => {},
      onChange: () => () => {},
    },
    briefing: {
      weeks: async () => weeks,
      saved: async () => null,
      deterministic: async (week: IsoWeek): Promise<Briefing> =>
        week === "2026-W48"
          ? briefing
          : {
              ...briefing,
              week,
              headline: "Nothing moved beyond your usual week-to-week range. Your most stable signal was resting heart rate.",
              coverageNote: null,
              changed: [],
              heldUp: [],
              planVsActual: null,
              measureNext: [],
              experimentSuggestion: null,
              questionsForYou: [],
            },
    },
    query: {
      metrics: async () => metrics,
      sources: async (): Promise<SourceInfo[]> =>
        opts.empty
          ? []
          : [
              { id: "src:1", label: "Watch (invented)", category: "watch", name: "Invented Watch", priority: 0, first: NOW - 900 * DAY, last: NOW - 3600, recordCount: 1_100_000 },
              { id: "src:2", label: "Phone (invented)", category: "phone", name: "Invented Phone", priority: 1, first: NOW - 900 * DAY, last: NOW - 7200, recordCount: 112_870 },
            ],
      days: async (q: { from: IsoDate; to: IsoDate; columns?: string[] }): Promise<DayTable> => {
        const first = parseIsoDate(q.from);
        const n = Math.max(0, parseIsoDate(q.to) - first + 1);
        const dates = Array.from({ length: n }, (_, i) => isoDate(first + i));
        const wanted = (q.columns ?? Object.keys(DAILY)).filter((id) => DAILY[id] && metrics.some((m) => m.id === id));
        const columns: Record<string, Float64Array> = {};
        wanted.forEach((id, salt) => {
          const d = DAILY[id]!;
          columns[id] = Float64Array.from(dates, (_, i) => {
            const fromEnd = WEEK_END - (first + i);
            if (fromEnd < 0) return NaN;
            if (fromEnd < 7) return d.week[6 - fromEnd]!;
            if (fromEnd % 17 === 9) return NaN;
            const v = d.usual + wobble(first + i, salt + id.length) * d.spread;
            return d.usual < 20 ? Math.round(v * 10) / 10 : Math.round(v);
          });
        });
        return { snapshot: head, dates, columns, info: wanted.map((id) => ({ id, label: metrics.find((m) => m.id === id)!.label, unit: metrics.find((m) => m.id === id)!.unit, family: metrics.find((m) => m.id === id)!.family, maturity: "device_estimate" })) };
      },
    },
  };

  const section = (name: string) =>
    new Proxy(implemented[name] ?? {}, {
      get(target, key) {
        if (typeof key !== "string") return undefined;
        if (key in target) return target[key];
        return () => Promise.reject({ code: "internal", message: `The preview stub has no ${name}.${key}` } satisfies CoreError);
      },
    });

  return {
    mode: "mock",
    ingest: section("ingest"),
    vault: section("vault"),
    query: section("query"),
    evidence: section("evidence"),
    briefing: section("briefing"),
    logs: section("logs"),
    engine: section("engine"),
  } as unknown as MeridianCore;
}
