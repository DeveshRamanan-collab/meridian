/**
 * What if?, finding a change (src/app/views/whatif/change-rules.ts and change-state.ts), under
 * Node: what is asked of the planner, how its answers are said, and what taking a proposed
 * change does to the plan on screen, on the mock core (which runs the real planner).
 */
import { afterEach, describe, expect, it } from "vitest";
import type { MeridianCore, PlanBlock, PlanEdit, PlanFrontier, PlanFrontierPoint, PlanSearch, PlanSolution, PlanSubstitutionOption } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { switchCore } from "@/app/core";
import { setDisplayZone, setWeeks } from "@/app/selection";
import {
  AMOUNT_MAX,
  AMOUNT_MIN,
  FIT_KINDS,
  FIT_MAX,
  GOALS,
  MEASURES,
  adoptBlocks,
  amountOf,
  axisScale,
  droppedIds,
  editRow,
  editRows,
  editTitle,
  fitAsk,
  fitKey,
  fitOption,
  goalKey,
  goalOf,
  goalWords,
  nightTitle,
  prioritiesOf,
  proposedBlocks,
  roomRows,
  smallestWords,
  tickWords,
  tieWords,
  tradeAxes,
  tradeChanges,
  tradeCost,
  tradeLine,
  tradePoints,
  waysOf,
} from "@/app/views/whatif/change-rules";
import {
  askedFit,
  askedGoal,
  askedTrade,
  clearAsked,
  counted,
  findFit,
  findSmallest,
  findTrades,
  fitDay,
  fitKind,
  fitMin,
  fitPick,
  goalMin,
  goalWhat,
  offer,
  proposal,
  resetChange,
  setFitMin,
  setGoalMin,
  sleepWay,
  stepGoalMin,
  take,
  taken,
  toggleCounted,
  tool,
  tradePick,
  untake,
  wayAt,
} from "@/app/views/whatif/change-state";
import { KINDS, inOrder, kindOf } from "@/app/views/whatif/plan-rules";
import { arithmeticNow, canUndo, nudge, plan, planNow, resetPlan, startPlan, undo } from "@/app/views/whatif/plan-state";

const ZONE = "Australia/Sydney";
const plain = (s: string) => s.replace(/\s/g, " ");
const H = 60;
const DAY = 1440;

function block(id: string, start: number, end: number, more: Partial<PlanBlock> = {}): PlanBlock {
  return { id, kind: "study", start, end, locked: false, source: "you", ...more };
}

function edit(blockId: string, change: PlanEdit["change"], from: [number, number] | null, to: [number, number] | null): PlanEdit {
  const span = (s: [number, number] | null) => (s ? { start: s[0], end: s[1] } : null);
  return { blockId, change, from: span(from), to: span(to), movedMin: 0, text: "" };
}

/** A search answer with only what the words are made from. */
function search(more: Partial<PlanSearch>): PlanSearch {
  return { goal: { type: "sleepOpportunity", addMin: 60 }, method: "exact", feasible: true, penaltyPerDayMin: 60, best: null, ties: [], tieCount: 0, lowerBound: null, gap: null, room: [], lines: [], ...more } as PlanSearch;
}

const solution = (id: string) => ({ edits: [], blocks: [], gainMin: 60, movedMin: 60, daysChanged: 1, cost: 120, text: id }) as PlanSolution;

// ───────────────────────────────────────────────────────────── rules

