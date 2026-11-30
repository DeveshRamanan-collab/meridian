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

/** What changed from export `P` to export `S`, classified as NOTES.md S13 describes. */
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
      if (x.units !== r.units) bump(d.unitChanged, r.typeKey);
      else bump(d.revised, r.typeKey);
    }
  }
  for (const x of added) {
    if (paired.has(x)) continue;
    bump(x.start >= P.exportDate ? d.added : d.late, x.typeKey);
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
  const cover = sources.map(() => new Uint8Array(n));
  for (const r of recs) {
    const si = sources.indexOf(r.source);
    const v = Number(r.value);
    if (r.end <= r.start) {
      val[si]![r.start - t0] += v;
      cover[si]![r.start - t0] = 1;
      continue;
    }
    const per = v / (r.end - r.start);
    for (let t = r.start; t < r.end; t++) {
      val[si]![t - t0] += per;
      cover[si]![t - t0] = 1;
    }
  }
  for (let m = 0; m < n; m += 60) {
    const date = sydneyDate(t0 + m);
    let e = out.get(date);
    if (!e) out.set(date, (e = { resolved: 0, bySource: {} }));
    let winner = -1;
    for (let si = 0; si < sources.length; si++) {
      let sum = 0;
      let covered = false;
      for (let k = 0; k < 60; k++) {
        sum += val[si]![m + k]!;
        if (cover[si]![m + k]) covered = true;
      }
      if (sum) e.bySource[sources[si]!] = (e.bySource[sources[si]!] ?? 0) + sum;
      if (covered && winner < 0) {
        winner = si;
        e.resolved += sum;
      }
    }
  }
  return out;
}
