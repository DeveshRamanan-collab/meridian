/**
 * Saved plans (PLAN.md 21.6, A59): "Save for next week" freezes a scenario with its arithmetic,
 * the history and forecast panels as they were shown, and every version stamp. Each saved plan is
 * one file under `stores/plans/saved/`, written once and never rewritten, so plan versus actual
 * always compares the week with what you were told at the time (NOTES L10).
 */
import type { IsoWeek, SavedPlan, SavedPlanSummary } from "../contracts";
import { readJson, writeAtomic, type VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { mondayOf } from "./time";

export const SAVED_DIR = "stores/plans/saved";
/** The planner's own code version: arithmetic, usual week and analogues. Bump it when they change. */
export const PLANNER_VERSION = "planner-1";
const ID = /^saved-[0-9a-f]{12}$/;

export function newSavedId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return `saved-${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

export class SavedPlanStore {
  constructor(private readonly fs: VaultFs) {}

  private path(id: string): string {
    return `${SAVED_DIR}/${id}.json`;
  }

  async get(id: string): Promise<SavedPlan> {
    const p = typeof id === "string" && ID.test(id) ? await readJson<SavedPlan>(this.fs, this.path(id)) : null;
    if (!p) throw coreError("not_found", `No saved plan ${String(id)}.`);
    return p;
  }

  /** Writes a new saved plan; refuses to replace one, because a saved plan never changes. */
  async write(p: SavedPlan): Promise<void> {
    if (!ID.test(p.id)) throw new Error(`"${p.id}" is not a saved plan's id.`);
    if (await this.fs.exists(this.path(p.id))) throw new Error(`Saved plan ${p.id} already exists and is never rewritten.`);
    await writeAtomic(this.fs, this.path(p.id), JSON.stringify(p));
  }

  async list(q: { week?: IsoWeek; scenarioId?: string } = {}): Promise<SavedPlanSummary[]> {
    if (!q || typeof q !== "object") throw coreError("invalid_query", "A saved-plan filter must be an object.");
    if (q.week !== undefined && mondayOf(q.week) === null) throw coreError("invalid_query", `"${String(q.week)}" is not an ISO week like 2026-W49.`);
    if (q.scenarioId !== undefined && typeof q.scenarioId !== "string") throw coreError("invalid_query", "A scenario id must be text.");
    const out: SavedPlanSummary[] = [];
    for (const name of await this.fs.list(SAVED_DIR)) {
      const m = /^(saved-[0-9a-f]{12})\.json$/.exec(name);
      if (!m) continue;
      const p = await readJson<SavedPlan>(this.fs, this.path(m[1]!));
      if (!p || (q.week !== undefined && p.week !== q.week) || (q.scenarioId !== undefined && p.scenarioId !== q.scenarioId)) continue;
      out.push({ id: p.id, scenarioId: p.scenarioId, title: p.title, week: p.week, savedAt: p.savedAt });
    }
    return out.sort((a, b) => b.savedAt - a.savedAt || a.id.localeCompare(b.id));
  }
}
