/**
 * "Save for next week" and plan versus actual on the real core (PLAN.md 21.6, A59; NOTES L10):
 * the saved plan holds the panels as they were shown and every version stamp, and it is unchanged
 * after a new import and a model update; plan versus actual reads the new import against it.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { MeridianCore, PlanBlock, SavedPlan, Scenario } from "@/contracts";
import { plannerClient } from "@/planner/client";
import { FORECAST_VERSION } from "@/planner/forecast";
import { PLANNER_VERSION, SAVED_DIR, SavedPlanStore } from "@/planner/saved";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { isoWeekOf, localDayOf, weekStartOf } from "@/util/tz";
import { preset, renderToBytes, World } from "../../tools/generate/index";
import { errorOf } from "../contracts/suite";

const ZONE = "Australia/Sydney";

// The patterns world (220 days from Mon 5 Jan 2026), exported on two Sunday evenings a week apart.
const p = preset("patterns", 7);
const snaps = [
  { label: "before", day: 202, clock: "21:00:00" },
  { label: "after", day: 209, clock: "21:00:00", previous: 0 },
];
/** Rendered in `beforeAll`, yielding between the two, so the test worker stays responsive. */
let first: ReturnType<typeof renderToBytes>;
let second: ReturnType<typeof renderToBytes>;
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("a plan saved for next week", () => {
  const fs = new MemoryFs();
  let clock = 0;
  let core: MeridianCore;
  let week: string;
  let scenario: Scenario;
  let plan: PlanBlock[];
  let base: PlanBlock[];
  let saved: SavedPlan;
  let savedJson: string;

  async function addLogs(from: number, to: number) {
    for (const l of second.truth.logs) if (l.time >= from && l.time < to) await core.logs.add({ kind: l.kind, key: l.name, value: l.value, lane: "app", refersTo: { start: l.time, end: l.time } });
  }

  beforeAll(async () => {
    const world = new World(p.options);
    await tick();
    first = renderToBytes(world, snaps, 0, { format: "zip", seed: 7 });
    await tick();
    second = renderToBytes(world, snaps, 1, { format: "zip", seed: 7 });
    await tick();
    clock = first.truth.snapshot.exportDate + 3600;
    core = await openMeridian({ fs, now: () => clock, zone: ZONE });
    const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(first.bytes)]), name: "export.zip" }).done;
    expect(r.outcome).toBe("published");
    await addLogs(-Infinity, first.truth.snapshot.exportDate);
    const lastDay = localDayOf(ZONE, first.truth.snapshot.exportDate) - 1;
    const w = isoWeekOf(weekStartOf(lastDay + 1) + 7);
    week = `${w.isoYear}-W${String(w.week).padStart(2, "0")}`;
    const u = await core.planner.usualWeek(week);
    base = u.blocks;
    // four nights 45 minutes earlier
    plan = u.blocks.map((b) => (["usual-sleep-1", "usual-sleep-2", "usual-sleep-3", "usual-sleep-4"].includes(b.id) ? { ...b, start: b.start - 45, source: "you" as const } : b));
    scenario = await core.planner.save({ title: "Earlier nights", week, base: "usual", blocks: plan, baseBlocks: base, constraints: [{ type: "noOverlap" }], priorities: [{ kind: "sleep_opportunity", weight: 1 }] });
  }, 120_000);

  it("freezes the plan with the panels as they were shown and every version stamp", async () => {
    const shownHistory = await core.planner.history({ week, blocks: plan, base });
    const shownForecast = await core.planner.forecast({ week, blocks: plan, base });
    const head = (await core.vault.info()).snapshots.find((s) => s.id === shownHistory.snapshot)!;
    clock += 60;
    saved = await core.planner.saveForWeek({ id: scenario.id });
    savedJson = JSON.stringify(saved);
    expect(saved.id).toMatch(/^saved-[0-9a-f]{12}$/);
    expect(saved).toMatchObject({ scenarioId: scenario.id, savedAt: clock, title: "Earlier nights", week, zone: ZONE, blocks: plan, baseBlocks: base, withheld: null });
    expect(saved.arithmetic).toEqual(await core.planner.arithmetic({ week, blocks: plan, base, constraints: [{ type: "noOverlap" }] }));
    expect(saved.history).toEqual(shownHistory);
    expect(saved.forecast).toEqual(shownForecast);
    expect(saved.versions).toEqual({ snapshot: head.id, data: head.versions, planner: PLANNER_VERSION, forecast: FORECAST_VERSION });
    expect(saved.versions.data!.derive).toMatch(/^derive-/);
    // at least one outcome passed its gate, so the forecast-error track has something to check
    expect(saved.forecast!.outcomes.some((o) => o.days.some((d) => d.estimate !== null))).toBe(true);
    expect((await core.planner.scenario(scenario.id)).saved).toEqual([{ id: saved.id, at: saved.savedAt }]);
    expect(await core.planner.savedPlans({ week })).toEqual([{ id: saved.id, scenarioId: scenario.id, title: "Earlier nights", week, savedAt: saved.savedAt }]);
    expect(await core.planner.savedPlans({ scenarioId: "plan-000000000000" })).toEqual([]);
    expect(await core.planner.savedPlan(saved.id)).toEqual(saved);
  });

  it("has nothing recorded to compare before the week", async () => {
    const v = await core.planner.versusActual({ saved: saved.id });
    expect(v.days.every((d) => d.status === "not_yet" && d.actual === null)).toBe(true);
    expect(v.lines[v.lines.length - 1]).toMatch(/^Nothing in this week has been recorded yet; the import read ends /);
  });

  it("is unchanged after a new import, and plan versus actual reads the new import against it", async () => {
    clock = second.truth.snapshot.exportDate + 3600;
    const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(second.bytes)]), name: "export.zip" }).done;
    expect(r.outcome).toBe("published");
    await addLogs(first.truth.snapshot.exportDate, second.truth.snapshot.exportDate);
    const head = (await core.vault.info()).head!;
    expect(head).not.toBe(saved.versions.snapshot);
    expect(JSON.stringify(await core.planner.savedPlan(saved.id))).toBe(savedJson);
    // the panels shown now differ: the saved ones were never recomputed
    const now = await core.planner.forecast({ week, blocks: plan, base });
    expect(now.snapshot).toBe(head);
    expect(saved.forecast!.snapshot).not.toBe(head);

    const v = await core.planner.versusActual({ saved: saved.id });
    expect(v).toMatchObject({ saved: saved.id, scenarioId: scenario.id, week, zone: ZONE, snapshot: head, modelChanged: false });
    // Monday to Saturday are recorded; Sunday is the export's own day
    expect(v.days.map((d) => d.status)).toEqual(["recorded", "recorded", "recorded", "recorded", "recorded", "recorded", "not_yet"]);
    expect(v.days.filter((d) => d.actual?.night).length).toBeGreaterThanOrEqual(5);
    for (const d of v.days) {
      const i = v.days.indexOf(d);
      if (d.actual?.night && d.intended.night) expect(d.bedtimeDiffMin).toBe(d.actual.night.bedtime - d.intended.night.bedtime);
      // every check is the saved estimate, as saved
      for (const c of d.forecast) {
        const o = saved.forecast!.outcomes.find((x) => x.outcome === c.outcome)!;
        expect([c.estimate, c.low, c.high]).toEqual([o.days[i]!.estimate, o.days[i]!.low, o.days[i]!.high]);
        if (c.actual !== null) expect(c.error).toBeCloseTo(c.actual - c.estimate, 2);
      }
    }
    expect(v.outcomes.length).toBeGreaterThan(0);
    expect(v.outcomes.some((o) => o.days > 0)).toBe(true);
    expect(v.lines[0]).toMatch(/^Nights: kept to the plan \(lights-out and waking within 30 minutes\) on \d of \d recorded nights; /);
    for (const o of v.outcomes) expect(o.insideAsPlanned).toBeLessThanOrEqual(Math.min(o.inside, o.daysAsPlanned));
    expect(v.lines[v.lines.length - 1]).toMatch(/is after the import read, which ends Sat 1 Aug\.$/);
    // reading the older snapshot still works, and shows nothing recorded
    const old = await core.planner.versusActual({ saved: saved.id, snapshot: saved.versions.snapshot! });
    expect(old.days.every((d) => d.status === "not_yet")).toBe(true);
  }, 120_000);

  it("is unchanged after a model update, and says the forecast is shown as saved", async () => {
    const updated = plannerClient({ core: () => core, fs, now: () => clock, versions: { forecast: "forecast-2" } });
    expect(JSON.stringify(await updated.savedPlan(saved.id))).toBe(savedJson);
    const before = await core.planner.versusActual({ saved: saved.id });
    const v = await updated.versusActual({ saved: saved.id });
    expect(v.modelChanged).toBe(true);
    expect(v.days).toEqual(before.days);
    expect(v.lines).toContain("The forecast is shown as it was saved; the model has changed since.");
  });

  it("keeps every save, lists them newest first, and never rewrites one", async () => {
    clock += 60;
    const again = await core.planner.saveForWeek({ id: scenario.id });
    expect(again.id).not.toBe(saved.id);
    expect(again.versions.snapshot).toBe((await core.vault.info()).head);
    expect((await core.planner.savedPlans({ scenarioId: scenario.id })).map((s) => s.id)).toEqual([again.id, saved.id]);
    expect((await core.planner.scenario(scenario.id)).saved.map((s) => s.id)).toEqual([saved.id, again.id]);
    await expect(new SavedPlanStore(fs).write(saved)).rejects.toThrow(/never rewritten/);
    // an archived scenario's saved plans stay
    await core.planner.archive(scenario.id);
    expect((await core.planner.savedPlans({ week })).length).toBe(2);
    expect((await errorOf(core.planner.saveForWeek({ id: scenario.id }))).code).toBe("not_found");
    expect(await fs.list(SAVED_DIR)).toHaveLength(2);
  });

  it("refuses what it cannot read", async () => {
    expect((await errorOf(core.planner.saveForWeek({ id: "plan-000000000000" }))).code).toBe("not_found");
    expect((await errorOf(core.planner.savedPlan("../settings"))).code).toBe("not_found");
    expect((await errorOf(core.planner.versusActual({ saved: "saved-000000000000" }))).code).toBe("not_found");
    expect((await errorOf(core.planner.versusActual({ saved: saved.id, snapshot: "snap-nope" }))).code).toBe("no_snapshot");
    expect((await errorOf(core.planner.savedPlans({ week: "soon" }))).code).toBe("invalid_query");
  });
});

describe("a plan saved before the first import", () => {
  it("is saved with its arithmetic, and says why there is no history or forecast", async () => {
    const fs = new MemoryFs();
    const core = await openMeridian({ fs, now: () => 1_800_000_000, zone: ZONE });
    const blocks: PlanBlock[] = [{ id: "n1", kind: "sleep", start: -60, end: 7 * 60, locked: false, source: "you" }];
    const s = await core.planner.save({ title: "First week", week: "2027-W10", base: "empty", blocks, baseBlocks: [], constraints: [], priorities: [] });
    const saved = await core.planner.saveForWeek({ id: s.id });
    expect(saved).toMatchObject({ history: null, forecast: null, withheld: "there was no import yet, so no history or forecast was shown.", versions: { snapshot: null, data: null } });
    expect(saved.arithmetic.sleepOpportunityMin).toBe(480);
    expect((await errorOf(core.planner.versusActual({ saved: saved.id }))).code).toBe("no_snapshot");
  });
});
