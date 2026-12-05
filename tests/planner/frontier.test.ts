/**
 * The trade-off frontier (PLAN.md 21.5, A56; NOTES L9): on a small case it equals brute force
 * over every whole week the choices make, every week it returns passes the exact arithmetic,
 * and it keeps locked and kept blocks, weekly limits and your priorities.
 */
import { describe, expect, it } from "vitest";
import type { PlanBlock, PlanConstraint, PlanFrontier, PriorityKind } from "@/contracts";
import { planArithmetic } from "@/planner/arithmetic";
import { combinations, frontier, frontierChoices, measuresOf } from "@/planner/frontier";
import { newProblems, PENALTY_PER_DAY, problemKeys } from "@/planner/solver";

const ZONE = "Australia/Sydney";
const WEEK = "2027-W10"; // 8 to 14 March 2027: no daylight-saving change
const KINDS: PriorityKind[] = ["sleep_opportunity", "workout_hours", "evening_flexibility", "study_hours"];

const block = (id: string, kind: PlanBlock["kind"], start: number, end: number, extra: Partial<PlanBlock> = {}): PlanBlock => ({ id, kind, start, end, locked: false, source: "you", ...extra });
const night = (i: number, bed = 23 * 60, wake = 7 * 60, extra: Partial<PlanBlock> = {}) => block(`n${i}`, "sleep", (i - 1) * 1440 + bed, i * 1440 + wake, extra);

/** Work on weekdays, the gym on Monday, Wednesday and Friday evenings, study on Tuesday and Thursday evenings, runs at the weekend. */
function week(): PlanBlock[] {
  return [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => night(i)),
    ...[0, 1, 2, 3, 4].map((d) => block(`work${d}`, "shift", d * 1440 + 9 * 60, d * 1440 + 17 * 60, { locked: true, bufferBefore: 45, label: "Work" })),
    ...[0, 2, 4].map((d) => block(`gym${d}`, "workout", d * 1440 + 19 * 60, d * 1440 + 20 * 60 + 15, { bufferAfter: 15, label: "Gym" })),
    ...[1, 3].map((d) => block(`study${d}`, "study", d * 1440 + 20 * 60, d * 1440 + 22 * 60, { label: "Study" })),
    ...[5, 6].map((d) => block(`run${d}`, "workout", d * 1440 + 18 * 60, d * 1440 + 19 * 60, { label: "Run" })),
  ];
}

/** A small week: only the nights ending Tuesday and Wednesday may move; one evening gym session and one study block. */
function small(): PlanBlock[] {
  return [
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => night(i, 23 * 60, 7 * 60, { locked: i !== 2 && i !== 3 })),
    ...[0, 1, 2, 3, 4].map((d) => block(`work${d}`, "shift", d * 1440 + 10 * 60, d * 1440 + 16 * 60, { locked: true, label: "Work" })),
    block("gym1", "workout", 1440 + 21 * 60 + 30, 1440 + 22 * 60 + 30, { bufferAfter: 15, label: "Gym" }),
    block("study2", "study", 2 * 1440 + 19 * 60, 2 * 1440 + 21 * 60, { label: "Study" }),
  ];
}

const keyOf = (m: Record<PriorityKind, number>, cost: number) => `${KINDS.map((k) => m[k]).join(",")}|${cost}`;

