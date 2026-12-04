/**
 * What if? (src/app/views/whatif), under Node: the rules that lay a plan's blocks on a week and
 * move them, and the plan on screen (dragging, undo, saving a scenario) on the mock core.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { MeridianCore, PlanBlock } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { switchCore } from "@/app/core";
import { setDisplayZone, setWeeks } from "@/app/selection";
import {
  COLUMNS,
  KINDS,
  blockLine,
  blockTitle,
  bufferOf,
  columnDate,
  columnWords,
  conflictPieces,
  conflicted,
  defaultTitle,
  dragged,
  duplicateOf,
  edgesOf,
  ghostsOf,
  inOrder,
  isEdgeColumn,
  minuteWords,
  moveBlock,
  neighbour,
  newBlock,
  newBlockId,
  openingWeek,
  piecesOf,
  placeBlocks,
  planKey,
  resizeBlock,
  samePlan,
  snap,
  snapEdge,
  spanWords,
  weekAfter,
  weekOfDay,
  withBuffer,
  withLabel,
} from "@/app/views/whatif/plan-rules";
import {
  addBlock,
  archiveScenario,
  arithmeticNow,
  armedKind,
  beginDrag,
  canRedo,
  canUndo,
  cancelDrag,
  choose,
  chosen,
  copyPlan,
  dirty,
  drag,
  duplicateBlock,
  endDrag,
  liveBlocks,
  moveDrag,
  nextPlanWeek,
  nudge,
  openScenario,
  plan,
  planNow,
  planTrouble,
  redo,
  removeBlock,
  renameBlock,
  resetPlan,
  saveScenario,
  setBuffer,
  setPlanWeek,
  setTitle,
  settledKey,
  startPlan,
  stepPlanWeek,
  toggleLock,
  undo,
  usual,
} from "@/app/views/whatif/plan-state";
import { planArithmetic } from "@/planner/arithmetic";
import { PLAN_MINUTE_MAX, PLAN_MINUTE_MIN } from "@/planner/time";
import { parseIsoDate } from "@/util/tz";

const ZONE = "Australia/Sydney";
const plain = (s: string) => s.replace(/\s/g, " ");
const H = 60;
const DAY = 1440;

function block(id: string, start: number, end: number, more: Partial<PlanBlock> = {}): PlanBlock {
  return { id, kind: "study", start, end, locked: false, source: "you", ...more };
}

// ───────────────────────────────────────────────────────────── rules

describe("What if?: the week on screen", () => {
  it("has nine columns: the Sunday before, the week, and the Monday after", () => {
    expect(COLUMNS).toEqual([-1, 0, 1, 2, 3, 4, 5, 6, 7]);
    expect(COLUMNS.filter(isEdgeColumn)).toEqual([-1, 7]);
    expect(columnDate("2026-W50", 0)).toBe("2026-12-07");
    expect(columnDate("2026-W50", -1)).toBe("2026-12-06");
    expect(columnDate("2026-W50", 7)).toBe("2026-12-14");
    expect(plain(columnWords("2026-W50", 2))).toBe("Wed 9 Dec");
  });

  it("names the week a day falls in, across a year's end", () => {
    expect(weekOfDay(parseIsoDate("2026-11-30"))).toBe("2026-W49");
    expect(weekOfDay(parseIsoDate("2026-12-06"))).toBe("2026-W49");
    expect(weekOfDay(parseIsoDate("2026-12-28"))).toBe("2026-W53");
    expect(weekOfDay(parseIsoDate("2027-01-03"))).toBe("2026-W53");
    expect(weekOfDay(parseIsoDate("2027-01-04"))).toBe("2027-W01");
    expect(weekAfter("2026-W53")).toBe("2027-W01");
    expect(weekAfter("2027-W01", -1)).toBe("2026-W53");
    expect(weekAfter("not a week")).toBeNull();
  });

  it("opens on the week after the newest week on record, or after this week with nothing imported", () => {
    const today = parseIsoDate("2026-11-30");
    expect(openingWeek("2026-W48", today)).toBe("2026-W49");
    expect(openingWeek(null, today)).toBe("2026-W50");
  });
});

describe("What if?: blocks as pieces of columns", () => {
  it("cuts a night at midnight, and only the first piece holds its start", () => {
    const night = block("n", 23 * H, DAY + 7 * H, { kind: "sleep" });
    expect(piecesOf(night)).toEqual([
      { blockId: "n", day: 0, from: 23 * H, to: DAY, part: "block", hasStart: true, hasEnd: false },
      { blockId: "n", day: 1, from: 0, to: 7 * H, part: "block", hasStart: false, hasEnd: true },
    ]);
  });

  it("puts Monday's night in the Sunday-before column and Sunday's night in the Monday after", () => {
    expect(piecesOf(block("a", -60, 7 * H)).map((p) => p.day)).toEqual([-1, 0]);
    expect(piecesOf(block("z", 6 * DAY + 23 * H, 7 * DAY + 7 * H)).map((p) => p.day)).toEqual([6, 7]);
    expect(piecesOf(block("m", DAY, DAY + 60))).toEqual([{ blockId: "m", day: 1, from: 0, to: 60, part: "block", hasStart: true, hasEnd: true }]);
  });

  it("draws buffers as their own pieces, wrapping midnight too", () => {
    const gym = block("g", 30, 90, { kind: "workout", bufferBefore: 45, bufferAfter: 30 });
    const parts = piecesOf(gym);
    expect(parts.map((p) => [p.part, p.day, p.from, p.to])).toEqual([
      ["before", -1, DAY - 15, DAY],
      ["before", 0, 0, 30],
      ["block", 0, 30, 90],
      ["after", 0, 90, 120],
    ]);
    expect(parts.filter((p) => p.hasStart || p.hasEnd).map((p) => p.part)).toEqual(["block"]);
  });

  it("shares a column between blocks that overlap, and gives a buffer its block's place", () => {
    const a = block("a", 10 * H, 12 * H);
    const b = block("b", 11 * H, 13 * H, { bufferAfter: 30 });
    const c = block("c", 15 * H, 16 * H);
    const placed = placeBlocks([a, b, c]).get(0)!;
    const of = (id: string, part = "block") => placed.find((p) => p.blockId === id && p.part === part)!;
    expect([of("a").lane, of("a").lanes]).toEqual([0, 2]);
    expect([of("b").lane, of("b").lanes]).toEqual([1, 2]);
    expect([of("b", "after").lane, of("b", "after").lanes]).toEqual([1, 2]);
    expect([of("c").lane, of("c").lanes]).toEqual([0, 1]);
  });

  it("turns the planner's conflicts into marks on the columns they fall in", () => {
    const blocks = [block("late", 23 * H, DAY + 2 * H, { kind: "commitment", locked: true }), block("night", 23 * H + 30, DAY + 7 * H, { kind: "sleep" })];
    const sums = planArithmetic({ week: "2026-W50", zone: ZONE, blocks });
    expect(sums.blocked).toBe(true);
    expect([...conflicted(sums.conflicts)].sort()).toEqual(["late", "night"]);
    const marks = conflictPieces(sums.conflicts);
    expect(marks.get(0)).toEqual([{ from: 23 * H + 30, to: DAY, kind: "overlap", locked: true }]);
    expect(marks.get(1)).toEqual([{ from: 0, to: 2 * H, kind: "overlap", locked: true }]);
  });

  it("lists the blocks that have left where the plan started", () => {
    const base = [block("a", 0, 60), block("b", 120, 180), block("c", 300, 360)];
    const now = [block("a", 0, 60, { label: "renamed" }), block("b", 135, 195)];
    expect(ghostsOf(now, base).map((b) => b.id)).toEqual(["b", "c"]);
    expect(ghostsOf(base, base)).toEqual([]);
  });
});

describe("What if?: moving and resizing", () => {
  it("snaps to 15 minutes, and to another block's edge when close", () => {
    expect(snap(52)).toBe(45);
    expect(snap(53)).toBe(60);
    expect(snapEdge(604, [600])).toBe(600);
    expect(snapEdge(611, [600])).toBe(615);
    expect(snapEdge(645, [650])).toBe(650);
  });

  it("collects the other blocks' edges, buffers included", () => {
    const edges = edgesOf([block("a", 600, 650, { bufferAfter: 20 }), block("b", 900, 960)], "b").sort((x, y) => x - y);
    expect(edges).toEqual([600, 650, 670]);
  });

  it("moves a block by the grid and keeps its own offset from it", () => {
    const cls = block("c", 10 * H + 50, 11 * H + 40);
    expect(dragged(cls, "move", 33, [])).toMatchObject({ start: 10 * H + 50 + 30, end: 11 * H + 40 + 30 });
    expect(dragged(cls, "move", DAY + 4, [])).toMatchObject({ start: DAY + 10 * H + 50 });
    expect(dragged(cls, "move", 2, [])).toBe(cls);
  });

  it("lets either end of a moved block catch another block's edge", () => {
    const b = block("b", 14 * H, 15 * H);
    // The end lands on a class that starts at 3:50 pm.
    expect(dragged(b, "move", 47, [15 * H + 50])).toMatchObject({ start: 14 * H + 50, end: 15 * H + 50 });
    // The start lands on a block that ends at 2:10 pm.
    expect(dragged(b, "move", 8, [14 * H + 10])).toMatchObject({ start: 14 * H + 10, end: 15 * H + 10 });
  });

  it("resizes from either edge, never below 15 minutes", () => {
    const b = block("b", 14 * H, 15 * H);
    expect(dragged(b, "end", 38, [])).toMatchObject({ start: 14 * H, end: 15 * H + 45 });
    expect(dragged(b, "end", -300, [])).toMatchObject({ start: 14 * H, end: 14 * H + 15 });
    expect(dragged(b, "start", -52, [])).toMatchObject({ start: 13 * H + 15, end: 15 * H });
    expect(dragged(b, "start", 300, [])).toMatchObject({ start: 14 * H + 45, end: 15 * H });
    expect(dragged(b, "end", 22, [15 * H + 20])).toMatchObject({ end: 15 * H + 20 });
  });

  it("keeps a block inside the plan's range and a locked block where it is", () => {
    const b = block("b", 0, 2 * H);
    expect(moveBlock(b, -3 * DAY)).toMatchObject({ start: PLAN_MINUTE_MIN, end: PLAN_MINUTE_MIN + 2 * H });
    expect(moveBlock(b, 9 * DAY)).toMatchObject({ start: PLAN_MINUTE_MAX - 2 * H, end: PLAN_MINUTE_MAX });
    expect(resizeBlock(b, "end", 99999).end).toBe(PLAN_MINUTE_MAX);
    const locked = block("l", 600, 660, { locked: true });
    expect(dragged(locked, "move", 120, [])).toBe(locked);
    expect(dragged(locked, "end", 120, [])).toBe(locked);
  });
});

describe("What if?: making blocks and saying them", () => {
  it("makes ids the planner accepts and no block has", () => {
    const blocks = [block("you-study-1", 0, 60), block("you-study-2", 60, 120)];
    expect(newBlockId(blocks, "study")).toBe("you-study-3");
    expect(newBlockId(blocks, "meal")).toBe("you-meal-1");
    for (const k of KINDS) expect(newBlockId([], k.kind)).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
  });

  it("adds a class locked, a workout free, at the kind's usual time or where asked", () => {
    expect(newBlock([], "class", 2)).toMatchObject({ kind: "class", start: 2 * DAY + 10 * H, end: 2 * DAY + 11 * H, locked: true, source: "you" });
    expect(newBlock([], "workout", 0, 7 * H + 8)).toMatchObject({ start: 7 * H + 15, end: 8 * H + 15, locked: false });
    // A night added on Sunday still fits inside the plan's range.
    expect(newBlock([], "sleep", 6).end).toBeLessThanOrEqual(PLAN_MINUTE_MAX);
  });

  it("copies a block to the next day with a new id", () => {
    const gym = block("usual-workout-1", 18 * H, 19 * H, { kind: "workout", source: "usual", label: "Gym", bufferAfter: 30 });
    const copy = duplicateOf([gym], gym);
    expect(copy).toMatchObject({ id: "you-workout-1", start: DAY + 18 * H, end: DAY + 19 * H, label: "Gym", bufferAfter: 30, source: "you" });
    expect(duplicateOf([gym], gym, 600)).toMatchObject({ start: 600, end: 660 });
  });

  it("compares plans by their blocks, in any order", () => {
    const a = [block("a", 0, 60), block("b", 120, 180)];
    expect(samePlan(a, [a[1]!, a[0]!])).toBe(true);
    expect(samePlan(a, [a[0]!, { ...a[1]!, end: 195 }])).toBe(false);
    expect(samePlan(a, [a[0]!])).toBe(false);
    expect(planKey(a)).toBe(planKey([a[1]!, a[0]!]));
    expect(planKey(a)).not.toBe(planKey([a[0]!, { ...a[1]!, locked: true }]));
    expect(planKey(a)).toBe(planKey([a[0]!, { ...a[1]!, label: "Reading" }]));
  });

  it("walks blocks in time order", () => {
    const blocks = [block("c", 300, 360), block("a", 0, 60), block("b", 120, 180)];
    expect(inOrder(blocks).map((b) => b.id)).toEqual(["a", "b", "c"]);
    expect(neighbour(blocks, "a", 1)?.id).toBe("b");
    expect(neighbour(blocks, "c", 1)?.id).toBe("c");
    expect(neighbour(blocks, null, 1)?.id).toBe("a");
    expect(neighbour(blocks, null, -1)?.id).toBe("c");
    expect(neighbour([], null, 1)).toBeNull();
  });

  it("keeps buffers and names inside the planner's limits", () => {
    expect(bufferOf("30")).toBe(30);
    expect(bufferOf("999")).toBe(240);
    expect(bufferOf("-5")).toBe(0);
    expect(bufferOf("abc")).toBe(0);
    const b = block("b", 0, 60, { bufferBefore: 20 });
    expect(withBuffer(b, "after", 15)).toMatchObject({ bufferBefore: 20, bufferAfter: 15 });
    expect("bufferBefore" in withBuffer(b, "before", 0)).toBe(false);
    expect(withLabel(b, "x".repeat(200)).label).toHaveLength(120);
    expect("label" in withLabel({ ...b, label: "Gym" }, "  ")).toBe(false);
  });

  it("says a block in words", () => {
    expect(blockTitle(block("b", 0, 60))).toBe("Study");
    expect(blockTitle(block("b", 0, 60, { label: " Statistics " }))).toBe("Statistics");
    expect(plain(minuteWords(DAY + 18 * H))).toBe("Tue 6:00 pm");
    expect(plain(minuteWords(-60))).toBe("Sun 11:00 pm");
    expect(plain(spanWords({ start: DAY + 18 * H, end: DAY + 19 * H }))).toBe("Tue 6:00 pm to 7:00 pm");
    expect(plain(spanWords({ start: 23 * H, end: DAY + 7 * H }))).toBe("Mon 11:00 pm to Tue 7:00 am");
    expect(plain(spanWords({ start: 22 * H, end: DAY }))).toBe("Mon 10:00 pm to 12:00 am");
    expect(plain(blockLine(block("n", 23 * H, DAY + 7 * H, { kind: "sleep" })))).toBe("Sleep, Mon 11:00 pm to Tue 7:00 am, 8 h 00 min");
    expect(plain(blockLine(block("g", 18 * H, 19 * H, { kind: "workout", label: "Gym", bufferBefore: 20, bufferAfter: 30, locked: true })))).toBe("Gym, Mon 6:00 pm to 7:00 pm, 1 h 00 min, needs 20 min before and 30 min after, locked");
    expect(defaultTitle("2026-W50")).toBe("Plan for week 50");
  });
});

// ───────────────────────────────────────────────────────────── the plan on screen

const realNow = planNow.now;
const mock = () => createMockMeridian({ latencyMs: 0, timeScale: 0 });

async function onScreen(c: MeridianCore = mock()): Promise<MeridianCore> {
  expect(await switchCore(async () => c)).toBe(true);
  setDisplayZone(ZONE);
  setWeeks(await c.briefing.weeks());
  planNow.now = () => DEFAULT_NOW;
  resetPlan();
  return c;
}

afterEach(async () => {
  planNow.now = realNow;
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

/** The plan's nights as the usual week gives them: sleep blocks in time order. */
const nights = () => inOrder(plan.value!.blocks).filter((b) => b.kind === "sleep");

