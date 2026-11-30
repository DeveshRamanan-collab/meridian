/**
 * Invented data for the chart kit's demo page. Every number comes from a seeded generator;
 * nothing here is, or is shaped from, a real person's health record. It stands in for the
 * core: it also makes the daily level of the heart-rate pyramid, which the kit itself would
 * never compute.
 */
import type { CanonicalUnit, DayEvent, Maturity, SeriesSlice, SleepInterval, SleepSession, SleepStage } from "@/contracts";
import { createRng } from "@/util/random";
import { dayStartUtc, daysFromCivil, isoDate } from "@/util/tz";

export const ZONE = "Australia/Sydney";
export const DAYS = 90;
const DAY0 = daysFromCivil(2026, 9, 2); // 2 Sep to 30 Nov 2026: includes the clocks going forward on 4 Oct
export const START = dayStartUtc(ZONE, DAY0);
export const END = dayStartUtc(ZONE, DAY0 + DAYS);
/** A week with the watch off the wrist: gaps in every lane. */
const MISSING_FROM = 41;
const MISSING_TO = 48;
/** Three days running warm: the anomaly rings. */
const WARM = [63, 64, 65];

const missingDay = (d: number) => d >= MISSING_FROM && d < MISSING_TO;

function emptySlice(metric: string, unit: CanonicalUnit, maturity: Maturity, t0: number, step: number, n: number): SeriesSlice {
  return {
    metric,
    snapshot: "s_demo",
    t0,
    step,
    count: new Uint32Array(n),
    sum: new Float64Array(n).fill(NaN),
    min: new Float64Array(n).fill(NaN),
    max: new Float64Array(n).fill(NaN),
    last: new Float64Array(n).fill(NaN),
    coverage: new Float32Array(n),
    unit,
    maturity,
  };
}

function setBin(s: SeriesSlice, i: number, count: number, mean: number, min: number, max: number, coverage: number): void {
  s.count[i] = count;
  s.sum[i] = mean * count;
  s.min[i] = min;
  s.max[i] = max;
  s.last[i] = mean;
  s.coverage[i] = coverage;
}

function makeHeartHourly(): SeriesSlice {
  const rng = createRng("charts-demo-hr");
  const n = DAYS * 24;
  const s = emptySlice("hr", "count/min", "recorded_event", START, 3600, n);
  for (let h = 0; h < n; h++) {
    const d = Math.floor(h / 24);
    const hod = h % 24;
    if (missingDay(d) || rng.next() < 0.012) continue;
    const asleep = hod >= 23 || hod < 6;
    const workout = d % 3 === 1 && hod === 18;
    let mean = asleep ? 52 : 67 + 6 * Math.sin(((hod - 6) / 17) * Math.PI);
    mean += 2 * Math.sin(d / 9) + rng.normal() * 2.4 + (WARM.includes(d) ? 9 : 0) + (workout ? 44 : 0);
    const count = asleep ? 10 + rng.int(4) : 8 + rng.int(8);
    const min = mean - 4 - Math.abs(rng.normal()) * 3;
    const max = mean + 6 + Math.abs(rng.normal()) * 6 + (workout ? 12 : 0);
    setBin(s, h, count, mean, min, max, Math.min(1, count / 14));
  }
  return s;
}

/** The daily level of the same pyramid, as the core would hand it over. */
function dailyFrom(hourly: SeriesSlice): SeriesSlice {
  const s = emptySlice(hourly.metric, hourly.unit, hourly.maturity, hourly.t0, 86400, DAYS);
  for (let d = 0; d < DAYS; d++) {
    let count = 0;
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    let last = NaN;
    let cover = 0;
    for (let h = d * 24; h < d * 24 + 24; h++) {
      cover += hourly.coverage[h]! / 24;
      if (hourly.count[h] === 0) continue;
      count += hourly.count[h]!;
      sum += hourly.sum[h]!;
      min = Math.min(min, hourly.min[h]!);
      max = Math.max(max, hourly.max[h]!);
      last = hourly.last[h]!;
    }
    if (count === 0) continue;
    s.count[d] = count;
    s.sum[d] = sum;
    s.min[d] = min;
    s.max[d] = max;
    s.last[d] = last;
    s.coverage[d] = cover;
  }
  return s;
}

