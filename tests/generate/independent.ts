/**
 * Second implementations, for tests: what changed between two exports (computed by diffing
 * their parsed contents) and the reference source-resolution rule (computed second by second).
 * They share no code with the generator.
 */
import { recordIdentity, type CheckResult, type CheckedRecord } from "./checker";

type Counts = Record<string, number>;

export interface Diff {
  added: Counts;
  late: Counts;
  revised: Counts;
  removed: Counts;
  unitChanged: Counts;
  renamed: Counts;
  unchanged: number;
  routePathChanged: number;
}

interface Item {
  typeKey: string;
  /** Pairs a removed item with an added one. */
  key: string;
  identity: string;
  source: string;
  start: number;
  end: number;
  /** An element (canonical text as identity), not a record. */
  element: boolean;
  units: string;
  paths: string;
  /** Identity with the source name taken out, for rename detection. */
  sourceless: string;
}

function bump(m: Counts, k: string, n = 1): void {
  m[k] = (m[k] ?? 0) + n;
}

function items(x: CheckResult): Item[] {
  const out: Item[] = [];
  for (const r of x.records) {
    const tk = `Record:${r.type}`;
    out.push({
      typeKey: tk,
      key: `${tk}|${r.source}|${r.start}|${r.end}`,
      identity: recordIdentity(r),
      source: r.source,
      start: r.start,
      end: r.end,
      element: false,
      units: r.unit,
      paths: "",
      sourceless: recordIdentity({ ...r, source: "" }),
    });
  }
  for (const e of x.others) {
    const tk = e.tag === "ActivitySummary" ? "ActivitySummary" : `${e.tag}:${e.type}`;
    const key = e.tag === "ActivitySummary" ? `${tk}|${e.attrs.dateComponents}` : `${tk}|${e.source}|${e.start}|${e.end}`;
    const start = e.tag === "ActivitySummary" ? sydneyMidnight(e.attrs.dateComponents!) : e.start;
    out.push({
      typeKey: tk,
      key,
      identity: e.canonical,
      source: e.source,
      start,
      end: e.tag === "ActivitySummary" ? start : e.end,
      element: true,
      units: e.units.join(","),
      paths: e.paths.join(","),
      sourceless: e.canonical.split(`sourceName=${JSON.stringify(e.source)}`).join("sourceName=?"),
    });
  }
  return out;
}

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" });

/** The local Sydney date of an instant, by the platform's own time zone data. */
export function sydneyDate(t: number): string {
  return dayFmt.format(new Date(t * 1000));
}

function sydneyMidnight(date: string): number {
  // Search the 26 hours around the UTC midnight for the first instant of that Sydney date.
  const base = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 1000 - 12 * 3600;
  for (let t = base; t < base + 26 * 3600; t += 900) if (sydneyDate(t) === date) return t;
  return NaN;
}

/** Base-unit factors for the units the generator can switch between. */
const FACTOR: Record<string, number> = { kJ: 1, kcal: 4.184, km: 1000, mi: 1609.344, kg: 1, lb: 0.45359237, mL: 1, fl_oz_us: 29.5735295625 };

/**
 * Whether two canonical texts differ only by a unit change: the same attributes in the same
 * order, unit attributes switched between known units, and every other difference a number
 * converted by one of those switches (to six significant digits, or to a whole number).
 */
function onlyUnitsChanged(a: string, b: string): boolean {
  const re = / ([\w:.-]+)=("(?:[^"\\]|\\.)*")/g;
  const xa = [...a.matchAll(re)].map((m) => [m[1]!, JSON.parse(m[2]!) as string] as const);
  const xb = [...b.matchAll(re)].map((m) => [m[1]!, JSON.parse(m[2]!) as string] as const);
  if (xa.length !== xb.length || a.replace(re, "") !== b.replace(re, "")) return false;
  const ratios: number[] = [];
  const numbers: [number, number, string][] = [];
  for (let i = 0; i < xa.length; i++) {
    const [ka, va] = xa[i]!;
    const [kb, vb] = xb[i]!;
    if (ka !== kb) return false;
    if (va === vb) continue;
    if (ka === "unit" || ka.endsWith("Unit")) {
      if (!(va in FACTOR) || !(vb in FACTOR)) return false;
      ratios.push(FACTOR[va]! / FACTOR[vb]!);
    } else if (Number.isFinite(Number(va)) && Number.isFinite(Number(vb))) numbers.push([Number(va), Number(vb), vb]);
    else return false;
  }
  if (!ratios.length) return false;
  return numbers.every(([x, y, text]) => ratios.some((r) => Math.abs(y - x * r) <= Math.max(1e-4 * Math.abs(x * r), text.includes(".") ? 0 : 0.5)));
}

