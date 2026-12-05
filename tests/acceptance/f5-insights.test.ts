/**
 * F5 acceptance tests for insights across imports, the inbox, saved questions and bookmarks
 * (PLAN.md section 30, F5; sections 20.3 and 20.6), run against the real core through its contract:
 *
 * - A73: a planted stable change replicates and a planted one-week change retires, as weekly
 *   exports are imported one after another; a planted association replicates;
 * - A76: a dismissed insight stays out of the inbox while its estimate stays within its threshold
 *   of where it was dismissed, and returns at the first import that moves it further;
 * - A80: on the "two-exports" preset, the revised history of the second export flags a saved
 *   question "evidence changed" with the revised days, a question on untouched days keeps its
 *   answer, and an edit flags "definition changed";
 * - A90: a bookmark made on the first export reopens identically after two later imports and
 *   re-runs on the newest with what changed.
 *
 * The first world is the patterns world's person with every planted pattern off except a resting
 * heart rate rise of 4 bpm from a Monday on and one week of 6,000 more steps a day (both new
 * options, so no preset's output changes). The log is planted in the test with invented values:
 * an energy rating 2 points higher on days tagged "walk" throughout, and an alertness rating 2
 * points higher on days tagged "coffee" that becomes 10 points higher partway through, with your
 * threshold for alertness set to half a point. Synthetic data only.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Insight, MeridianCore, QueryDefinition } from "@/contracts";
import { MemoryFs } from "@/store/fs";
import { createRng } from "@/util/random";
import { dayStartUtc, isoDate, parseIsoDate } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { buildWorld, generate, renderToBytes } from "../../tools/generate/index";
import type { SnapshotSpec } from "../../tools/generate/types";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 600_000 });

const ZONE = "Australia/Sydney";
const START = parseIsoDate("2026-01-05"); // the world's first day, a Monday
/** Exports every Monday at 07:30 from day 126 (the Monday after the heart rate rise's first week) to day 175. */
const EXPORT_DAYS = [126, 133, 140, 147, 154, 161, 168, 175];
const RHR_DAY = 119;
const STEPS_DAY = 140;
/** The day the coffee association grows from 2 points to 10. */
const COFFEE_JUMP = 158;

async function importBytes(core: MeridianCore, bytes: Uint8Array, name: string) {
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(bytes)]), name }).done;
  return r.outcome === "staged_for_review" ? core.ingest.decide(r.importId, []) : r;
}

/** The planted log: walk and coffee tags on about 40% of days, an energy and an alertness rating every day at noon. */
async function plantLog(core: MeridianCore, lastDay: number): Promise<void> {
  const rng = createRng("f5-insights-log");
  for (let d = 0; d <= lastDay; d++) {
    const at = dayStartUtc(ZONE, START + d) + 12 * 3600;
    const walk = rng.next() < 0.4;
    const coffee = rng.next() < 0.4;
    const clamp = (v: number) => Math.round(Math.max(0, Math.min(10, v)) * 10) / 10;
    if (walk) await core.logs.add({ kind: "tag", key: "walk", value: null, refersTo: { start: at - 3600, end: at - 3600 }, lane: "app" });
    if (coffee) await core.logs.add({ kind: "tag", key: "coffee", value: null, refersTo: { start: at - 1800, end: at - 1800 }, lane: "app" });
    await core.logs.add({ kind: "rating", key: "energy", value: clamp(5 + 0.8 * rng.normal() + (walk ? 2 : 0)), refersTo: { start: at, end: at }, lane: "app" });
    const alert = START + d < START + COFFEE_JUMP ? (coffee ? 6 : 4) : coffee ? 10 : 0;
    await core.logs.add({ kind: "rating", key: "alertness", value: clamp(alert + 0.3 * rng.normal()), refersTo: { start: at, end: at }, lane: "app" });
  }
}