function makeDaily(metric: string, unit: CanonicalUnit, maturity: Maturity, seed: string, value: (d: number, noise: number) => number, spread: number, samples: [number, number], total = false): SeriesSlice {
  const rng = createRng(seed);
  const s = emptySlice(metric, unit, maturity, START, 86400, DAYS);
  for (let d = 0; d < DAYS; d++) {
    const noise = rng.normal();
    const count = samples[0] + rng.int(samples[1] - samples[0] + 1);
    const jitter = Math.abs(rng.normal());
    if (missingDay(d)) continue;
    const v = value(d, noise);
    setBin(s, d, count, v, v - spread * (0.6 + jitter), v + spread * (0.6 + jitter), 1);
    // A total (steps) is the bin's sum itself, not a mean of its samples.
    if (total) s.sum[d] = Math.round(v);
  }
  return s;
}

function makeSessions(): SleepSession[] {
  const rng = createRng("charts-demo-sleep");
  const out: SleepSession[] = [];
  for (let d = 1; d < DAYS; d++) {
    const late = d % 7 === 3 || d % 7 === 4 ? 40 : 0; // later at the weekend
    const onsetMin = -65 + late + rng.normal() * 28; // minutes from local midnight of the wake date
    const lengthMin = 440 + rng.normal() * 34 - (WARM.includes(d) ? 45 : 0);
    const seedCycles = rng.fork(`night-${d}`);
    if (missingDay(d) || missingDay(d - 1)) continue;
    const day0 = dayStartUtc(ZONE, DAY0 + d);
    const start = Math.round(day0 + onsetMin * 60);
    const end = Math.round(start + lengthMin * 60);
    const intervals: SleepInterval[] = [{ start: start - 600, end: end + 300, stage: "in_bed", source: "src:1" }];
    const stagesMin: Partial<Record<SleepStage, number>> = { core: 0, deep: 0, rem: 0, awake: 0 };
    let t = start;
    let cycle = 0;
    const add = (stage: SleepStage, minutes: number) => {
      const e = Math.min(end, t + Math.round(minutes) * 60);
      if (e <= t) return;
      intervals.push({ start: t, end: e, stage, source: "src:1" });
      stagesMin[stage] = (stagesMin[stage] ?? 0) + (e - t) / 60;
      t = e;
    };
    while (t < end) {
      add("core", 18 + seedCycles.int(16));
      add("deep", Math.max(6, 38 - cycle * 9 + seedCycles.int(10)));
      add("core", 12 + seedCycles.int(14));
      add("rem", 10 + cycle * 6 + seedCycles.int(10));
      if (seedCycles.next() < 0.55) add("awake", 2 + seedCycles.int(7));
      cycle++;
    }
    const awake = stagesMin.awake ?? 0;
    const inBed = (end - start) / 60 + 15;
    out.push({
      id: `ev:sleep:${isoDate(DAY0 + d)}`,
      date: isoDate(DAY0 + d),
      kind: "main",
      start,
      end,
      inBedMin: inBed,
      asleepMin: (end - start) / 60 - awake,
      stagesMin,
      awakenings: intervals.filter((iv) => iv.stage === "awake").length,
      wasoMin: awake,
      efficiency: ((end - start) / 60 - awake) / inBed,
      onsetClock: 1440 + onsetMin,
      wakeClock: onsetMin + lengthMin,
      primarySource: "src:1",
      intervals,
    });
  }
  return out;
}

export const heartHourly = makeHeartHourly();
export const heartDaily = dailyFrom(heartHourly);

/** "Your normal" for the daily mean: invented here, a baseline from the engine in the app. */
export const heartNormal = {
  lo: Float64Array.from({ length: DAYS }, (_, d) => 60.4 + 1.1 * Math.sin(d / 14)),
  hi: Float64Array.from({ length: DAYS }, (_, d) => 67.2 + 1.1 * Math.sin(d / 14)),
};

export const heartAnomalies = WARM.map((d) => ({
  t: START + (d + 0.5) * 86400,
  v: heartDaily.sum[d]! / heartDaily.count[d]!,
  label: "Higher than your normal",
}));

