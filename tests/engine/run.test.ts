/**
 * The engine entry point on a realistic frame: every method returns its contract shape with
 * default parameters (or the few each needs), reports progress, stamps a version, is deterministic, and turns bad
 * parameters into the contract's error codes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { EngineMethod } from "@/contracts/clients";
import type { CoreError, WorkoutSummary } from "@/contracts/types";
import type { DayFrame } from "@/engine/frame";
import { ENGINE_METHOD_NAMES, engineVersions, runEngine, type EngineContext } from "@/engine/run";
import { isoDate } from "@/util/tz";
import { check, ENGINE_PARAMS, ENGINE_SHAPES } from "../contracts/shapes";
import { presetFrame } from "./preset-frame";

let frame: DayFrame;
let workouts: WorkoutSummary[];
let ctx: EngineContext;

beforeAll(async () => {
  ({ frame, workouts } = await presetFrame("patterns"));
  ctx = { workouts, zone: "Europe/London", baselineDays: 60 };
}, 120_000);

function errorOf(f: () => unknown): CoreError {
  try {
    f();
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected an error");
}

/** Paths of non-finite numbers anywhere in a result (they would turn into null in JSON). */
function nonFinite(x: unknown, path = "$"): string[] {
  if (typeof x === "number") return Number.isFinite(x) ? [] : [path];
  if (Array.isArray(x)) return x.flatMap((v, i) => nonFinite(v, `${path}[${i}]`));
  if (x && typeof x === "object") return Object.entries(x).flatMap(([k, v]) => nonFinite(v, `${path}.${k}`));
  return [];
}

