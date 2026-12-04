/**
 * The weekly briefing's plan-versus-actual line from the plan you saved for the week (PLAN.md
 * 21.6 and 24.3, A59; NOTES L12), on the real core: a plan saved after one export, the week
 * recorded to its end by the next, and the facts and the sentence that cite them.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { MeridianCore, PlanVersusActual, SavedPlan } from "@/contracts";
import { citableFromFact, validateBriefing, type Resolve } from "@/evidence/validate";
import { MemoryFs } from "@/store/fs";
import { isoWeekOf, localDayOf, weekStartOf } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { preset, renderToBytes, World } from "../../tools/generate/index";

const ZONE = "Australia/Sydney";
// The patterns world exported on a Sunday evening, then on the Monday morning eight days later,
// so the second export holds the whole of the week after the first.
const p = preset("patterns", 7);
const snaps = [
  { label: "before", day: 202, clock: "21:00:00" },
  { label: "after", day: 210, clock: "09:00:00", previous: 0 },
];
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("plan versus actual in the weekly briefing", () => {
  const fs = new MemoryFs();
  let clock = 0;
  let core: MeridianCore;
  let week: string;
  let saved: SavedPlan;
  let second: ReturnType<typeof renderToBytes>;
  let v: PlanVersusActual;
  const resolve: Resolve = (id) => {
    const f = facts.get(id.startsWith("r:") ? `f:${id.slice(2)}` : id);
    return f ? citableFromFact(f) : undefined;
  };
  let facts = new Map<string, import("@/contracts").Fact>();

  beforeAll(async () => {
    const world = new World(p.options);
    await tick();
    const first = renderToBytes(world, snaps, 0, { format: "zip", seed: 7 });
    await tick();
    second = renderToBytes(world, snaps, 1, { format: "zip", seed: 7 });
    await tick();
    clock = first.truth.snapshot.exportDate + 3600;
    core = await openMeridian({ fs, now: () => clock, zone: ZONE });
    const addLogs = async (from: number, to: number) => {
      for (const l of second.truth.logs) if (l.time >= from && l.time < to) await core.logs.add({ kind: l.kind, key: l.name, value: l.value, lane: "app", refersTo: { start: l.time, end: l.time } });
    };
    expect((await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(first.bytes)]), name: "export.zip" }).done).outcome).toBe("published");
    await addLogs(-Infinity, first.truth.snapshot.exportDate);
    const w = isoWeekOf(weekStartOf(localDayOf(ZONE, first.truth.snapshot.exportDate)) + 7);
    week = `${w.isoYear}-W${String(w.week).padStart(2, "0")}`;
    const u = await core.planner.usualWeek(week);
    const plan = u.blocks.map((b) => (["usual-sleep-1", "usual-sleep-2", "usual-sleep-3", "usual-sleep-4"].includes(b.id) ? { ...b, start: b.start - 45, source: "you" as const } : b));
    const s = await core.planner.save({ title: "Earlier nights 2", week, base: "usual", blocks: plan, baseBlocks: u.blocks, constraints: [], priorities: [] });
    saved = await core.planner.saveForWeek({ id: s.id });
    // before the week is recorded there is nothing to say
    expect((await core.briefing.weeks()).includes(week)).toBe(false);
    clock = second.truth.snapshot.exportDate + 3600;
    expect((await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(second.bytes)]), name: "export.zip" }).done).outcome).toBe("published");
    await addLogs(first.truth.snapshot.exportDate, second.truth.snapshot.exportDate);
    v = await core.planner.versusActual({ saved: saved.id });
    facts = new Map((await core.evidence.facts({ week })).map((f) => [f.id, f]));
  }, 180_000);

  it("states the counts plan versus actual states, as facts with receipts", async () => {
    expect(v.days.every((d) => d.status === "recorded")).toBe(true);
    const compared = v.days.filter((d) => d.nightAsPlanned !== null);
    const kept = facts.get(`f:plan.nights.kept:${week}`)!;
    expect(kept).toMatchObject({ value: `${compared.filter((d) => d.nightAsPlanned).length} of ${compared.length}`, unit: "count", kind: "device_estimate", scope: { week } });
    expect(v.lines[0]).toContain(`on ${kept.value} recorded nights`);
    const planned = v.days.flatMap((d) => d.workouts).filter((m) => m.planned);
    const done = planned.filter((m) => m.status === "as_planned" || m.status === "moved");
    if (planned.length) expect(facts.get(`f:plan.workouts.done:${week}`)!.value).toBe(`${done.length} of ${planned.length}`);
    else expect(facts.has(`f:plan.workouts.done:${week}`)).toBe(false);
    const checked = v.outcomes.filter((o) => o.days > 0);
    expect(checked.length).toBeGreaterThan(0);
    for (const o of checked) expect(facts.get(`f:plan.forecast.${o.outcome}:${week}`)).toMatchObject({ value: `${o.inside} of ${o.days}`, kind: "forecast", metric: o.outcome });
    const r = await core.evidence.receipt(`r:plan.nights.kept:${week}`);
    expect(r.formulaWords).toMatch(/within 30 minutes of the plan/);
    expect(r.query).toMatchObject({ op: "plan_versus_actual", saved: saved.id, week, part: "nights" });
    expect((await core.evidence.reproduce(`r:plan.nights.kept:${week}`)).identical).toBe(true);
  });

  it("writes the line from those facts, and it passes the validator untouched", async () => {
    const b = await core.briefing.deterministic(week);
    expect(b.planVsActual).not.toBeNull();
    const kept = facts.get(`f:plan.nights.kept:${week}`)!;
    expect(b.planVsActual!.body).toContain(`Against the plan you saved for this week, you kept to its lights-out and waking times on ${kept.value} recorded nights [${kept.id}].`);
    expect(b.planVsActual!.body).toMatch(new RegExp(`Time asleep was inside the saved forecast's range on \\d+ of \\d+ days \\[f:plan\\.forecast\\.sleep\\.asleep:${week}\\]\\.`));
    expect(b.planVsActual!.ids).toContain(kept.id);
    // the plan's own title (with its digit) never reaches the briefing's text
    expect(b.planVsActual!.body).not.toContain("Earlier nights 2");
    const checked = validateBriefing(b, resolve);
    expect(checked.removed).toEqual([]);
    expect(checked.briefing.planVsActual).toEqual(b.planVsActual);
  });

  it("follows the newest plan saved for the week, and an earlier week has no plan line", async () => {
    clock += 60;
    const u = await core.planner.usualWeek(week);
    const s = await core.planner.save({ title: "As usual", week, base: "usual", blocks: u.blocks, baseBlocks: u.blocks, constraints: [], priorities: [] });
    const again = await core.planner.saveForWeek({ id: s.id });
    const r = await core.evidence.receipt(`r:plan.nights.kept:${week}`);
    expect(r.query).toMatchObject({ saved: again.id });
    const weeks = await core.briefing.weeks();
    const earlier = weeks.find((w) => w < week)!;
    expect((await core.evidence.facts({ week: earlier })).some((f) => f.id.startsWith("f:plan."))).toBe(false);
    expect((await core.briefing.deterministic(earlier)).planVsActual).toBeNull();
  });
});
