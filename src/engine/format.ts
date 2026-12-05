/**
 * Numbers in the one-sentence summaries, written in each metric's unit the way a person reads
 * them ("7 h 05 min", "23:40", "54 bpm"). Only formatting: every value comes from the method.
 */
import type { CanonicalUnit } from "../contracts/types";

const MINUS = "−";

function group(n: number): string {
  const s = String(Math.round(Math.abs(n)));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** x with d decimals; a nonzero value that would print as 0 keeps two significant digits instead. */
function fixed(x: number, d: number): string {
  let v = x.toFixed(d);
  // A small value keeps two significant figures ("0.004") rather than reading as zero, but a residue
  // of floating-point arithmetic (5e-9 where 0 is meant) is shown as zero, never in exponent form.
  if (x !== 0 && Number(v) === 0 && Math.abs(x) >= 10 ** -(d + 3)) v = Number(x.toPrecision(2)).toString();
  return /^-0(\.0+)?$/.test(v) ? v.slice(1) : v;
}

export function duration(min: number): string {
  const m = Math.round(Math.abs(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (r === 0) return `${h} h`;
  return `${h} h ${r < 10 ? "0" : ""}${r} min`;
}

export function clock(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h < 10 ? "0" : ""}${h}:${r < 10 ? "0" : ""}${r}`;
}

function magnitude(col: string, unit: CanonicalUnit, v: number): string {
  const a = Math.abs(v);
  switch (unit) {
    case "min":
    case "clock":
      return duration(a);
    case "count/min":
      if (col.startsWith("hr")) return `${fixed(a, a < 10 ? 1 : 0)} bpm`;
      if (col.startsWith("resp")) return `${fixed(a, 1)} breaths a minute`;
      return `${fixed(a, 1)} a minute`;
    case "count":
      return a >= 100 ? group(a) : fixed(a, a % 1 ? 1 : 0);
    case "ms":
      return `${fixed(a, a < 10 ? 1 : 0)} ms`;
    case "kg":
      return `${fixed(a, 1)} kg`;
    case "%":
      return `${fixed(a, 1)}%`;
    case "degC":
      return `${fixed(a, 2)} °C`;
    case "score":
      return fixed(a, 1);
    case "kcal":
      return `${group(a)} kcal`;
    case "m":
      return a >= 1000 ? `${fixed(a / 1000, 1)} km` : `${group(a)} m`;
    case "none":
      if (col === "sleep.efficiency" || col.startsWith("cov.")) return `${fixed(a * 100, 0)}%`;
      return fixed(a, 2);
    case "dBASPL":
      return `${fixed(a, a < 10 ? 1 : 0)} dB`;
    case "mL/(kg·min)":
      return `${fixed(a, 1)} mL/kg/min`;
    case "kcal/(kg·h)":
      return `${fixed(a, 1)} METs`;
    default:
      return `${fixed(a, a >= 100 ? 0 : 1)} ${unit}`;
  }
}

/** A value: clock columns as a time of day, everything else as a magnitude with its unit. */
export function formatValue(col: string, unit: CanonicalUnit, v: number): string {
  if (!Number.isFinite(v)) return "no value";
  if (unit === "clock") return clock(v);
  const s = magnitude(col, unit, v);
  return v < 0 ? `${MINUS}${s}` : s;
}

/** A signed difference, "+12 min" or "−3 bpm" (clock differences are durations); one shown as zero has no sign. */
export function formatDelta(col: string, unit: CanonicalUnit, d: number): string {
  if (!Number.isFinite(d)) return "no change";
  const m = magnitude(col, unit, d);
  return /^0(?:\.0+)?(?![.\d])/.test(m) ? m : `${d < 0 ? MINUS : "+"}${m}`;
}

/** An unsigned amount of a difference ("12 min", "3 bpm"). */
export function formatAmount(col: string, unit: CanonicalUnit, d: number): string {
  if (!Number.isFinite(d)) return "an unknown amount";
  return magnitude(col, unit, d);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${group(n)} ${n === 1 ? one : many}`;
}

export function lowerFirst(s: string): string {
  return s && /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

export function upperFirst(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export function num(x: number, d = 2): string {
  return fixed(x, d);
}

/** p-values in words-friendly form: "p = 0.003", "p < 0.001". */
export function pText(p: number): string {
  if (!Number.isFinite(p)) return "p unknown";
  if (p < 0.001) return "p < 0.001";
  return `p = ${p < 0.01 ? fixed(p, 3) : fixed(p, 2)}`;
}
