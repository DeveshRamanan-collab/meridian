/**
 * Reconciling a new export with the published snapshot (PLAN.md 16.5 steps 4 to 7; NOTES.md
 * S13, E6, E9).
 *
 * Buckets whose multiset digest matches HEAD are unchanged and cost nothing more. For each
 * changed bucket the stored version is decoded, identities are recomputed, and the multiset
 * difference gives the records added and removed. Those are then explained:
 *
 *  1. Pair removed with added records by (type, source, start, end). A pair that differs
 *     only in unit (and so in value) is a unit-change candidate; any other pair is a revision.
 *     Elements (workouts, activity rings) pair the same way, and are unit-change candidates
 *     when only unit attributes and the numbers measured in them changed (NOTES.md S28).
 *  2. Pair what is left by (type, start, end, value) across different sources: a rename
 *     candidate (Health rewrites `sourceName` when a device is renamed).
 *  3. A candidate becomes one uniform group only when it explains a whole source or type:
 *     the old source name, or the old unit for that type, no longer appears anywhere in the
 *     new export. Otherwise its pairs are reported as revisions.
 *  4. Added records left over are new (ending at or after the previous export date), late
 *     additions (ended before it, so they should have been in it), or of an unknown type. Removed records left over are possible
 *     removals.
 *
 * The result lists change groups (the receipt's wording) and, for each group, exactly which
 * rows of which bucket it covers, so a review decision can be applied bucket by bucket.
 */

import type { ChangeClass, ChangeGroup } from "../contracts/types";
import { LANES } from "../util/hash";
import { localDayOf, isoDate } from "../util/tz";
import type { GenericElement, RecordTable, XmlNode } from "../ingest/model";
import { convertBetween } from "../derive/units";
import { canonicalAttr, canonicalText } from "../ingest/identity";
import { differingFields, identityHex, valueKey } from "./table";
import { count, plural, rangeText, typeLabel } from "./words";

/** One side of a record bucket: some rows of a table. */
export interface RecordSide {
  table: RecordTable;
  rows: ArrayLike<number>;
}

/** One side of an element bucket. */
export interface ElementSide {
  elements: { node: XmlNode; hash: Int32Array; start: number; subtype: string; tag: string }[];
}

export interface BucketPair {
  key: string;
  kind: "records" | "elements";
  /** The bucket's type (records) or tag (elements). */
  type: string;
  next: RecordSide | ElementSide | null;
  prev: RecordSide | ElementSide | null;
}

/** Rows one group covers in one bucket: indices into `next.rows`/`prev.rows` (or elements). */
export interface GroupMembers {
  key: string;
  added: number[];
  removed: number[];
}

/** What a change group's items are: health records, workouts, daily activity summaries, or other entries (blood pressure pairs, audiograms, …). */
export type ItemKind = "record" | "workout" | "summary" | "other";

export interface GroupDetail {
  group: ChangeGroup;
  members: GroupMembers[];
  kind: ItemKind;
}

export interface ReconcileOptions {
  zone: string;
  /** Export date of the previous snapshot (UTC seconds), or null for a first import. */
  previousExportDate: number | null;
  /** True when the new export still has records of `type` written with `unit`. */
  nextHasUnit: (type: string, unit: string) => boolean;
  /**
   * True when the new export still has elements of `type` (subtype, else tag) carrying `unit` in
   * any unit attribute. Default: looks only at the changed buckets' new elements.
   */
  nextHasElementUnit?: (type: string, unit: string) => boolean;
  /** True when the new export still has records from `source`. */
  nextHasSource: (source: string) => boolean;
  /** Types Meridian's registry knows. Default: every type is known. */
  isKnownType?: (type: string) => boolean;
  /** A revision group this large, reaching this far back, makes the snapshot ambiguous. */
  ambiguousRevisionCount?: number;
  ambiguousRevisionAgeDays?: number;
}

export interface Reconciliation {
  groups: GroupDetail[];
  added: number;
  removed: number;
  /** Local days touched by any added or removed record. */
  affectedDays: Set<number>;
  /** Sum of rows in changed buckets that are identical on both sides. */
  matched: number;
}

