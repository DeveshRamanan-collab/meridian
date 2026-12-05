/**
 * Meridian queries (MQ, PLAN.md 17.6; NOTES LC2): checking a query against a snapshot's columns,
 * filling every default, writing it with its keys sorted (so equal queries are equal strings), and
 * JSON pointers into its parameters for `amend`. A query never writes anything.
 */
import type { CohortFilter, DayGroup, DayMeasure, RelateParams } from "../contracts/engine";
import type { LabColumn, LabTool, MeridianQuery, WorkbenchQuery } from "../contracts/lab";
import type { IsoDate, SnapshotId } from "../contracts/types";
import type { EngineData } from "../engine/data";
import { coreError } from "../util/errors";
import { isoDate, parseIsoDate } from "../util/tz";

export const LAB_VERSION = "lab@1";
export const LAB_TOOLS: LabTool[] = ["workbench", "relate", "lag", "subgroups", "robustness", "patterns", "lookalikes", "cohort", "overlap", "explanations"];
/** The tools `run` answers today; the rest are refused in a sentence until they are built. */
export const LAB_BUILT: LabTool[] = ["workbench", "relate"];
export const MAX_QUERY_CHARS = 20_000;
/** Days a workbench window covers by default, to the last complete day. */
export const WORKBENCH_DAYS = 180;
const OPS: CohortFilter["op"][] = ["<", "<=", ">", ">=", "==", "!=", "present", "missing"];

/** What a query is checked and run against: one snapshot's columns, as Lab reads them. */
export interface LabSnap {
  snapshot: SnapshotId;
  zone: string;
  /** The last complete day (the day before the export). */
  through: number;
  /** The first day of the day table read. */
  firstDay: number;
  columns: Map<string, LabColumn>;
  /** The day table with your log's columns, with the engine's night rule. */
  data: EngineData;
}

const bad = (message: string) => coreError("invalid_query", message);

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** The object with its keys sorted at every level (arrays keep their order). */
export function sortKeys<T>(x: T): T {
  if (Array.isArray(x)) return x.map(sortKeys) as T;
  if (isObject(x)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(x).sort()) if (x[k] !== undefined) out[k] = sortKeys(x[k]);
    return out as T;
  }
  return x;
}

export function queryKey(q: MeridianQuery): string {
  return JSON.stringify(sortKeys(q));
}

function date(v: unknown, what: string): IsoDate {
  if (typeof v !== "string" || isoDate(parseIsoDate(v)) !== v) throw bad(`${what} must be a date written YYYY-MM-DD.`);
  return v as IsoDate;
}

function column(s: LabSnap, v: unknown, what: string): string {
  if (typeof v !== "string" || !v) throw bad(`${what} must name a column.`);
  if (!s.columns.has(v)) throw bad(`There is no ${v} in this snapshot, so ${what.toLowerCase()} cannot use it. Pick one from the list.`);
  return v;
}

function wholeIn(v: unknown, lo: number, hi: number, dflt: number, what: string): number {
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw bad(`${what} must be a whole number from ${lo} to ${hi}.`);
  return v;
}

function filter(s: LabSnap, v: unknown, where: string): CohortFilter {
  if (!isObject(v) || !OPS.includes(v.op as CohortFilter["op"])) throw bad(`Each rule in ${where} needs a column and one of ${OPS.join(", ")}.`);
  const col = column(s, v.column, `A rule in ${where}`);
  const op = v.op as CohortFilter["op"];
  if (op === "present" || op === "missing") return { column: col, op };
  if (typeof v.value !== "number" || !Number.isFinite(v.value)) throw bad(`The rule on ${s.columns.get(col)!.label.toLowerCase()} in ${where} needs a number.`);
  return { column: col, op, value: v.value };
}

function weekdays(v: unknown, where: string): number[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.length || v.some((w) => typeof w !== "number" || !Number.isInteger(w) || w < 0 || w > 6)) throw bad(`The weekdays of ${where} must be whole numbers from 0 (Monday) to 6 (Sunday).`);
  return [...new Set(v as number[])].sort((a, b) => a - b);
}

