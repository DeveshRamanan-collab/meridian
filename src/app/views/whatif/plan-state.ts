/**
 * What if?: the plan on screen, the block being dragged, undo, and saving a scenario.
 *
 * The plan lives in signals so the calendar, the inspector and the three answers read the same
 * week. While a block is dragged the exact arithmetic is redrawn from the planner's own function
 * (`planArithmetic`, the one the core runs); history and forecasts are read from the core only
 * when an edit has landed.
 */
import { batch, computed, signal } from "@preact/signals";
import type { BlockKind, IsoWeek, MeridianCore, PlanArithmetic, PlanBlock, PlanConstraint, PlanPriority, Scenario, UsualWeek } from "@/contracts";
import { planArithmetic } from "@/planner/arithmetic";
import { localDayOf } from "@/util/tz";
import { core, invalidateResources, onVaultSwitch, toCoreError } from "../../core";
import { displayZone, weeks } from "../../selection";
import { announce } from "../../ui";
import { DAY_MIN, TITLE_MAX, blockLine, blockTitle, defaultTitle, dragged, duplicateOf, edgesOf, moveBlock, newBlock, openingWeek, planKey, replaceBlock, resizeBlock, samePlan, weekAfter, withBuffer, withLabel, type Grip } from "./plan-rules";

/** The clock "next week" is counted from; a preview pins it to the moment its invented data ends. */
export const planNow = { now: (): number => Math.floor(Date.now() / 1000) };

export interface Plan {
  week: IsoWeek;
  zone: string;
  /** Your name for it; empty until you give one. */
  title: string;
  /** Where it started: "usual", "calendar", "empty", or the id of the scenario it was copied from. */
  base: string;
  blocks: PlanBlock[];
  /** The blocks it started from: what "change" is measured against. */
  baseBlocks: PlanBlock[];
  constraints: PlanConstraint[];
  priorities: PlanPriority[];
  /** The saved scenario this is, once it has been saved. */
  id: string | null;
}

export interface Drag {
  id: string;
  grip: Grip;
  /** The block as it was when the drag began (for a copy: the copy, lying on the block it was made from). */
  original: PlanBlock;
  live: PlanBlock;
  /** ⌥-drag: `original` is a new block, added when the drag ends. */
  copy: boolean;
  edges: number[];
}

interface Step {
  plan: Plan;
  chosen: string | null;
  /** A step that replaced the whole plan (started again, opened a scenario): undo brings its week back too. */
  whole: boolean;
}

export const plan = signal<Plan | null>(null);
/** The usual week the plan started from, for saying which weeks it was drawn from. */
export const usual = signal<UsualWeek | null>(null);
export const chosen = signal<string | null>(null);
export const drag = signal<Drag | null>(null);
export const planBusy = signal<"starting" | "opening" | "saving" | "archiving" | null>(null);
export const planTrouble = signal<string | null>(null);
/** The kind a double-click on an empty time adds: the kind last added. */
export const armedKind = signal<BlockKind>("study");
/** Whether the usual week also draws on weeks with a travel day or an exam tag. They are left out unless asked for (PLAN.md 21.2). */
export const includeMarked = signal(false);

const savedAs = signal<{ blocks: PlanBlock[]; title: string; week: IsoWeek } | null>(null);
const past = signal<Step[]>([]);
const future = signal<Step[]>([]);

export const canUndo = computed(() => past.value.length > 0);
export const canRedo = computed(() => future.value.length > 0);

/** The plan's blocks with the dragged block where the pointer has it. */
export const liveBlocks = computed<PlanBlock[]>(() => {
  const p = plan.value;
  if (!p) return [];
  const d = drag.value;
  if (!d) return p.blocks;
  return d.copy ? [...p.blocks, d.live] : replaceBlock(p.blocks, d.live);
});

/** The exact arithmetic of what is on screen right now, redrawn on every frame of a drag. */
export const arithmeticNow = computed<PlanArithmetic | null>(() => {
  const p = plan.value;
  if (!p) return null;
  try {
    return planArithmetic({ week: p.week, zone: p.zone, blocks: liveBlocks.value, base: p.baseBlocks.length ? p.baseBlocks : undefined, constraints: p.constraints });
  } catch {
    return null;
  }
});