/** Every whole week the choices make, checked with the arithmetic, then the ones no other beats (naively, all pairs). */
function bruteForce(blocks: PlanBlock[], cs: PlanConstraint[] = []): Set<string> {
  const active = new Set(KINDS);
  const days = frontierChoices({ week: WEEK, zone: ZONE, blocks, constraints: cs }, active);
  const parts = days.flatMap((d) => d.parts.map((p) => ({ day: d.day, choices: p.choices })));
  const before = problemKeys(planArithmetic({ week: WEEK, zone: ZONE, blocks, constraints: cs }), cs);
  const weeks: { m: Record<PriorityKind, number>; cost: number }[] = [];
  for (const combo of combinations(parts.map((p) => p.choices.map((c) => ({ c, day: p.day }))))) {
    const bs = combo.reduce((x, { c }) => c.apply(x), blocks);
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: bs, base: blocks, constraints: cs });
    if (newProblems(a, before, cs).length) continue;
    const changedDays = new Set(combo.filter(({ c }) => c.edit).map(({ day }) => day));
    const cost = combo.reduce((s, { c }) => s + c.movedMin, 0) + PENALTY_PER_DAY * changedDays.size;
    weeks.push({ m: measuresOf(WEEK, ZONE, bs), cost });
  }
  const beats = (a: (typeof weeks)[number], b: (typeof weeks)[number]) => a.cost <= b.cost && KINDS.every((k) => a.m[k] >= b.m[k]) && (a.cost < b.cost || KINDS.some((k) => a.m[k] > b.m[k]));
  return new Set(weeks.filter((w) => !weeks.some((o) => beats(o, w))).map((w) => keyOf(w.m, w.cost)));
}

function checkEveryPoint(f: PlanFrontier, blocks: PlanBlock[], cs: PlanConstraint[] = []) {
  const before = problemKeys(planArithmetic({ week: WEEK, zone: ZONE, blocks, constraints: cs }), cs);
  for (const p of f.points) {
    const a = planArithmetic({ week: WEEK, zone: ZONE, blocks: p.blocks, base: blocks, constraints: cs });
    expect(newProblems(a, before, cs), p.id).toEqual([]);
    expect(measuresOf(WEEK, ZONE, p.blocks), p.id).toEqual(p.measures);
    for (const k of KINDS) expect(p.change[k]).toBe(p.measures[k] - f.measures[k]);
    expect(p.cost).toBe(p.movedMin + PENALTY_PER_DAY * p.daysChanged);
  }
}