describe("F5 acceptance: insights across imports (A73, A76)", () => {
  const clock = { now: 0 };
  let core: MeridianCore;
  /** Each insight's state after each import, by export day. */
  const states = new Map<number, Map<string, string>>();
  let dismissed: { day: number; estimate: number; threshold: number } | null = null;
  /** For the dismissed insight after each later import: its state, how far its estimate moved and its threshold. */
  const afterDismissal: { day: number; state: string; moved: number; threshold: number; inInbox: boolean }[] = [];
  const COFFEE = "assoc:log.coffee>log.alertness";

  beforeAll(async () => {
    const world = buildWorld({
      seed: 5,
      startDate: "2026-01-05",
      density: 0.05,
      content: { ecgs: 0, clinical: false },
      patterns: { rhrChange: { day: RHR_DAY, delta: 4 }, alcoholHrv: null, lag2: null, reversal: null, recordingBias: null, fog: null, weekShifts: [{ day: STEPS_DAY, kind: "steps", amount: 6000 }] },
    });
    const snapshots: SnapshotSpec[] = EXPORT_DAYS.map((day) => ({ label: `day ${day}`, day, clock: "07:30:00" }));
    core = await openMeridian({ fs: new MemoryFs(), now: () => clock.now, zone: ZONE });
    clock.now = dayStartUtc(ZONE, START + EXPORT_DAYS[0]!) - 3600;
    await plantLog(core, EXPORT_DAYS.at(-1)!);
    // your threshold for alertness: half a point matters to you
    expect((await core.insights.setThreshold({ column: "log.alertness", value: 0.5 })).find((t) => t.column === "log.alertness")).toMatchObject({ value: 0.5, default: 1.5, custom: true });
    for (const [k, day] of EXPORT_DAYS.entries()) {
      const { bytes, truth } = renderToBytes(world, snapshots, k, { format: "xml", files: false });
      clock.now = truth.snapshot.exportDate + 3600;
      const r = await importBytes(core, bytes, "export.xml");
      expect(r.outcome, `export of day ${day}`).toBe("published");
      const all = await core.insights.list({ states: ["candidate", "shown", "supported", "weakened", "replicated", "retired", "snoozed", "dismissed"] });
      states.set(day, new Map(all.map((i) => [i.key, i.state])));
      const coffee = all.find((i) => i.key === COFFEE);
      if (dismissed && coffee) {
        const full = (await core.insights.get(coffee.id)).latest.full!;
        const inbox = await core.insights.inbox();
        afterDismissal.push({ day, state: coffee.state, moved: Math.abs(full.estimate - dismissed.estimate), threshold: coffee.latest.threshold, inInbox: inbox.insights.some((i) => i.id === coffee.id) });
      }
      // dismiss the coffee association once it has replicated, so only a move in its estimate can bring it back
      if (!dismissed && coffee?.state === "replicated") {
        const d = await core.insights.dismiss(coffee.id);
        dismissed = { day, estimate: d.dismissed!.estimate, threshold: d.dismissed!.threshold };
      }
    }
  });

  const pathOf = (key: string) => EXPORT_DAYS.map((d) => states.get(d)!.get(key) ?? "-");

  it("replicates the planted stable change and retires the planted one-week change (A73)", async () => {
    const rhr = pathOf("change:hr.resting:up");
    const steps = pathOf("change:steps:up");
    // found at the first import after its first week (a candidate until the false-discovery check
    // passes), shown, then replicated once four weeks after it was shown show it again
    expect(["candidate", "shown"]).toContain(rhr[0]);
    expect(rhr.at(-1)).toBe("replicated");
    expect(rhr.indexOf("replicated") - rhr.indexOf("shown")).toBeGreaterThanOrEqual(4);
    // shown after its week, then retired once the weeks after it rule out a change as large as the threshold
    expect(steps[EXPORT_DAYS.indexOf(STEPS_DAY + 7)]).toBe("shown");
    expect(steps.at(-1)).toBe("retired");
    expect(steps.includes("replicated")).toBe(false);
    // each transition is recorded with the import and the numbers it was decided on
    const [ins] = await core.insights.list({ states: ["retired"] }).then((l) => l.filter((i) => i.key === "change:steps:up"));
    const full: Insight = await core.insights.get(ins!.id);
    const retire = full.transitions.find((t) => t.to === "retired")!;
    expect(retire.cause).toBe("import");
    expect(retire.evidence!.weeks).toBeGreaterThanOrEqual(2);
    expect(retire.reason).toMatch(/rules out a difference as large as your threshold of 2,500 steps\.$/);
    const report = await core.insights.report({ snapshot: retire.snapshot! });
    expect(report.retired.map((i) => i.key)).toContain("change:steps:up");
    expect(report.lines[0]).toMatch(/retired/);
    // the stable association replicates too
    expect(pathOf("assoc:log.walk>log.energy").at(-1)).toBe("replicated");
    // nothing else replicated: no other change was planted
    const replicated = (await core.insights.list({ states: ["replicated", "dismissed"] })).filter((i) => i.status === "replicated").map((i) => i.key).sort();
    expect(replicated).toEqual(["assoc:log.coffee>log.alertness", "assoc:log.walk>log.energy", "change:hr.resting:up"]);
  });

  it("keeps a dismissed insight out of the inbox until its estimate moves past its threshold (A76)", async () => {
    expect(dismissed).not.toBeNull();
    expect(dismissed!.day).toBeLessThan(COFFEE_JUMP);
    const back = afterDismissal.findIndex((x) => x.state !== "dismissed");
    expect(back, JSON.stringify(afterDismissal)).toBeGreaterThan(0);
    for (const x of afterDismissal.slice(0, back)) {
      expect(x.moved).toBeLessThanOrEqual(x.threshold);
      expect(x.inInbox).toBe(false);
    }
    expect(afterDismissal[back]!.moved).toBeGreaterThan(afterDismissal[back]!.threshold);
    expect(afterDismissal[back]!.inInbox).toBe(true);
    const coffee = (await core.insights.list()).find((i) => i.key === COFFEE)!;
    const t = (await core.insights.get(coffee.id)).transitions.find((x) => x.cause === "returned")!;
    expect(t.reason).toMatch(/^It came back because its estimate moved from \+.+ to \+.+, more than your threshold of 0\.5 points\.$/);
  });
});