/** The landed plan as a key: history and forecasts are read once per key, never during a drag. */
export const settledKey = computed(() => {
  const p = plan.value;
  return p ? `${p.week}:${p.zone}:${planKey(p.blocks)}` : null;
});

/** Changes since the scenario was last saved or opened; a plan never saved counts once it differs from where it started. */
export const dirty = computed(() => {
  const p = plan.value;
  if (!p) return false;
  const s = savedAs.value;
  if (!s) return !samePlan(p.blocks, p.baseBlocks) || p.title.trim() !== "";
  return s.week !== p.week || s.title !== p.title || !samePlan(p.blocks, s.blocks);
});

function blockOf(id: string | null): PlanBlock | null {
  return (id && plan.peek()?.blocks.find((b) => b.id === id)) || null;
}

// ───────────────────────────────────────────────────────────── steps

let lastNudge: { id: string; what: string; at: number } | null = null;

/** Puts `next` on screen as one undoable step. `merge` folds a run of the same small change (held arrow key, typing) into one step. */
function step(next: Plan, o: { choose?: string | null; whole?: boolean; merge?: string } = {}): void {
  const now = plan.peek();
  if (!now) return;
  const stamp = Date.now();
  const merged = !!o.merge && lastNudge !== null && lastNudge.what === o.merge && stamp - lastNudge.at < 1500 && past.peek().length > 0;
  lastNudge = o.merge ? { id: o.choose ?? "", what: o.merge, at: stamp } : null;
  batch(() => {
    if (!merged) past.value = [...past.peek().slice(-199), { plan: now, chosen: chosen.peek(), whole: !!o.whole }];
    future.value = [];
    plan.value = next;
    if (o.choose !== undefined) chosen.value = o.choose;
    drag.value = null;
  });
}

function editBlocks(blocks: PlanBlock[], o: { choose?: string | null; merge?: string } = {}): void {
  const p = plan.peek();
  if (p) step({ ...p, blocks }, o);
}

/** Puts a whole set of blocks on screen as one step: a change the planner proposed and the person took. Undo brings the plan back. */
export function replaceBlocks(blocks: PlanBlock[]): void {
  editBlocks(blocks, { choose: null });
}

export function undo(): boolean {
  const steps = past.peek();
  const now = plan.peek();
  const last = steps[steps.length - 1];
  if (!last || !now) return false;
  lastNudge = null;
  batch(() => {
    past.value = steps.slice(0, -1);
    future.value = [...future.peek(), { plan: now, chosen: chosen.peek(), whole: last.whole }];
    plan.value = last.whole ? last.plan : { ...last.plan, week: now.week, zone: now.zone };
    chosen.value = last.chosen;
    drag.value = null;
  });
  announce("Undone.");
  return true;
}

export function redo(): boolean {
  const steps = future.peek();
  const now = plan.peek();
  const next = steps[steps.length - 1];
  if (!next || !now) return false;
  lastNudge = null;
  batch(() => {
    future.value = steps.slice(0, -1);
    past.value = [...past.peek(), { plan: now, chosen: chosen.peek(), whole: next.whole }];
    plan.value = next.whole ? next.plan : { ...next.plan, week: now.week, zone: now.zone };
    chosen.value = next.chosen;
    drag.value = null;
  });
  announce("Done again.");
  return true;
}

// ───────────────────────────────────────────────────────────── starting a plan

/** The week a new plan is for: the one after the newest week on record, never earlier than next week. */
export function nextPlanWeek(): IsoWeek {
  const list = weeks.peek();
  const newest = list.length ? list[list.length - 1]! : null;
  const fromToday = openingWeek(null, localDayOf(displayZone.peek(), planNow.now()));
  const fromRecord = openingWeek(newest, localDayOf(displayZone.peek(), planNow.now()));
  return fromRecord > fromToday ? fromRecord : fromToday;
}

