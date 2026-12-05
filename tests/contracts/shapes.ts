/**
 * Runtime shape checks for contract results: a small structural validator, so the suite can
 * check what a core actually returns (typed arrays, nullables, nested lists) rather than trusting
 * the TypeScript types. Specs are plain objects; `check()` returns a list of problems.
 */
import type { EngineMethod } from "@/contracts/clients";

export type Spec =
  | "number"
  | "finite"
  | "string"
  | "boolean"
  | "date" // YYYY-MM-DD
  | "any"
  | { nullable: Spec }
  | { optional: Spec }
  | { array: Spec }
  | { typed: "Float64Array" | "Float32Array" | "Uint32Array" | "Uint16Array" | "Uint8Array" }
  | { oneOf: (string | number | boolean | null)[] }
  | { record: Spec }
  | { [key: string]: Spec };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function check(value: unknown, spec: Spec, path = "$"): string[] {
  const out: string[] = [];
  const fail = (msg: string) => out.push(`${path}: ${msg}`);
  if (typeof spec === "string") {
    switch (spec) {
      case "number":
        if (typeof value !== "number") fail(`expected number, got ${typeof value}`);
        break;
      case "finite":
        if (typeof value !== "number" || !Number.isFinite(value)) fail(`expected a finite number, got ${String(value)}`);
        break;
      case "string":
        if (typeof value !== "string") fail(`expected string, got ${typeof value}`);
        break;
      case "boolean":
        if (typeof value !== "boolean") fail(`expected boolean, got ${typeof value}`);
        break;
      case "date":
        if (typeof value !== "string" || !DATE.test(value)) fail(`expected YYYY-MM-DD, got ${String(value)}`);
        break;
      case "any":
        break;
    }
    return out;
  }
  if ("nullable" in spec && Object.keys(spec).length === 1) {
    return value === null ? out : check(value, spec.nullable as Spec, path);
  }
  if ("optional" in spec && Object.keys(spec).length === 1) {
    return value === undefined ? out : check(value, spec.optional as Spec, path);
  }
  if ("array" in spec && Object.keys(spec).length === 1) {
    if (!Array.isArray(value)) return [`${path}: expected array, got ${typeof value}`];
    value.forEach((v, i) => out.push(...check(v, spec.array as Spec, `${path}[${i}]`)));
    return out;
  }
  if ("typed" in spec && Object.keys(spec).length === 1) {
    const name = spec.typed as string;
    if (!value || (value as object).constructor?.name !== name) fail(`expected ${name}, got ${(value as object | null)?.constructor?.name ?? String(value)}`);
    return out;
  }
  if ("oneOf" in spec && Object.keys(spec).length === 1) {
    if (!(spec.oneOf as unknown[]).includes(value)) fail(`expected one of ${JSON.stringify(spec.oneOf)}, got ${JSON.stringify(value)}`);
    return out;
  }
  if ("record" in spec && Object.keys(spec).length === 1) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path}: expected object`];
    for (const [k, v] of Object.entries(value)) out.push(...check(v, spec.record as Spec, `${path}.${k}`));
    return out;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path}: expected object, got ${Array.isArray(value) ? "array" : typeof value}`];
  for (const [k, s] of Object.entries(spec as Record<string, Spec>)) out.push(...check((value as Record<string, unknown>)[k], s, `${path}.${k}`));
  return out;
}

const num = "finite" as const;
const nnum = { nullable: "finite" } as const;
const interval: Spec = { estimate: num, low: "number", high: "number", level: num };
const maturity: Spec = { oneOf: ["recorded_event", "device_estimate", "exact_arithmetic", "calculated", "association", "experiment_result", "forecast"] };

const RELATIONSHIP_MATCHED: Spec = {
  exposure: "string",
  comparison: "string",
  exposedDays: num,
  comparisonDays: num,
  matchedDays: num,
  pairs: { array: { treated: "date", control: "date", distance: num, xTreated: num, xControl: num, yTreated: num, yControl: num } },
  difference: { ...(interval as object), unit: "string" } as Spec,
  against: num,
  of: num,
  supports: "boolean",
  counterexample: { nullable: { treated: "date", control: "date", yTreated: num, yControl: num, why: "string" } },
  influence: { nullable: { week: "date", estimateAll: num, estimateWithout: num, driven: "boolean" } },
};
const MATCHED_DETAIL: Spec = {
  ...(RELATIONSHIP_MATCHED as object),
  unmatched: { array: { date: "date", reason: "string" } },
  balance: { array: { covariate: "string", treatedMean: "number", controlMean: "number", smdBefore: "number", smdAfter: "number" } },
  opposite: { array: { treated: "date", control: "date", yTreated: num, yControl: num, coverage: num, why: "string" } },
} as Spec;
const HOLDOUT: Spec = { nullable: { from: "date", to: "date", weeks: num, days: num, rho: num, pOneSided: num, level: num, look: num } };
const EDGE: Spec = {
  key: "string",
  variable: "string",
  x: "string",
  y: "string",
  lag: num,
  rho: num,
  low: num,
  high: num,
  p: num,
  q: num,
  n: num,
  nEff: num,
  matched: RELATIONSHIP_MATCHED,
  status: { oneOf: ["exploratory", "replicated"] },
  found: { from: "date", to: "date", weeks: num },
  holdout: HOLDOUT,
  promotion: "string",
  words: "string",
};
const COLUMN_REF: Spec = { column: "string", label: "string", unit: "string" };

