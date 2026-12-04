/**
 * The insight lifecycle on planted day frames (PLAN.md 20.3; NOTES I3 to I6): invented values with
 * a seeded generator, evaluated import by import as weekly exports would be (each snapshot's last
 * day a Sunday). A sustained change replicates on the weeks after it was shown; a one-week change
 * retires; a lasting association replicates and one that stops retires; a world with nothing
 * planted shows nothing that replicates; a dismissed insight comes back only when its estimate
 * moves by more than its threshold; a snooze ends on its date.
 */
import { describe, expect, it } from "vitest";
import type { DayFrame, FrameLog } from "@/engine/frame";
import { insightGate } from "@/insights/gate";
import { dismiss, emptyState, evaluateSnapshot, restore, snooze, stateOf, wakeSnoozes, type LifecycleState, type StoredInsight } from "@/insights/lifecycle";
import { readerFromFrame } from "@/insights/scan";
import { createRng } from "@/util/random";
import { isoDate, parseIsoDate } from "@/util/tz";

const START = parseIsoDate("2026-01-05"); // a Monday
const DAYS = 7 * 60;

interface Plant {
  rhr?: (day: number) => number;
  steps?: (day: number) => number;
}

/** Days from START: resting heart rate 55 ± 1.5 bpm, steps 8000 ± 1500, sleep 7 h ± 30 min, everything well recorded. */
function frame(seed: string, plant: Plant = {}): DayFrame {
  const rng = createRng(seed);
  const col = (f: (i: number) => number) => Float64Array.from({ length: DAYS }, (_, i) => f(i));
  return {
    firstDay: START,
    dates: Array.from({ length: DAYS }, (_, i) => isoDate(START + i)),
    columns: {
      "hr.resting": col((i) => 55 + 1.5 * rng.normal() + (plant.rhr?.(i) ?? 0)),
      steps: col((i) => Math.max(0, 8000 + 1500 * rng.normal() + (plant.steps?.(i) ?? 0))),
      "sleep.asleep": col(() => 420 + 30 * rng.normal()),
      "cov.sleep": col(() => 1),
      "cov.activity": col(() => 1),
      "cov.heart": col(() => 1),
    },
    info: {
      "hr.resting": { label: "Resting heart rate", unit: "count/min", maturity: "device_estimate" },
      steps: { label: "Steps", unit: "count", maturity: "recorded_event" },
      "sleep.asleep": { label: "Asleep", unit: "min", maturity: "device_estimate" },
      "cov.sleep": { label: "Sleep coverage", unit: "none", maturity: "exact_arithmetic" },
      "cov.activity": { label: "Activity coverage", unit: "none", maturity: "exact_arithmetic" },
      "cov.heart": { label: "Heart coverage", unit: "none", maturity: "exact_arithmetic" },
    },
  };
}

const noon = (i: number) => (START + i) * 86400 + 12 * 3600;

/** A tag on a share of days, and a rating each day that is `effect(i)` higher on tagged days. */
function tagged(seed: string, tag: string, rating: string, share: number, effect: (i: number, on: boolean) => number): FrameLog[] {
  const rng = createRng(seed);
  const out: FrameLog[] = [];
  for (let i = 0; i < DAYS; i++) {
    const on = rng.next() < share;
    if (on) out.push({ at: noon(i), kind: "tag", key: tag, value: null });
    out.push({ at: noon(i), kind: "rating", key: rating, value: 5 + 0.8 * rng.normal() + effect(i, on) });
  }
  return out;
}

/** The snapshot whose last day is the Sunday of week `w` (weeks from START, counted from 1). */
const through = (w: number) => START + 7 * w - 1;

function evaluate(s: LifecycleState, f: DayFrame, logs: FrameLog[], w: number): LifecycleState {
  const t = through(w);
  return evaluateSnapshot(s, { snapshot: `s${w}`, at: (t + 1) * 86400 + 9 * 3600, reader: readerFromFrame(f, t, logs, "UTC"), baselineDays: 28, gate: insightGate, today: t + 1 });
}

/** Evaluates weeks `from` to `to`; `each` sees the state after each. */
function run(f: DayFrame, logs: FrameLog[], from: number, to: number, each?: (s: LifecycleState, w: number) => LifecycleState | void): LifecycleState {
  let s = emptyState();
  for (let w = from; w <= to; w++) {
    s = evaluate(s, f, logs, w);
    s = each?.(s, w) ?? s;
  }
  return s;
}

