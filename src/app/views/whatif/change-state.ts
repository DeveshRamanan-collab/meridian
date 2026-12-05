/**
 * What if?, finding a change: which tool is open, what was asked of it, and the proposed plan the
 * calendar outlines.
 *
 * A proposal is only ever shown. The plan changes when the person takes it, as one step that undo
 * brings back, and what was asked is then put away so the same request is not made of the new plan
 * unasked.
 */
import { batch, computed, signal } from "@preact/signals";
import type { PlanBlock, PlanGoal, PlanSubstitution, PriorityKind } from "@/contracts";
import { onVaultSwitch } from "../../core";
import { announce } from "../../ui";
import { AMOUNT_STEP, FIT_MAX, adoptBlocks, amountOf, fitAsk, goalOf, type FitKind, type GoalWhat, type SleepWay } from "./change-rules";
import { plan, replaceBlocks, settledKey, undo } from "./plan-state";

export type Tool = "smallest" | "fit" | "trade";

export const tool = signal<Tool>("smallest");

/** What was last taken, and the plan that made. */
const tookLast = signal<{ said: string; key: string | null } | null>(null);

/** What was last taken, said under the tools for as long as the plan it made is the one on screen. */
export const taken = computed<string | null>(() => {
  const t = tookLast.value;
  return t && t.key === settledKey.value ? t.said : null;
});

// ───────────────────────────────────────────────────────────── the smallest change

export const goalWhat = signal<GoalWhat>("sleep");
export const goalMin = signal(60);
export const sleepWay = signal<SleepWay>("earlier");
/** The goal the planner was last asked for; null until "Find" is pressed. */
export const askedGoal = signal<PlanGoal | null>(null);
/** Which of the equally small changes is on show: 0 is the planner's first choice. */
export const wayAt = signal(0);

export function setGoalMin(minutes: number): void {
  goalMin.value = amountOf(minutes);
}

export function stepGoalMin(by: number): void {
  setGoalMin(goalMin.peek() + by * AMOUNT_STEP);
}

export function findSmallest(): void {
  batch(() => {
    askedGoal.value = goalOf(goalWhat.peek(), goalMin.peek(), sleepWay.peek());
    wayAt.value = 0;
    tookLast.value = null;
  });
}

// ───────────────────────────────────────────────────────────── fitting something in

export const fitKind = signal<FitKind>("study");
export const fitMin = signal(30);
export const fitDay = signal(0);
export const askedFit = signal<PlanSubstitution["add"] | null>(null);
/** The place the time would come from that is on show; null means the first one that works. */
export const fitPick = signal<"leisure" | "gap" | "sleep" | null>(null);

export function setFitMin(minutes: number): void {
  fitMin.value = Math.min(amountOf(minutes), FIT_MAX);
}

export function findFit(): void {
  batch(() => {
    askedFit.value = fitAsk(fitKind.peek(), fitMin.peek(), fitDay.peek());
    fitPick.value = null;
    tookLast.value = null;
  });
}

// ───────────────────────────────────────────────────────────── trade-offs

const ALL: PriorityKind[] = ["sleep_opportunity", "evening_flexibility", "workout_hours", "study_hours"];

/** What a week is weighed on. At least two stay counted, so there is something to set against something. */
export const counted = signal<PriorityKind[]>(ALL);
export const askedTrade = signal<PriorityKind[] | null>(null);
/** The week on show, by the planner's id for it. */
export const tradePick = signal<string | null>(null);
/** The two things the chart sets against each other, when chosen by hand. */
export const tradeAxesChosen = signal<{ x: PriorityKind; y: PriorityKind } | null>(null);

export function toggleCounted(kind: PriorityKind): boolean {
  const now = counted.peek();
  if (now.includes(kind)) {
    if (now.length <= 2) return false;
    counted.value = now.filter((k) => k !== kind);
  } else counted.value = ALL.filter((k) => k === kind || now.includes(k));
  return true;
}

export function findTrades(): void {
  batch(() => {
    askedTrade.value = [...counted.peek()];
    tradePick.value = null;
    tradeAxesChosen.value = null;
    tookLast.value = null;
  });
}

// ───────────────────────────────────────────────────────────── the proposal

interface Proposal {
  blocks: PlanBlock[];
  /** The plan it was worked out for: once the plan changes, the proposal is no longer shown. */
  forKey: string | null;
}

const offered = signal<Proposal | null>(null);

/** The proposed plan to outline on the calendar, or null: never one worked out for an earlier plan. */
export const proposal = computed<PlanBlock[] | null>(() => {
  const o = offered.value;
  return o && o.forKey === settledKey.value ? o.blocks : null;
});

/** Shows a proposed plan on the calendar, or takes the outlines away. */
export function offer(blocks: PlanBlock[] | null): void {
  const now = offered.peek();
  if (blocks === null) {
    if (now !== null) offered.value = null;
    return;
  }
  if (now && now.blocks === blocks && now.forKey === settledKey.peek()) return;
  offered.value = { blocks, forKey: settledKey.peek() };
}

/** Makes a proposed plan the plan, as one step. */
export function take(blocks: readonly PlanBlock[], said: string): boolean {
  const p = plan.peek();
  if (!p) return false;
  replaceBlocks(adoptBlocks(p.blocks, blocks));
  batch(() => {
    offered.value = null;
    askedGoal.value = null;
    askedFit.value = null;
    askedTrade.value = null;
    tradePick.value = null;
    fitPick.value = null;
    wayAt.value = 0;
    tookLast.value = { said, key: settledKey.peek() };
  });
  announce(`${said} Undo brings the plan back.`);
  return true;
}

/** Takes back what was just taken. Only while the plan it made is still on screen, so it never undoes something else. */
export function untake(): boolean {
  if (taken.peek() === null) return false;
  return undo();
}

export function clearAsked(): void {
  batch(() => {
    offered.value = null;
    askedGoal.value = null;
    askedFit.value = null;
    askedTrade.value = null;
    tradePick.value = null;
    fitPick.value = null;
    wayAt.value = 0;
  });
}

export function resetChange(): void {
  batch(() => {
    clearAsked();
    tool.value = "smallest";
    goalWhat.value = "sleep";
    goalMin.value = 60;
    sleepWay.value = "earlier";
    fitKind.value = "study";
    fitMin.value = 30;
    fitDay.value = 0;
    counted.value = ALL;
    tradeAxesChosen.value = null;
    tookLast.value = null;
  });
}

onVaultSwitch(resetChange);
