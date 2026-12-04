/**
 * Units for derived-metric formulas (A99, NOTES M2): every quantity carries a unit made of named
 * atoms with exponents ("count/min" is count¹·min⁻¹). Each atom has an exact rational scale to
 * SI and a dimension over eight base quantities, so a formula can add only like with like, and a
 * ratio of two units of one dimension is an exact fraction (minutes to seconds is 60/1).
 *
 * Three atoms are points on a scale rather than amounts (affine): a time of day (`clock`, minutes
 * from a midnight), a temperature in °C, and a sound level in dB. Two points subtract to an
 * amount (a duration, a temperature difference, a level difference) and a point moves by an
 * amount, but points never add, multiply or divide.
 */
import type { CanonicalUnit } from "../contracts/types";

export type Base = "s" | "m" | "kg" | "count" | "score" | "temp" | "dB" | "lx";
const BASES: Base[] = ["s", "m", "kg", "count", "score", "temp", "dB", "lx"];

export type Dims = Partial<Record<Base, number>>;

interface AtomDef {
  /** Scale to SI as an exact fraction. */
  n: bigint;
  d: bigint;
  dims: Dims;
  one: string;
  many: string;
  /** A point on a scale: the atom its differences are measured in. */
  delta?: string;
}

/** The order atoms are written in: amounts of things, then energy, volume, length, mass, pressure, then time last ("mL/(kg·min)"). */
const ATOMS: Record<string, AtomDef> = {
  count: { n: 1n, d: 1n, dims: { count: 1 }, one: "", many: "" },
  score: { n: 1n, d: 1n, dims: { score: 1 }, one: "point", many: "points" },
  "%": { n: 1n, d: 100n, dims: {}, one: "%", many: "%" },
  kcal: { n: 4184n, d: 1n, dims: { kg: 1, m: 2, s: -2 }, one: "kcal", many: "kcal" },
  kJ: { n: 1000n, d: 1n, dims: { kg: 1, m: 2, s: -2 }, one: "kJ", many: "kJ" },
  W: { n: 1n, d: 1n, dims: { kg: 1, m: 2, s: -3 }, one: "watt", many: "watts" },
  mL: { n: 1n, d: 1_000_000n, dims: { m: 3 }, one: "millilitre", many: "millilitres" },
  dL: { n: 1n, d: 10_000n, dims: { m: 3 }, one: "decilitre", many: "decilitres" },
  L: { n: 1n, d: 1000n, dims: { m: 3 }, one: "litre", many: "litres" },
  m: { n: 1n, d: 1n, dims: { m: 1 }, one: "metre", many: "metres" },
  cm: { n: 1n, d: 100n, dims: { m: 1 }, one: "centimetre", many: "centimetres" },
  km: { n: 1000n, d: 1n, dims: { m: 1 }, one: "kilometre", many: "kilometres" },
  mi: { n: 1_609_344n, d: 1000n, dims: { m: 1 }, one: "mile", many: "miles" },
  kg: { n: 1n, d: 1n, dims: { kg: 1 }, one: "kilogram", many: "kilograms" },
  g: { n: 1n, d: 1000n, dims: { kg: 1 }, one: "gram", many: "grams" },
  mg: { n: 1n, d: 1_000_000n, dims: { kg: 1 }, one: "milligram", many: "milligrams" },
  lb: { n: 45_359_237n, d: 100_000_000n, dims: { kg: 1 }, one: "pound", many: "pounds" },
  mmHg: { n: 133_322_387_415n, d: 1_000_000_000n, dims: { kg: 1, m: -1, s: -2 }, one: "mmHg", many: "mmHg" },
  degC: { n: 1n, d: 1n, dims: { temp: 1 }, one: "°C", many: "°C", delta: "dC" },
  dC: { n: 1n, d: 1n, dims: { temp: 1 }, one: "degree Celsius", many: "degrees Celsius" },
  dB: { n: 1n, d: 1n, dims: { dB: 1 }, one: "dB", many: "dB", delta: "dBd" },
  dBd: { n: 1n, d: 1n, dims: { dB: 1 }, one: "dB", many: "dB" },
  lx: { n: 1n, d: 1n, dims: { lx: 1 }, one: "lux", many: "lux" },
  clock: { n: 60n, d: 1n, dims: { s: 1 }, one: "", many: "", delta: "min" },
  ms: { n: 1n, d: 1000n, dims: { s: 1 }, one: "millisecond", many: "milliseconds" },
  s: { n: 1n, d: 1n, dims: { s: 1 }, one: "second", many: "seconds" },
  min: { n: 60n, d: 1n, dims: { s: 1 }, one: "minute", many: "minutes" },
  h: { n: 3600n, d: 1n, dims: { s: 1 }, one: "hour", many: "hours" },
};
const ORDER = Object.keys(ATOMS);