function group(s: LabSnap, v: unknown, i: number): DayGroup {
  const where = i === 0 ? "the first group" : "the second group";
  if (!isObject(v)) throw bad(`Group ${i + 1} must be an object with a label and rules.`);
  const label = v.label === undefined ? (i === 0 ? "These days" : "Other days") : v.label;
  if (typeof label !== "string" || !label.trim() || label.trim().length > 80) throw bad(`The label of ${where} must be 1 to 80 characters.`);
  if (v.where !== undefined && !Array.isArray(v.where)) throw bad(`The rules of ${where} must be a list.`);
  const rules = ((v.where as unknown[] | undefined) ?? []).map((f) => filter(s, f, where));
  if (rules.length > 12) throw bad(`A group takes at most 12 rules.`);
  const out: DayGroup = { label: label.trim(), where: rules };
  const wd = weekdays(v.weekdays, where);
  if (wd) out.weekdays = wd;
  if (v.range !== undefined) {
    if (!isObject(v.range)) throw bad(`The dates of ${where} must be { from, to }.`);
    const from = date(v.range.from, `The first date of ${where}`);
    const to = date(v.range.to, `The last date of ${where}`);
    if (from > to) throw bad(`In ${where}, the first date is after the last.`);
    out.range = { from, to };
  }
  if (v.otherwise !== undefined && typeof v.otherwise !== "boolean") throw bad("otherwise must be true or false.");
  if (v.otherwise === true) {
    if (i === 0) throw bad("Only the second group can be every other day.");
    out.otherwise = true;
  }
  return out;
}

function workbench(s: LabSnap, p: Record<string, unknown>): WorkbenchQuery {
  const shape = p.shape;
  if (shape !== "summary" && shape !== "compare" && shape !== "trend") throw bad("The question's shape must be summary, compare or trend.");
  if (!isObject(p.measure)) throw bad("The question needs a measure: { column, offset, stat }.");
  const m = p.measure;
  const measure: DayMeasure = {
    column: column(s, m.column, "The measure"),
    offset: wholeIn(m.offset, 0, 7, 0, "The days after each day the measure is read"),
    stat: m.stat === undefined ? "mean" : (m.stat as DayMeasure["stat"]),
  };
  if (!["mean", "median", "share_above"].includes(measure.stat)) throw bad("The measure is summed up by its mean, median or share above a value.");
  if (measure.stat === "share_above") {
    if (typeof m.cut !== "number" || !Number.isFinite(m.cut)) throw bad("A share above a value needs the value.");
    measure.cut = m.cut;
  }
  if (p.groups !== undefined && !Array.isArray(p.groups)) throw bad("groups must be a list.");
  const groups = ((p.groups as unknown[] | undefined) ?? []).map((g, i) => group(s, g, i));
  if (shape === "summary" && groups.length !== 1) throw bad("A summary takes one group of days.");
  if (shape === "compare" && groups.length !== 2) throw bad("A comparison takes two groups of days.");
  if (shape === "trend" && groups.length > 2) throw bad("A trend marks at most two groups of days.");
  let window: WorkbenchQuery["window"];
  if (p.window === undefined) window = { from: isoDate(s.through - WORKBENCH_DAYS + 1), to: isoDate(s.through) };
  else {
    if (!isObject(p.window)) throw bad("The window must be { from, to }.");
    window = { from: date(p.window.from, "The window's first day"), to: date(p.window.to, "The window's last day") };
    if (window.from > window.to) throw bad("The window's first day is after its last.");
  }
  if (p.matched !== undefined && typeof p.matched !== "boolean") throw bad("matched must be true or false.");
  const matched = p.matched === true;
  if (matched && shape !== "compare") throw bad("Matched days need a comparison of two groups.");
  return { shape, measure, groups, window, matched };
}

