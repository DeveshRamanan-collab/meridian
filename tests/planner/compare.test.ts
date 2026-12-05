/**
 * Side by side (PLAN.md 10.5, A52): the usual week and up to two alternatives under one shared set
 * of rules, with every pinned block identical in every column.
 */
import { describe, expect, it } from "vitest";
import type { PlanBlock } from "@/contracts";
import { comparePlans } from "@/planner/compare";
import { planArithmetic } from "@/planner/arithmetic";

const ZONE = "Australia/Sydney";
const WEEK = "2027-W10"; // 8 to 14 March 2027: no daylight-saving change

const block = (id: string, kind: PlanBlock["kind"], start: number, end: number, extra: Partial<PlanBlock> = {}): PlanBlock => ({ id, kind, start, end, locked: false, source: "you", ...extra });
const night = (w: number, bed: number, wake = 540) => block(`n${w}`, "sleep", w * 1440 + bed, w * 1440 + wake, { source: "usual" });
const tueClass = block("class-tue", "class", 1440 + 540, 1440 + 660, { locked: true, source: "calendar" });
const thuClass = block("class-thu", "class", 3 * 1440 + 840, 3 * 1440 + 960, { locked: true, source: "calendar" });
const usual = [...[0, 1, 2, 3, 4, 5, 6].map((w) => night(w, 60)), tueClass, thuClass];