/** Short names of atoms in unit text where they differ from the atom's name. */
const TEXT: Record<string, string> = { dC: "°C", dBd: "dB", clock: "clock" };

/** A unit: atom name → exponent, no zero exponents. The empty unit is a plain ratio. */
export type Unit = Readonly<Record<string, number>>;

export const NONE: Unit = Object.freeze({});

function make(entries: [string, number][]): Unit {
  const out: Record<string, number> = {};
  for (const [a, e] of entries) {
    if (!ATOMS[a]) throw new Error(`unknown unit atom ${a}`);
    const v = (out[a] ?? 0) + e;
    if (v === 0) delete out[a];
    else out[a] = v;
  }
  return Object.freeze(out);
}

export function unitOf(atom: string, exp = 1): Unit {
  return make([[atom, exp]]);
}

export function mul(a: Unit, b: Unit): Unit {
  return make([...Object.entries(a), ...Object.entries(b)]);
}

export function div(a: Unit, b: Unit): Unit {
  return make([...Object.entries(a), ...Object.entries(b).map(([k, e]): [string, number] => [k, -e])]);
}

export function sameUnit(a: Unit, b: Unit): boolean {
  return key(a) === key(b);
}

export function dims(u: Unit): Dims {
  const out: Dims = {};
  for (const [a, e] of Object.entries(u)) {
    for (const [b, k] of Object.entries(ATOMS[a]!.dims) as [Base, number][]) {
      const v = (out[b] ?? 0) + k * e;
      if (v === 0) delete out[b];
      else out[b] = v;
    }
  }
  return out;
}

export function sameDims(a: Unit, b: Unit): boolean {
  const x = dims(a);
  const y = dims(b);
  return BASES.every((k) => (x[k] ?? 0) === (y[k] ?? 0));
}

/** The atom when `u` is one affine atom to the first power (a time of day, °C, dB), else null. */
export function affine(u: Unit): string | null {
  const es = Object.entries(u);
  if (es.length !== 1 || es[0]![1] !== 1) return null;
  return ATOMS[es[0]![0]]!.delta ? es[0]![0] : null;
}

/** Whether `u` contains an affine atom anywhere (then it is either a plain point or meaningless). */
export function hasAffine(u: Unit): boolean {
  return Object.keys(u).some((a) => ATOMS[a]!.delta);
}