function show(next: Plan, saved: { blocks: PlanBlock[]; title: string; week: IsoWeek } | null): void {
  const now = plan.peek();
  batch(() => {
    if (now) {
      past.value = [...past.peek().slice(-199), { plan: now, chosen: chosen.peek(), whole: true }];
      future.value = [];
    }
    plan.value = next;
    savedAs.value = saved;
    chosen.value = null;
    drag.value = null;
    planTrouble.value = null;
  });
  lastNudge = null;
}

/** Starts a plan from the usual week (the core's) or from an empty week. A plan already on screen can be had back with undo. */
export async function startPlan(from: "usual" | "empty", week: IsoWeek = plan.peek()?.week ?? nextPlanWeek(), c: MeridianCore | null = core.peek()): Promise<boolean> {
  if (from === "empty") {
    show({ week, zone: plan.peek()?.zone ?? displayZone.peek(), title: "", base: "empty", blocks: [], baseBlocks: [], constraints: [], priorities: [], id: null }, null);
    announce("An empty week. Add blocks from the row above the calendar.");
    return true;
  }
  if (!c) return false;
  planBusy.value = "starting";
  planTrouble.value = null;
  try {
    const u = await c.planner.usualWeek(week, includeMarked.peek() ? { includeMarked: true } : undefined);
    batch(() => {
      usual.value = u;
      show({ week, zone: u.zone, title: "", base: "usual", blocks: u.blocks, baseBlocks: u.blocks, constraints: [], priorities: [], id: null }, null);
    });
    return true;
  } catch (e) {
    planTrouble.value = `Your usual week could not be read. ${toCoreError(e).message}`;
    return false;
  } finally {
    planBusy.value = null;
  }
}

/** Starts again from the usual week with, or without, the weeks marked as travel or exams. The plan on screen can be had back with undo. */
export async function setIncludeMarked(on: boolean): Promise<boolean> {
  const was = includeMarked.peek();
  if (was === on) return true;
  includeMarked.value = on;
  const ok = await startPlan("usual");
  if (!ok) includeMarked.value = was;
  else announce(on ? "Weeks with travel or an exam tag are counted in your usual week." : "Weeks with travel or an exam tag are left out of your usual week.");
  return ok;
}

/** Plans the same blocks for another week; the blocks keep their weekdays and times. */
export function setPlanWeek(week: IsoWeek): void {
  const p = plan.peek();
  if (!p || p.week === week) return;
  plan.value = { ...p, week };
}

export function stepPlanWeek(by: 1 | -1): void {
  const p = plan.peek();
  const next = p && weekAfter(p.week, by);
  if (next) setPlanWeek(next);
}

export function setTitle(text: string): void {
  const p = plan.peek();
  if (!p) return;
  const title = text.slice(0, TITLE_MAX);
  if (title !== p.title) step({ ...p, title }, { merge: "title" });
}

// ───────────────────────────────────────────────────────────── editing blocks

export function choose(id: string | null): void {
  chosen.value = id && blockOf(id) ? id : null;
}

/** Why a block stays put, said once. */
function lockedNote(b: PlanBlock): void {
  announce(`${blockTitle(b)} is locked. Press L to unlock it.`);
}

/** Moves a block, or one of its edges, by whole minutes: the arrow keys. */
export function nudge(id: string, grip: Grip, by: number): boolean {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return false;
  if (b.locked) {
    lockedNote(b);
    return false;
  }
  const next = grip === "move" ? moveBlock(b, by) : resizeBlock(b, grip, (grip === "start" ? b.start : b.end) + by);
  if (next === b) return false;
  editBlocks(replaceBlock(p.blocks, next), { choose: id, merge: `${grip}:${id}` });
  announce(blockLine(next));
  return true;
}

export function toggleLock(id: string): void {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return;
  editBlocks(replaceBlock(p.blocks, { ...b, locked: !b.locked }), { choose: id });
  announce(b.locked ? `${blockTitle(b)} unlocked.` : `${blockTitle(b)} locked: it stays where it is.`);
}