export const hrv = makeDaily("hrv.sdnn", "ms", "device_estimate", "charts-demo-hrv", (d, z) => 46 + 5 * Math.sin(d / 11) + z * 3.6 - (WARM.includes(d) ? 13 : 0), 6, [3, 6]);

export const steps = makeDaily("steps", "count", "recorded_event", "charts-demo-steps", (d, z) => Math.max(900, 7400 + (d % 7 === 4 ? 3800 : 0) + (d % 3 === 1 ? 2600 : 0) + z * 1700), 0, [180, 420], true);

export const sessions = makeSessions();

export const events: DayEvent[] = [
  { id: "ev:life:1", kind: "life_event", start: START + 12.4 * 86400, end: START + 12.4 * 86400, label: "Started a new job", maturity: "recorded_event" },
  { id: "ev:travel:1", kind: "travel", start: START + 29.3 * 86400, end: START + 32.6 * 86400, label: "Trip to Perth", maturity: "recorded_event" },
  { id: "ev:device:1", kind: "device_change", start: START + 48.3 * 86400, end: START + 48.3 * 86400, label: "New watch", maturity: "recorded_event" },
];

// ───────────────────────────────────────────────────────────── forecast and plan

export const FORECAST_START = END - 21 * 86400;
export const FORECAST_END = END + 8 * 86400;

/** Minutes asleep per night for the last three weeks, from the sessions above. */
export const asleepDaily: SeriesSlice = (() => {
  const s = emptySlice("sleep.asleep", "min", "device_estimate", FORECAST_START, 86400, 21);
  for (const night of sessions) {
    const i = Math.floor((night.end - FORECAST_START) / 86400);
    if (i < 0 || i >= 21 || night.asleepMin === null) continue;
    setBin(s, i, 1, night.asleepMin, night.asleepMin, night.asleepMin, 1);
  }
  return s;
})();

export const asleepForecast = (() => {
  const n = 8;
  const lastValue = asleepDaily.last[20]!;
  const t = new Float64Array(n);
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  const mid = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    t[i] = END - 43200 + i * 86400;
    const early = i >= 2 && i <= 4 ? -34 : 0; // the planned early starts cost sleep
    mid[i] = i === 0 ? lastValue : 428 + early + 6 * Math.sin(i);
    const spread = i === 0 ? 0 : 16 + i * 6.5;
    lo[i] = mid[i]! - spread;
    hi[i] = mid[i]! + spread * 0.9;
  }
  return { t, lo, hi, mid };
})();

export const planBlocks = [
  { start: END + 2 * 86400, end: END + 5 * 86400, label: "Early starts" },
  { start: END + 6 * 86400, end: END + 7 * 86400, label: "Long run" },
];

// ───────────────────────────────────────────────────────────── small series

export const MONTH_START = END - 30 * 86400;

/** One gentle series with a three-day gap, drawn once per evidence kind. */
export function monthSeries(maturity: Maturity): SeriesSlice {
  const rng = createRng("charts-demo-month");
  const s = emptySlice("demo.month", "score", maturity, MONTH_START, 86400, 30);
  for (let d = 0; d < 30; d++) {
    const z = rng.normal();
    if (d >= 17 && d < 20) continue;
    const v = 62 + 9 * Math.sin(d / 4.2) + d * 0.35 + z * 2.2;
    setBin(s, d, 1, v, v - 4, v + 4, 1);
  }
  return s;
}

export function sparkValues(seed: string, base: number, swing: number, gaps: number[] = [], n = 28): Float64Array {
  const rng = createRng(seed);
  return Float64Array.from({ length: n }, (_, i) => {
    const z = rng.normal();
    return gaps.includes(i) ? NaN : base + swing * Math.sin(i / 4 + base) + z * swing * 0.35;
  });
}

/** A slice of the last `days` days of a daily series, for the card-sized charts. */
export function lastDays(s: SeriesSlice, days: number): SeriesSlice {
  const from = s.count.length - days;
  return {
    ...s,
    t0: s.t0 + from * s.step,
    count: s.count.slice(from),
    sum: s.sum.slice(from),
    min: s.min.slice(from),
    max: s.max.slice(from),
    last: s.last.slice(from),
    coverage: s.coverage.slice(from),
  };
}
