/**
 * Exposures and the named claims shared by matched_days, robustness and counterexamples.
 *
 * Timing rule: an outcome that describes a night (sleep, overnight HRV; NOTES.md D7: the row is
 * the night ending that morning) is paired with an exposure on the day before; a daytime outcome
 * is paired with an exposure on the same day. "alcohol" is always the evening before.
 */
import { median } from "../../util/num";
import { engineError, isNightly, SHORT_NIGHT_MIN, type EngineData } from "../data";
import { duration, formatValue, lowerFirst } from "../format";

export interface Exposure {
  name: string;
  rule: string;
  /** The day whose state is the exposure for an outcome on `day`. */
  exposureDay(day: number): number;
  /** true exposed, false not exposed, null unknown (nothing logged, or a poorly recorded night). */
  at(day: number): boolean | null;
}

export function exposureFor(d: EngineData, name: string, outcome: string, window: [number, number], opts: { shortMin?: number } = {}): Exposure {
  const nightly = isNightly(outcome);
  if (name === "alcohol") {
    if (!d.has("log.alcohol")) throw engineError("not_found", "No alcohol tags have been logged, so there is nothing to compare.");
    const tag = d.series("log.alcohol");
    return {
      name,
      rule: "an alcohol tag on the evening before",
      exposureDay: (day) => day - 1,
      at: (day) => {
        const v = tag(day - 1);
        return Number.isFinite(v) ? v > 0 : null;
      },
    };
  }
  if (name === "short_sleep") {
    d.need("sleep.asleep");
    const asleep = d.series("sleep.asleep");
    const limit = opts.shortMin ?? SHORT_NIGHT_MIN;
    const off = nightly ? 1 : 0;
    return {
      name,
      rule: `${nightly ? "the night before was" : "a night"} under ${duration(limit)} asleep (well-recorded nights only)`,
      exposureDay: (day) => day - off,
      at: (day) => {
        const v = asleep(day - off);
        return Number.isFinite(v) ? v < limit : null;
      },
    };
  }
  d.need(name, "exposure");
  const s = d.series(name);
  const off = nightly && !isNightly(name) ? 1 : 0;
  const when = off ? " on the day before" : "";
  const isTag = name.startsWith("log.") && d.unit(name) === "count";
  if (isTag) {
    return {
      name,
      rule: `${lowerFirst(d.label(name).replace(/ \(tag\)$/, ""))} logged${when}`, // "late coffee logged", not "late coffee (tag) logged"
      exposureDay: (day) => day - off,
      at: (day) => {
        const v = s(day - off);
        return Number.isFinite(v) ? v > 0 : null;
      },
    };
  }
  const vals: number[] = [];
  for (let day = window[0] - off; day <= window[1] - off; day++) vals.push(s(day));
  const med = median(vals);
  if (!Number.isFinite(med)) throw engineError("not_found", `No values of ${name} in the window.`);
  return {
    name,
    rule: `${lowerFirst(d.label(name))} above its median of ${formatValue(name, d.unit(name), med)}${when}`,
    exposureDay: (day) => day - off,
    at: (day) => {
      const v = s(day - off);
      return Number.isFinite(v) ? v > med : null;
    },
  };
}

// ───────────────────────────────────────────────────────────── named claims

export type ClaimName = "short_sleep_fog" | "alcohol_hrv";

export const CLAIMS = ["short_sleep_fog", "alcohol_hrv"] as const;

export interface ClaimDef {
  name: ClaimName;
  words: string;
  exposure: "short_sleep" | "alcohol";
  outcome: string;
  /** +1: the claim says the outcome is higher after exposure; −1: lower. */
  direction: 1 | -1;
  driver: string;
}

export function claimDef(name: ClaimName): ClaimDef {
  return name === "short_sleep_fog"
    ? { name, words: "short nights are followed by more afternoon fog", exposure: "short_sleep", outcome: "log.fog", direction: 1, driver: "sleep.asleep" }
    : { name, words: "alcohol the evening before lowers overnight HRV", exposure: "alcohol", outcome: "hrv.night", direction: -1, driver: "log.alcohol" };
}

export interface ClaimDay {
  day: number;
  exposed: boolean;
  y: number;
}

/**
 * Qualifying days of a claim in [a, b]: days with an outcome and a known exposure state.
 * `wellRecorded: false` reads nights regardless of how much of them was recorded.
 */
export function claimDays(d: EngineData, c: ClaimDef, a: number, b: number, opts: { shortMin?: number; wellRecorded?: boolean; washout?: boolean } = {}): ClaimDay[] {
  const out: ClaimDay[] = [];
  const raw = opts.wellRecorded === false;
  const y = raw ? (day: number) => d.raw(c.outcome, day) : d.series(c.outcome);
  if (!d.has(c.outcome)) throw engineError("not_found", `No ${c.outcome} values: nothing has been recorded for this claim's outcome.`);
  const asleep = raw ? (day: number) => d.raw("sleep.asleep", day) : d.has("sleep.asleep") ? d.series("sleep.asleep") : () => NaN;
  const tag = d.has("log.alcohol") ? d.series("log.alcohol") : () => NaN;
  const limit = opts.shortMin ?? SHORT_NIGHT_MIN;
  for (let day = a; day <= b; day++) {
    const v = y(day);
    if (!Number.isFinite(v)) continue;
    let exposed: boolean;
    if (c.exposure === "short_sleep") {
      const s = asleep(day);
      if (!Number.isFinite(s)) continue;
      exposed = s < limit;
    } else {
      const t = tag(day - 1);
      if (!Number.isFinite(t)) continue;
      exposed = t > 0;
      if (!exposed && opts.washout) {
        const t2 = tag(day - 2);
        if (!Number.isFinite(t2) || t2 > 0) continue;
      }
    }
    out.push({ day, exposed, y: v });
  }
  return out;
}