describe("F5 acceptance: saved questions and bookmarks (A80, A90)", () => {
  const exportsOf = [0, 1, 2].map((i) => generate("two-exports", i, { format: "zip", seed: 3 }));
  const clock = { now: 0 };
  let core: MeridianCore;
  const snaps: string[] = [];

  beforeAll(async () => {
    core = await openMeridian({ fs: new MemoryFs(), now: () => clock.now, zone: ZONE });
  });

  async function importNext(i: number): Promise<string> {
    const g = exportsOf[i]!;
    clock.now = g.truth.snapshot.exportDate + 3600;
    const r = await importBytes(core, g.bytes, "export.zip");
    expect(r.outcome).toBe("published");
    snaps.push(r.snapshot!);
    return r.snapshot!;
  }

  it("flags revised history as evidence changed, and an edit as definition changed (A80); reopens a bookmark identically after two imports (A90)", async () => {
    const week8 = await importNext(0);
    const first = parseIsoDate("2026-08-03");
    // a fixed stretch of days the second export revises (two corrected nights and a corrected weight)
    const revised: QueryDefinition = { kind: "days", version: 1, from: isoDate(first + 35), to: isoDate(first + 53), columns: ["steps", "sleep.asleep", "weight"] };
    // and one it leaves alone
    const untouched: QueryDefinition = { kind: "days", version: 1, from: isoDate(first + 7), to: isoDate(first + 27), columns: ["steps", "sleep.asleep"] };
    const q1 = await core.insights.saveQuestion({ question: "Steps, sleep and weight in mid-September?", definition: revised });
    const q2 = await core.insights.saveQuestion({ question: "Steps and sleep in August?", definition: untouched });
    const bookmark = await core.insights.bookmark({
      name: "Resting heart rate, first export",
      selection: { snapshot: week8, ranges: [{ start: dayStartUtc(ZONE, first + 27), end: dayStartUtc(ZONE, first + 55) }], alignment: "clock", metrics: ["hr.resting"], origin: { view: "explore", gesture: "brush" } },
      definition: { kind: "engine", version: 1, method: "baseline", params: { metric: "hr.resting" } },
    });
    expect(bookmark.snapshot).toBe(week8);

    // the second export revises history; the import re-runs both questions
    const week9 = await importNext(1);
    const a = await core.insights.question(q1.id);
    expect(a.latest).toMatchObject({ cause: "import", version: 1, answer: { snapshot: week9 }, changed: { evidence: true, definition: false, previous: { version: 1, snapshot: week8 } } });
    const diff = a.latest.changed.diff!;
    expect(diff.revisedCount).toBeGreaterThan(0);
    // the planted corrections are among the revised days: the two corrected nights and the corrected weight
    const planted = exportsOf[1]!.truth.planted as { sleepCorrections: { date: string }[] };
    for (const c of planted.sleepCorrections) expect(diff.revisedDays.some((x) => x.column === "sleep.asleep" && x.date === c.date), c.date).toBe(true);
    expect(diff.revisedDays.some((x) => x.column === "weight" && x.date === isoDate(first + 49))).toBe(true);
    expect(diff.newDays).toEqual([]);
    for (const x of diff.revisedDays) expect(x.date >= revised.from && x.date <= revised.to).toBe(true);
    expect(a.latest.lines[0]).toMatch(/^The data changed the answer \(.*revised values? on \d+ days?\)/);
    const b = await core.insights.question(q2.id);
    expect(b.latest).toMatchObject({ cause: "import", answer: { snapshot: week9 }, changed: { evidence: false, definition: false } });
    expect(b.latest.answer.digest).toBe(q2.latest.answer.digest);
    expect(b.latest.lines[0]).toBe("The new data leave the answer as it was.");

    // your edit changes the definition, on the same snapshot: definition changed, evidence not
    const edited = await core.insights.editQuestion({ id: q2.id, question: "Steps and sleep in August, weekdays only?", definition: untouched, filters: { weekdays: [0, 1, 2, 3, 4] } });
    expect(edited.version).toBe(2);
    expect(edited.latest).toMatchObject({ cause: "edit", version: 2, answer: { snapshot: week9 }, changed: { definition: true, evidence: false, previous: { version: 1, snapshot: week9 } } });
    expect(edited.latest.lines[0]).toMatch(/^Your edit \(version 2\) changed the answer/);

    // two imports after the bookmark: it reopens exactly as saved, and re-runs on the newest
    const week10 = await importNext(2);
    const view = await core.insights.openBookmark(bookmark.id);
    expect(view.reproduced).toBe(true);
    expect(view.answer).toEqual(bookmark.answer);
    expect(view.bookmark.selection).toEqual(bookmark.selection);
    const rerun = await core.insights.rerunBookmark({ id: bookmark.id });
    expect(rerun.latest.snapshot).toBe(week10);
    expect(rerun.saved).toEqual(bookmark.answer);
    expect(rerun.diff.newDays.length).toBeGreaterThanOrEqual(7);
    expect(rerun.lines[0]).toMatch(/the answer (changed|is the same)/);
    // each import evaluated the insights too
    expect((await core.insights.inbox()).snapshot).toBe(week10);
    expect(snaps).toEqual([week8, week9, week10]);
  });
});