/** What changed from export `P` to export `S`, classified as NOTES.md S13 and S17 describe. */
export function diffExports(P: CheckResult, S: CheckResult): Diff {
  const d: Diff = { added: {}, late: {}, revised: {}, removed: {}, unitChanged: {}, renamed: {}, unchanged: 0, routePathChanged: 0 };
  const p = items(P);
  const s = items(S);
  const pool = new Map<string, Item[]>();
  for (const x of p) {
    const a = pool.get(x.identity);
    if (a) a.push(x);
    else pool.set(x.identity, [x]);
  }
  let added: Item[] = [];
  for (const x of s) {
    const a = pool.get(x.identity);
    if (a && a.length) {
      if (a.pop()!.paths !== x.paths) d.routePathChanged++;
      d.unchanged++;
    } else added.push(x);
  }
  let removed: Item[] = [];
  for (const a of pool.values()) removed.push(...a);

  // A rename: one source name vanished and one appeared, with the same records.
  const namesP = new Set(p.map((x) => x.source));
  const namesS = new Set(s.map((x) => x.source));
  const gone = [...namesP].filter((n) => n && !namesS.has(n));
  const came = [...namesS].filter((n) => n && !namesP.has(n));
  if (gone.length === 1 && came.length === 1) {
    const byIdentity = new Map<string, Item[]>();
    for (const x of added) {
      if (x.source !== came[0]) continue;
      const a = byIdentity.get(x.sourceless);
      if (a) a.push(x);
      else byIdentity.set(x.sourceless, [x]);
    }
    const matched = new Set<Item>();
    const keep: Item[] = [];
    for (const x of removed) {
      const a = x.source === gone[0] ? byIdentity.get(x.sourceless) : undefined;
      if (a && a.length) {
        matched.add(a.pop()!);
        bump(d.renamed, x.typeKey);
      } else keep.push(x);
    }
    removed = keep;
    added = added.filter((x) => !matched.has(x));
  }

  // Pairs with the same kind, type, source and times: a unit change or a revision.
  const addByKey = new Map<string, Item[]>();
  for (const x of added) {
    const a = addByKey.get(x.key);
    if (a) a.push(x);
    else addByKey.set(x.key, [x]);
  }
  const paired = new Set<Item>();
  for (const r of removed) {
    const a = addByKey.get(r.key);
    if (a && a.length) {
      const x = a.pop()!;
      paired.add(x);
      paired.add(r);
      if (x.paths !== r.paths) d.routePathChanged++;
      if (x.units !== r.units && (!r.element || onlyUnitsChanged(r.identity, x.identity))) bump(d.unitChanged, r.typeKey);
      else bump(d.revised, r.typeKey);
    }
  }
  for (const x of added) {
    if (paired.has(x)) continue;
    // new when it ended at or after the previous export; late when it ended before (S17)
    bump(x.end >= P.exportDate ? d.added : d.late, x.typeKey);
  }
  for (const r of removed) if (!paired.has(r)) bump(d.removed, r.typeKey);
  return d;
}

function priority(name: string): number {
  return name.includes("Watch") ? 0 : name.includes("iPhone") ? 1 : 2;
}

/**
 * The reference rule, second by second: each record's value is spread evenly over its seconds
 * (a zero-length record keeps its value at its start); a minute keeps only the best source
 * that covers any of its seconds; minutes are summed by the Sydney date of their start.
 */
export function bruteResolve(records: CheckedRecord[], type: string): Map<string, { resolved: number; bySource: Record<string, number> }> {
  // The Health app's rule (NOTES D16), second by second: a record counts unless a record of a
  // better source covers any second it covers (a record of zero length covers its start second).
  const recs = records.filter((r) => r.type === type);
  const out = new Map<string, { resolved: number; bySource: Record<string, number> }>();
  if (!recs.length) return out;
  const sources = [...new Set(recs.map((r) => r.source))].sort((a, b) => priority(a) - priority(b) || (a < b ? -1 : a > b ? 1 : 0));
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const r of recs) {
    t0 = Math.min(t0, r.start);
    t1 = Math.max(t1, r.end);
  }
  t0 = Math.floor(t0 / 60) * 60;
  t1 = Math.ceil((t1 + 1) / 60) * 60;
  const n = t1 - t0;
  const val = sources.map(() => new Float64Array(n));
  const counted = new Float64Array(n);
  const cover = sources.map(() => new Uint8Array(n));
  const secondsOf = (r: CheckedRecord): [number, number] => (r.end <= r.start ? [r.start - t0, r.start - t0 + 1] : [r.start - t0, r.end - t0]);
  for (const r of recs) {
    const [a, z] = secondsOf(r);
    const si = sources.indexOf(r.source);
    for (let t = a; t < z; t++) cover[si]![t] = 1;
  }
  for (const r of recs) {
    const si = sources.indexOf(r.source);
    const [a, z] = secondsOf(r);
    let dropped = false;
    for (let better = 0; better < si && !dropped; better++) for (let t = a; t < z && !dropped; t++) if (cover[better]![t]) dropped = true;
    const v = Number(r.value);
    const per = v / (z - a);
    for (let t = a; t < z; t++) {
      val[si]![t] += per;
      if (!dropped) counted[t] += per;
    }
  }
  for (let m = 0; m < n; m += 60) {
    const date = sydneyDate(t0 + m);
    let e = out.get(date);
    if (!e) out.set(date, (e = { resolved: 0, bySource: {} }));
    for (let si = 0; si < sources.length; si++) {
      let sum = 0;
      for (let k = 0; k < 60; k++) sum += val[si]![m + k]!;
      if (sum) e.bySource[sources[si]!] = (e.bySource[sources[si]!] ?? 0) + sum;
    }
    for (let k = 0; k < 60; k++) e.resolved += counted[m + k]!;
  }
  return out;
}