describe("What if?: starting a plan", () => {
  it("opens on next week, laid out as the usual week", async () => {
    await onScreen();
    expect(nextPlanWeek()).toBe("2026-W50");
    expect(await startPlan("usual")).toBe(true);
    const p = plan.value!;
    expect(p).toMatchObject({ week: "2026-W50", zone: ZONE, base: "usual", id: null, title: "" });
    expect(p.blocks.length).toBeGreaterThan(8);
    expect(p.blocks.every((b) => b.source === "usual")).toBe(true);
    expect(usual.value?.fromWeeks.length).toBeGreaterThan(0);
    expect(dirty.value).toBe(false);
    expect(canUndo.value).toBe(false);
    // The arithmetic on screen is the planner's own, and nothing has changed yet.
    expect(arithmeticNow.value?.sleepChangeMin).toBe(0);
    expect(arithmeticNow.value?.nights).toHaveLength(7);
  });

  it("starts an empty week without the core, and undo brings the usual week back", async () => {
    await onScreen();
    await startPlan("usual");
    const before = plan.value!;
    expect(await startPlan("empty")).toBe(true);
    expect(plan.value).toMatchObject({ base: "empty", blocks: [], week: before.week });
    expect(arithmeticNow.value?.baseSleepOpportunityMin).toBeNull();
    expect(undo()).toBe(true);
    expect(plan.value).toBe(before);
    expect(redo()).toBe(true);
    expect(plan.value?.base).toBe("empty");
  });

  it("plans the same blocks for another week", async () => {
    await onScreen();
    await startPlan("usual");
    const blocks = plan.value!.blocks;
    stepPlanWeek(1);
    expect(plan.value).toMatchObject({ week: "2026-W51", blocks });
    setPlanWeek("2027-W02");
    expect(plan.value?.week).toBe("2027-W02");
    expect(arithmeticNow.value?.nights[0]?.date).toBe("2027-01-11");
    expect(canUndo.value).toBe(false);
  });

  it("says so when the usual week cannot be read", async () => {
    const c = await onScreen();
    c.planner.usualWeek = async () => Promise.reject({ code: "internal", message: "The vault is busy." });
    expect(await startPlan("usual")).toBe(false);
    expect(planTrouble.value).toBe("Your usual week could not be read. The vault is busy.");
    expect(plan.value).toBeNull();
  });
});