interface Ref {
  bucket: number; // index into pairs
  row: number; // index into the side's rows / elements
}

interface Acc {
  cls: ChangeClass;
  kind?: ItemKind;
  type: string;
  source: string;
  members: Map<number, GroupMembers>;
  count: number;
  start: number;
  end: number;
  sources: Set<string>;
  extra?: { from?: string; to?: string };
}

function lanesHex(h: Int32Array, at: number): string {
  let s = "";
  for (let k = 0; k < LANES; k++) s += (h[at + k]! >>> 0).toString(16).padStart(8, "0");
  return s;
}

/** Reconciles every changed bucket pair. */
export function reconcile(pairs: BucketPair[], opts: ReconcileOptions): Reconciliation {
  const isKnown = opts.isKnownType ?? (() => true);
  const prevDate = opts.previousExportDate;
  const affectedDays = new Set<number>();
  const addedRefs: Ref[] = [];
  const removedRefs: Ref[] = [];
  let matched = 0;

  // ── multiset difference per bucket
  pairs.forEach((p, b) => {
    const prevIds = new Map<string, number[]>();
    if (p.kind === "records") {
      const prev = p.prev as RecordSide | null;
      const next = p.next as RecordSide | null;
      if (prev) {
        for (let k = 0; k < prev.rows.length; k++) {
          const id = identityHex(prev.table, prev.rows[k]!);
          const list = prevIds.get(id);
          if (list) list.push(k);
          else prevIds.set(id, [k]);
        }
      }
      if (next) {
        for (let k = 0; k < next.rows.length; k++) {
          const list = prevIds.size === 0 ? undefined : prevIds.get(identityHex(next.table, next.rows[k]!));
          if (list && list.length > 0) {
            list.pop();
            matched++;
          } else addedRefs.push({ bucket: b, row: k });
        }
      }
    } else {
      const prev = p.prev as ElementSide | null;
      const next = p.next as ElementSide | null;
      if (prev) {
        prev.elements.forEach((e, k) => {
          const id = lanesHex(e.hash, 0);
          const list = prevIds.get(id);
          if (list) list.push(k);
          else prevIds.set(id, [k]);
        });
      }
      next?.elements.forEach((e, k) => {
        const list = prevIds.get(lanesHex(e.hash, 0));
        if (list && list.length > 0) {
          list.pop();
          matched++;
        } else addedRefs.push({ bucket: b, row: k });
      });
    }
    for (const list of prevIds.values()) for (const k of list) removedRefs.push({ bucket: b, row: k });
  });

  // ── accessors
  const rec = (side: RecordSide, k: number) => side.rows[k]!;
  const nextRec = (r: Ref) => pairs[r.bucket]!.next as RecordSide;
  const prevRec = (r: Ref) => pairs[r.bucket]!.prev as RecordSide;
  const nextEl = (r: Ref) => (pairs[r.bucket]!.next as ElementSide).elements[r.row]!;
  const prevEl = (r: Ref) => (pairs[r.bucket]!.prev as ElementSide).elements[r.row]!;
  const isRecords = (r: Ref) => pairs[r.bucket]!.kind === "records";

  function info(r: Ref, side: "next" | "prev"): { type: string; source: string; start: number; end: number } {
    const p = pairs[r.bucket]!;
    if (p.kind === "records") {
      const s = (side === "next" ? p.next : p.prev) as RecordSide;
      const i = rec(s, r.row);
      const t = s.table;
      return { type: t.strings.get(t.type[i]!), source: t.strings.get(t.source[i]!), start: t.start[i]!, end: t.end[i]! };
    }
    const e = side === "next" ? nextEl(r) : prevEl(r);
    const end = attrEnd(e.node);
    const start = e.start === e.start ? e.start : 0;
    return { type: e.subtype || e.tag, source: attrOf(e.node, "sourceName") ?? "", start, end: end === end ? end : start };
  }

  for (const r of addedRefs) markDays(info(r, "next"));
  for (const r of removedRefs) markDays(info(r, "prev"));
  function markDays(x: { start: number; end: number }): void {
    if (x.start === 0 && x.end === 0) return;
    const a = localDayOf(opts.zone, x.start);
    const z = localDayOf(opts.zone, Math.max(x.start, x.end - 1));
    for (let d = a; d <= z && d - a < 400; d++) affectedDays.add(d);
  }

  // ── groups
  const accs = new Map<string, Acc>();
  const groupFor = (cls: ChangeClass, type: string, source: string, extra?: Acc["extra"]): Acc => {
    const id = `${cls}\u0000${type}\u0000${source}\u0000${extra?.from ?? ""}\u0000${extra?.to ?? ""}`;
    let a = accs.get(id);
    if (!a) {
      a = { cls, type, source, members: new Map(), count: 0, start: Infinity, end: -Infinity, sources: new Set(), extra };
      accs.set(id, a);
    }
    return a;
  };
  const member = (a: Acc, bucket: number): GroupMembers => {
    let m = a.members.get(bucket);
    if (!m) {
      m = { key: pairs[bucket]!.key, added: [], removed: [] };
      a.members.set(bucket, m);
    }
    return m;
  };
  const kindOf = (r: Ref, side: "next" | "prev"): ItemKind => {
    if (isRecords(r)) return "record";
    const tag = (side === "next" ? nextEl(r) : prevEl(r)).tag;
    return tag === "Workout" ? "workout" : tag === "ActivitySummary" ? "summary" : "other";
  };
  const addTo = (a: Acc, added: Ref | null, removed: Ref | null, label: string): void => {
    const x = added ? info(added, "next") : info(removed!, "prev");
    a.kind ??= added ? kindOf(added, "next") : kindOf(removed!, "prev");
    a.count++;
    if (x.start < a.start) a.start = x.start;
    if (x.end > a.end) a.end = x.end;
    if (label) a.sources.add(label);
    if (added) member(a, added.bucket).added.push(added.row);
    if (removed) member(a, removed.bucket).removed.push(removed.row);
  };

  // Step 1: pair by (type, source, start, end).
  const byExact = new Map<string, Ref[]>();
  for (const r of removedRefs) {
    const x = info(r, "prev");
    const k = `${isRecords(r) ? "R" : "E"}\u0000${x.type}\u0000${x.source}\u0000${x.start}\u0000${x.end}`;
    const list = byExact.get(k);
    if (list) list.push(r);
    else byExact.set(k, [r]);
  }
  const pairedRemoved = new Set<Ref>();
  const unitCandidates: { added: Ref; removed: Ref; olds: string[]; news: string[] }[] = [];
  const revisions: { added: Ref; removed: Ref }[] = [];
  const leftoverAdded: Ref[] = [];
  for (const r of addedRefs) {
    const x = info(r, "next");
    const k = `${isRecords(r) ? "R" : "E"}\u0000${x.type}\u0000${x.source}\u0000${x.start}\u0000${x.end}`;
    const list = byExact.get(k);
    const partner = list?.pop();
    if (!partner) {
      leftoverAdded.push(r);
      continue;
    }
    pairedRemoved.add(partner);
    if (isRecords(r)) {
      const a = nextRec(r);
      const b = prevRec(partner);
      const diff = differingFields(a.table, rec(a, r.row), b.table, rec(b, partner.row));
      if (diff.includes("unit") && diff.every((f) => f === "unit" || f === "value")) {
        unitCandidates.push({
          added: r,
          removed: partner,
          news: [a.table.strings.get(a.table.unit[rec(a, r.row)]!)],
          olds: [b.table.strings.get(b.table.unit[rec(b, partner.row)]!)],
        });
        continue;
      }
    } else {
      const change = elementUnitChange(prevEl(partner).node, nextEl(r).node);
      if (change) {
        unitCandidates.push({ added: r, removed: partner, olds: change.map((c) => c.from), news: change.map((c) => c.to) });
        continue;
      }
    }
    revisions.push({ added: r, removed: partner });
  }
  let leftoverRemoved = removedRefs.filter((r) => !pairedRemoved.has(r));

  // Step 2: rename candidates, pairing by (type, start, end, value) across sources.
  const byValue = new Map<string, Ref[]>();
  for (const r of leftoverRemoved) {
    if (!isRecords(r)) continue;
    const x = info(r, "prev");
    const s = prevRec(r);
    const k = `${x.type}\u0000${x.start}\u0000${x.end}\u0000${valueKey(s.table, rec(s, r.row))}`;
    const list = byValue.get(k);
    if (list) list.push(r);
    else byValue.set(k, [r]);
  }
  const renameCandidates = new Map<string, { from: string; to: string; pairs: { added: Ref; removed: Ref }[] }>();
  const stillAdded: Ref[] = [];
  const renamedRemoved = new Set<Ref>();
  for (const r of leftoverAdded) {
    if (!isRecords(r)) {
      stillAdded.push(r);
      continue;
    }
    const x = info(r, "next");
    const s = nextRec(r);
    const k = `${x.type}\u0000${x.start}\u0000${x.end}\u0000${valueKey(s.table, rec(s, r.row))}`;
    const list = byValue.get(k);
    const partner = list?.find((p) => info(p, "prev").source !== x.source);
    if (!partner) {
      stillAdded.push(r);
      continue;
    }
    list!.splice(list!.indexOf(partner), 1);
    renamedRemoved.add(partner);
    const from = info(partner, "prev").source;
    const ck = `${from}\u0000${x.source}`;
    let c = renameCandidates.get(ck);
    if (!c) {
      c = { from, to: x.source, pairs: [] };
      renameCandidates.set(ck, c);
    }
    c.pairs.push({ added: r, removed: partner });
  }
  leftoverRemoved = leftoverRemoved.filter((r) => !renamedRemoved.has(r));

  // Step 3: uniform causes.
  for (const c of renameCandidates.values()) {
    if (!opts.nextHasSource(c.from)) {
      const g = groupFor("source_rename", "", "", { from: c.from, to: c.to });
      for (const p of c.pairs) addTo(g, p.added, p.removed, `${c.from} → ${c.to}`);
    } else {
      for (const p of c.pairs) revisions.push(p);
    }
  }
  const unitByType = new Map<string, typeof unitCandidates>();
  for (const u of unitCandidates) {
    const t = `${isRecords(u.added) ? "R" : "E"}\u0000${info(u.added, "next").type}`;
    const list = unitByType.get(t);
    if (list) list.push(u);
    else unitByType.set(t, [u]);
  }
  let changedElementUnits: Set<string> | null = null;
  const nextHasElementUnit =
    opts.nextHasElementUnit ??
    ((type: string, unit: string) => {
      changedElementUnits ??= elementUnitIndex(pairs.flatMap((p) => (p.kind === "elements" && p.next ? (p.next as ElementSide).elements : [])));
      return changedElementUnits.has(`${type}\u0000${unit}`);
    });
  for (const [key, list] of unitByType) {
    const type = key.slice(2);
    const has = key[0] === "R" ? opts.nextHasUnit : nextHasElementUnit;
    const olds = new Set(list.flatMap((u) => u.olds));
    const news = new Set(list.flatMap((u) => u.news));
    const uniform = [...olds].every((u) => !has(type, u));
    if (uniform) {
      const g = groupFor("unit_change", type, "", { from: [...olds].join(", "), to: [...news].join(", ") });
      for (const u of list) addTo(g, u.added, u.removed, info(u.added, "next").source);
    } else {
      for (const u of list) revisions.push({ added: u.added, removed: u.removed });
    }
  }
  for (const p of revisions) {
    const x = info(p.added, "next");
    addTo(groupFor("revision", x.type, x.source), p.added, p.removed, x.source);
  }

  // Step 4: what is left.
  for (const r of stillAdded) {
    const x = info(r, "next");
    let cls: ChangeClass;
    if (!isKnown(x.type)) cls = "unknown_type";
    // A record that ended after the previous export could not have been in it, so it is new
    // (a night in progress at export time is not a late sync).
    else if (prevDate === null || x.end >= prevDate) cls = "new";
    else cls = "late_addition";
    addTo(groupFor(cls, x.type, ""), r, null, x.source);
  }
  for (const r of leftoverRemoved) {
    const x = info(r, "prev");
    addTo(groupFor("possible_removal", x.type, x.source), null, r, x.source);
  }

  // ── wording, ambiguity, stable order
  const revCount = opts.ambiguousRevisionCount ?? 100;
  const revAge = (opts.ambiguousRevisionAgeDays ?? 30) * 86400;
  const order: ChangeClass[] = ["new", "late_addition", "revision", "unit_change", "source_rename", "possible_removal", "unknown_type"];
  const sorted = [...accs.values()].sort(
    (a, b) =>
      order.indexOf(a.cls) - order.indexOf(b.cls) ||
      b.count - a.count ||
      (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
      (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
  );
  const groups: GroupDetail[] = sorted.map((a, i) => {
    const ambiguous =
      a.cls === "possible_removal" ||
      (a.cls === "revision" && a.count >= revCount && prevDate !== null && a.start < prevDate - revAge);
    const range = { start: a.start === Infinity ? 0 : a.start, end: a.end === -Infinity ? 0 : a.end };
    const group: ChangeGroup = {
      id: `g${i + 1}`,
      cls: a.cls,
      type: a.type,
      count: a.count,
      range,
      sources: [...a.sources].sort(),
      summary: summarize(a, range, opts.zone),
      ambiguous,
    };
    return { group, members: [...a.members.values()], kind: a.kind ?? "record" };
  });

  return { groups, added: addedRefs.length, removed: removedRefs.length, affectedDays, matched };
}

/** " from “Alex’s Apple Watch”", or nothing for an element with no source (an activity summary). */
function from(source: string): string {
  return source ? ` from “${source}”` : "";
}

function summarize(a: Acc, range: { start: number; end: number }, zone: string): string {
  const n = a.count;
  const what = a.type ? typeLabel(a.type) : "";
  const when = range.start || range.end ? rangeText(zone, range.start, range.end) : "undated";
  switch (a.cls) {
    case "new":
      return `${count(n)} new ${what} ${plural(n, "record")}`;
    case "late_addition":
      return `${count(n)} ${what} ${plural(n, "record")} added to older days (${when}), likely a late sync`;
    case "revision":
      return `${count(n)} ${what} ${plural(n, "record")}${from(a.source)} ${n === 1 ? "was" : "were"} revised (${when})`;
    case "possible_removal":
      return `Possible removal: ${count(n)} ${what} ${plural(n, "record")}${from(a.source)} (${when})`;
    case "unknown_type":
      return `${count(n)} ${plural(n, "record")} of a type Meridian does not know yet (${a.type})`;
    case "unit_change":
      return `${what[0]?.toUpperCase() ?? ""}${what.slice(1)} changed unit from ${a.extra?.from} to ${a.extra?.to}: ${count(n)} ${plural(n, "record")} rewritten, nothing else changed`;
    case "source_rename":
      return `“${a.extra?.from}” was renamed “${a.extra?.to}”: ${count(n)} ${plural(n, "record")} now carry the new name, nothing else changed`;
  }
}

function attrOf(node: XmlNode, name: string): string | undefined {
  for (const [k, v] of node[1]) if (k === name) return v;
  return undefined;
}

function attrEnd(node: XmlNode): number {
  const t = attrOf(node, "endDate");
  if (t === undefined) return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(t);
  if (!m) return NaN;
  const off = (m[7] === "-" ? -1 : 1) * (+m[8]! * 3600 + +m[9]! * 60);
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000 - off;
}

/** Days as ISO dates, for receipts. */
export function affectedRange(days: Set<number>): { from: string; to: string; count: number } | null {
  if (days.size === 0) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const d of days) {
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return { from: isoDate(lo), to: isoDate(hi), count: days.size };
}

/** Unit attributes: `unit`, or a name ending in `Unit` (a workout's `totalEnergyBurnedUnit`). */
function isUnitAttr(name: string): boolean {
  return name === "unit" || (name.length > 4 && name.endsWith("Unit"));
}

function isNumber(v: string): boolean {
  return v.trim() !== "" && Number.isFinite(Number(v));
}

/** Half a unit in the last place the text was written to: how far rounding can move it. */
function halfLastPlace(text: string): number {
  const v = Math.abs(Number(text));
  if (/e/i.test(text)) return v * 5e-7;
  const dot = text.indexOf(".");
  return 0.5 * 10 ** -(dot < 0 ? 0 : text.length - dot - 1);
}

/**
 * Whether `next` is `old` converted from one unit to the other, allowing for the rounding of both
 * texts and 0.001 % more (a day's total is a sum of rounded values, in each unit separately).
 */
function isConversion(old: string, next: string, from: string, to: string): boolean {
  const want = convertBetween(Number(old), from, to);
  if (want !== want) return false;
  const scale = Math.abs(convertBetween(1, from, to) - convertBetween(0, from, to));
  return Math.abs(Number(next) - want) <= halfLastPlace(next) + scale * halfLastPlace(old) + 1e-5 * Math.abs(want);
}

/**
 * Whether the new version of an element differs from the old only by a change of unit (NOTES.md
 * S28): the same tree shape, at least one unit attribute changed, and every other changed
 * attribute is a number in a unit that changed on the same node, converted and nothing more.
 * Both units must be of one quantity Meridian can convert (src/derive/units.ts).
 * `unit` covers the whole node (a workout statistic); `activeEnergyBurnedUnit` covers
 * `activeEnergyBurned` and `activeEnergyBurnedGoal`. Dates compare by instant. Returns the old
 * and new units, or null.
 */
export function elementUnitChange(old: XmlNode, next: XmlNode): { from: string; to: string }[] | null {
  const found = new Map<string, { from: string; to: string }>();
  const walk = (o: XmlNode, n: XmlNode): boolean => {
    if (o[0] !== n[0] || o[1].length !== n[1].length || o[2].length !== n[2].length) return false;
    const nAttrs = new Map(n[1]);
    const units = new Map<string, { from: string; to: string }>();
    const numbers: [name: string, old: string, next: string][] = [];
    for (const [k, ov] of o[1]) {
      const nv = nAttrs.get(k);
      if (nv === undefined) return false;
      if (ov === nv || canonicalAttr(k, ov) === canonicalAttr(k, nv)) continue;
      if (isUnitAttr(k)) {
        // units of one quantity only, so the values can be checked
        if (!Number.isFinite(convertBetween(1, ov, nv))) return false;
        units.set(k, { from: ov, to: nv });
        found.set(`${ov}\u0000${nv}`, { from: ov, to: nv });
      } else if (isNumber(ov) && isNumber(nv)) numbers.push([k, ov, nv]);
      else return false;
    }
    for (const [k, ov, nv] of numbers) {
      // the unit attribute that measures k: `unit`, or the longest `<prefix>Unit` k starts with
      let by: { from: string; to: string } | undefined;
      let best = -1;
      for (const [u, change] of units) {
        const prefix = u === "unit" ? "" : u.slice(0, -4);
        if (k.startsWith(prefix) && prefix.length > best) {
          by = change;
          best = prefix.length;
        }
      }
      if (!by || !isConversion(ov, nv, by.from, by.to)) return false;
    }
    for (let i = 0; i < o[2].length; i++) if (!walk(o[2][i]!, n[2][i]!)) return false;
    return true;
  };
  return walk(old, next) && found.size > 0 ? [...found.values()] : null;
}

/** `type\0unit` for every unit attribute anywhere in these elements (type: subtype, else tag). */
export function elementUnitIndex(elements: Iterable<{ node: XmlNode; subtype: string; tag: string }>): Set<string> {
  const out = new Set<string>();
  const walk = (type: string, n: XmlNode): void => {
    for (const [k, v] of n[1]) if (isUnitAttr(k)) out.add(`${type}\u0000${v}`);
    for (const c of n[2]) walk(type, c);
  };
  for (const e of elements) walk(e.subtype || e.tag, e.node);
  return out;
}

/** Text that identifies an element, for decisions applied after a restart. */
export function elementIdentity(e: { hash: Int32Array }): string {
  return lanesHex(e.hash, 0);
}

export function elementCanonical(node: XmlNode): string {
  return canonicalText(node);
}

export type { GenericElement };