/** The unit differences of an affine unit are measured in (clock → min). */
export function deltaOf(u: Unit): Unit {
  const a = affine(u);
  return a ? unitOf(ATOMS[a]!.delta!) : u;
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

/** The exact scale of `u` to SI. */
function scale(u: Unit): [bigint, bigint] {
  let n = 1n;
  let d = 1n;
  for (const [a, e] of Object.entries(u)) {
    const x = ATOMS[a]!;
    const [p, q] = e > 0 ? [x.n, x.d] : [x.d, x.n];
    for (let i = 0; i < Math.abs(e); i++) {
      n *= p;
      d *= q;
    }
  }
  const g = gcd(n, d);
  return [n / g, d / g];
}

/** A conversion factor as an exact fraction n/d of two numbers. */
export interface Ratio {
  n: number;
  d: number;
}

/** The factor that turns a value in `from` into one in `to` (same dimension): value × n / d. */
export function ratio(from: Unit, to: Unit): Ratio {
  const [a, b] = scale(from);
  const [c, e] = scale(to);
  let n = a * e;
  let d = b * c;
  const g = gcd(n, d);
  n /= g;
  d /= g;
  return { n: Number(n), d: Number(d) };
}

/** Converts with one rounding when either side of the fraction is 1, so 85 % becomes exactly the number 0.85. */
export function apply(v: number, r: Ratio): number {
  if (r.d === 1) return r.n === 1 ? v : v * r.n;
  if (r.n === 1) return v / r.d;
  return (v * r.n) / r.d;
}

/** Of two units of one dimension, the finer (the one with the smaller scale), so most conversions multiply by a whole number. */
export function finer(a: Unit, b: Unit): Unit {
  const [p, q] = scale(a);
  const [r, s] = scale(b);
  return p * s <= r * q ? a : b;
}

/** A stable text key for a unit; also its display text ("count/min", "mL/(kg·min)"). */
export function key(u: Unit): string {
  return text(u);
}

function power(name: string, e: number): string {
  return e === 1 ? name : `${name}^${e}`;
}

/** The unit as text: "min", "count/min", "kcal/(kg·h)", "1/min"; "" for a plain ratio. */
export function text(u: Unit): string {
  const es = Object.entries(u).sort((x, y) => ORDER.indexOf(x[0]) - ORDER.indexOf(y[0]));
  const num = es.filter(([, e]) => e > 0).map(([a, e]) => power(TEXT[a] ?? a, e));
  const den = es.filter(([, e]) => e < 0).map(([a, e]) => power(TEXT[a] ?? a, -e));
  const top = num.join("·") || (den.length ? "1" : "");
  if (!den.length) return top;
  return `${top}/${den.length > 1 ? `(${den.join("·")})` : den[0]}`;
}

const POWER_WORDS: Record<number, string> = { 2: "square ", 3: "cubic " };

/**
 * The unit in words for `value` of it ("minutes", "minute", "per minute", "kcal per kilogram per
 * hour"); "" for a plain ratio or a bare count. `count` is left unsaid: "100 per minute".
 */
export function words(u: Unit, value = 2): string {
  const es = Object.entries(u).sort((x, y) => ORDER.indexOf(x[0]) - ORDER.indexOf(y[0]));
  const num = es.filter(([a, e]) => e > 0 && ATOMS[a]!.many);
  const den = es.filter(([, e]) => e < 0);
  const singular = Math.abs(value) === 1;
  const top = num.map(([a, e], i) => {
    const x = ATOMS[a]!;
    const w = i === 0 && singular ? x.one : x.many;
    return POWER_WORDS[e] ? `${POWER_WORDS[e]}${w}` : e === 1 ? w : `${w} to the power ${e}`;
  });
  const bottom = den.map(([a, e]) => {
    const x = ATOMS[a]!;
    const w = x.one || a;
    return `per ${POWER_WORDS[-e] ? `${POWER_WORDS[-e]}${w}` : -e === 1 ? w : `${w} to the power ${-e}`}`;
  });
  return [...top, ...bottom].join(" ");
}

/** What kind of quantity a unit measures, for error messages ("a duration", "a rate per minute"). */
export function kindWords(u: Unit): string {
  const a = affine(u);
  if (a === "clock") return "a time of day";
  if (a === "degC") return "a temperature";
  if (a === "dB") return "a sound level";
  const d = dims(u);
  const k = (b: Base) => d[b] ?? 0;
  const only = (want: Dims) => BASES.every((b) => k(b) === (want[b] ?? 0));
  if (only({})) return "a plain number or share";
  if (only({ s: 1 })) return "a duration";
  if (only({ m: 1 })) return "a distance";
  if (only({ kg: 1 })) return "a mass";
  if (only({ m: 3 })) return "a volume";
  if (only({ count: 1 })) return "a count";
  if (only({ score: 1 })) return "a score";
  if (only({ count: 1, s: -1 })) return "a rate (a count per unit of time)";
  if (only({ kg: 1, m: 2, s: -2 })) return "an energy";
  if (only({ kg: 1, m: 2, s: -3 })) return "a power";
  if (only({ m: 1, s: -1 })) return "a speed";
  if (only({ temp: 1 })) return "a temperature difference";
  if (only({ dB: 1 })) return "a difference in sound level";
  if (only({ kg: 1, m: -1, s: -2 })) return "a pressure";
  return `a quantity in ${text(u)}`;
}

/** The canonical units of the day table as atoms. */
export const CANONICAL: Record<CanonicalUnit, Unit> = {
  count: unitOf("count"),
  "count/min": make([["count", 1], ["min", -1]]),
  ms: unitOf("ms"),
  s: unitOf("s"),
  min: unitOf("min"),
  kcal: unitOf("kcal"),
  m: unitOf("m"),
  kg: unitOf("kg"),
  "%": unitOf("%"),
  degC: unitOf("degC"),
  "mg/dL": make([["mg", 1], ["dL", -1]]),
  mmHg: unitOf("mmHg"),
  "mL/(kg·min)": make([["mL", 1], ["kg", -1], ["min", -1]]),
  dBASPL: unitOf("dB"),
  lx: unitOf("lx"),
  clock: unitOf("clock"),
  score: unitOf("score"),
  mL: unitOf("mL"),
  mg: unitOf("mg"),
  W: unitOf("W"),
  "m/s": make([["m", 1], ["s", -1]]),
  "kcal/(kg·h)": make([["kcal", 1], ["kg", -1], ["h", -1]]),
  none: NONE,
};

/** When a result's atoms are not exactly a canonical unit, the canonical unit preferred for its dimension, in this order. */
const PREFERRED: CanonicalUnit[] = ["none", "min", "s", "ms", "count", "count/min", "kcal", "W", "m", "m/s", "kg", "mL", "mg", "mg/dL", "mmHg", "mL/(kg·min)", "kcal/(kg·h)", "score", "lx", "clock", "degC", "dBASPL"];

/**
 * The canonical unit a result is stored in and the factor to get there. A unit with no canonical
 * unit of its dimension ("kcal/m") is stored as it is, as "none", and keeps its own text.
 */
export function toCanonical(u: Unit): { unit: CanonicalUnit; ratio: Ratio; stored: Unit } {
  for (const [c, cu] of Object.entries(CANONICAL) as [CanonicalUnit, Unit][]) if (sameUnit(u, cu)) return { unit: c, ratio: { n: 1, d: 1 }, stored: cu };
  const a = affine(u);
  for (const c of PREFERRED) {
    const cu = CANONICAL[c];
    if (affine(cu) !== a || !sameDims(u, cu)) continue;
    if (a && a !== affine(cu)) continue;
    return { unit: c, ratio: ratio(u, cu), stored: cu };
  }
  return { unit: "none", ratio: { n: 1, d: 1 }, stored: u };
}

/** The canonical unit's atoms; a unit outside the list maps to "none". */
export function fromCanonical(u: CanonicalUnit): Unit {
  return CANONICAL[u] ?? NONE;
}

/** Parses unit text written by `text` ("kcal/(kg·h)", "count/min", "m^2") back into atoms; null when it is not one. */
export function parseText(s: string): Unit | null {
  if (s === "") return NONE;
  const m = /^([^/]*)(?:\/(.+))?$/.exec(s);
  if (!m) return null;
  const side = (part: string, sign: number): [string, number][] | null => {
    const inner = part.startsWith("(") && part.endsWith(")") ? part.slice(1, -1) : part;
    if (inner === "1") return [];
    const out: [string, number][] = [];
    for (const piece of inner.split("·")) {
      const pm = /^(.+?)(?:\^(-?\d+))?$/.exec(piece);
      if (!pm) return null;
      const name = Object.entries(TEXT).find(([, t]) => t === pm[1])?.[0] ?? pm[1]!;
      if (!ATOMS[name]) return null;
      out.push([name, sign * (pm[2] ? Number(pm[2]) : 1)]);
    }
    return out;
  };
  const top = side(m[1]!, 1);
  const bottom = m[2] ? side(m[2], -1) : [];
  if (!top || !bottom) return null;
  return make([...top, ...bottom]);
}

/**
 * Unit words a person can write after a number: "30 min", "7 h", "100 count/min", "60 bpm",
 * "85 %". A word that is also a column id is never a unit word.
 */
export const UNIT_WORDS: Record<string, Unit> = {
  s: unitOf("s"),
  sec: unitOf("s"),
  second: unitOf("s"),
  seconds: unitOf("s"),
  ms: unitOf("ms"),
  min: unitOf("min"),
  minute: unitOf("min"),
  minutes: unitOf("min"),
  h: unitOf("h"),
  hour: unitOf("h"),
  hours: unitOf("h"),
  m: unitOf("m"),
  metre: unitOf("m"),
  metres: unitOf("m"),
  meter: unitOf("m"),
  meters: unitOf("m"),
  km: unitOf("km"),
  cm: unitOf("cm"),
  mi: unitOf("mi"),
  kg: unitOf("kg"),
  g: unitOf("g"),
  mg: unitOf("mg"),
  lb: unitOf("lb"),
  mL: unitOf("mL"),
  dL: unitOf("dL"),
  L: unitOf("L"),
  kcal: unitOf("kcal"),
  kJ: unitOf("kJ"),
  W: unitOf("W"),
  mmHg: unitOf("mmHg"),
  count: unitOf("count"),
  bpm: make([["count", 1], ["min", -1]]),
  score: unitOf("score"),
  points: unitOf("score"),
  degC: unitOf("dC"),
  dB: unitOf("dBd"),
  lx: unitOf("lx"),
};
