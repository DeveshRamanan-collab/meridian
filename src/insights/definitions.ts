/**
 * Running a saved question's or a bookmark's definition (PLAN.md 20.6; NOTES I7). A definition is a
 * tagged, versioned union (`QueryDefinition` in src/contracts/insights.ts) and `runDefinition` is
 * the one function that runs it, switching on `kind`, so the Meridian query (PLAN.md 17.6) joins as
 * one more case when it lands. Everything goes through the core's contract (`engine.run`,
 * `query.days`), so the real core and the mock run the same code.
 *
 * Two answers are the same answer when the SHA-256 of their canonical results match (keys sorted,
 * every number as JSON writes it). `evidenceDiff` says which days of the columns a definition reads
 * are new or revised between two snapshots, so a changed answer can say why.
 */
import type {
  CanonicalUnit,
  CohortFilter,
  DayTable,
  EngineMethod,
  EvidenceDiff,
  IsoDate,
  MeridianCore,
  QueryAnswer,
  QueryDefinition,
  QueryFilters,
  QueryTerm,
  SnapshotId,
} from "../contracts";
import { stableJson } from "../engine/data";
import { claimDef, CLAIMS, type ClaimName } from "../engine/methods/exposure";
import { ENGINE_METHOD_NAMES } from "../engine/run";
import { coreError } from "../util/errors";
import { sha256Hex } from "../util/sha256";
import { isoDate, localDayOf, parseIsoDate, weekdayOf } from "../util/tz";

/** Engine methods a definition may call: every method the engine has, so a new one joins by name. */
export const DEFINITION_METHODS: readonly EngineMethod[] = ENGINE_METHOD_NAMES;
/** A day-table read covers at most this many days. */
export const DAYS_MAX = 1100;
export const COLUMNS_MAX = 20;
const OPS: CohortFilter["op"][] = ["<", "<=", ">", ">=", "==", "!=", "present", "missing"];
/** Days an engine method reads when its parameters name no window (the engine's default). */
const DEFAULT_WINDOW = 180;

export type DefinitionCore = Pick<MeridianCore, "engine" | "query" | "vault">;

const bad = (m: string) => coreError("invalid_query", m);

