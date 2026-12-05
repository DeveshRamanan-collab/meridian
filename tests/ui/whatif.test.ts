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
import { formatClockSpan } from "@/ui/format";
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
  leftOutWords,
  looksLikeWrongZone,
  markedWeeks,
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
  includeMarked,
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
  setIncludeMarked,
  setPlanWeek,
  setTitle,
  settledKey,
  startPlan,
  stepPlanWeek,
  toggleLock,
  undo,
  usual,
} from "@/app/views/whatif/plan-state";
import {
  againstWords,
  changeWords,
  changedNights,
  coverageWords,
  forecastDayWords,
  forecastMarks,
  forecastOrder,
  forecastScale,
  historySpan,
  nightBars,
  nightName,
  nightRange,
  nightScale,
  outcomeValue,
  qualityWords,
} from "@/app/views/whatif/answer-rules";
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
  it("writes a block's times short enough for a day's column, the half of the day said once where both ends share it", () => {
    const text = (s: string) => s.replace(/\s/g, " ");
    // A late sleeper's night is all morning: "3:15 am–10:15 am" was wider than its column and lost its end to an ellipsis.
    expect(text(formatClockSpan(3 * 60 + 15, 10 * 60 + 15))).toBe("3:15–10:15 am");
    expect(text(formatClockSpan(3 * 60, 10 * 60 + 30))).toBe("3–10:30 am");
    expect(text(formatClockSpan(13 * 60, 17 * 60))).toBe("1–5 pm");
    // Across noon or midnight both ends say theirs.
    expect(text(formatClockSpan(23 * 60 + 15, 31 * 60 + 15))).toBe("11:15 pm–7:15 am");
    expect(text(formatClockSpan(11 * 60, 13 * 60))).toBe("11 am–1 pm");
    // Minutes run on from Monday, so a block later in the week reads the same.
    expect(text(formatClockSpan(3 * 1440 + 195, 3 * 1440 + 615))).toBe("3:15–10:15 am");
    // A block that ends in the same half of the next day is not shortened: "9–8 am" would read as an hour backwards.
    expect(text(formatClockSpan(9 * 60, 32 * 60))).toBe("9 am–8 am");
    expect(text(formatClockSpan(9 * 60, 33 * 60))).toBe("9 am–9 am");
  });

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

  it("says which weeks the usual week left out, and why", () => {
    const left = (...reasons: string[]) => reasons.map((reason, i) => ({ week: `2026-W${10 + i}`, reason }));
    expect(leftOutWords([])).toBeNull();
    expect(leftOutWords(left("travel"))).toBe("1 week was left out for travel.");
    expect(leftOutWords(left("exam tag", "exam tag"))).toBe("2 weeks were left out for an exam tag.");
    expect(leftOutWords(left("travel", "fewer than four nights recorded", "travel", "exam tag"))).toBe("4 weeks were left out: 2 for travel, 1 for having fewer than four nights recorded, 1 for an exam tag.");
    // A reason the interface has not met is said as the core wrote it.
    expect(leftOutWords(left("a public holiday"))).toBe("1 week was left out (a public holiday).");
    expect(markedWeeks(left("travel", "fewer than four nights recorded", "exam tag"))).toBe(2);
    expect(markedWeeks(left("fewer than four nights recorded"))).toBe(0);
    // Every recent week away from home is what a wrong time zone in Settings looks like; a few trips are not.
    expect(looksLikeWrongZone({ fromWeeks: [], excluded: left(...Array<string>(26).fill("travel")) })).toBe(true);
    expect(looksLikeWrongZone({ fromWeeks: [], excluded: left("travel", "travel") })).toBe(false);
    expect(looksLikeWrongZone({ fromWeeks: ["2026-W40"], excluded: left(...Array<string>(12).fill("travel")) })).toBe(false);
    expect(looksLikeWrongZone({ fromWeeks: [], excluded: left(...Array<string>(12).fill("travel"), "exam tag") })).toBe(false);
  });

  it("counts weeks marked as travel or exams in the usual week only when asked, and starts again from it", async () => {
    const c = await onScreen();
    const read = c.planner.usualWeek.bind(c.planner);
    const asked: unknown[] = [];
    c.planner.usualWeek = async (week, o) => {
      asked.push(o);
      return read(week, o);
    };
    await startPlan("usual");
    expect(includeMarked.value).toBe(false);
    expect(asked).toEqual([undefined]);
    nudge(nights()[1]!.id, "start", -30);
    expect(await setIncludeMarked(true)).toBe(true);
    expect(includeMarked.value).toBe(true);
    expect(asked[1]).toEqual({ includeMarked: true });
    // The plan starts again from that usual week, and the plan that was on screen is one undo away.
    expect(samePlan(plan.value!.blocks, plan.value!.baseBlocks)).toBe(true);
    expect(undo()).toBe(true);
    expect(arithmeticNow.value?.sleepChangeMin).toBe(30);
    // Asking for what is already so reads nothing.
    expect(await setIncludeMarked(true)).toBe(true);
    expect(asked).toHaveLength(2);
    // A read that fails leaves the choice as it was.
    c.planner.usualWeek = async () => Promise.reject({ code: "internal", message: "The vault is busy." });
    expect(await setIncludeMarked(false)).toBe(false);
    expect(includeMarked.value).toBe(true);
    expect(planTrouble.value).toBe("Your usual week could not be read. The vault is busy.");
    // A new vault starts with marked weeks left out again.
    resetPlan();
    expect(includeMarked.value).toBe(false);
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

// ───────────────────────────────────────────────────────────── the three answers

/** The plan's worked example on screen: lights-out 45 minutes earlier on four nights. */
async function workedExample(): Promise<{ c: MeridianCore; query: { week: string; blocks: PlanBlock[]; base: PlanBlock[]; zone: string } }> {
  const c = await onScreen();
  await startPlan("usual");
  for (const night of nights().slice(1, 5)) nudge(night.id, "start", -45);
  const p = plan.value!;
  return { c, query: { week: p.week, blocks: p.blocks, base: p.baseBlocks, zone: p.zone } };
}

describe("What if?: the sums in words", () => {
  it("draws each night as a bar against the night it started from", async () => {
    await workedExample();
    const sums = arithmeticNow.value!;
    expect(nightScale(sums)).toBe(720);
    const bars = nightBars(sums);
    expect(bars.map((b) => b.date)).toEqual(sums.nights.map((n) => n.date));
    expect(bars.map((b) => plain(b.change ?? "same"))).toEqual(["same", "+45 min", "+45 min", "+45 min", "+45 min", "same", "same"]);
    expect(bars.map((b) => b.way)).toEqual([null, "more", "more", "more", "more", null, null]);
    for (const [i, b] of bars.entries()) {
      const n = sums.nights[i]!;
      expect(b.share).toBeCloseTo(n.inBedMin / 720, 10);
      expect(b.baseShare).toBeCloseTo(n.baseInBedMin! / 720, 10);
      expect(b.share).toBeLessThanOrEqual(1);
    }
    expect(plain(bars[1]!.value)).toBe("9 h 00 min");
  });

  it("lengthens the scale for a night over twelve hours, and says when a night has no sleep", () => {
    const blocks = [block("long", -3 * H, 11 * H, { kind: "sleep" })];
    const sums = planArithmetic({ week: "2026-W50", zone: ZONE, blocks });
    expect(nightScale(sums)).toBe(14 * H);
    const bars = nightBars(sums);
    expect(bars[0]).toMatchObject({ share: 1, baseShare: null, change: null, way: null });
    expect(bars[1]).toMatchObject({ share: 0, value: "none" });
  });

  it("says a shorter night as less", () => {
    const base = [block("n", -1 * H, 7 * H, { kind: "sleep" })];
    const sums = planArithmetic({ week: "2026-W50", zone: ZONE, blocks: [block("n", 0, 7 * H, { kind: "sleep" })], base });
    expect(nightBars(sums)[0]).toMatchObject({ way: "less", baseShare: 8 / 12 });
    expect(plain(nightBars(sums)[0]!.change!)).toBe("−1 h 00 min");
  });

  it("says a change only when there is one to say", () => {
    expect(changeWords(null)).toBeNull();
    expect(changeWords(0)).toBeNull();
    expect(changeWords(0.2)).toBeNull();
    expect(plain(changeWords(180)!)).toBe("+3 h 00 min");
    expect(againstWords("usual", true)).toBe("Change is against your usual week, as it was when this plan started.");
    expect(againstWords("usual", false)).toBe("This plan started from an empty week, so there is nothing to measure a change against.");
  });

  it("writes an outcome's value as people read it", () => {
    expect(outcomeValue(null, "min")).toBe("—");
    expect(outcomeValue(Number.NaN, "score")).toBe("—");
    expect(outcomeValue(0.913, "none")).toBe("91%");
    expect(outcomeValue(1.4, "none")).toBe("1.4");
    expect(outcomeValue(3.44, "score")).toBe("3.4");
    expect(plain(outcomeValue(437, "min"))).toBe("7 h 17 min");
    expect(plain(outcomeValue(48.2, "ms"))).toBe("48 ms");
  });
});

describe("What if?: similar past nights in words", () => {
  it("names a night by the evening it starts and opens it on the Timeline from 6 pm to noon", () => {
    expect(nightName("2026-12-08")).toBe("Mon night, to Tue 8 Dec");
    expect(nightName("2026-12-07")).toBe("Sun night, to Mon 7 Dec");
    // Sydney is eleven hours ahead in December: 6 pm on the 7th is 07:00 UTC, noon on the 8th is 01:00 UTC.
    expect(nightRange("2026-12-08", ZONE)).toEqual({ start: Date.UTC(2026, 11, 7, 7) / 1000, end: Date.UTC(2026, 11, 8, 1) / 1000 });
    // The night the clocks go back in Sydney (5 April 2026) is an hour longer, and the range still runs 6 pm to noon on the clock.
    expect(nightRange("2026-04-05", ZONE)).toEqual({ start: Date.UTC(2026, 3, 4, 7) / 1000, end: Date.UTC(2026, 3, 5, 2) / 1000 });
    // The night they go forward (4 October 2026) is an hour shorter.
    expect(nightRange("2026-10-04", ZONE)).toEqual({ start: Date.UTC(2026, 9, 3, 8) / 1000, end: Date.UTC(2026, 9, 4, 1) / 1000 });
  });

  it("turns the core's match score into a label and a five-step meter", () => {
    expect(qualityWords(null)).toBeNull();
    expect(qualityWords(0.94)).toMatchObject({ label: "Match 0.94", steps: 5 });
    expect(qualityWords(0.5)?.steps).toBe(3);
    expect(qualityWords(0.08)?.steps).toBe(0);
    expect(qualityWords(1.4)?.steps).toBe(5);
    expect(qualityWords(-0.2)?.steps).toBe(0);
  });

  it("lists the four changed nights of the worked example, each with the recorded nights most like it", async () => {
    const { c, query } = await workedExample();
    const h = await c.planner.history(query);
    const changed = changedNights(h);
    expect(changed.map((n) => n.date)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(h.changedNights).toEqual(changed.map((n) => n.date));
    for (const n of changed) {
      expect(n.analogues.length).toBeGreaterThan(0);
      expect(qualityWords(n.quality)?.label).toMatch(/^Match 0\.\d\d$/);
      // Every listed night is one that was recorded: before today, inside the history's span.
      for (const a of n.analogues) expect(a.date >= h.from && a.date <= h.to, a.date).toBe(true);
    }
    expect(historySpan(h)).toBe("From 365 recorded nights, 30 Nov 2025 to 29 Nov 2026.");
    expect(historySpan({ ...h, historyNights: 1 })).toContain("From 1 recorded night,");
  });

  it("gives only the arithmetic for a night like none recorded, and no estimate", async () => {
    const c = await onScreen();
    await startPlan("usual");
    // Tuesday night: lights-out at 4 am, up at 6.
    const night = nights()[2]!;
    nudge(night.id, "start", 5 * H);
    nudge(night.id, "end", -H);
    const p = plan.value!;
    const query = { week: p.week, blocks: p.blocks, base: p.baseBlocks, zone: p.zone };
    expect(arithmeticNow.value?.sleepChangeMin).toBe(-6 * H);
    const h = await c.planner.history(query);
    expect(h.outsideExperience).toBe(true);
    const [changed] = changedNights(h);
    expect(changed).toMatchObject({ date: "2026-12-09", outsideExperience: true, outlook: [] });
    expect(changed!.text).toMatch(/^Outside your experience: none of your 365 recorded nights in the last year comes close\./);
    // The outcomes with no estimate are listed, in the core's sentence.
    expect(h.unsupported.length).toBeGreaterThan(0);
    expect(h.lines.join(" ")).toContain("No estimate is given for: time asleep,");
    // The forecast has no estimate for that night either, and says why on the day.
    const f = await c.planner.forecast(query);
    for (const o of forecastOrder(f.outcomes).shown) {
      const mark = forecastMarks(o, f.level).find((m) => m.date === "2026-12-09")!;
      expect(mark).toMatchObject({ estimate: null, low: null, high: null });
      expect(mark.words).toBe("Wed 9 Dec: no estimate (outside your experience).");
    }
  });

  it("lists no night when the plan is the week it started from", async () => {
    const c = await onScreen();
    await startPlan("usual");
    const p = plan.value!;
    const h = await c.planner.history({ week: p.week, blocks: p.blocks, base: p.baseBlocks, zone: p.zone });
    expect(changedNights(h)).toEqual([]);
  });
});

describe("What if?: the forecast in words", () => {
  const day = (date: string, estimate: number | null, low: number | null, high: number | null, baseEstimate: number | null = null, withheld: string | null = null) => ({ date, estimate, low, high, baseEstimate, withheld });

  it("fits every estimate, interval end and comparison value on the chart", () => {
    const days = [day("2026-12-07", 400, 300, 500), day("2026-12-08", 460, 380, 520, 430), day("2026-12-09", null, null, null, null, "no workout history")];
    const scale = forecastScale(days)!;
    expect(scale.min).toBeLessThan(300);
    expect(scale.max).toBeGreaterThan(520);
    const marks = forecastMarks({ days, unit: "min" }, 0.8);
    for (const m of marks.slice(0, 2)) for (const v of [m.estimate, m.low, m.high]) expect(v! > 0 && v! < 1).toBe(true);
    expect(marks[0]!.low!).toBeLessThan(marks[0]!.estimate!);
    expect(marks[0]!.estimate!).toBeLessThan(marks[0]!.high!);
    expect(marks[0]!.base).toBeNull();
    expect(marks[1]!.base!).toBeLessThan(marks[1]!.estimate!);
    expect(marks[2]).toMatchObject({ estimate: null, low: null, high: null, base: null });
    expect(forecastScale([day("2026-12-09", null, null, null)])).toBeNull();
    // One flat value still gets a range, so the mark sits mid-chart.
    const flat = forecastMarks({ days: [day("2026-12-07", 3, 3, 3)], unit: "score" }, 0.8)[0]!;
    expect(flat.estimate).toBeCloseTo(0.5, 10);
  });

  it("says each day with the core's numbers", () => {
    expect(plain(forecastDayWords(day("2026-12-08", 469.09, 170.47, 499.45, 434.2), "min", 0.8))).toBe("Tue 8 Dec: 7 h 49 min, 80% interval 2 h 50 min to 8 h 19 min. The plan it is compared with: 7 h 14 min.");
    expect(forecastDayWords(day("2026-12-07", 2.62, 0.69, 4.95), "score", 0.8)).toBe("Mon 7 Dec: 2.6, 80% interval 0.7 to 5.0.");
    expect(forecastDayWords(day("2026-12-09", null, null, null, null, "no workout history"), "score", 0.8)).toBe("Wed 9 Dec: no estimate (no workout history).");
    expect(forecastDayWords(day("2026-12-09", null, null, null), "score", 0.8)).toBe("Wed 9 Dec: no estimate.");
    expect(forecastDayWords(day("2026-12-09", 0.91, null, null), "none", 0.8)).toBe("Wed 9 Dec: 91%.");
  });

  it("shows a forecast only for the outcomes that earned one, with how the intervals did in testing", async () => {
    const { c, query } = await workedExample();
    const f = await c.planner.forecast(query);
    const { shown, withheld } = forecastOrder(f.outcomes);
    expect(shown.map((o) => o.outcome)).toEqual(["sleep.asleep", "log.fog"]);
    expect(withheld.map((o) => o.outcome)).toEqual(["sleep.efficiency", "hrv.night", "log.energy", "log.mood"]);
    expect(shown.length + withheld.length).toBe(f.outcomes.length);
    expect(coverageWords(shown[0]!, f.level)).toBe("In testing, 69% of 51 days fell inside their 80% interval.");
    for (const o of withheld) {
      expect(coverageWords(o, f.level)).toBeNull();
      // An outcome with no forecast says why, in the core's words.
      expect(o.text.length).toBeGreaterThan(0);
    }
    expect(coverageWords({ gate: { ...shown[0]!.gate, coverage80: null } }, f.level)).toBeNull();
    for (const o of shown) {
      const marks = forecastMarks(o, f.level);
      expect(marks.map((m) => m.date)).toEqual(o.days.map((d) => d.date));
      for (const m of marks) for (const v of [m.estimate, m.low, m.high, m.base]) expect(v === null || (v >= 0 && v <= 1)).toBe(true);
    }
    // The changed nights are compared with the plan this one started from.
    expect(forecastMarks(shown[0]!, f.level)[1]!.words).toContain("The plan it is compared with:");
  });
});