describe("What if?: editing", () => {
  it("moves lights-out 45 minutes earlier on four nights: +3 h 00 min of sleep opportunity", async () => {
    const c = await onScreen();
    await startPlan("usual");
    const base = arithmeticNow.value!.sleepOpportunityMin;
    for (const night of nights().slice(1, 5)) expect(nudge(night.id, "start", -45)).toBe(true);
    const sums = arithmeticNow.value!;
    expect(sums.sleepChangeMin).toBe(180);
    expect(sums.sleepOpportunityMin).toBe(base + 180);
    expect(sums.lines.some((l) => l.includes("+3 h 00 min"))).toBe(true);
    expect(sums.nights.filter((n) => n.changeMin === 45)).toHaveLength(4);
    // The core gives the same sums for the same blocks.
    const p = plan.value!;
    const fromCore = await c.planner.arithmetic({ week: p.week, zone: p.zone, blocks: p.blocks, base: p.baseBlocks });
    expect(fromCore.sleepChangeMin).toBe(180);
    expect(fromCore.lines).toEqual(sums.lines);
    expect(dirty.value).toBe(true);
  });

  it("drags a block: the sums follow every frame, history waits for the drop", async () => {
    await onScreen();
    await startPlan("usual");
    const night = nights()[2]!;
    const settled = settledKey.value;
    expect(beginDrag(night.id, "start")).toBe(true);
    expect(chosen.value).toBe(night.id);
    moveDrag(-44);
    expect(drag.value?.live.start).toBe(night.start - 45);
    expect(liveBlocks.value.find((b) => b.id === night.id)?.start).toBe(night.start - 45);
    expect(arithmeticNow.value?.sleepChangeMin).toBe(45);
    // Nothing has landed: the plan itself and the key history is read under are unchanged.
    expect(plan.value?.blocks.find((b) => b.id === night.id)?.start).toBe(night.start);
    expect(settledKey.value).toBe(settled);
    expect(endDrag()).toMatchObject({ id: night.id, start: night.start - 45 });
    expect(drag.value).toBeNull();
    expect(settledKey.value).not.toBe(settled);
    expect(undo()).toBe(true);
    expect(settledKey.value).toBe(settled);
  });

  it("puts a block back when a drag is cancelled, and makes no step for a drag that goes nowhere", async () => {
    await onScreen();
    await startPlan("usual");
    const night = nights()[1]!;
    beginDrag(night.id, "move");
    moveDrag(120);
    expect(cancelDrag()).toBe(true);
    expect(plan.value?.blocks.find((b) => b.id === night.id)).toBe(night);
    beginDrag(night.id, "move");
    moveDrag(3);
    expect(endDrag()).toBeNull();
    expect(canUndo.value).toBe(false);
    expect(cancelDrag()).toBe(false);
  });

  it("leaves a locked block where it is, until it is unlocked", async () => {
    await onScreen();
    await startPlan("usual");
    const night = nights()[0]!;
    toggleLock(night.id);
    expect(plan.value?.blocks.find((b) => b.id === night.id)?.locked).toBe(true);
    expect(beginDrag(night.id, "move")).toBe(false);
    expect(drag.value).toBeNull();
    expect(nudge(night.id, "move", 15)).toBe(false);
    toggleLock(night.id);
    expect(nudge(night.id, "move", 15)).toBe(true);
  });

  it("⌥-drag leaves the block and lands a copy; dropped where it began, no copy is made", async () => {
    await onScreen();
    await startPlan("usual");
    const workout = plan.value!.blocks.find((b) => b.kind === "workout")!;
    const count = plan.value!.blocks.length;
    expect(beginDrag(workout.id, "move", true)).toBe(true);
    expect(liveBlocks.value).toHaveLength(count + 1);
    moveDrag(DAY);
    const copy = endDrag()!;
    expect(copy.id).not.toBe(workout.id);
    expect(copy).toMatchObject({ kind: "workout", start: workout.start + DAY, end: workout.end + DAY, source: "you" });
    expect(plan.value!.blocks).toHaveLength(count + 1);
    expect(plan.value!.blocks.find((b) => b.id === workout.id)).toBe(workout);
    expect(chosen.value).toBe(copy.id);
    beginDrag(workout.id, "move", true);
    expect(endDrag()).toBeNull();
    expect(plan.value!.blocks).toHaveLength(count + 1);
  });

  it("adds, copies, names, buffers and removes blocks, each undoable", async () => {
    await onScreen();
    await startPlan("empty");
    const cls = addBlock("class", 2)!;
    expect(cls).toMatchObject({ kind: "class", locked: true, start: 2 * DAY + 10 * H });
    expect(chosen.value).toBe(cls.id);
    expect(armedKind.value).toBe("class");
    // A block added with no day goes on the chosen block's day.
    const meal = addBlock("meal")!;
    expect(Math.floor(meal.start / DAY)).toBe(2);
    const copy = duplicateBlock(meal.id)!;
    expect(copy.start).toBe(meal.start + DAY);
    renameBlock(copy.id, "Lunch with Sam");
    setBuffer(copy.id, "before", 20);
    expect(plan.value!.blocks.find((b) => b.id === copy.id)).toMatchObject({ label: "Lunch with Sam", bufferBefore: 20 });
    removeBlock(cls.id);
    expect(plan.value!.blocks.map((b) => b.id)).toEqual([meal.id, copy.id]);
    expect(chosen.value).toBeNull();
    undo();
    expect(plan.value!.blocks).toHaveLength(3);
    expect(chosen.value).toBe(copy.id);
    choose("no such block");
    expect(chosen.value).toBeNull();
  });

  it("folds a held arrow key into one undo step", async () => {
    await onScreen();
    await startPlan("usual");
    const night = nights()[3]!;
    nudge(night.id, "move", 15);
    nudge(night.id, "move", 15);
    nudge(night.id, "move", 15);
    expect(plan.value!.blocks.find((b) => b.id === night.id)?.start).toBe(night.start + 45);
    undo();
    expect(plan.value!.blocks.find((b) => b.id === night.id)).toBe(night);
    expect(canUndo.value).toBe(false);
    expect(canRedo.value).toBe(true);
  });

  it("shows a conflict with a locked block before anything else", async () => {
    await onScreen();
    await startPlan("empty");
    const cls = addBlock("class", 1)!;
    const study = addBlock("study", 1, 10 * H + 30)!;
    const sums = arithmeticNow.value!;
    expect(sums.blocked).toBe(true);
    expect(sums.conflicts[0]).toMatchObject({ kind: "overlap", locked: true });
    expect(sums.lines[0]).toBe(sums.conflicts[0]!.text);
    expect([...conflicted(sums.conflicts)].sort()).toEqual([cls.id, study.id].sort());
  });
});

