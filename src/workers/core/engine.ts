/**
 * The statistics engine behind the real core's `engine.run` (PLAN.md 19, NOTES S24). It runs
 * `runEngine` on the snapshot's day frame (the derived day table plus your log's columns: the
 * same frame the evidence system reads), with the last complete day, the baseline length, the
 * display zone and the snapshot's workouts as context. Each result is kept so its receipt
 * resolves (`r:engine:…`) and `reproduce` can recompute it from a fresh derivation.
 *
 * It runs in the core's worker. The slowest run on ten years of days takes about half a second
 * and holds the worker for that time; moving the engine to a worker of its own is a later step.
 */
import type { EngineClient, EngineMethod, EngineResult, Handle } from "../../contracts/clients";
import type { DayFrame } from "../../engine/frame";
import type { EvidenceReceipt, ReproduceResult, SnapshotId, WorkoutSummary } from "../../contracts/types";
import { stableJson } from "../../engine/data";
import { ENGINE_METHOD_NAMES, runEngine } from "../../engine/run";
import { METHOD_WORDS } from "../../engine/words";
import * as Q from "../../derive/query";
import { coreError } from "../../util/errors";
import { createHandle } from "../../util/handle";
import { hash32 } from "../../util/random";
import { isoDate, localDayOf } from "../../util/tz";
import type { EngineContext } from "./meridian";

/** What the engine needs of one snapshot. */
export interface EngineInput {
  frame: DayFrame;
  zone: string;
  /** The export instant: the last complete day is the day before it. */
  end: number;
  versions: { importer: string; derive: string };
  workouts: WorkoutSummary[];
}

/** Engine results as evidence: the core routes `r:engine:` receipts here. */
export interface EngineReceipts {
  has(id: string): boolean;
  receipt(id: string): EvidenceReceipt;
  /** Runs the method again on `fresh` (a new derivation of the result's snapshot) and compares. */
  reproduce(id: string, fresh: (snapshot: SnapshotId) => Promise<EngineInput>): Promise<ReproduceResult>;
}

interface Stored {
  result: EngineResult;
  params: Record<string, unknown>;
  days: number;
  versions: { importer: string; derive: string };
  baselineDays: 28 | 60 | 90;
}

const MAX_STORED = 500;

export const ENGINE_RECEIPT_PREFIX = "r:engine:";

/** Builds the engine's input for a snapshot from the core's cached evidence and derivation. */
export async function engineInput(ctx: EngineContext, id: SnapshotId): Promise<EngineInput> {
  const ev = await ctx.evidence(id);
  const d = await ctx.derived(id);
  return {
    frame: ev.input.frame,
    zone: ev.input.zone,
    end: ev.input.end,
    versions: ev.input.versions,
    workouts: Q.workouts(d, { range: { start: -Infinity, end: Infinity } }),
  };
}

export function realEngine(ctx: EngineContext): EngineClient & EngineReceipts {
  const stored = new Map<string, Stored>();
  let seq = 0;

  const compute = (method: EngineMethod, params: Record<string, unknown>, snapshot: SnapshotId, input: EngineInput, baselineDays: 28 | 60 | 90, onStep?: (s: string) => void) => {
    const lastDay = isoDate(localDayOf(input.zone, input.end) - 1);
    return runEngine(input.frame, method, params, { lastDay, baselineDays, workouts: input.workouts, zone: input.zone, onProgress: onStep });
  };

  const run = <T>(method: EngineMethod, params: Record<string, unknown>, opts?: { snapshot?: SnapshotId }): Handle<EngineResult<T>, { step: string }> =>
    createHandle<EngineResult<T>, { step: string }>(`engine:${String(method)}:${++seq}`, async ({ emit, cancelled, signalCancelled }) => {
      if (!ENGINE_METHOD_NAMES.includes(method)) throw coreError("invalid_query", `Unknown engine method ${String(method)}.`);
      if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) throw coreError("invalid_query", "params must be an object.");
      const p = structuredClone(params ?? {});
      const snapshot = await ctx.snapshotFor(opts?.snapshot);
      emit({ step: "Reading the day table" });
      const input = await engineInput(ctx, snapshot);
      if (cancelled()) throw signalCancelled();
      const baselineDays = ctx.settings().baselineDays;
      const out = compute(method, p, snapshot, input, baselineDays, (step) => emit({ step }));
      if (cancelled()) throw signalCancelled();
      const id = `${ENGINE_RECEIPT_PREFIX}${method}:${hash32(`${method}|${stableJson(p)}|${snapshot}|${baselineDays}|${ctx.logsVersion()}`).toString(16).padStart(8, "0")}`;
      const result: EngineResult = { id, method, snapshot, version: out.version, result: out.result, summary: out.summary };
      stored.delete(id);
      stored.set(id, { result, params: p, days: out.days, versions: input.versions, baselineDays });
      while (stored.size > MAX_STORED) stored.delete(stored.keys().next().value as string);
      return structuredClone(result) as EngineResult<T>;
    });

  const get = (id: string): Stored => {
    const s = stored.get(id);
    if (!s) throw coreError("not_found", `No engine result ${id}. Engine receipts exist once the method has run in this session.`);
    return s;
  };

  return {
    run,
    has: (id) => stored.has(id),
    receipt(id) {
      const s = get(id);
      const r = s.result;
      return {
        id,
        title: `${labelMethod(r.method)}: ${r.summary}`,
        formulaWords: METHOD_WORDS[r.method],
        sources: [{ label: "Day table", records: s.days }],
        recordCount: s.days,
        distinctDays: s.days,
        coverageByDay: [],
        exclusions: [],
        snapshot: r.snapshot,
        versions: { ...s.versions, method: r.version },
        query: { method: r.method, params: structuredClone(s.params), baselineDays: s.baselineDays },
      };
    },
    async reproduce(id, fresh) {
      const s = get(id);
      const r = s.result;
      const again = compute(r.method, s.params, r.snapshot, await fresh(r.snapshot), s.baselineDays);
      return { receipt: id, identical: stableJson(r.result) === stableJson(again.result), before: r.summary, after: again.summary };
    },
  };
}

function labelMethod(m: EngineMethod): string {
  const s = m.replace(/_/g, " ");
  return s[0]!.toUpperCase() + s.slice(1);
}