describe("Finding a change: what is asked", () => {
  it("takes amounts in whole quarter hours, from 15 minutes to 10 hours", () => {
    expect(amountOf(52)).toBe(45);
    expect(amountOf(53)).toBe(60);
    expect(amountOf(0)).toBe(AMOUNT_MIN);
    expect(amountOf(-30)).toBe(AMOUNT_MIN);
    expect(amountOf(5000)).toBe(AMOUNT_MAX);
    expect(amountOf(Number.NaN)).toBe(AMOUNT_MIN);
  });

  it("builds the planner's goal from what was chosen, and says it", () => {
    expect(goalOf("sleep", 180, "earlier")).toEqual({ type: "sleepOpportunity", addMin: 180, direction: "earlier" });
    expect(goalOf("sleep", 61, "either")).toEqual({ type: "sleepOpportunity", addMin: 60, direction: "either" });
    expect(goalOf("evening", 60, "later")).toEqual({ type: "eveningFree", addMin: 60 });
    expect(goalOf("study", 120, "earlier")).toEqual({ type: "weeklyTotal", kind: "study", addMin: 120 });
    expect(goalOf("workout", 45, "earlier")).toEqual({ type: "weeklyTotal", kind: "workout", addMin: 45 });

    expect(goalWords(goalOf("sleep", 180, "earlier"))).toBe("3 h 00 min more sleep opportunity");
    expect(goalWords(goalOf("evening", 60, "earlier"))).toBe("1 h 00 min more open evening time");
    expect(goalWords(goalOf("study", 30, "earlier"))).toBe("30 min more study");
    expect(goalWords(goalOf("workout", 45, "earlier"))).toBe("45 min more workout time");
    // Every goal on offer has a way to be said.
    for (const g of GOALS) expect(goalWords(goalOf(g.what, 60, "earlier"))).toContain(g.of);
  });

  it("keys a goal by everything the answer depends on", () => {
    const keys = [goalOf("sleep", 60, "earlier"), goalOf("sleep", 60, "later"), goalOf("sleep", 75, "earlier"), goalOf("evening", 60, "earlier"), goalOf("study", 60, "earlier"), goalOf("workout", 60, "earlier")].map(goalKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(goalKey({ type: "sleepOpportunity", addMin: 60 })).toBe(goalKey(goalOf("sleep", 60, "earlier")));
  });

  it("asks for something to fit in within its limits", () => {
    expect(fitAsk("study", 30, 2)).toEqual({ kind: "study", minutes: 30, day: 2 });
    expect(fitAsk("workout", 900, 9)).toEqual({ kind: "workout", minutes: FIT_MAX, day: 6 });
    expect(fitAsk("meal", 1, -3)).toEqual({ kind: "meal", minutes: 15, day: 0 });
    expect(fitKey(fitAsk("study", 30, 2))).not.toBe(fitKey(fitAsk("study", 30, 3)));
    // A night and leisure are where the time comes from, never what is fitted in.
    expect(FIT_KINDS).not.toContain("sleep");
    expect(FIT_KINDS).not.toContain("free");
    for (const k of FIT_KINDS) expect(kindOf(k)).toBeTruthy();
  });

  it("calls planned time off leisure, so it is not confused with the free time it takes from", () => {
    expect(KINDS.find((k) => k.kind === "free")?.label).toBe("Leisure");
  });
});

describe("Finding a change: a proposed plan on the calendar", () => {
  const now = [block("a", 9 * H, 10 * H), block("b", 12 * H, 13 * H), block("n", -H, 7 * H, { kind: "sleep", source: "usual" })];

  it("outlines only the blocks that would be somewhere else, another length or new", () => {
    const proposed = [now[0]!, { ...now[1]!, start: 11 * H, end: 12 * H }, { ...now[2]!, start: -2 * H }, block("added", 15 * H, 16 * H)];
    expect(proposedBlocks(now, proposed).map((b) => b.id)).toEqual(["b", "n", "added"]);
    expect(proposedBlocks(now, now)).toEqual([]);
  });

  it("knows which blocks a proposal would take out", () => {
    expect([...droppedIds(now, [now[0]!, now[2]!])]).toEqual(["b"]);
    expect(droppedIds(now, now).size).toBe(0);
  });

  it("gives a block the planner made an id of the plan's own, so a second proposal cannot collide with it", () => {
    const first = adoptBlocks(now, [...now, block("added", 15 * H, 16 * H)]);
    expect(first.map((b) => b.id)).toEqual(["a", "b", "n", "you-study-1"]);
    expect(first[3]).toMatchObject({ kind: "study", start: 15 * H, end: 16 * H, source: "you" });
    // Blocks already in the plan are the same objects, untouched.
    expect(first[0]).toBe(now[0]);
    const second = adoptBlocks(first, [...first, block("added", 17 * H, 18 * H), block("added-1", 19 * H, 20 * H, { kind: "workout" })]);
    expect(second.map((b) => b.id)).toEqual(["a", "b", "n", "you-study-1", "you-study-2", "you-workout-1"]);
    expect(new Set(second.map((b) => b.id)).size).toBe(second.length);
  });
});

describe("Finding a change: a change, row by row", () => {
  it("names a night by the evening it starts and the morning it ends", () => {
    expect(nightTitle(0)).toBe("Sun night, to Mon");
    expect(nightTitle(1)).toBe("Mon night, to Tue");
    expect(nightTitle(6)).toBe("Sat night, to Sun");
    expect(nightTitle(7)).toBe("Sun night, to Mon");
    expect(editTitle(block("n", -H, 7 * H, { kind: "sleep" }))).toBe("Sun night, to Mon");
    // A night that ends exactly at midnight belongs to the day it ends on, not the next.
    expect(editTitle(block("n", 16 * H, DAY, { kind: "sleep" }))).toBe("Sun night, to Mon");
    expect(editTitle(block("n", 2 * DAY + 23 * H, 3 * DAY + 7 * H, { kind: "sleep" }))).toBe("Wed night, to Thu");
    expect(editTitle(block("g", 18 * H, 19 * H, { kind: "workout", label: "Gym with Priya" }))).toBe("Gym with Priya");
    expect(editTitle(block("s", 18 * H, 19 * H))).toBe("Study");
  });

  it("says each kind of edit from the planner's own minutes", () => {
    const night = block("n", -H, 7 * H, { kind: "sleep" });
    const longer = { ...night, start: -2.5 * H };
    expect(editRow(edit("n", "lengthened", [-H, 7 * H], [-2.5 * H, 7 * H]), [night], [longer])).toMatchObject({ id: "n", kind: "sleep", title: "Sun night, to Mon", change: "+1 h 30 min", way: "more" });
    expect(plain(editRow(edit("n", "lengthened", [-H, 7 * H], [-2.5 * H, 7 * H]), [night], [longer]).was!)).toBe("Sun 11:00 pm to Mon 7:00 am");
    expect(plain(editRow(edit("n", "lengthened", [-H, 7 * H], [-2.5 * H, 7 * H]), [night], [longer]).now!)).toBe("Sun 9:30 pm to Mon 7:00 am");

    const run = block("r", 18.25 * H, 19.25 * H, { kind: "workout", label: "Outdoor run" });
    expect(editRow(edit("r", "shortened", [18.25 * H, 19.25 * H], [18.25 * H, 18.75 * H]), [run], [{ ...run, end: 18.75 * H }])).toMatchObject({ title: "Outdoor run", change: "−30 min", way: "less" });
    expect(editRow(edit("r", "moved", [18.25 * H, 19.25 * H], [17 * H, 18 * H]), [run], [{ ...run, start: 17 * H, end: 18 * H }])).toMatchObject({ change: "1 h 15 min earlier", way: "moved" });
    expect(editRow(edit("r", "moved", [18.25 * H, 19.25 * H], [19 * H, 20 * H]), [run], [{ ...run, start: 19 * H, end: 20 * H }])).toMatchObject({ change: "45 min later", way: "moved" });

    // A new block has no "now"; one taken out has no "would be". Both say their whole length as the change.
    const added = editRow(edit("added", "added", null, [7 * H, 9 * H]), [], [block("added", 7 * H, 9 * H)]);
    expect(added).toMatchObject({ title: "Study", was: null, change: "+2 h 00 min", way: "more" });
    expect(plain(added.now!)).toBe("Mon 7:00 am to 9:00 am");
    const removed = editRow(edit("r", "removed", [18.25 * H, 19.25 * H], null), [run], []);
    expect(removed).toMatchObject({ title: "Outdoor run", now: null, change: "−1 h 00 min", way: "less" });
    expect(plain(removed.was!)).toBe("Mon 6:15 pm to 7:15 pm");
  });

  it("keeps the planner's order, and survives an edit to a block it cannot find", () => {
    const rows = editRows([edit("b", "moved", [0, 60], [60, 120]), edit("ghost", "removed", [0, 60], null)], [block("b", 0, 60)], [block("b", 60, 120)]);
    expect(rows.map((r) => r.id)).toEqual(["b", "ghost"]);
    expect(rows[1]).toMatchObject({ title: "A block", change: "−1 h 00 min" });
  });
});

describe("Finding a change: the smallest change in words", () => {
  it("lists every change that costs the least, the planner's first choice first", () => {
    expect(waysOf(search({}))).toEqual([]);
    const s = search({ best: solution("first"), ties: [solution("second"), solution("third")], tieCount: 3 });
    expect(waysOf(s).map((w) => w.text)).toEqual(["first", "second", "third"]);
  });

  it("says what smallest means, and how sure the planner is", () => {
    expect(smallestWords(search({ method: "exact" }))).toBe("No smaller change reaches it. Smallest means the fewest minutes moved, with each night changed counted as 1 h 00 min more.");
    expect(smallestWords(search({ method: "exact", goal: { type: "weeklyTotal", kind: "study", addMin: 60 }, penaltyPerDayMin: 45 }))).toBe("No smaller change reaches it. Smallest means the fewest minutes moved, with each day changed counted as 45 min more.");
    expect(smallestWords(search({ method: "beam", goal: { type: "eveningFree", addMin: 60 }, gap: 15 }))).toBe("The best change found. It is at most 15 min from the smallest possible. Smallest means the fewest minutes moved, with each day changed counted as 1 h 00 min more.");
    expect(smallestWords(search({ method: "beam", goal: { type: "eveningFree", addMin: 60 }, gap: 0 }))).toMatch(/^The best change found, and none can be smaller\./);
    expect(smallestWords(search({ method: "beam", goal: { type: "eveningFree", addMin: 60 }, gap: null }))).toMatch(/^The best change found, and none can be smaller\./);
  });

  it("counts the other changes that cost the same, and says when not all are listed", () => {
    expect(tieWords(search({ best: solution("a"), tieCount: 1 }))).toBeNull();
    expect(tieWords(search({ best: solution("a"), ties: [solution("b")], tieCount: 2 }))).toBe("1 other change costs exactly the same.");
    expect(tieWords(search({ best: solution("a"), ties: [solution("b"), solution("c")], tieCount: 3 }))).toBe("2 other changes cost exactly the same.");
    expect(tieWords(search({ best: solution("a"), ties: [solution("b"), solution("c")], tieCount: 81 }))).toBe("80 other changes cost exactly the same. The 2 most evenly spread are listed.");
  });

  it("names each night or day in the list of what limits it", () => {
    const room = [
      { date: "2026-12-07", minutes: 90, limit: "the 1 h 30 min a night may move" },
      { date: "2026-12-12", minutes: 0, limit: "the night is locked" },
    ] as PlanSearch["room"];
    expect(roomRows(search({ room }))).toEqual([
      { date: "2026-12-07", name: "Sun night, to Mon", minutes: "1 h 30 min", limit: "the 1 h 30 min a night may move" },
      { date: "2026-12-12", name: "Fri night, to Sat", minutes: "none", limit: "the night is locked" },
    ]);
    expect(roomRows(search({ room, goal: { type: "weeklyTotal", kind: "workout", addMin: 60 } })).map((r) => r.name)).toEqual(["Monday", "Saturday"]);
  });
});

describe("Finding a change: trade-offs in words", () => {
  const point = (id: string, change: Partial<PlanFrontierPoint["change"]>, more: Partial<PlanFrontierPoint> = {}): PlanFrontierPoint =>
    ({ id, blocks: [], edits: [], measures: {}, change: { sleep_opportunity: 0, workout_hours: 0, evening_flexibility: 0, study_hours: 0, ...change }, movedMin: 480, daysChanged: 7, cost: 900, score: 0, text: "", ...more }) as PlanFrontierPoint;
  const frontier = (points: PlanFrontierPoint[], shown: string[]): PlanFrontier => ({ points, shown, found: points.length, exhaustive: true }) as PlanFrontier;

  it("weighs each counted thing the same", () => {
    expect(prioritiesOf(["study_hours", "sleep_opportunity"])).toEqual([
      { kind: "sleep_opportunity", weight: 1 },
      { kind: "study_hours", weight: 1 },
    ]);
    expect(prioritiesOf(MEASURES.map((m) => m.kind))).toHaveLength(4);
  });

  it("letters the weeks the planner chose to show, and leaves the plan as it is without one", () => {
    const f = frontier([point("current", {}), point("w1", { sleep_opportunity: 270 }), point("w2", {}), point("w9", { sleep_opportunity: 45 })], ["current", "w1", "w9", "gone"]);
    const points = tradePoints(f);
    expect(points.map((t) => [t.id, t.letter, t.current])).toEqual([
      ["current", null, true],
      ["w1", "A", false],
      ["w9", "B", false],
    ]);
    expect(tradeLine(points[0]!)).toBe("The plan as it is");
    expect(tradeLine(points[1]!)).toBe("Week A: Sleep opportunity +4 h 30 min");
  });

  it("sets against each other the two counted things that differ most, sleep opportunity up the side", () => {
    const points = tradePoints(frontier([point("current", {}), point("w1", { sleep_opportunity: 600, evening_flexibility: -360, workout_hours: -60 }), point("w2", { sleep_opportunity: 60, evening_flexibility: 180, workout_hours: -120 })], ["current", "w1", "w2"]));
    expect(tradeAxes(points, ["sleep_opportunity", "evening_flexibility", "workout_hours", "study_hours"])).toEqual(["evening_flexibility", "sleep_opportunity"]);
    // Only what is counted is put on an axis.
    expect(tradeAxes(points, ["workout_hours", "evening_flexibility"])).toEqual(["evening_flexibility", "workout_hours"]);
    expect(tradeAxes(points, ["workout_hours", "study_hours"])).toEqual(["workout_hours", "study_hours"]);
    // With nothing to go on, two different things all the same.
    const [x, y] = tradeAxes([], []);
    expect(x).not.toBe(y);
  });

  it("gives an axis round marks that hold every week and zero", () => {
    expect(axisScale([0, 45, 630])).toEqual({ min: 0, max: 720, ticks: [0, 180, 360, 540, 720] });
    expect(axisScale([-360, 180])).toEqual({ min: -360, max: 240, ticks: [-360, -240, -120, 0, 120, 240] });
    // Nothing differs: still a range, with zero inside it.
    const flat = axisScale([0, 0]);
    expect(flat.min).toBeLessThan(0);
    expect(flat.max).toBeGreaterThan(0);
    expect(flat.ticks).toContain(0);
    for (const values of [[0], [-15, 15], [0, 1440 * 3], [-45, 0]]) {
      const s = axisScale(values);
      expect(s.min).toBeLessThanOrEqual(Math.min(0, ...values));
      expect(s.max).toBeGreaterThanOrEqual(Math.max(0, ...values));
      expect(s.ticks).toContain(0);
      expect(s.ticks.length).toBeLessThanOrEqual(8);
    }
  });

  it("writes axis marks short", () => {
    expect(tickWords(0)).toBe("0");
    expect(tickWords(120)).toBe("+2 h");
    expect(tickWords(-90)).toBe("−1 h 30");
    expect(tickWords(30)).toBe("+30 min");
    expect(tickWords(-45)).toBe("−45 min");
  });

  it("says a week as its changes and what it costs", () => {
    const p = point("w1", { sleep_opportunity: 345, workout_hours: -120, evening_flexibility: 105 }, { daysChanged: 1, movedMin: 525 });
    expect(tradeChanges(p)).toEqual([
      { kind: "sleep_opportunity", label: "Sleep opportunity", value: "+5 h 45 min", way: "more" },
      { kind: "evening_flexibility", label: "Open evenings", value: "+1 h 45 min", way: "more" },
      { kind: "workout_hours", label: "Workouts", value: "−2 h 00 min", way: "less" },
    ]);
    expect(tradeCost(p)).toBe("1 day changed, 8 h 45 min moved");
    expect(tradeCost(point("w2", {}))).toBe("7 days changed, 8 h 00 min moved");
    expect(tradeLine({ id: "w3", letter: "C", current: false, point: point("w3", {}) })).toBe("Week C: the same on all four");
  });
});

// ───────────────────────────────────────────────────────────── the tools, on the mock core

const realNow = planNow.now;
const mock = () => createMockMeridian({ latencyMs: 0, timeScale: 0 });

async function onScreen(c: MeridianCore = mock()): Promise<MeridianCore> {
  expect(await switchCore(async () => c)).toBe(true);
  setDisplayZone(ZONE);
  setWeeks(await c.briefing.weeks());
  planNow.now = () => DEFAULT_NOW;
  resetPlan();
  resetChange();
  expect(await startPlan("usual")).toBe(true);
  return c;
}

afterEach(async () => {
  planNow.now = realNow;
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

const ask = () => {
  const p = plan.value!;
  return { week: p.week, blocks: p.blocks, constraints: p.constraints, zone: p.zone };
};

describe("Finding a change: the smallest change, taken", () => {
  it("asks for what the controls say, and only when asked", async () => {
    await onScreen();
    expect(askedGoal.value).toBeNull();
    goalWhat.value = "sleep";
    setGoalMin(170);
    expect(goalMin.value).toBe(165);
    stepGoalMin(1);
    expect(goalMin.value).toBe(180);
    stepGoalMin(-100);
    expect(goalMin.value).toBe(AMOUNT_MIN);
    setGoalMin(180);
    sleepWay.value = "earlier";
    expect(askedGoal.value).toBeNull();
    wayAt.value = 3;
    findSmallest();
    expect(askedGoal.value).toEqual({ type: "sleepOpportunity", addMin: 180, direction: "earlier" });
    expect(wayAt.value).toBe(0);
    // Changing a control afterwards does not change what was asked.
    setGoalMin(60);
    expect(askedGoal.value?.addMin).toBe(180);
  });

  it("outlines the planner's answer, and makes it the plan as one step that undo takes back", async () => {
    const c = await onScreen();
    const before = plan.value!;
    setGoalMin(180);
    findSmallest();
    const s = await c.planner.minimumChange({ ...ask(), goal: askedGoal.value! });
    expect(s.feasible).toBe(true);
    const way = waysOf(s)[0]!;
    expect(way.gainMin).toBe(180);

    // The outlines are the blocks that would change, and nothing has changed yet.
    offer(way.blocks);
    expect(proposal.value).toBe(way.blocks);
    expect(proposedBlocks(before.blocks, proposal.value!).map((b) => b.id)).toEqual(way.edits.map((e) => e.blockId));
    expect(plan.value).toBe(before);
    expect(canUndo.value).toBe(false);
    expect(arithmeticNow.value?.sleepChangeMin).toBe(0);

    expect(take(way.blocks, `The plan now has ${goalWords(s.goal)}.`)).toBe(true);
    // The planner's own arithmetic on the new plan agrees with what it promised.
    expect(arithmeticNow.value?.sleepChangeMin).toBe(180);
    expect(arithmeticNow.value?.conflicts).toEqual([]);
    expect(plan.value!.blocks).toEqual(way.blocks);
    expect(taken.value).toBe("The plan now has 3 h 00 min more sleep opportunity.");
    // What was asked is put away, so the same request is not made of the new plan unasked.
    expect(askedGoal.value).toBeNull();
    expect(proposal.value).toBeNull();
    expect(canUndo.value).toBe(true);

    expect(untake()).toBe(true);
    expect(plan.value).toEqual(before);
    expect(plan.value!.blocks).toBe(before.blocks);
    expect(taken.value).toBeNull();
    expect(canUndo.value).toBe(false);
  });

  it("stops showing a proposal the moment the plan it was worked out for changes", async () => {
    const c = await onScreen();
    findSmallest();
    const s = await c.planner.minimumChange({ ...ask(), goal: askedGoal.value! });
    offer(s.best!.blocks);
    expect(proposal.value).not.toBeNull();
    const workout = inOrder(plan.value!.blocks).find((b) => b.kind === "workout")!;
    expect(nudge(workout.id, "move", 15)).toBe(true);
    expect(proposal.value).toBeNull();
    // Back on the plan it was for, it is shown again.
    expect(undo()).toBe(true);
    expect(proposal.value).toBe(s.best!.blocks);
    offer(null);
    expect(proposal.value).toBeNull();
  });

  it("only takes back what was taken while that plan is still on screen", async () => {
    const c = await onScreen();
    findSmallest();
    const s = await c.planner.minimumChange({ ...ask(), goal: askedGoal.value! });
    take(s.best!.blocks, "Taken.");
    expect(taken.value).toBe("Taken.");
    const workout = inOrder(plan.value!.blocks).find((b) => b.kind === "workout")!;
    nudge(workout.id, "move", 15);
    // Something else has been done since: the note goes, and its Undo would undo the wrong thing.
    expect(taken.value).toBeNull();
    const now = plan.value;
    expect(untake()).toBe(false);
    expect(plan.value).toBe(now);
    // Undoing that other change brings the note back with the plan it describes.
    undo();
    expect(taken.value).toBe("Taken.");
    // Asking for something new puts the note away for good.
    findSmallest();
    expect(taken.value).toBeNull();
  });

  it("says why when no change can reach the goal, with what limits each night", async () => {
    const c = await onScreen();
    const s = await c.planner.minimumChange({ ...ask(), goal: goalOf("sleep", 600, "later") });
    expect(s.feasible).toBe(false);
    expect(waysOf(s)).toEqual([]);
    expect(s.lines[0]).toMatch(/^No plan can add 10 h 00 min of sleep opportunity/);
    const rows = roomRows(s);
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) night, to (Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(r.name))).toBe(true);
    expect(rows.every((r) => r.limit.length > 0)).toBe(true);
  });

  it("reaches an evening goal by search, and says how far from the smallest it may be", async () => {
    const c = await onScreen();
    const s = await c.planner.minimumChange({ ...ask(), goal: goalOf("evening", 60, "earlier") });
    expect(s.method).toBe("beam");
    expect(s.feasible).toBe(true);
    expect(smallestWords(s)).toMatch(s.gap && s.gap > 0 ? /^The best change found\. It is at most .+ from the smallest possible\./ : /^The best change found, and none can be smaller\./);
    const rows = editRows(s.best!.edits, plan.value!.blocks, s.best!.blocks);
    expect(rows.length).toBe(s.best!.edits.length);
    expect(rows.every((r) => r.was !== null && r.now !== null)).toBe(true);
  });
});

describe("Finding a change: fitting something in, taken", () => {
  it("asks for the kind, length and day chosen", async () => {
    await onScreen();
    fitKind.value = "study";
    setFitMin(500);
    expect(fitMin.value).toBe(FIT_MAX);
    setFitMin(30);
    fitDay.value = 2;
    fitPick.value = "sleep";
    expect(askedFit.value).toBeNull();
    findFit();
    expect(askedFit.value).toEqual({ kind: "study", minutes: 30, day: 2 });
    expect(fitPick.value).toBeNull();
  });

  it("shows each place the time could come from with the planner's own sums, and why not where it cannot", async () => {
    const c = await onScreen();
    const sub = await c.planner.substitute({ ...ask(), add: fitAsk("study", 30, 2) });
    expect(sub.options.map((o) => o.source)).toEqual(["leisure", "gap", "sleep"]);
    const [leisure, gap, sleep] = sub.options.map(fitOption);

    // The usual week plans no leisure, so none can give up time.
    expect(leisure).toMatchObject({ title: "From leisure", feasible: false, placed: null, sums: [] });
    expect(leisure!.reason).toMatch(/leisure/);

    expect(gap).toMatchObject({ title: "From open time", feasible: true, reason: null });
    expect(plain(gap!.placed!)).toMatch(/^Wed \d{1,2}:\d{2} [ap]m to \d{1,2}:\d{2} [ap]m$/);
    expect(sleep).toMatchObject({ title: "From that night", feasible: true });

    // The planner's first sentence says where the block goes, which the card says itself; the
    // three after it are leisure, free time and sleep opportunity, and one of them changes.
    for (const o of sub.options.filter((x) => x.feasible)) {
      expect(o.lines).toHaveLength(4);
      expect(o.lines[0]).toMatch(/^Study on Wednesday, Wed /);
      expect(o.lines.slice(1).map((l) => l.split(/ (=|unchanged)/)[0])).toEqual(["Leisure", "Free time", "Sleep opportunity"]);
    }
    expect(gap!.sums.map((s) => s.changed)).toEqual([false, true, false]);
    expect(sleep!.sums.map((s) => s.changed)).toEqual([false, false, true]);
    expect(gap!.sums[1]!.text).toMatch(/^Free time = .+ − 30 min = .+ this week\.$/);
  });

  it("adds the block where it was shown, and a second one never takes the first one's id", async () => {
    const c = await onScreen();
    const count = plan.value!.blocks.length;
    const free = arithmeticNow.value!.freeMin;
    findFit();
    const first = (await c.planner.substitute({ ...ask(), add: fitAsk("study", 30, 2) })).options.find((o) => o.source === "gap")!;
    expect(take(first.blocks!, "30 min of study added on Wednesday.")).toBe(true);
    expect(askedFit.value).toBeNull();
    expect(plan.value!.blocks).toHaveLength(count + 1);
    const added = plan.value!.blocks.find((b) => b.id === "you-study-1")!;
    expect(added).toMatchObject({ kind: "study", start: first.placed!.start, end: first.placed!.end, source: "you" });
    expect(plan.value!.blocks.some((b) => b.id === "added")).toBe(false);
    expect(arithmeticNow.value!.freeMin).toBe(free - 30);
    expect(arithmeticNow.value!.conflicts).toEqual([]);

    const second = (await c.planner.substitute({ ...ask(), add: fitAsk("study", 45, 4) })).options.find((o) => o.source === "gap")!;
    take(second.blocks!, "45 min of study added on Friday.");
    expect(plan.value!.blocks.filter((b) => b.kind === "study").map((b) => b.id)).toEqual(["you-study-1", "you-study-2"]);
    expect(arithmeticNow.value!.freeMin).toBe(free - 75);

    // Each was one step.
    undo();
    expect(plan.value!.blocks).toHaveLength(count + 1);
    undo();
    expect(plan.value!.blocks).toHaveLength(count);
  });

  it("takes time from that night when asked to, and the sums say so", async () => {
    const c = await onScreen();
    const sleepBefore = arithmeticNow.value!.sleepOpportunityMin;
    const o = (await c.planner.substitute({ ...ask(), add: fitAsk("workout", 30, 2) })).options.find((x) => x.source === "sleep")!;
    expect(o.feasible).toBe(true);
    take(o.blocks!, "30 min of workout added on Wednesday.");
    expect(arithmeticNow.value!.sleepOpportunityMin).toBe(sleepBefore - 30);
    expect(arithmeticNow.value!.sleepOpportunityMin - sleepBefore).toBe(o.sleepChangeMin);
  });
});

describe("Finding a change: trade-offs, taken", () => {
  it("keeps at least two things counted", async () => {
    await onScreen();
    expect(counted.value).toHaveLength(4);
    expect(toggleCounted("study_hours")).toBe(true);
    expect(toggleCounted("workout_hours")).toBe(true);
    expect(counted.value).toEqual(["sleep_opportunity", "evening_flexibility"]);
    expect(toggleCounted("sleep_opportunity")).toBe(false);
    expect(counted.value).toEqual(["sleep_opportunity", "evening_flexibility"]);
    // Counted again, it goes back in its usual place.
    expect(toggleCounted("workout_hours")).toBe(true);
    expect(counted.value).toEqual(["sleep_opportunity", "evening_flexibility", "workout_hours"]);
    tradePick.value = "w1";
    findTrades();
    expect(askedTrade.value).toEqual(["sleep_opportunity", "evening_flexibility", "workout_hours"]);
    expect(tradePick.value).toBeNull();
  });

  it("shows the weeks the planner chose, each as a change from the plan, and makes one the plan", async () => {
    const c = await onScreen();
    findTrades();
    const f = await c.planner.frontier({ ...ask(), priorities: prioritiesOf(askedTrade.value!) });
    const points = tradePoints(f);
    expect(points[0]).toMatchObject({ id: "current", letter: null, current: true });
    const others = points.slice(1);
    expect(others.length).toBeGreaterThan(0);
    expect(others.length).toBeLessThanOrEqual(7);
    expect(others.map((t) => t.letter)).toEqual(others.map((_, i) => String.fromCharCode(65 + i)));
    // The plan as it is changes nothing; every other week changes something and says what.
    expect(tradeChanges(points[0]!.point)).toEqual([]);
    for (const t of others) expect(tradeChanges(t.point).length).toBeGreaterThan(0);

    const [x, y] = tradeAxes(points, askedTrade.value!);
    expect(x).not.toBe(y);
    const scale = axisScale(f.points.map((p) => p.change[y]));
    for (const p of f.points) {
      expect(p.change[y]).toBeGreaterThanOrEqual(scale.min);
      expect(p.change[y]).toBeLessThanOrEqual(scale.max);
    }

    const week = others[0]!;
    const sleepBefore = arithmeticNow.value!.sleepOpportunityMin;
    const rows = editRows(week.point.edits, plan.value!.blocks, week.point.blocks);
    expect(rows).toHaveLength(week.point.edits.length);
    tradePick.value = week.id;
    expect(take(week.point.blocks, `Week ${week.letter} is now the plan.`)).toBe(true);
    expect(arithmeticNow.value!.sleepOpportunityMin - sleepBefore).toBe(week.point.change.sleep_opportunity);
    expect(arithmeticNow.value!.conflicts).toEqual([]);
    expect(taken.value).toBe("Week A is now the plan.");
    expect(askedTrade.value).toBeNull();
    expect(tradePick.value).toBeNull();
  }, 20_000);
});

describe("Finding a change: putting it away", () => {
  it("clears what was asked and the outlines, and keeps the controls as they were", async () => {
    const c = await onScreen();
    tool.value = "fit";
    setGoalMin(240);
    findSmallest();
    findFit();
    findTrades();
    const s = await c.planner.minimumChange({ ...ask(), goal: askedGoal.value! });
    offer(s.best!.blocks);
    clearAsked();
    expect([askedGoal.value, askedFit.value, askedTrade.value, proposal.value]).toEqual([null, null, null, null]);
    expect(goalMin.value).toBe(240);
    expect(tool.value).toBe("fit");
  });

  it("starts again from its first state when the vault changes", async () => {
    await onScreen();
    tool.value = "trade";
    goalWhat.value = "study";
    setGoalMin(240);
    sleepWay.value = "either";
    fitKind.value = "meal";
    fitDay.value = 5;
    toggleCounted("study_hours");
    findSmallest();
    await onScreen();
    expect(tool.value).toBe("smallest");
    expect(goalWhat.value).toBe("sleep");
    expect(goalMin.value).toBe(60);
    expect(sleepWay.value).toBe("earlier");
    expect(fitKind.value).toBe("study");
    expect(fitDay.value).toBe(0);
    expect(counted.value).toHaveLength(4);
    expect(askedGoal.value).toBeNull();
  });
});