describe("What if?: scenarios", () => {
  it("saves a plan under its own name, then saves changes to the same scenario", async () => {
    const c = await onScreen();
    await startPlan("usual");
    nudge(nights()[1]!.id, "start", -45);
    setTitle("Earlier nights");
    const s = (await saveScenario())!;
    expect(s).toMatchObject({ title: "Earlier nights", week: "2026-W50", base: "usual" });
    expect(plan.value?.id).toBe(s.id);
    expect(dirty.value).toBe(false);
    nudge(nights()[2]!.id, "start", -45);
    expect(dirty.value).toBe(true);
    const again = (await saveScenario())!;
    expect(again.id).toBe(s.id);
    expect((await c.planner.scenarios()).map((x) => x.id)).toEqual([s.id]);
    expect((await c.planner.scenario(s.id)).blocks).toEqual(plan.value!.blocks);
  });

  it("names a plan saved without a name after its week", async () => {
    await onScreen();
    await startPlan("usual");
    const s = (await saveScenario())!;
    expect(s.title).toBe("Plan for week 50");
    expect(plan.value?.title).toBe("Plan for week 50");
    expect(dirty.value).toBe(false);
  });

  it("opens a saved scenario, and undo returns to the plan that was on screen", async () => {
    await onScreen();
    await startPlan("usual");
    nudge(nights()[1]!.id, "start", -30);
    setTitle("Half an hour earlier");
    const s = (await saveScenario())!;
    await startPlan("empty");
    expect(await openScenario(s.id)).toBe(true);
    expect(plan.value).toMatchObject({ id: s.id, title: "Half an hour earlier", base: "usual" });
    expect(plan.value!.blocks).toEqual(s.blocks);
    expect(plan.value!.baseBlocks).toEqual(s.baseBlocks);
    expect(arithmeticNow.value?.sleepChangeMin).toBe(30);
    expect(dirty.value).toBe(false);
    undo();
    expect(plan.value?.base).toBe("empty");
  });

  it("makes a copy that saves as a new scenario", async () => {
    const c = await onScreen();
    await startPlan("usual");
    setTitle("First");
    const first = (await saveScenario())!;
    copyPlan();
    expect(plan.value).toMatchObject({ id: null, title: "First (copy)", base: first.id });
    const second = (await saveScenario())!;
    expect(second.id).not.toBe(first.id);
    expect(await c.planner.scenarios()).toHaveLength(2);
  });

  it("archives a scenario: it leaves the list and the plan on screen becomes an unsaved copy", async () => {
    const c = await onScreen();
    await startPlan("usual");
    const s = (await saveScenario())!;
    expect(await archiveScenario(s.id, s.title)).toBe(true);
    expect(await c.planner.scenarios()).toEqual([]);
    expect(plan.value?.id).toBeNull();
    expect(plan.value?.blocks).toEqual(s.blocks);
  });

  it("says why a plan was not saved, and keeps it on screen", async () => {
    const c = await onScreen();
    await startPlan("usual");
    const blocks = plan.value!.blocks;
    c.planner.save = async () => Promise.reject({ code: "invalid_query", message: "A block ends before it starts." });
    expect(await saveScenario()).toBeNull();
    expect(planTrouble.value).toBe("Not saved. A block ends before it starts.");
    expect(plan.value?.blocks).toBe(blocks);
    expect(plan.value?.id).toBeNull();
  });
});