const byKey = (s: LifecycleState, key: string) => s.insights.find((i) => i.key === key);
const path = (i: StoredInsight | undefined) => i?.transitions.filter((t) => t.cause === "import").map((t) => `${t.snapshot}:${t.to}`) ?? [];

describe("the insight lifecycle", () => {
  it("shows a sustained change once it passes the gate and replicates it on the weeks after", () => {
    // resting heart rate up 4 bpm from week 13 on
    const f = frame("rhr", { rhr: (i) => (i >= 84 ? 4 : 0) });
    const s = run(f, [], 8, 22);
    const i = byKey(s, "change:hr.resting:up")!;
    expect(i).toBeDefined();
    expect(i.found.week).toBe("2026-W14"); // the 13th week from 5 January 2026
    expect(path(i)[0]).toBe("s13:shown");
    expect(path(i).at(-1)).toMatch(/:replicated$/);
    // replicated on four or more complete weeks after the week it was shown, none of them used to find it
    const rep = i.transitions.find((t) => t.to === "replicated")!;
    expect(Number(rep.snapshot!.slice(1))).toBeGreaterThanOrEqual(17);
    expect(rep.reason).toMatch(/^Replicated: on the \d+ weeks after it was found \(\d+ \w+ 2026 to \d+ \w+ 2026\), which were not used to find it/);
    expect(rep.evidence!.from >= isoDate(START + 13 * 7)).toBe(true);
    // every import after it was found evaluated it, with its numbers
    expect(i.evaluations).toBe(22 - 13 + 1);
    expect(i.history.every((h) => h.full !== null)).toBe(true);
    expect(i.transitions.filter((t) => t.cause === "import").every((t) => t.evidence !== null)).toBe(true);
    // nothing else replicated
    expect(s.insights.filter((x) => x.status === "replicated").map((x) => x.key)).toEqual(["change:hr.resting:up"]);
  });

  it("retires a one-week change once two weeks after it rule out a change as large as the threshold", () => {
    const f = frame("steps", { steps: (i) => (i >= 84 && i < 91 ? 6000 : 0) });
    const s = run(f, [], 8, 20);
    const i = byKey(s, "change:steps:up")!;
    expect(path(i)[0]).toBe("s13:shown");
    expect(i.status).toBe("retired");
    const ret = i.transitions.find((t) => t.to === "retired")!;
    expect(ret.reason).toMatch(/rules out a difference as large as your threshold of 2,500 steps/);
    expect(ret.evidence!.weeks).toBeGreaterThanOrEqual(2);
    // a retired insight is not evaluated again
    const n = i.evaluations;
    const later = evaluate(s, f, [], 21);
    expect(byKey(later, "change:steps:up")!.evaluations).toBe(n);
  });

  it("replicates a lasting association and retires one that stopped", () => {
    // energy 2 points higher on walk days throughout; focus 2 points lower on screen days until week 12 only
    const logs = [...tagged("walk", "walk", "energy", 0.4, (_i, on) => (on ? 2 : 0)), ...tagged("screens", "screens", "focus", 0.4, (i, on) => (on && i < 84 ? -2 : 0))];
    const f = frame("assoc");
    const s = run(f, logs, 12, 24);
    const walk = byKey(s, "assoc:log.walk>log.energy")!;
    const screens = byKey(s, "assoc:log.screens>log.focus")!;
    expect(path(walk)[0]).toBe("s12:shown");
    expect(walk.status).toBe("replicated");
    expect(walk.direction).toBe(1);
    expect(path(screens)[0]).toBe("s12:shown");
    expect(screens.direction).toBe(-1);
    expect(screens.status).toBe("retired");
    // once retired it is looked for again only on days after it retired
    expect(s.retiredKeys["assoc:log.screens>log.focus"]).toBeDefined();
  });

  it("finds nothing that replicates in a year with nothing planted", () => {
    const logs = [...tagged("n1", "walk", "energy", 0.4, () => 0), ...tagged("n2", "coffee", "focus", 0.3, () => 0)];
    const f = frame("null");
    const s = run(f, logs, 8, 58);
    expect(s.insights.filter((i) => i.status === "replicated")).toEqual([]);
    expect(s.insights.filter((i) => i.shown).length).toBeLessThanOrEqual(2);
  });

  it("keeps a dismissed insight hidden until its estimate moves by more than its threshold", () => {
    // alertness 2 points higher on coffee days until week 20, then 8 points
    const logs = tagged("coffee", "coffee", "alertness", 0.4, (i, on) => (on ? (i < 140 ? 2 : 8) : 0));
    const f = frame("dismiss");
    const key = "assoc:log.coffee>log.alertness";
    let dismissedAt = 0;
    const seen: { w: number; state: string; moved: number; threshold: number }[] = [];
    run(f, logs, 12, 28, (s, w) => {
      const i = byKey(s, key)!;
      if (!dismissedAt && i.status === "replicated") {
        dismiss(s, i, (through(w) + 1) * 86400 + 10 * 3600);
        dismissedAt = w;
        expect(stateOf(i)).toBe("dismissed");
        return s;
      }
      if (dismissedAt) {
        const hold = i.transitions.findLast((t) => t.cause === "dismiss")!;
        const ev = i.history.at(-1)!;
        seen.push({ w, state: stateOf(i), moved: Math.abs(ev.full!.estimate - hold.evidence!.estimate), threshold: ev.threshold });
      }
    });
    expect(dismissedAt).toBeGreaterThan(0);
    const back = seen.findIndex((x) => x.state !== "dismissed");
    expect(back).toBeGreaterThan(0);
    // hidden while the estimate stayed within the threshold of where it was dismissed, back at the first import it moved further
    for (const x of seen.slice(0, back)) expect(x.moved).toBeLessThanOrEqual(x.threshold);
    expect(seen[back]!.moved).toBeGreaterThan(seen[back]!.threshold);
  });

  it("brings a dismissed insight back when it replicates, and restores and snoozes on request", () => {
    const logs = tagged("walk2", "walk", "energy", 0.4, (_i, on) => (on ? 2 : 0));
    const f = frame("snooze");
    const key = "assoc:log.walk>log.energy";
    let s = run(f, logs, 12, 12);
    const i = byKey(s, key)!;
    expect(i.status).toBe("shown");
    dismiss(s, i, (through(12) + 1) * 86400 + 3600);
    expect(i.hold).toMatchObject({ kind: "dismissed", wasReplicated: false });
    for (let w = 13; w <= 18; w++) s = evaluate(s, f, logs, w);
    const j = byKey(s, key)!;
    expect(j.status).toBe("replicated");
    expect(stateOf(j)).toBe("replicated");
    expect(j.transitions.find((t) => t.cause === "returned")!.reason).toBe("It came back because it replicated on weeks that were not used to find it.");
    // a snooze holds until the end of its day, then ends
    snooze(s, j, isoDate(through(19) + 3), (through(18) + 1) * 86400 + 3600);
    s = evaluate(s, f, logs, 19);
    expect(stateOf(byKey(s, key)!)).toBe("snoozed");
    s = evaluate(s, f, logs, 20);
    const k = byKey(s, key)!;
    expect(stateOf(k)).toBe("replicated");
    expect(k.transitions.at(-1)!.cause).toBe("snooze_ended");
    // restore undoes a hold at once
    dismiss(s, k, (through(20) + 1) * 86400);
    restore(s, k, (through(20) + 1) * 86400 + 60);
    expect(stateOf(k)).toBe("replicated");
    expect(wakeSnoozes(s, through(30), 0)).toBe(false);
  });

  it("evaluates a snapshot once, and gives each holdout length one look", () => {
    const f = frame("once", { rhr: (i) => (i >= 84 ? 4 : 0) });
    const s = run(f, [], 8, 15);
    expect(evaluate(s, f, [], 15)).toBe(s);
    // a second export of the same week (another snapshot, the same last day) adds no second look at that holdout
    const t = through(15);
    const again = evaluateSnapshot(s, { snapshot: "s15-again", at: (t + 1) * 86400 + 20 * 3600, reader: readerFromFrame(f, t, [], "UTC"), baselineDays: 28, gate: insightGate, today: t + 1 });
    const before = byKey(s, "change:hr.resting:up")!;
    const after = byKey(again, "change:hr.resting:up")!;
    expect(before.looks.length).toBeGreaterThan(0);
    expect(after.looks.map((l) => l.weeks)).toEqual(before.looks.map((l) => l.weeks));
    expect(after.evaluations).toBe(before.evaluations + 1);
  });
});
