/**
 * Unit conversion from the units Apple writes to Meridian's canonical units (PLAN.md 16.7, 18).
 *
 * Apple writes values in the user's Health display units (NOTES.md E6): energy in kJ or kcal,
 * distance in km or mi, temperature in degF or degC, and percentages as fractions ("0.97" with
 * unit "%"). Every derived series uses one canonical unit per metric; the original unit and value
 * stay on the stored record. A unit this table does not know converts to NaN, and the caller
 * counts the record as skipped rather than guessing.
 */

import type { CanonicalUnit } from "../contracts/types";

type Convert = (v: number) => number;

const id: Convert = (v) => v;
const times = (k: number): Convert => (v) => v * k;

/** Apple unit text → converter, per canonical unit. */
const TABLE: Partial<Record<CanonicalUnit, Record<string, Convert>>> = {
  count: { count: id, "": id },
  "count/min": { "count/min": id, "count/s": times(60), "count/hr": times(1 / 60) },
  ms: { ms: id, s: times(1000) },
  s: { s: id, ms: times(1 / 1000), min: times(60), hr: times(3600) },
  min: { min: id, s: times(1 / 60), hr: times(60), d: times(1440), ms: times(1 / 60000) },
  kcal: { kcal: id, Cal: id, kJ: times(1 / 4.184), cal: times(1 / 1000), J: times(1 / 4184) },
  m: {
    m: id,
    km: times(1000),
    cm: times(0.01),
    mm: times(0.001),
    mi: times(1609.344),
    ft: times(0.3048),
    in: times(0.0254),
    yd: times(0.9144),
  },
  kg: { kg: id, g: times(0.001), lb: times(0.45359237), oz: times(0.028349523125), st: times(6.35029318) },
  // Apple writes percentages as fractions of one: 0.97 means 97 %.
  "%": { "%": times(100) },
  degC: { degC: id, degF: (v) => ((v - 32) * 5) / 9, K: (v) => v - 273.15 },
  // Glucose molar mass as Apple writes it in the unit text.
  "mg/dL": { "mg/dL": id, "mmol<180.15588000005408>/L": times(18.015588), "mmol<180.1558800000541>/L": times(18.015588) },
  mmHg: { mmHg: id, cmAq: times(0.73556), kPa: times(7.50062) },
  "mL/(kg·min)": { "mL/min·kg": id, "mL/(kg·min)": id },
  dBASPL: { dBASPL: id },
  lx: { lx: id },
  score: { appleEffortScore: id, count: id, "": id },
  mL: { mL: id, L: times(1000), cL: times(10), fl_oz_us: times(29.5735295625), cup_us: times(236.5882365) },
  mg: { mg: id, g: times(1000), mcg: times(0.001) },
  W: { W: id, kW: times(1000) },
  "m/s": { "m/s": id, "km/hr": times(1 / 3.6), "mi/hr": times(0.44704), "m/min": times(1 / 60) },
  "kcal/(kg·h)": { "kcal/hr·kg": id, "kcal/(kg·hr)": id },
  none: {},
};

/** A converter from `appleUnit` to `canonical`, or null when the pair is unknown. */
export function converter(appleUnit: string, canonical: CanonicalUnit): Convert | null {
  if (canonical === "none") return id;
  return TABLE[canonical]?.[appleUnit] ?? null;
}

/** Converts one value; NaN when the unit pair is unknown. */
export function convert(value: number, appleUnit: string, canonical: CanonicalUnit): number {
  const f = converter(appleUnit, canonical);
  return f ? f(value) : NaN;
}

/**
 * Converts a value between two Apple units of one quantity (kJ to kcal, km to mi, degF to degC);
 * NaN when the two are not units of one quantity this table knows.
 */
export function convertBetween(value: number, from: string, to: string): number {
  for (const table of Object.values(TABLE)) {
    const f = table?.[from];
    const g = table?.[to];
    if (!f || !g) continue;
    // every converter is affine, so the inverse of g follows from two points
    const g0 = g(0);
    return (f(value) - g0) / (g(1) - g0);
  }
  return NaN;
}