/** Parameters for methods that need some (the rest run with none); columns both cores have. */
export const ENGINE_PARAMS: Partial<Record<EngineMethod, Record<string, unknown>>> = {
  compare_days: {
    measure: { column: "hrv.night", offset: 1, stat: "mean" },
    groups: [
      { label: "Workout days", where: [{ column: "workout.min", op: ">", value: 0 }] },
      { label: "Other days", where: [], otherwise: true },
    ],
    matched: true,
  },
  relate: { x: "workout.min", y: "hrv.night", maxLag: 3 },
};

/** One spec per engine method, matching src/contracts/engine.ts. */
export const ENGINE_SHAPES: Record<EngineMethod, Spec> = {
  matched_days: {
    exposure: "string",
    exposureRule: "string",
    outcome: "string",
    unit: "string",
    treatedDays: num,
    controlDays: num,
    pairs: { array: { treated: "date", control: "date", distance: num, outcomeTreated: num, outcomeControl: num } },
    balance: { array: { covariate: "string", treatedMean: "number", controlMean: "number", smdBefore: "number", smdAfter: "number" } },
    effect: { ...(interval as object), unit: "string" } as Spec,
    maturity: { oneOf: ["association"] },
  },
  analogues: {
    target: "date",
    features: { array: "string" },
    analogues: { array: { date: "date", distance: num, features: { record: nnum }, next: { record: nnum } } },
    outlook: { array: { column: "string", median: nnum, low: nnum, high: nnum } },
  },
  lag_scan: {
    x: "string",
    y: "string",
    lags: { array: { lag: num, rho: num, p: num, q: num, n: num, nEff: num, low: num, high: num } },
    best: { nullable: { lag: num, rho: num, q: num } },
    maturity: { oneOf: ["association"] },
  },
  changepoints: {
    metric: "string",
    unit: "string",
    method: "string",
    changepoints: { array: { date: "date", probability: num, before: num, after: num, delta: num, interval: { from: "date", to: "date", level: num } } },
    segments: { array: { from: "date", to: "date", median: num, days: num } },
  },
  decompose_change: {
    metric: "string",
    unit: "string",
    before: { from: "date", to: "date", value: "number", days: num },
    after: { from: "date", to: "date", value: "number", days: num },
    total: "number",
    parts: { array: { factor: "string", label: "string", contribution: "number", share: "number" } },
    residual: "number",
    maturity: { oneOf: ["exact_arithmetic", "calculated"] },
  },
  within_between: { x: "string", y: "string", within: interval, between: interval, days: num, weeks: num, maturity: { oneOf: ["association"] } },
  robustness: {
    claim: "string",
    specifications: { array: { choices: { record: "string" }, estimate: num, low: num, high: num, agrees: "boolean", n: num } },
    agreeShare: num,
    verdict: { oneOf: ["robust", "fragile", "reversed"] },
  },
  counterexamples: {
    claim: "string",
    examples: { array: { date: "date", coverage: num, values: { record: nnum }, why: "string" } },
    against: num,
    of: num,
    influence: { nullable: { week: "date", estimateAll: num, estimateWithout: num, driven: "boolean" } },
  },
  response_curve: {
    x: "string",
    y: "string",
    points: { array: { x: num, y: num, low: num, high: num, n: num } },
    shape: { oneOf: ["monotone_up", "monotone_down", "threshold", "u_shaped", "flat"] },
    maturity: { oneOf: ["association"] },
    curve: { array: { x: num, y: num, low: num, high: num } },
    range: { min: num, max: num },
    rug: { array: { x: num, n: num } },
    level: num,
    monotone: { oneOf: ["up", "down", "none"] },
  },
  pattern_search: {
    metric: "string",
    query: { from: "date", to: "date", values: { array: nnum } },
    matches: { array: { from: "date", to: "date", distance: num, values: { array: nnum } } },
  },
  cohort_count: { where: { array: "any" }, days: num, ofDays: num, dates: { array: "date" }, byWeekday: { array: num } },
  backtest: {
    target: "string",
    unit: "string",
    model: "string",
    baselineModel: "string",
    horizonDays: num,
    folds: num,
    mae: num,
    baselineMae: num,
    skill: num,
    coverage80: num,
    points: { array: { date: "date", predicted: num, low: num, high: num, actual: nnum } },
    maturity: { oneOf: ["forecast"] },
  },
  baseline: { metric: "string", unit: "string", window: { from: "date", to: "date" }, days: num, median: num, spread: num, low: num, high: num, threshold: num, rule: "string" },
  trend: { metric: "string", unit: "string", from: "date", to: "date", days: num, slopePerWeek: interval, mannKendall: { tau: num, p: num }, method: "string" },
  lookalikes: {
    target: { kind: { oneOf: ["night", "day", "workout"] }, id: "string" },
    features: { array: "string" },
    matches: { array: { id: "string", date: "date", similarity: num, features: { record: nnum } } },
  },
  relationship_map: {
    metric: "string",
    unit: "string",
    window: { from: "date", to: "date" },
    maxLag: num,
    family: "string",
    tests: num,
    fdr: num,
    nodes: {
      array: {
        variable: "string",
        label: "string",
        group: "string",
        days: num,
        strongest: { nullable: { x: "string", y: "string", lag: num, rho: num, q: num } },
        edge: { oneOf: ["none", "exploratory", "replicated"] },
      },
    },
    skipped: { array: { variable: "string", reason: "string" } },
    edges: { array: EDGE },
    unsupported: { array: { key: "string", x: "string", y: "string", lag: num, rho: num, q: num, difference: { nullable: { ...(interval as object), unit: "string" } as Spec }, reason: "string" } },
    replication: { fdr: num, level: num, minHoldoutWeeks: num, rule: "string" },
    maturity: { oneOf: ["association"] },
  },
  subgroups: {
    exposure: "string",
    exposureRule: "string",
    outcome: "string",
    unit: "string",
    overall: { ...(interval as object), p: num, exposedDays: num, unexposedDays: num, weeks: num } as Spec,
    splits: {
      array: {
        by: "string",
        rule: "string",
        cut: nnum,
        groups: {
          array: {
            label: "string",
            exposedDays: num,
            unexposedDays: num,
            weeks: num,
            exposedMean: nnum,
            unexposedMean: nnum,
            effect: { nullable: { estimate: num, low: num, high: num, level: num, p: num, q: num } },
            thin: "boolean",
          },
        },
        interaction: { nullable: { estimate: num, low: num, high: num, level: num, p: num, q: num, detected: "boolean" } },
        exploratory: "boolean",
        note: { nullable: "string" },
      },
    },
    tested: num,
    maturity: { oneOf: ["association"] },
  },
  overlap: {
    sets: { array: { label: "string", where: { array: "any" }, lag: num, days: num, dates: { array: "date" } } },
    outcome: { nullable: "string" },
    unit: "string",
    ofDays: num,
    intersections: {
      array: {
        members: { array: num },
        label: "string",
        days: num,
        dates: { array: "date" },
        outcome: { nullable: { days: num, mean: num, median: num, interval: { nullable: { low: num, high: num, level: num } } } },
        thin: "boolean",
      },
    },
    undetermined: { days: num, dates: { array: "date" } },
  },
  competing_explanations: {
    metric: "string",
    label: "string",
    unit: "string",
    before: { from: "date", to: "date", value: num, days: num },
    after: { from: "date", to: "date", value: num, days: num },
    total: num,
    reference: { from: "date", to: "date", days: num, weeks: num },
    explanations: {
      array: {
        id: "string",
        driver: "string",
        label: "string",
        rule: "string",
        kind: { oneOf: ["exposure", "measure"] },
        before: num,
        after: num,
        change: num,
        days: num,
        exposedDays: nnum,
        effect: { estimate: num, low: num, high: num, level: num },
        contribution: { estimate: num, low: num, high: num, level: num, p: num, q: num },
        share: num,
        role: { oneOf: ["accounts", "offsets", "unclear"] },
        matched: { nullable: { effect: { estimate: num, low: num, high: num, level: num }, contribution: { estimate: num, low: num, high: num, level: num }, pairs: num, exposedDays: num } },
        summary: "string",
      },
    },
    weekdayMix: { estimate: num, low: num, high: num, level: num },
    unexplained: { estimate: num, low: num, high: num, level: num },
    decomposition: { nullable: { total: num, parts: { array: { id: "string", factor: "string", label: "string", contribution: num, share: num } }, residual: num, maturity: { oneOf: ["exact_arithmetic", "calculated"] } } },
    skipped: { array: { driver: "string", why: "string" } },
    maturity: { oneOf: ["association"] },
  },
  compare_days: {
    measure: { ...(COLUMN_REF as object), offset: num, stat: { oneOf: ["mean", "median", "share_above"] }, cut: nnum } as Spec,
    groups: {
      array: {
        label: "string",
        days: num,
        missing: num,
        weeks: num,
        points: { array: { date: "date", read: "date", value: num } },
        value: { nullable: interval },
        thin: "boolean",
      },
    },
    difference: { nullable: { ...(interval as object), p: num } as Spec },
    matched: { nullable: MATCHED_DETAIL },
    maturity: { oneOf: ["exact_arithmetic", "association"] },
  },
  relate: {
    x: COLUMN_REF,
    y: COLUMN_REF,
    window: { from: "date", to: "date" },
    maxLag: num,
    verdict: { oneOf: ["goes_with", "goes_against", "no_clear_link"] },
    comparisons: { array: { x: "string", y: "string", lag: num, rho: num, low: num, high: num, p: num, q: num, n: num, nEff: num } },
    edges: { array: EDGE },
    focus: { x: "string", y: "string", lag: num, why: "string" },
    points: { array: { date: "date", x: num, y: num } },
    matched: { nullable: MATCHED_DETAIL },
    promotion: {
      status: { oneOf: ["none", "exploratory", "replicated"] },
      found: { nullable: { from: "date", to: "date", weeks: num } },
      holdout: HOLDOUT,
      family: { name: "string", tests: num, fdr: num },
      words: "string",
    },
    maturity: { oneOf: ["association"] },
  },
};