describe("runEngine", () => {
  it("lists the 15 contract methods, each with a version stamp", () => {
    expect([...ENGINE_METHOD_NAMES].sort()).toEqual(Object.keys(ENGINE_SHAPES).sort());
    const v = engineVersions();
    for (const m of ENGINE_METHOD_NAMES) expect(v[m]).toMatch(/^[a-z0-9-]+@\d+$/);
  });

  it("every method returns its contract shape with default parameters", () => {
    for (const method of ENGINE_METHOD_NAMES) {
      const steps: string[] = [];
      const r = runEngine(frame, method, ENGINE_PARAMS[method] ?? {}, { ...ctx, onProgress: (s) => steps.push(s) });
      expect(r.method).toBe(method);
      expect(r.version).toBe(engineVersions()[method]);
      expect(check(r.result, ENGINE_SHAPES[method]), method).toEqual([]);
      expect(nonFinite(r.result), method).toEqual([]);
      expect(r.summary, method).toMatch(/^[A-Z0-9].*\.$/s);
      expect(r.summary, method).not.toMatch(/NaN|undefined|Infinity|\[object/);
      expect(steps.length, method).toBeGreaterThanOrEqual(2);
      expect(r.days, method).toBeGreaterThan(0);
    }
  });

  it("is deterministic: the same call gives the same output, bootstraps included", () => {
    for (const method of ENGINE_METHOD_NAMES) {
      const a = runEngine(frame, method, ENGINE_PARAMS[method] ?? {}, ctx);
      const b = runEngine(frame, method, ENGINE_PARAMS[method] ?? {}, ctx);
      expect(JSON.stringify(b), method).toBe(JSON.stringify(a));
    }
  });

  it("parameter order does not change a seeded result", () => {
    const a = runEngine(frame, "matched_days", { exposure: "alcohol", outcome: "hrv.night" });
    const b = runEngine(frame, "matched_days", { outcome: "hrv.night", exposure: "alcohol" });
    expect(JSON.stringify(b.result)).toBe(JSON.stringify(a.result));
  });

  it("compares workouts when it is given the workout list, and says so when it is not", () => {
    const r = runEngine(frame, "lookalikes", { kind: "workout" }, ctx);
    expect(r.result.target.kind).toBe("workout");
    expect(r.result.matches.length).toBeGreaterThan(0);
    for (const m of r.result.matches) {
      expect(m.similarity).toBeGreaterThanOrEqual(0);
      expect(m.similarity).toBeLessThanOrEqual(1);
    }
    const sims = r.result.matches.map((m) => m.similarity);
    expect([...sims].sort((x, y) => y - x)).toEqual(sims);
    expect(errorOf(() => runEngine(frame, "lookalikes", { kind: "workout" })).code).toBe("not_found");
  });

  it("analogues only look at days that were already in the past", () => {
    const target = isoDate(frame.firstDay + 150);
    const r = runEngine(frame, "analogues", { target, k: 10 });
    for (const a of r.result.analogues) expect(a.date < target).toBe(true);
  });

  it("baseline respects the context's default length and the days parameter", () => {
    const d60 = runEngine(frame, "baseline", {}, ctx).result;
    const d28 = runEngine(frame, "baseline", { days: 28 }, ctx).result;
    const d90 = runEngine(frame, "baseline", {}, { ...ctx, baselineDays: 90 }).result;
    const span = (w: { from: string; to: string }) => Math.round((Date.parse(w.to) - Date.parse(w.from)) / 86_400_000) + 1;
    expect(span(d60.window)).toBe(60);
    expect(span(d28.window)).toBe(28);
    expect(span(d90.window)).toBe(90);
  });

  it("turns bad parameters into invalid_query and missing data into not_found", () => {
    const last = isoDate(frame.firstDay + frame.dates.length - 1);
    const cases: [EngineMethod | string, unknown, string][] = [
      ["no_such_method", {}, "invalid_query"],
      ["changepoints", { metric: "no.such.column" }, "invalid_query"],
      ["changepoints", { from: last, to: isoDate(frame.firstDay) }, "invalid_query"],
      ["changepoints", { from: "2020-01-01", to: "2020-02-01" }, "not_found"],
      ["changepoints", { from: "2026-02-30" }, "invalid_query"],
      ["changepoints", { maxChanges: 0 }, "invalid_query"],
      ["changepoints", { colour: "red" }, "invalid_query"],
      ["changepoints", "hr.resting", "invalid_query"],
      ["baseline", { days: 45 }, "invalid_query"],
      ["baseline", { to: "2020-01-01" }, "not_found"],
      ["trend", { metric: 7 }, "invalid_query"],
      ["lag_scan", { maxLag: 99 }, "invalid_query"],
      ["lag_scan", { x: "steps", y: "nope" }, "invalid_query"],
      ["matched_days", { exposure: "nope" }, "invalid_query"],
      ["matched_days", { matchOn: ["nope"] }, "invalid_query"],
      ["robustness", { claim: "coffee_sleep" }, "invalid_query"],
      ["counterexamples", { claim: "coffee_sleep" }, "invalid_query"],
      ["cohort_count", { where: [{ column: "nope", op: ">", value: 1 }] }, "invalid_query"],
      ["cohort_count", { weekdays: [7] }, "invalid_query"],
      ["decompose_change", { before: { from: last, to: isoDate(frame.firstDay) } }, "invalid_query"],
      ["pattern_search", { query: { from: last, to: last } }, "invalid_query"],
      ["response_curve", { bins: 1 }, "invalid_query"],
      ["backtest", { horizonDays: 0 }, "invalid_query"],
      ["analogues", { target: "2019-01-01" }, "not_found"],
      ["lookalikes", { kind: "week" }, "invalid_query"],
    ];
    for (const [method, params, code] of cases) {
      const e = errorOf(() => runEngine(frame, method as EngineMethod, params, ctx));
      expect(e.code, `${method} ${JSON.stringify(params)}: ${e.message}`).toBe(code);
      expect(typeof e.message).toBe("string");
      expect(e.message.length).toBeGreaterThan(10);
    }
  });

  it("an empty day table is reported as no_snapshot", () => {
    const empty: DayFrame = { ...frame, dates: [], columns: {} };
    expect(errorOf(() => runEngine(empty, "baseline", {})).code).toBe("no_snapshot");
  });
});
