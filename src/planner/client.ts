/**
 * The planner service behind `MeridianCore.planner`, shared by the real core and the mock: the
 * usual week through the contract, the exact arithmetic and the scenario store. Errors are the
 * contract's (`invalid_query`, `not_found`, `no_snapshot`).
 */
import type { MeridianCore, PlannerClient } from "../contracts";
import type { VaultFs } from "../store/fs";
import { coreError, isCoreError } from "../util/errors";
import { isValidZone } from "../util/tz";
import { planArithmetic } from "./arithmetic";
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
  };
}