export const SERIES_SHAPE: Spec = {
  metric: "string",
  snapshot: "string",
  t0: num,
  step: { oneOf: [60, 300, 3600, 86400, 604800] },
  count: { typed: "Uint32Array" },
  sum: { typed: "Float64Array" },
  min: { typed: "Float64Array" },
  max: { typed: "Float64Array" },
  last: { typed: "Float64Array" },
  coverage: { typed: "Float32Array" },
  starts: { typed: "Float64Array" },
  unit: "string",
  maturity,
};

export const RAW_SHAPE: Spec = {
  metric: "string",
  snapshot: "string",
  t: { typed: "Float64Array" },
  dur: { typed: "Float32Array" },
  v: { typed: "Float64Array" },
  source: { typed: "Uint16Array" },
  sources: { array: "string" },
  kept: { typed: "Uint8Array" },
  share: { typed: "Float64Array" },
  nextCursor: { nullable: "string" },
};

export const FACT_SHAPE: Spec = {
  id: "string",
  label: "string",
  value: "string",
  raw: { nullable: "number" },
  unit: "string",
  kind: maturity,
  n: "any",
  coverage: { nullable: "number" },
  sources: { array: "string" },
  exclusions: { array: "string" },
  snapshot: "string",
  versions: { importer: "string", derive: "string" },
  receipt: "string",
  scope: "any",
};

