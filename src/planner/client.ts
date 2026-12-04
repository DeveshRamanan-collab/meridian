/**
 * The planner service behind `MeridianCore.planner`, shared by the real core and the mock: the
 * usual week through the contract, the exact arithmetic, the scenario store, and the history and
 * forecast panels. Errors are the
 * contract's (`invalid_query`, `not_found`, `no_snapshot`).
 */
import type { MeridianCore, PlannerClient, PlanQuery } from "../contracts";
import type { VaultFs } from "../store/fs";
import { coreError, isCoreError } from "../util/errors";
import { isValidZone } from "../util/tz";
import { planArithmetic } from "./arithmetic";
import { planForecast } from "./forecast";
import { loadPlanData, planHistory, type PlanData } from "./history";
import { frontier } from "./frontier";
import { minimumChange } from "./solver";
import { substitute } from "./substitute";
import { PlanStore } from "./store";
import { usualWeekVia } from "./usual";

export interface PlannerDeps {
  /** The core the planner reads history through (called lazily, so the core may be built after). */
  core: () => Pick<MeridianCore, "vault" | "query" | "logs">;
  fs: VaultFs;
  now: () => number;
}

const asInvalid = (e: unknown) => (isCoreError(e) ? e : coreError("invalid_query", e instanceof Error ? e.message : String(e)));

export function plannerClient(d: PlannerDeps): PlannerClient {
  const store = new PlanStore(d.fs, d.now);
  const zone = async () => (await d.core().vault.settings()).displayZone;
  // history read for the newest query, kept until the snapshot, the zone or your ratings change
  let cached: PlanData | null = null;
  const prepare = async (q: PlanQuery) => {
    if (!q || typeof q !== "object") throw coreError("invalid_query", "A plan query must be an object.");
    const z = q.zone ?? (await zone());
    if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
    const data = await loadPlanData(d.core(), { snapshot: q.snapshot }, cached);
    if (q.snapshot === undefined) cached = data;
    try {
      const query = { ...q, zone: z };
      return { data, query, history: planHistory(data, query) };
    } catch (e) {
      throw asInvalid(e);
    }
  };
  return {
    usualWeek: (week, o) => usualWeekVia(d.core(), week, o ?? {}),
    arithmetic: async (q) => {
      const z = q.zone ?? (await zone());
      if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
      try {
        return planArithmetic({ week: q.week, zone: z, blocks: q.blocks, base: q.base, constraints: q.constraints });
      } catch (e) {
        throw asInvalid(e);
      }
    },
    scenarios: () => store.list(),
    scenario: (id) => store.get(id),
    save: async (s) => {
      if (s?.zone !== undefined && !isValidZone(s.zone)) throw coreError("invalid_query", `"${String(s.zone)}" is not a time zone.`);
      return store.save(s, await zone());
    },
    archive: (id) => store.archive(id),
    minimumChange: async (q) => {
      const z = q?.zone ?? (await zone());
      if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
      try {
        return minimumChange({ week: q.week, zone: z, blocks: q.blocks, goal: q.goal, constraints: q.constraints });
      } catch (e) {
        throw asInvalid(e);
      }
    },
    substitute: async (q) => {
      const z = q?.zone ?? (await zone());
      if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
      try {
        return substitute({ week: q.week, zone: z, blocks: q.blocks, add: q.add, constraints: q.constraints });
      } catch (e) {
        throw asInvalid(e);
      }
    },
    frontier: async (q) => {
      const z = q?.zone ?? (await zone());
      if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
      try {
        return frontier({ week: q.week, zone: z, blocks: q.blocks, priorities: q.priorities, constraints: q.constraints });
      } catch (e) {
        throw asInvalid(e);
      }
    },
    history: async (q) => (await prepare(q)).history,
    forecast: async (q) => {
      const { data, query, history } = await prepare(q);
      try {
        return planForecast(data, query, history);
      } catch (e) {
        throw asInvalid(e);
      }
    },
  };
}