export function removeBlock(id: string): void {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return;
  editBlocks(
    p.blocks.filter((x) => x.id !== id),
    { choose: null },
  );
  announce(`${blockTitle(b)} removed. Undo brings it back.`);
}

/** Adds a block of a kind: on `day` at `at` when given, otherwise on the chosen block's day (or Monday) at the kind's usual time. */
export function addBlock(kind: BlockKind, day?: number, at?: number): PlanBlock | null {
  const p = plan.peek();
  if (!p) return null;
  const near = blockOf(chosen.peek());
  const onDay = day ?? (near ? Math.min(Math.max(Math.floor(near.start / DAY_MIN), 0), 6) : 0);
  const b = newBlock(p.blocks, kind, onDay, at);
  armedKind.value = kind;
  editBlocks([...p.blocks, b], { choose: b.id });
  announce(`${blockLine(b)} added.`);
  return b;
}

export function duplicateBlock(id: string): PlanBlock | null {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return null;
  const copy = duplicateOf(p.blocks, b);
  editBlocks([...p.blocks, copy], { choose: copy.id });
  announce(`Copied to ${blockLine(copy)}.`);
  return copy;
}

export function renameBlock(id: string, text: string): void {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return;
  const next = withLabel(b, text);
  if ((next.label ?? "") === (b.label ?? "")) return;
  editBlocks(replaceBlock(p.blocks, next), { choose: id, merge: `label:${id}` });
}

export function setBuffer(id: string, side: "before" | "after", minutes: number): void {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return;
  const next = withBuffer(b, side, minutes);
  if ((next.bufferBefore ?? 0) === (b.bufferBefore ?? 0) && (next.bufferAfter ?? 0) === (b.bufferAfter ?? 0)) return;
  editBlocks(replaceBlock(p.blocks, next), { choose: id, merge: `buffer:${side}:${id}` });
}

// ───────────────────────────────────────────────────────────── dragging

/** Starts a drag. False for a locked block, which stays put (a copy of it can still be dragged away). */
export function beginDrag(id: string, grip: Grip, copy = false): boolean {
  const b = blockOf(id);
  const p = plan.peek();
  if (!b || !p) return false;
  if (b.locked && !copy) {
    chosen.value = id;
    lockedNote(b);
    return false;
  }
  const original = copy ? duplicateOf(p.blocks, b, b.start) : b;
  batch(() => {
    chosen.value = original.id;
    drag.value = { id: original.id, grip: copy ? "move" : grip, original, live: original, copy, edges: edgesOf(p.blocks, original.id) };
  });
  return true;
}

/** The dragged block `by` minutes from where the drag began. */
export function moveDrag(by: number): void {
  const d = drag.peek();
  if (!d) return;
  // A copy carries the lock of the block it was made from; it is still free to be put somewhere.
  const live = { ...dragged({ ...d.original, locked: false }, d.grip, by, d.edges), locked: d.original.locked };
  if (live.start === d.live.start && live.end === d.live.end) return;
  drag.value = { ...d, live };
}

/** Lands the drag as one step; a drag that ends where it began changes nothing (a copy still lands). */
export function endDrag(): PlanBlock | null {
  const d = drag.peek();
  const p = plan.peek();
  if (!d || !p) {
    drag.value = null;
    return null;
  }
  const moved = d.live.start !== d.original.start || d.live.end !== d.original.end;
  if (d.copy) {
    if (!moved) {
      // Dropped on the block it was copied from: no copy is made.
      batch(() => {
        drag.value = null;
        chosen.value = null;
      });
      return null;
    }
    editBlocks([...p.blocks, d.live], { choose: d.live.id });
    announce(`Copied to ${blockLine(d.live)}.`);
    return d.live;
  }
  if (!moved) {
    drag.value = null;
    return null;
  }
  editBlocks(replaceBlock(p.blocks, d.live), { choose: d.id });
  announce(blockLine(d.live));
  return d.live;
}