describe("side by side", () => {
  it("A52: a locked class appears identically in all three, and each alternative is measured against the usual week", () => {
    // earlier nights: lights-out 12:15 instead of 1:00 on four nights, the classes untouched
    const earlier = usual.map((b) => (b.kind === "sleep" && b.start >= 1440 && b.start < 5 * 1440 ? night((b.start - 60) / 1440, 15) : b));
    // the other plan moved Tuesday's class an hour later, dropped Thursday's and added a gym session
    const gym = block("you-workout-1", "workout", 2 * 1440 + 1080, 2 * 1440 + 1170, { bufferBefore: 30, bufferAfter: 30, label: "Gym" });
    const moved = [...usual.filter((b) => b.id !== "class-thu").map((b) => (b.id === "class-tue" ? { ...b, start: b.start + 60, end: b.end + 60 } : b)), gym];
    const c = comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "Usual week", blocks: usual }, { title: "Earlier nights", blocks: earlier, scenarioId: "plan-000000000001" }, { title: "Gym Wednesday", blocks: moved }] });

    expect(c.pinned).toEqual([tueClass, thuClass]);
    for (const col of c.columns) {
      expect(col.blocks.find((b) => b.id === "class-tue")).toEqual(tueClass);
      expect(col.blocks.find((b) => b.id === "class-thu")).toEqual(thuClass);
    }
    expect(c.columns.map((x) => x.restored.map((r) => [r.id, r.was]))).toEqual([[], [], [["class-tue", "moved"], ["class-thu", "missing"]]]);
    expect(c.columns[2]!.restored[0]!.from).toEqual({ ...tueClass, start: tueClass.start + 60, end: tueClass.end + 60 });
    expect(c.columns[2]!.restored[0]!.text).toBe("“Gym Wednesday” had Class at Tue 10:00\u2009am–12:00\u2009pm; it is compared with Class at Tue 9:00\u2009am–11:00\u2009am, as “Usual week” has it.");
    expect(c.columns[2]!.restored[1]!.text).toBe("“Gym Wednesday” had no Class at Thu 2:00\u2009pm–4:00\u2009pm; it is compared with Class at Thu 2:00\u2009pm–4:00\u2009pm, as “Usual week” has it.");

    // the first column is the usual week's own arithmetic; the others are measured against it
    expect(c.columns[0]!.arithmetic).toEqual(planArithmetic({ week: WEEK, zone: ZONE, blocks: c.columns[0]!.blocks }));
    expect(c.columns[1]!.arithmetic.sleepChangeMin).toBe(180);
    expect(c.columns[1]!.arithmetic.lines).toContain("Change = +3 h 00 min (45 min × 4 nights).");
    expect(c.columns[1]!.lines).toEqual(["Against “Usual week”: sleep opportunity +3 h 00 min (45 min × 4 nights), free time −3 h 00 min."]);
    expect(c.columns[1]!.scenarioId).toBe("plan-000000000001");
    expect(c.columns[2]!.totalsChange).toEqual({ sleep: 0, class: 0, shift: 0, study: 0, meal: 0, workout: 90, commute: 0, commitment: 0, free: 0 });
    expect(c.columns[2]!.lines).toEqual(["Against “Usual week”: sleep opportunity no change, free time −2 h 30 min, workouts +1 h 30 min."]);
    expect(c.columns[0]!.totalsChange).toBeNull();
    expect(c.columns[0]!.lines).toEqual([]);

    expect(c.blocked).toBe(false);
    expect(c.lines).toEqual([
      "“Gym Wednesday” had Class at Tue 10:00\u2009am–12:00\u2009pm; it is compared with Class at Tue 9:00\u2009am–11:00\u2009am, as “Usual week” has it.",
      "“Gym Wednesday” had no Class at Thu 2:00\u2009pm–4:00\u2009pm; it is compared with Class at Thu 2:00\u2009pm–4:00\u2009pm, as “Usual week” has it.",
      "Most sleep opportunity: “Earlier nights” (59 h 00 min).",
      "Most free time: “Usual week” (108 h 00 min).",
      "2 pinned blocks are the same in every plan.",
    ]);
    expect(c.scale.inBedMaxMin).toBe(525);
    expect(c.scale.freeMaxMin).toBe(Math.max(...c.columns.flatMap((x) => x.arithmetic.days.map((d) => d.freeMin))));
  });

  it("puts a shared rule on every plan and shows a put-back class's collision before any benefit", () => {
    // the alternative moved its run onto Tuesday morning, where the pinned class goes back
    const run = block("run", "workout", 1440 + 600, 1440 + 660, { label: "Run" });
    const alt = [...usual.filter((b) => b.id !== "class-tue"), run];
    const c = comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "Usual week", blocks: usual }, { title: "Morning run", blocks: alt }], constraints: [{ type: "weeklyTotal", kind: "workout", min: 60 }] });
    expect(c.blocked).toBe(true);
    expect(c.columns[0]!.arithmetic.violations).toHaveLength(1);
    expect(c.columns[1]!.arithmetic.conflicts).toEqual([expect.objectContaining({ a: "class-tue", b: "run", kind: "overlap", minutes: 60, locked: true })]);
    expect(c.columns[1]!.arithmetic.violations).toEqual([]);
    expect(c.lines.slice(0, 3)).toEqual([
      "“Usual week” has no conflicts and breaks 1 rule.",
      "“Morning run” has 1 conflict.",
      "“Morning run” had no Class at Tue 9:00\u2009am–11:00\u2009am; it is compared with Class at Tue 9:00\u2009am–11:00\u2009am, as “Usual week” has it.",
    ]);
    expect(c.constraints).toEqual([{ type: "weeklyTotal", kind: "workout", min: 60 }]);
  });

  it("knows a calendar's class under another id is the same class, and never adds it twice", () => {
    const fromCalendar = usual.map((b) => (b.id === "class-tue" ? { ...b, id: "cal-1", label: "Statistics" } : b));
    const c = comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "Usual week", blocks: usual }, { title: "Calendar", blocks: fromCalendar }] });
    expect(c.columns[1]!.restored).toEqual([]);
    expect(c.columns[1]!.blocks.filter((b) => b.kind === "class")).toEqual([tueClass, thuClass]);
    expect(c.columns[1]!.arithmetic.conflicts).toEqual([]);
    expect(c.columns[1]!.lines).toEqual(["Against “Usual week”: sleep opportunity no change, free time no change."]);
  });

  it("pins what you name and what a keep rule holds, from whichever plan has it", () => {
    const study = block("study-sat", "study", 5 * 1440 + 600, 5 * 1440 + 780);
    const c = comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "A", blocks: usual }, { title: "B", blocks: [...usual, study] }], pinned: [], constraints: [{ type: "keep", blockId: "study-sat" }] });
    expect(c.pinned).toEqual([study]);
    expect(c.columns[0]!.restored).toEqual([{ id: "study-sat", was: "missing", from: null, text: "“A” had no Study at Sat 10:00\u2009am–1:00\u2009pm; it is compared with Study at Sat 10:00\u2009am–1:00\u2009pm, as “B” has it." }]);
    expect(c.columns.every((x) => x.arithmetic.violations.length === 0)).toBe(true);
    // with nothing pinned, a class moved in the second plan stays where that plan has it
    const later = usual.map((b) => (b.id === "class-tue" ? { ...b, start: b.start + 60, end: b.end + 60 } : b));
    const d = comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "A", blocks: usual }, { title: "B", blocks: later }], pinned: [] });
    expect(d.pinned).toEqual([]);
    expect(d.columns[1]!.blocks.find((b) => b.id === "class-tue")!.start).toBe(tueClass.start + 60);
    expect(d.lines).toEqual(["Sleep opportunity is the same in every plan: 56 h 00 min.", "Free time is the same in every plan: 108 h 00 min."]);
    // a changed length is "changed", not "moved"
    const longer = usual.map((b) => (b.id === "class-tue" ? { ...b, end: b.end + 30 } : b));
    const e = comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "A", blocks: usual }, { title: "B", blocks: longer }] });
    expect(e.columns[1]!.restored.map((r) => r.was)).toEqual(["changed"]);
  });

  it("refuses what it cannot compare, naming the problem", () => {
    const q = (o: Partial<Parameters<typeof comparePlans>[0]>) => () => comparePlans({ week: WEEK, zone: ZONE, plans: [{ title: "A", blocks: usual }, { title: "B", blocks: usual }], ...o });
    expect(q({ plans: [{ title: "A", blocks: usual }] })).toThrow("Compare two or three plans");
    expect(q({ plans: [1, 2, 3, 4].map((n) => ({ title: `P${n}`, blocks: usual })) })).toThrow("Compare two or three plans");
    expect(q({ plans: [{ title: " ", blocks: usual }, { title: "B", blocks: usual }] })).toThrow("Plan 1's title must be text of 1 to 80 characters.");
    expect(q({ plans: [{ title: "A", blocks: usual }, { title: "B", blocks: [...usual, usual[0]!] }] })).toThrow("Plan 2: Two blocks share the id n0.");
    expect(q({ pinned: ["nope"] })).toThrow("No plan has a block with the id nope to pin.");
    expect(q({ plans: [{ title: "A", blocks: usual }, { title: "B", blocks: usual.map((b) => (b.id === "class-tue" ? { ...b, kind: "shift" as const } : b)) }] })).toThrow("Plan 2 uses the id class-tue for a different kind of block than the pinned one.");
    expect(q({ week: "next week" })).toThrow("is not an ISO week");
  });
});
