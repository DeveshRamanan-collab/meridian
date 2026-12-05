/**
 * The planner service behind `MeridianCore.planner`, shared by the real core and the mock: the
 * usual week through the contract, the exact arithmetic, the scenario store, and the history and
 * forecast panels. Errors are the
 * contract's (`invalid_query`, `not_found`, `no_snapshot`).
 */
import type { MeridianCore, PlanForecast, PlanHistory, PlannerClient, PlanQuery, PlanVersions, SavedPlan } from "../contracts";
import type { VaultFs } from "../store/fs";
import { coreError, isCoreError } from "../util/errors";
import { isValidZone } from "../util/tz";
import { planArithmetic } from "./arithmetic";
import { loadActualWeek, planVersusActual } from "./actual";
import { CalendarRuleStore, calendarWeek, checkCalendarRules } from "./calendar";
import { comparePlans } from "./compare";
import { FORECAST_VERSION, planForecast } from "./forecast";
import { loadPlanData, planHistory, type PlanData } from "./history";
import { frontier } from "./frontier";
import { minimumChange } from "./solver";
import { substitute } from "./substitute";
import { newSavedId, PLANNER_VERSION, SavedPlanStore } from "./saved";
import { PlanStore } from "./store";
import { usualWeekVia } from "./usual";

export interface PlannerDeps {
  /** The core the planner reads history through (called lazily, so the core may be built after). */
  core: () => Pick<MeridianCore, "vault" | "query" | "logs">;
  fs: VaultFs;
  now: () => number;
  /** The code's own stamps; a test passes others to act out a model update. */
  versions?: Partial<Pick<PlanVersions, "planner" | "forecast">>;
}

const asInvalid = (e: unknown) => (isCoreError(e) ? e : coreError("invalid_query", e instanceof Error ? e.message : String(e)));

export function plannerClient(d: PlannerDeps): PlannerClient {
  const store = new PlanStore(d.fs, d.now);
  const saved = new SavedPlanStore(d.fs);
  const calendarRules = new CalendarRuleStore(d.fs);
  const code = { planner: d.versions?.planner ?? PLANNER_VERSION, forecast: d.versions?.forecast ?? FORECAST_VERSION };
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
    compare: async (q) => {
      const z = q?.zone ?? (await zone());
      if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
      try {
        return comparePlans({ week: q.week, zone: z, plans: q.plans, constraints: q.constraints, pinned: q.pinned });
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
    saveForWeek: async (q) => {
      if (!q || typeof q !== "object") throw coreError("invalid_query", "A save needs the scenario's id.");
      const s = await store.get(q.id);
      let arithmetic;
      try {
        arithmetic = planArithmetic({ week: s.week, zone: s.zone, blocks: s.blocks, base: s.baseBlocks, constraints: s.constraints });
      } catch (e) {
        throw asInvalid(e);
      }
      // the panels as they were shown: read from the snapshot they were shown from
      let history: PlanHistory | null = null;
      let forecast: PlanForecast | null = null;
      let withheld: string | null = null;
      try {
        const p = await prepare({ week: s.week, blocks: s.blocks, base: s.baseBlocks, zone: s.zone, snapshot: q.snapshot });
        history = p.history;
        try {
          forecast = planForecast(p.data, p.query, p.history);
        } catch (e) {
          throw asInvalid(e);
        }
      } catch (e) {
        if (!(isCoreError(e) && e.code === "no_snapshot" && q.snapshot === undefined)) throw e;
        withheld = "there was no import yet, so no history or forecast was shown.";
      }
      const snapshot = history?.snapshot ?? null;
      const info = snapshot ? (await d.core().vault.info()).snapshots.find((x) => x.id === snapshot) : undefined;
      const plan: SavedPlan = {
        id: newSavedId(),
        scenarioId: s.id,
        savedAt: d.now(),
        title: s.title,
        week: s.week,
        zone: s.zone,
        blocks: s.blocks,
        baseBlocks: s.baseBlocks,
        constraints: s.constraints,
        priorities: s.priorities,
        arithmetic,
        history,
        forecast,
        withheld,
        versions: { snapshot, data: info ? { ...info.versions } : null, ...code },
      };
      await saved.write(plan);
      await store.markSaved(s.id, { id: plan.id, at: plan.savedAt });
      return plan;
    },
    savedPlans: (q) => saved.list(q ?? {}),
    savedPlan: (id) => saved.get(id),
    versusActual: async (q) => {
      if (!q || typeof q !== "object") throw coreError("invalid_query", "Plan versus actual needs a saved plan's id.");
      const p = await saved.get(q.saved);
      return planVersusActual(p, await loadActualWeek(d.core(), { week: p.week, zone: p.zone, snapshot: q.snapshot }), code);
    },
    calendarRules: () => calendarRules.get(),
    setCalendarRules: async (rules) => {
      const problem = checkCalendarRules(rules);
      if (problem) throw coreError("invalid_query", problem);
      return calendarRules.set(rules);
    },
    calendarWeek: async (q) => {
      if (!q || typeof q !== "object") throw coreError("invalid_query", "A calendar query must be an object.");
      const z = q.zone ?? (await zone());
      if (!isValidZone(z)) throw coreError("invalid_query", `"${String(z)}" is not a time zone.`);
      const rules = await calendarRules.get();
      try {
        return calendarWeek({ week: q.week, zone: z, source: q.source, rules, keepTitles: q.keepTitles });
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