function relate(s: LabSnap, p: Record<string, unknown>): RelateParams {
  const x = column(s, p.x, "The first measure");
  const y = column(s, p.y, "The second measure");
  if (x === y) throw bad("Pick two different measures.");
  const out: RelateParams = { x, y, maxLag: wholeIn(p.maxLag, 0, 14, 7, "The longest lag") };
  out.to = p.to === undefined ? (isoDate(s.through) as IsoDate) : date(p.to, "The last day");
  if (p.from !== undefined) {
    out.from = date(p.from, "The first day");
    if (out.from > out.to) throw bad("The first day is after the last.");
  }
  if (p.focus !== undefined) {
    const f = p.focus;
    if (!isObject(f) || typeof f.x !== "string" || typeof f.y !== "string" || typeof f.lag !== "number") throw bad("The comparison to open must be { x, y, lag }.");
    out.focus = { x: f.x, y: f.y, lag: f.lag };
  }
  return out;
}

/**
 * The query checked against a snapshot, with every default filled in and its keys sorted. A tool
 * that is not built yet is refused with a sentence.
 */
export function checkQuery(raw: unknown, s: LabSnap): MeridianQuery {
  if (!isObject(raw)) throw bad("A query is an object: { version: 1, tool, params }.");
  let size = 0;
  try {
    size = JSON.stringify(raw).length;
  } catch {
    throw bad("The query cannot be written as JSON.");
  }
  if (size > MAX_QUERY_CHARS) throw bad(`A query is at most ${MAX_QUERY_CHARS.toLocaleString("en")} characters as JSON.`);
  if (raw.version !== 1) throw bad("This is a query of a version Meridian does not read (it reads version 1).");
  const tool = raw.tool as LabTool;
  if (!LAB_TOOLS.includes(tool)) throw bad(`There is no Lab tool called ${String(raw.tool)}.`);
  if (!LAB_BUILT.includes(tool)) throw bad(`The ${tool} tool is not built yet; it comes in a later update.`);
  const p = raw.params === undefined ? {} : raw.params;
  if (!isObject(p)) throw bad("The query's params must be an object.");
  const params = tool === "workbench" ? workbench(s, p) : relate(s, p);
  return sortKeys({ version: 1, tool, params } as MeridianQuery);
}

// ───────────────────────────────────────────────────────────── JSON pointers

/** The tokens of a JSON pointer ("/groups/0/where/1/value"). */
export function pointer(path: string): string[] {
  if (typeof path !== "string" || !path.startsWith("/")) throw bad("A term's path is a JSON pointer into the query's params, such as /measure/column.");
  return path
    .slice(1)
    .split("/")
    .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export function getAt(params: unknown, path: string): unknown {
  let at: unknown = params;
  for (const t of pointer(path)) {
    if (Array.isArray(at)) at = at[Number(t)];
    else if (isObject(at)) at = at[t];
    else return undefined;
  }
  return at;
}

/** A copy of params with `value` at `path` (undefined removes it). The parent must exist. */
export function setAt<T>(params: T, path: string, value: unknown): T {
  const out = structuredClone(params) as unknown;
  const tokens = pointer(path);
  let at: unknown = out;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i]!;
    let next: unknown;
    if (Array.isArray(at)) next = at[Number(t)];
    else if (isObject(at)) {
      next = at[t];
      if (next === undefined && i < tokens.length - 1) next = at[t] = {};
    }
    if (!next || typeof next !== "object") throw bad(`There is nothing at ${path} in this query.`);
    at = next;
  }
  const last = tokens.at(-1)!;
  if (Array.isArray(at)) {
    const k = Number(last);
    if (!Number.isInteger(k) || k < 0 || k > at.length) throw bad(`There is nothing at ${path} in this query.`);
    if (value === undefined) at.splice(k, 1);
    else at[k] = value;
  } else if (isObject(at)) {
    if (value === undefined) delete at[last];
    else at[last] = value;
  } else throw bad(`There is nothing at ${path} in this query.`);
  return out as T;
}
