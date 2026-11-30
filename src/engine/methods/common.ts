/** Shapes shared by the method modules. */
import type { EngineData } from "../data";

export type Step = (step: string) => void;

export interface MethodOutput<R> {
  result: R;
  /** One plain sentence. */
  summary: string;
  /** Distinct days or nights the result rests on (for the receipt). */
  days: number;
}

export interface MethodDef<R> {
  /** Method version stamp, e.g. "changepoints-bocpd@1". */
  version: string;
  run(data: EngineData, params: unknown, step: Step): MethodOutput<R>;
}