export function cancelDrag(): boolean {
  const d = drag.peek();
  if (!d) return false;
  batch(() => {
    drag.value = null;
    if (d.copy) chosen.value = null;
  });
  announce("Put back.");
  return true;
}

// ───────────────────────────────────────────────────────────── scenarios

function fromScenario(s: Scenario): Plan {
  return { week: s.week, zone: s.zone, title: s.title, base: s.base, blocks: s.blocks, baseBlocks: s.baseBlocks, constraints: s.constraints, priorities: s.priorities, id: s.id };
}

/** Saves the plan as a scenario (a new one the first time, the same one after). */
export async function saveScenario(c: MeridianCore | null = core.peek()): Promise<Scenario | null> {
  const p = plan.peek();
  if (!c || !p || planBusy.peek()) return null;
  planBusy.value = "saving";
  planTrouble.value = null;
  try {
    const title = p.title.trim() || defaultTitle(p.week);
    const s = await c.planner.save({ ...(p.id ? { id: p.id } : {}), title, week: p.week, zone: p.zone, base: p.base, blocks: p.blocks, baseBlocks: p.baseBlocks, constraints: p.constraints, priorities: p.priorities });
    batch(() => {
      // Only the name and the id come back onto the screen: edits made while it was saving stay.
      const now = plan.peek();
      if (now) plan.value = { ...now, id: s.id, title: now.title.trim() ? now.title : s.title };
      savedAs.value = { blocks: s.blocks, title: p.title.trim() ? p.title : s.title, week: s.week };
    });
    invalidateResources("plan-scenarios");
    announce(`Saved as ${s.title}.`);
    return s;
  } catch (e) {
    planTrouble.value = `Not saved. ${toCoreError(e).message}`;
    return null;
  } finally {
    planBusy.value = null;
  }
}

export async function openScenario(id: string, c: MeridianCore | null = core.peek()): Promise<boolean> {
  if (!c || planBusy.peek()) return false;
  planBusy.value = "opening";
  planTrouble.value = null;
  try {
    const s = await c.planner.scenario(id);
    show(fromScenario(s), { blocks: s.blocks, title: s.title, week: s.week });
    announce(`${s.title} opened.`);
    return true;
  } catch (e) {
    planTrouble.value = `That scenario could not be opened. ${toCoreError(e).message}`;
    return false;
  } finally {
    planBusy.value = null;
  }
}

/** Takes a scenario off the list. Its file stays in the vault; a plan on screen stays as an unsaved copy. */
export async function archiveScenario(id: string, title: string, c: MeridianCore | null = core.peek()): Promise<boolean> {
  if (!c || planBusy.peek()) return false;
  planBusy.value = "archiving";
  planTrouble.value = null;
  try {
    await c.planner.archive(id);
    const p = plan.peek();
    if (p?.id === id) {
      batch(() => {
        plan.value = { ...p, id: null };
        savedAs.value = null;
      });
    }
    invalidateResources("plan-scenarios");
    announce(`${title} archived. Its file stays in the vault.`);
    return true;
  } catch (e) {
    planTrouble.value = `Not archived. ${toCoreError(e).message}`;
    return false;
  } finally {
    planBusy.value = null;
  }
}

/** A copy of the plan on screen as a new, unsaved scenario, to try an alternative without losing the first. */
export function copyPlan(): void {
  const p = plan.peek();
  if (!p) return;
  show({ ...p, id: null, title: p.title.trim() ? `${p.title.trim()} (copy)`.slice(0, TITLE_MAX) : "", base: p.id ?? p.base }, null);
  announce("A copy. Saving it makes a new scenario.");
}

export function resetPlan(): void {
  batch(() => {
    plan.value = null;
    usual.value = null;
    chosen.value = null;
    drag.value = null;
    planBusy.value = null;
    planTrouble.value = null;
    savedAs.value = null;
    past.value = [];
    future.value = [];
    armedKind.value = "study";
    includeMarked.value = false;
  });
  lastNudge = null;
}

onVaultSwitch(resetPlan);
