/**
 * The engine's entry point: `runEngine(frame, method, params, ctx)` validates the parameters,
 * runs one of the engine methods on the day frame, reports progress steps through
 * `ctx.onProgress`, and returns the typed result, a one-sentence summary and the method's
 * version stamp. Synchronous and deterministic: the same frame, method, parameters and context
 * give the same output, bootstrap included. Runs in the engine worker and under Node.
 *
 * Errors are thrown as `CoreError` objects: invalid_query for bad parameters (unknown column,
 * from after to, a value out of range), not_found when the window has too little data.
 */
import type { EngineResultMap } from "../contracts/engine";
import type { EngineMethod } from "../contracts/clients";
import { EngineData, engineError, type EngineContext } from "./data";
import type { DayFrame } from "./frame";
import type { MethodDef } from "./methods/common";
import { backtest } from "./methods/backtest";
import { baseline } from "./methods/baseline";
import { changepoints } from "./methods/changepoints";
import { cohortCount } from "./methods/cohort";
import { compareDays } from "./methods/comparedays";
import { counterexamples } from "./methods/counterexamples";
import { decomposeChange } from "./methods/decompose";
import { competingExplanations } from "./methods/explanations";
import { lagScan } from "./methods/lagscan";
import { matchedDays } from "./methods/matched";
import { overlap } from "./methods/overlap";
import { patternSearch } from "./methods/patternsearch";
import { relationshipMap } from "./methods/relationships";
import { relate } from "./methods/relate";
import { responseCurve } from "./methods/responsecurve";
import { robustness } from "./methods/robustness";
import { analogues, lookalikes } from "./methods/similar";
import { subgroups } from "./methods/subgroups";
import { trend } from "./methods/trend";
import { withinBetween } from "./methods/withinbetween";

export type { EngineContext } from "./data";

type Registry = { [M in EngineMethod]: MethodDef<EngineResultMap[M]> };

const METHODS: Registry = {
  baseline,
  trend,
  changepoints,
  cohort_count: cohortCount,
  decompose_change: decomposeChange,
  lag_scan: lagScan,
  matched_days: matchedDays,
  within_between: withinBetween,
  robustness,
  counterexamples,
  response_curve: responseCurve,
  pattern_search: patternSearch,
  backtest,
  analogues,
  lookalikes,
  relationship_map: relationshipMap,
  subgroups,
  overlap,
  competing_explanations: competingExplanations,
  compare_days: compareDays,
  relate,
};

export const ENGINE_METHOD_NAMES: EngineMethod[] = [
  "matched_days",
  "analogues",
  "lag_scan",
  "changepoints",
  "decompose_change",
  "within_between",
  "robustness",
  "counterexamples",
  "response_curve",
  "pattern_search",
  "cohort_count",
  "backtest",
  "baseline",
  "trend",
  "lookalikes",
  "relationship_map",
  "subgroups",
  "overlap",
  "competing_explanations",
  "compare_days",
  "relate",
];

export interface EngineOutput<M extends EngineMethod = EngineMethod> {
  method: M;
  version: string;
  result: EngineResultMap[M];
  summary: string;
  /** Distinct days or nights the result rests on. */
  days: number;
}

/** Version stamp of every method. */
export function engineVersions(): Record<EngineMethod, string> {
  const out = {} as Record<EngineMethod, string>;
  for (const m of ENGINE_METHOD_NAMES) out[m] = METHODS[m].version;
  return out;
}

export function runEngine<M extends EngineMethod>(frame: DayFrame, method: M, params: unknown = {}, ctx: EngineContext = {}): EngineOutput<M> {
  if (!ENGINE_METHOD_NAMES.includes(method)) throw engineError("invalid_query", `Unknown engine method ${String(method)}.`);
  const def = METHODS[method] as MethodDef<EngineResultMap[M]>;
  const data = new EngineData(frame, ctx);
  const step = (s: string) => ctx.onProgress?.(s);
  const out = def.run(data, params, step);
  return { method, version: def.version, result: out.result, summary: out.summary, days: out.days };
}