function plainObject(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

function checkDate(v: unknown, what: string): number {
  const d = typeof v === "string" ? parseIsoDate(v) : NaN;
  if (!Number.isFinite(d) || isoDate(d) !== v) throw bad(`${what} must be a date written YYYY-MM-DD.`);
  return d;
}

function checkFilter(f: unknown, where: string): CohortFilter {
  if (!plainObject(f) || typeof f.column !== "string" || !f.column || !OPS.includes(f.op as CohortFilter["op"])) throw bad(`Each rule in ${where} needs a column and one of ${OPS.join(", ")}.`);
  const needs = f.op !== "present" && f.op !== "missing";
  if (needs && (typeof f.value !== "number" || !Number.isFinite(f.value))) throw bad(`The rule on ${f.column} in ${where} needs a number to compare with.`);
  return needs ? { column: f.column, op: f.op as CohortFilter["op"], value: f.value as number } : { column: f.column, op: f.op as CohortFilter["op"] };
}

/** Checks a definition, its terms and filters, and returns clean copies. `invalid_query` names the problem. */
export function checkDefinition(def: unknown, terms: unknown = [], filters: unknown = {}): { definition: QueryDefinition; terms: QueryTerm[]; filters: QueryFilters } {
  if (!plainObject(def)) throw bad("A definition is an object with a kind.");
  if (def.version !== 1) throw bad("This definition's version is not one Meridian knows (version 1).");
  let definition: QueryDefinition;
  if (def.kind === "engine") {
    if (typeof def.method !== "string" || !DEFINITION_METHODS.includes(def.method as EngineMethod)) throw bad(`Unknown engine method ${String(def.method)}.`);
    if (def.params !== undefined && !plainObject(def.params)) throw bad("The method's parameters are an object.");
    const params = structuredClone((def.params ?? {}) as Record<string, unknown>);
    if (stableJson(params).length > 20_000) throw bad("The method's parameters are too long.");
    definition = { kind: "engine", version: 1, method: def.method as EngineMethod, params };
  } else if (def.kind === "days") {
    const a = checkDate(def.from, "from");
    const b = checkDate(def.to, "to");
    if (b < a) throw bad("`to` is before `from`.");
    if (b - a + 1 > DAYS_MAX) throw bad(`A day-table read covers at most ${DAYS_MAX} days.`);
    if (!Array.isArray(def.columns) || !def.columns.length || def.columns.length > COLUMNS_MAX || def.columns.some((c) => typeof c !== "string" || !c)) throw bad(`columns must list 1 to ${COLUMNS_MAX} day-table columns.`);
    definition = { kind: "days", version: 1, from: def.from as IsoDate, to: def.to as IsoDate, columns: [...new Set(def.columns as string[])] };
  } else throw bad(`Unknown definition kind ${String(def.kind)}.`);
  if (!Array.isArray(terms) || terms.length > 20) throw bad("terms must be a list of at most 20 terms.");
  const cleanTerms: QueryTerm[] = terms.map((t, i) => {
    if (!plainObject(t) || typeof t.term !== "string" || !t.term.trim() || t.term.length > 200 || typeof t.meaning !== "string" || t.meaning.length > 200) throw bad(`Term ${i + 1} needs a term and a meaning, 200 characters at most each.`);
    const out: QueryTerm = { term: t.term, meaning: t.meaning };
    if (t.where !== undefined) {
      if (!Array.isArray(t.where) || t.where.length > 10) throw bad(`The rules of term "${t.term}" are a list of at most 10.`);
      out.where = t.where.map((f) => checkFilter(f, `term "${t.term}"`));
    }
    return out;
  });
  if (!plainObject(filters)) throw bad("filters is an object.");
  const cleanFilters: QueryFilters = {};
  if (filters.where !== undefined) {
    if (!Array.isArray(filters.where) || filters.where.length > 10) throw bad("filters.where is a list of at most 10 rules.");
    cleanFilters.where = filters.where.map((f) => checkFilter(f, "filters"));
  }
  if (filters.weekdays !== undefined) {
    if (!Array.isArray(filters.weekdays) || filters.weekdays.some((w) => !Number.isInteger(w) || (w as number) < 0 || (w as number) > 6)) throw bad("filters.weekdays lists weekdays from 0 (Monday) to 6 (Sunday).");
    cleanFilters.weekdays = [...new Set(filters.weekdays as number[])].sort();
  }
  const rules = [...(cleanFilters.where ?? []), ...cleanTerms.flatMap((t) => t.where ?? [])];
  if (definition.kind === "engine" && (rules.length || cleanFilters.weekdays) && definition.method !== "cohort_count") throw bad("Filters and term rules apply to day-table reads and cohort counts; this method takes none.");
  return { definition, terms: cleanTerms, filters: cleanFilters };
}

/** Every rule a definition applies: the filters' and the terms'. */
function rulesOf(terms: QueryTerm[], filters: QueryFilters): CohortFilter[] {
  return [...(filters.where ?? []), ...terms.flatMap((t) => t.where ?? [])];
}

function passes(v: number, f: CohortFilter): boolean {
  switch (f.op) {
    case "present":
      return Number.isFinite(v);
    case "missing":
      return !Number.isFinite(v);
    case "<":
      return v < f.value!;
    case "<=":
      return v <= f.value!;
    case ">":
      return v > f.value!;
    case ">=":
      return v >= f.value!;
    case "==":
      return v === f.value;
    case "!=":
      return Number.isFinite(v) && v !== f.value;
  }
}

/** The main number of an engine result, where the method has one, and its unit. */
export function primaryValue(method: string, result: unknown): { value: number | null; unit: CanonicalUnit | null } {
  const r = (result ?? {}) as Record<string, unknown>;
  const unit = (typeof r.unit === "string" ? r.unit : null) as CanonicalUnit | null;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const est = (x: unknown) => num((x as { estimate?: unknown } | null | undefined)?.estimate);
  switch (method) {
    case "baseline":
      return { value: num(r.median), unit };
    case "trend":
      return { value: est(r.slopePerWeek), unit };
    case "cohort_count":
      return { value: num(r.days), unit: "count" };
    case "matched_days":
      return { value: est(r.effect), unit: ((r.effect as { unit?: CanonicalUnit } | undefined)?.unit ?? null) as CanonicalUnit | null };
    case "within_between":
      return { value: est(r.within), unit: null };
    case "lag_scan":
      return { value: num((r.best as { rho?: unknown } | null | undefined)?.rho), unit: "none" };
    case "changepoints":
      return { value: Array.isArray(r.changepoints) ? r.changepoints.length : null, unit: "count" };
    case "decompose_change":
      return { value: num(r.total), unit };
    case "robustness":
      return { value: num(r.agreeShare), unit: "none" };
    case "counterexamples":
      return { value: num(r.against), unit: "count" };
    default:
      return { value: null, unit };
  }
}

/** The day-table columns and days an engine call reads, as far as its parameters say. */
function engineReads(method: string, p: Record<string, unknown>, through: number): { columns: string[]; from: number; to: number } {
  const cols = new Set<string>();
  const add = (x: unknown) => {
    if (typeof x !== "string" || !x) return;
    if (x === "alcohol") cols.add("log.alcohol");
    else if (x === "short_sleep") cols.add("sleep.asleep");
    else cols.add(x);
  };
  for (const k of ["metric", "outcome", "x", "y", "target", "exposure"]) add(p[k]);
  for (const k of ["features", "matchOn"]) if (Array.isArray(p[k])) for (const x of p[k] as unknown[]) add(x);
  if (Array.isArray(p.where)) for (const w of p.where as { column?: unknown }[]) add(w?.column);
  if (typeof p.claim === "string" && (CLAIMS as readonly string[]).includes(p.claim)) {
    const c = claimDef(p.claim as ClaimName);
    add(c.outcome);
    add(c.driver);
  }
  // the methods' own defaults, when the parameters leave the column out
  const dflt: Record<string, string[]> = { baseline: ["hr.resting"], trend: ["weight"], changepoints: ["hr.resting"], decompose_change: ["sleep.asleep"], lag_scan: ["sleep.asleep", "log.fog"], pattern_search: ["sleep.onset"], backtest: ["sleep.onset"] };
  if (!cols.size) for (const c of dflt[method] ?? []) cols.add(c);
  const day = (x: unknown) => (typeof x === "string" && Number.isFinite(parseIsoDate(x)) ? parseIsoDate(x) : NaN);
  let from = day(p.from);
  let to = day(p.to);
  if (method === "baseline") {
    to = Number.isFinite(to) ? to : through;
    from = to - (typeof p.days === "number" ? p.days : 28) + 1;
  }
  if (method === "decompose_change") {
    const b = p.before as { from?: unknown } | undefined;
    const a = p.after as { to?: unknown } | undefined;
    from = day(b?.from);
    to = day(a?.to);
  }
  if (!Number.isFinite(to)) to = through;
  if (!Number.isFinite(from)) from = Math.min(to, through) - DEFAULT_WINDOW + 1;
  return { columns: [...cols], from, to };
}

async function throughOf(core: DefinitionCore, snapshot: SnapshotId): Promise<number> {
  const [info, settings] = await Promise.all([core.vault.info(), core.vault.settings()]);
  const s = info.snapshots.find((x) => x.id === snapshot);
  if (!s) throw coreError("not_found", `No snapshot ${snapshot}.`);
  return localDayOf(settings.displayZone, s.exportDate) - 1;
}

export function digestOf(result: unknown): string {
  return sha256Hex(new TextEncoder().encode(stableJson(result)));
}

/**
 * Runs a definition on a snapshot (default: the one being viewed) and returns the answer. The one
 * place a definition is run: a new kind is a new case here.
 */
export async function runDefinition(core: DefinitionCore, definition: QueryDefinition, terms: QueryTerm[], filters: QueryFilters, snapshot?: SnapshotId): Promise<QueryAnswer> {
  switch (definition.kind) {
    case "engine": {
      const params: Record<string, unknown> = structuredClone(definition.params);
      const rules = rulesOf(terms, filters);
      if (definition.method === "cohort_count") {
        if (rules.length) params.where = [...((params.where as CohortFilter[] | undefined) ?? []), ...rules];
        if (filters.weekdays) {
          // both the method's weekdays and the filter's must hold
          const own = Array.isArray(params.weekdays) ? (params.weekdays as number[]) : null;
          params.weekdays = own ? own.filter((w) => filters.weekdays!.includes(w)) : filters.weekdays;
        }
      }
      const r = await core.engine.run(definition.method, params, snapshot ? { snapshot } : undefined).done;
      const through = await throughOf(core, r.snapshot);
      const reads = engineReads(definition.method, params, through);
      const { value, unit } = primaryValue(definition.method, r.result);
      return { snapshot: r.snapshot, through: isoDate(through), value, unit, text: r.summary, receipt: r.id, result: r.result, reads: { columns: reads.columns, from: isoDate(reads.from), to: isoDate(reads.to) }, digest: digestOf(r.result) };
    }
    case "days": {
      const rules = rulesOf(terms, filters);
      const ruleCols = rules.map((f) => f.column).filter((c) => !definition.columns.includes(c));
      const t = await core.query.days({ from: definition.from, to: definition.to, columns: [...definition.columns, ...ruleCols], ...(snapshot ? { snapshot } : {}) });
      const through = await throughOf(core, t.snapshot);
      const at = (c: string, i: number) => t.columns[c]?.[i] ?? NaN;
      const rows = t.dates.map((date, i) => {
        const ok = rules.every((f) => passes(at(f.column, i), f)) && (!filters.weekdays || filters.weekdays.includes(weekdayOf(parseIsoDate(date))));
        return { date, passed: ok, values: definition.columns.map((c) => (Number.isFinite(at(c, i)) ? at(c, i) : null)) };
      });
      const result = { columns: definition.columns, rows };
      const passed = rows.filter((x) => x.passed).length;
      const withValue = rows.filter((x) => x.passed && x.values.some((v) => v !== null)).length;
      const labels = definition.columns.map((c) => t.info.find((x) => x.id === c)?.label ?? c);
      const what = labels.length === 1 ? labels[0]!.toLowerCase() : `${labels.slice(0, -1).join(", ").toLowerCase()} and ${labels.at(-1)!.toLowerCase()}`;
      const text = rules.length || filters.weekdays
        ? `${passed} of the ${rows.length} days from ${definition.from} to ${definition.to} pass the filters; ${withValue} of them have ${what}.`
        : `${withValue} of the ${rows.length} days from ${definition.from} to ${definition.to} have ${what}.`;
      return { snapshot: t.snapshot, through: isoDate(through), value: withValue, unit: "count", text, result, reads: { columns: [...definition.columns, ...ruleCols], from: definition.from, to: definition.to }, digest: digestOf(result) };
    }
  }
}

/**
 * What changed between two snapshots in the days and columns an answer read (day-table columns;
 * your log is the same for both, as it is not kept per snapshot). New: a day with no value before
 * and one now. Revised: a value that differs, or one that is gone.
 */
export async function evidenceDiff(core: DefinitionCore, before: QueryAnswer, after: QueryAnswer): Promise<EvidenceDiff> {
  const columns = [...new Set([...before.reads.columns, ...after.reads.columns])];
  const readsLog = columns.some((c) => c.startsWith("log."));
  const from = [before.reads.from, after.reads.from].sort()[0]!;
  const to = [before.reads.to, after.reads.to].sort()[1]!;
  const out: EvidenceDiff = { newDays: [], revisedDays: [], revisedCount: 0, readsLog };
  if (before.snapshot === after.snapshot) return out;
  const table = async (snapshot: SnapshotId): Promise<DayTable | null> => {
    const known = new Set((await core.query.dayColumns(snapshot).catch(() => [])).map((c) => c.id));
    const cols = columns.filter((c) => known.has(c) && !c.startsWith("log."));
    return cols.length ? core.query.days({ from, to, columns: cols, snapshot }).catch(() => null) : null;
  };
  const [a, b] = await Promise.all([table(before.snapshot), table(after.snapshot)]);
  if (!b) return out;
  const fresh = new Set<IsoDate>();
  b.dates.forEach((date, i) => {
    const j = a ? a.dates.indexOf(date) : -1;
    for (const c of Object.keys(b.columns)) {
      const y = b.columns[c]![i]!;
      const x = j >= 0 ? (a!.columns[c]?.[j] ?? NaN) : NaN;
      if (!Number.isFinite(x) && Number.isFinite(y)) fresh.add(date);
      else if (Number.isFinite(x) && (!Number.isFinite(y) || Math.abs(x - y) > 1e-9 * Math.max(1, Math.abs(x)))) {
        out.revisedCount++;
        if (out.revisedDays.length < 60) out.revisedDays.push({ date, column: c, before: x, after: Number.isFinite(y) ? y : null });
      }
    }
  });
  out.newDays = [...fresh].sort();
  return out;
}
