/**
 * Tool results as evidence (PLAN.md 20.2, 24.4): every result Claude receives gets an id it may
 * cite, and the validator checks a cited number against the values in that result. Numbers in a
 * result are in canonical units (minutes, ms, bpm), so where the result names its column and
 * unit each number is also offered as a person writes it ("6 h 52 min", "23:40", "54 bpm").
 */
import type { EngineMethod, EngineResult } from "../contracts/clients";
import type { CanonicalUnit, IsoDate, Maturity } from "../contracts/types";
import { formatAmount, formatValue } from "../engine/format";
import type { Citable } from "../evidence/validate";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Methods whose results describe links between measures; the rest describe one measure. */
const RELATIONAL: EngineMethod[] = ["matched_days", "lag_scan", "within_between", "robustness", "counterexamples", "response_curve", "subgroups", "competing_explanations"];

function walk(x: unknown, onNumber: (n: number, unitCtx: { col?: string; unit?: CanonicalUnit }) => void, onDate: (d: IsoDate) => void, ctx: { col?: string; unit?: CanonicalUnit } = {}, depth = 0): void {
  if (depth > 12) return;
  if (typeof x === "number") {
    if (Number.isFinite(x)) onNumber(x, ctx);
  } else if (typeof x === "string") {
    if (DATE.test(x)) onDate(x as IsoDate);
  } else if (Array.isArray(x)) {
    for (const v of x) walk(v, onNumber, onDate, ctx, depth + 1);
  } else if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    const col = typeof o.metric === "string" ? o.metric : ctx.col;
    const unit = typeof o.unit === "string" ? (o.unit as CanonicalUnit) : ctx.unit;
    for (const v of Object.values(o)) walk(v, onNumber, onDate, { col, unit }, depth + 1);
  }
}

/** The display strings a set of numbers may be quoted as. */
function displayValues(x: unknown, extra: string[] = []): { values: string[]; dates: IsoDate[] } {
  const values = new Set<string>(extra);
  const dates = new Set<IsoDate>();
  walk(
    x,
    (n, { col, unit }) => {
      values.add(String(n));
      if (col && unit) {
        values.add(formatValue(col, unit, n));
        values.add(formatAmount(col, unit, n));
      }
    },
    (d) => dates.add(d),
  );
  return { values: [...values], dates: [...dates] };
}

export function citableFromEngine(r: EngineResult): Citable {
  const { values, dates } = displayValues(r.result, [r.summary]);
  const kind: Maturity = RELATIONAL.includes(r.method) ? "association" : r.method === "backtest" ? "forecast" : "calculated";
  return { id: r.id, values, kind, dates };
}

/**
 * A data tool's result. `columns` gives the unit of each day-table column, so a day table's
 * values can be quoted as displayed; `kind` is what the data is (device estimates stay so).
 */
export function citableFromTool(id: string, result: unknown, o: { kind?: Maturity; units?: Record<string, CanonicalUnit> } = {}): Citable {
  const extra: string[] = [];
  // A day table: { dates, columns: { col: number[] } }
  const t = result as { columns?: Record<string, unknown> } | null;
  if (o.units && t && typeof t === "object" && t.columns && typeof t.columns === "object") {
    for (const [col, vals] of Object.entries(t.columns)) {
      const unit = o.units[col];
      if (!unit || !Array.isArray(vals)) continue;
      for (const v of vals) if (typeof v === "number" && Number.isFinite(v)) extra.push(formatValue(col, unit, v));
    }
  }
  const { values, dates } = displayValues(result, extra);
  return { id, values, kind: o.kind ?? "calculated", dates };
}