export const SESSION_SHAPE: Spec = {
  id: "string",
  date: "date",
  kind: { oneOf: ["main", "nap", "split"] },
  start: num,
  end: num,
  inBedMin: nnum,
  asleepMin: nnum,
  stagesMin: { record: num },
  awakenings: num,
  wasoMin: nnum,
  efficiency: nnum,
  onsetClock: nnum,
  wakeClock: nnum,
  primarySource: "string",
  intervals: { array: { start: num, end: num, stage: { oneOf: ["in_bed", "asleep", "core", "deep", "rem", "awake"] }, source: "string" } },
};

export const RECEIPT_SHAPE: Spec = {
  importId: "string",
  snapshot: { nullable: "string" },
  previous: { nullable: "string" },
  outcome: { oneOf: ["published", "identical", "staged_for_review", "refused_incomplete", "failed", "cancelled"] },
  refusalReasons: { array: "string" },
  archiveDigest: "string",
  archiveName: "string",
  exportDate: { nullable: num },
  durationMs: num,
  mbPerSecond: num,
  recordsScanned: num,
  malformedSkipped: num,
  changes: { array: { id: "string", cls: "string", type: "string", count: num, range: { start: num, end: num }, sources: { array: "string" }, summary: "string", ambiguous: "boolean" } },
  newSources: { array: "string" },
  thinCoverageDays: { array: "date" },
  affectedDays: { nullable: { from: "date", to: "date", count: num } },
  versions: { importer: "string", derive: "string" },
  headline: "string",
};