describe("the trade-off frontier", () => {
  it("on a small exhaustive case equals brute force", () => {
    const blocks = small();
    const f = frontier({ week: WEEK, zone: ZONE, blocks });
    expect(f.exhaustive).toBe(true);
    expect(f.found).toBe(f.points.length);
    expect(f.combinations).toBeGreaterThan(100);
    const mine = new Set(f.points.map((p) => keyOf(p.measures, p.cost)));
    const brute = bruteForce(blocks);
    expect(mine.size).toBe(f.points.length);
    expect([...mine].sort()).toEqual([...brute].sort());
    checkEveryPoint(f, blocks);
  });

  it("equals brute force under a weekly limit and a kept block", () => {
    const blocks = small();
    const cs: PlanConstraint[] = [{ type: "weeklyTotal", kind: "sleep", max: 56 * 60 + 60 }, { type: "keep", blockId: "study2" }];
    const f = frontier({ week: WEEK, zone: ZONE, blocks, constraints: cs });
    expect([...new Set(f.points.map((p) => keyOf(p.measures, p.cost)))].sort()).toEqual([...bruteForce(blocks, cs)].sort());
    for (const p of f.points) {
      expect(p.measures.sleep_opportunity).toBeLessThanOrEqual(56 * 60 + 60);
      expect(p.blocks.find((b) => b.id === "study2")).toEqual(blocks.find((b) => b.id === "study2"));
    }
    checkEveryPoint(f, blocks, cs);
  });

  it("puts the plan as it is first, and shows up to eight different weeks from the list", () => {
    const blocks = week();
    const t = performance.now();
    const f = frontier({ week: WEEK, zone: ZONE, blocks });
    expect(performance.now() - t).toBeLessThan(5000); // PLAN.md 26: under 5 s
    expect(f.points[0]).toMatchObject({ id: "current", cost: 0, edits: [], text: "The plan as it is." });
    expect(f.points[0]!.blocks).toEqual(blocks);
    expect(f.points.length).toBeLessThanOrEqual(200);
    expect(f.found).toBeGreaterThanOrEqual(f.points.length);
    expect(f.shown[0]).toBe("current");
    expect(f.shown.length).toBe(8);
    for (const id of f.shown) expect(f.points.some((p) => p.id === id)).toBe(true);
    // no listed week is beaten by another on every priority at no more cost
    for (const a of f.points) for (const b of f.points) if (a !== b) expect(b.cost <= a.cost && KINDS.every((k) => b.measures[k] >= a.measures[k]) && (b.cost < a.cost || KINDS.some((k) => b.measures[k] > a.measures[k])), `${b.id} beats ${a.id}`).toBe(false);
    // locked blocks never change
    for (const p of f.points) for (const b of blocks.filter((x) => x.locked)) expect(p.blocks.find((x) => x.id === b.id)).toEqual(b);
    checkEveryPoint(f, blocks);
  });

  it("says each week's changes in words that match its numbers", () => {
    const f = frontier({ week: WEEK, zone: ZONE, blocks: small() });
    // Wednesday: lights-out 90 minutes earlier, into the evening after study
    const p = f.points.find((x) => x.edits.length === 1 && x.edits[0]!.blockId === "n3" && x.change.sleep_opportunity === 90)!;
    expect(p.text).toBe("Sleep opportunity +1 h 30 min, evening time −1 h 30 min; 1 day changed, 1 h 30 min moved.");
    expect(p.edits[0]!.text).toBe("Lights-out before Thursday: Wed 11:00\u2009pm → Wed 9:30\u2009pm.");
    expect(p.cost).toBe(90 + PENALTY_PER_DAY);
  });

  it("drops a workout or study block only when its kind is one of your priorities", () => {
    const blocks = week();
    const f = frontier({ week: WEEK, zone: ZONE, blocks, priorities: [{ kind: "sleep_opportunity", weight: 1 }, { kind: "evening_flexibility", weight: 0.5 }] });
    expect(f.priorities.map((p) => p.kind)).toEqual(["sleep_opportunity", "evening_flexibility"]);
    expect(f.points.flatMap((p) => p.edits).some((e) => e.change === "removed")).toBe(false);
    // the weekend run moves into the afternoon; the gym and study cannot (work and its commute fill the day)
    expect(f.points.flatMap((p) => p.edits).some((e) => e.blockId === "run5" && e.change === "moved" && e.text === "Run: Sat 6:00\u2009pm–7:00\u2009pm → Sat 5:00\u2009pm–6:00\u2009pm.")).toBe(true);
    expect(f.points.flatMap((p) => p.edits).some((e) => e.blockId.startsWith("gym") || e.blockId.startsWith("study"))).toBe(false);
    const all = frontier({ week: WEEK, zone: ZONE, blocks });
    expect(all.points.flatMap((p) => p.edits).some((e) => e.blockId === "gym0" && e.change === "removed" && e.to === null)).toBe(true);
  });

  it("thins to a well-spread set when the frontier grows past its cap, and says so", () => {
    const blocks = week();
    const f = frontier({ week: WEEK, zone: ZONE, blocks, maxStates: 40 });
    expect(f.exhaustive).toBe(false);
    expect(f.points[0]!.id).toBe("current");
    expect(f.lines.some((l) => l.includes("may be missing"))).toBe(true);
    checkEveryPoint(f, blocks);
  });

  it("refuses priorities it cannot read", () => {
    expect(() => frontier({ week: WEEK, zone: ZONE, blocks: week(), priorities: [{ kind: "naps" as never, weight: 1 }] })).toThrow(/known kind/);
    expect(() => frontier({ week: WEEK, zone: ZONE, blocks: week(), priorities: [{ kind: "sleep_opportunity", weight: 0 }] })).toThrow(/weight above 0/);
    expect(() => frontier({ week: "2027-W99", zone: ZONE, blocks: week() })).toThrow(/ISO week/);
  });
});
