/**
 * Scenarios in the vault (PLAN.md 21.1): one file per scenario under `stores/plans/`, replaced
 * atomically on each save. Archiving hides a scenario and keeps its file, because the app
 * deletes nothing of yours. Ids are made here, never from your text. Plans never touch history.
 */
import type { PlanPriority, PriorityKind, Scenario, ScenarioInput, ScenarioSummary } from "../contracts";
import { readJson, writeAtomic, type VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { checkBlocks, checkConstraints } from "./arithmetic";
import { mondayOf } from "./time";

export const PLANS_DIR = "stores/plans";
const ID = /^plan-[0-9a-f]{12}$/;
export const PRIORITIES: PriorityKind[] = ["sleep_opportunity", "workout_hours", "evening_flexibility", "study_hours"];

interface Stored extends Scenario {
  archived?: boolean;
}

function newId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return `plan-${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** The first problem with a scenario, or null. */
export function checkScenario(s: ScenarioInput): string | null {
  if (!s || typeof s !== "object") return "A scenario must be an object.";
  if (typeof s.title !== "string" || s.title.length > 120) return "A scenario's title must be text of at most 120 characters.";
  if (mondayOf(s.week) === null) return `"${String(s.week)}" is not an ISO week like 2026-W49.`;
  if (typeof s.base !== "string" || !(["usual", "calendar", "empty"].includes(s.base) || ID.test(s.base))) return "A scenario's base must be usual, calendar, empty or another scenario's id.";
  const blocks = checkBlocks(s.blocks) ?? checkBlocks(s.baseBlocks);
  if (blocks) return blocks;
  const rules = checkConstraints(s.constraints);
  if (rules) return rules;
  return checkPriorities(s.priorities);
}

/** The first problem with a list of priorities, or null. */
export function checkPriorities(ps: unknown): string | null {
  if (!Array.isArray(ps) || ps.length > PRIORITIES.length) return "Priorities must be a short list.";
  for (const p of ps as PlanPriority[]) {
    if (!p || !PRIORITIES.includes(p.kind) || typeof p.weight !== "number" || !(p.weight >= 0 && p.weight <= 1)) return "A priority needs a known kind and a weight from 0 to 1.";
  }
  if (new Set((ps as PlanPriority[]).map((p) => p.kind)).size !== ps.length) return "Each priority may appear once.";
  return null;
}

export class PlanStore {
  constructor(
    private readonly fs: VaultFs,
    private readonly now: () => number,
  ) {}

  private path(id: string): string {
    return `${PLANS_DIR}/${id}.json`;
  }

  private async read(id: string): Promise<Stored | null> {
    if (typeof id !== "string" || !ID.test(id)) return null;
    return readJson<Stored>(this.fs, this.path(id));
  }

  async list(): Promise<ScenarioSummary[]> {
    const out: ScenarioSummary[] = [];
    for (const name of await this.fs.list(PLANS_DIR)) {
      const m = /^(plan-[0-9a-f]{12})\.json$/.exec(name);
      if (!m) continue;
      const s = await this.read(m[1]!);
      if (s && !s.archived) out.push({ id: s.id, title: s.title, week: s.week, updatedAt: s.updatedAt, blocks: s.blocks.length });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  async get(id: string): Promise<Scenario> {
    const s = await this.read(id);
    if (!s || s.archived) throw coreError("not_found", `No scenario ${String(id)}.`);
    const { archived: _a, ...scenario } = s;
    return scenario;
  }

  async save(input: ScenarioInput, zone: string): Promise<Scenario> {
    const problem = checkScenario(input);
    if (problem) throw coreError("invalid_query", problem);
    const at = this.now();
    let prev: Stored | null = null;
    if (input.id !== undefined) {
      prev = await this.read(input.id);
      if (!prev || prev.archived) throw coreError("not_found", `No scenario ${String(input.id)} to update.`);
    }
    if (input.base !== "usual" && input.base !== "calendar" && input.base !== "empty" && input.base !== input.id && !(await this.read(input.base))) {
      throw coreError("invalid_query", `The scenario it starts from (${input.base}) does not exist.`);
    }
    const s: Scenario = {
      id: prev?.id ?? newId(),
      title: input.title,
      week: input.week,
      zone: input.zone ?? prev?.zone ?? zone,
      base: input.base,
      blocks: input.blocks,
      baseBlocks: input.baseBlocks,
      constraints: input.constraints,
      priorities: input.priorities,
      createdAt: prev?.createdAt ?? at,
      updatedAt: at,
      saved: prev?.saved ?? [],
    };
    await writeAtomic(this.fs, this.path(s.id), JSON.stringify(s));
    return s;
  }

  /** Records a plan saved for the week on its scenario; the scenario's `updatedAt` stays as it was. */
  async markSaved(id: string, entry: { id: string; at: number }): Promise<void> {
    const s = await this.read(id);
    if (!s) throw coreError("not_found", `No scenario ${String(id)}.`);
    await writeAtomic(this.fs, this.path(s.id), JSON.stringify({ ...s, saved: [...s.saved, entry] }));
  }

  async archive(id: string): Promise<void> {
    const s = await this.read(id);
    if (!s || s.archived) throw coreError("not_found", `No scenario ${String(id)}.`);
    await writeAtomic(this.fs, this.path(s.id), JSON.stringify({ ...s, archived: true, updatedAt: this.now() }));
  }
}
