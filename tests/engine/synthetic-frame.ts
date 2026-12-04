/**
 * Small invented day frames for engine tests: columns written directly, with planted effects,
 * weekly random levels and day-to-day autocorrelation, so a test knows the truth exactly.
 * Synthetic data only.
 */
import type { CanonicalUnit } from "@/contracts/types";
import type { DayFrame } from "@/engine/frame";
import { createRng, type Rng } from "@/util/random";
import { isoDate, parseIsoDate } from "@/util/tz";

export const START = "2026-01-05"; // a Monday

const UNITS: Record<string, [string, CanonicalUnit]> = {
  "hrv.night": ["Overnight HRV (median)", "ms"],
  "hr.resting": ["Resting heart rate", "count/min"],
  "sleep.asleep": ["Time asleep", "min"],
  "cov.sleep": ["Sleep recorded", "none"],
  "workout.count": ["Workouts", "count"],
  steps: ["Steps", "count"],
  "log.alcohol": ["Alcohol (tag)", "count"],
  "log.fog": ["Afternoon fog (0–10)", "score"],
};

export function makeFrame(columns: Record<string, ArrayLike<number>>, start = START): DayFrame {
  const n = Object.values(columns)[0]?.length ?? 0;
  const firstDay = parseIsoDate(start);
  const info: DayFrame["info"] = {};
  const cols: DayFrame["columns"] = {};
  for (const [id, v] of Object.entries(columns)) {
    const [label, unit] = UNITS[id] ?? [id.startsWith("log.") ? `${id.slice(4)} (tag)` : id, id.startsWith("log.") ? "count" : "none"];
    info[id] = { label, unit, maturity: "recorded_event" };
    cols[id] = Float64Array.from(v);
  }
  return { firstDay, dates: Array.from({ length: n }, (_, i) => isoDate(firstDay + i)), columns: cols, info };
}

/** Autocorrelated noise (AR(1), lag-1 correlation `phi`, marginal sd `sd`) plus a level per Monday-to-Sunday week (sd `weekSd`). */
export function noise(rng: Rng, n: number, sd: number, phi = 0.4, weekSd = 0): Float64Array {
  const out = new Float64Array(n);
  let prev = 0;
  let week = 0;
  const innov = sd * Math.sqrt(1 - phi * phi);
  for (let i = 0; i < n; i++) {
    if (i % 7 === 0) week = weekSd * rng.normal();
    prev = phi * prev + innov * rng.normal();
    out[i] = prev + week;
  }
  return out;
}

/** Bernoulli draws with a probability per day index. */
export function draws(rng: Rng, n: number, p: (i: number) => number): Float64Array {
  return Float64Array.from({ length: n }, (_, i) => (rng.next() < p(i) ? 1 : 0));
}

export { createRng };
