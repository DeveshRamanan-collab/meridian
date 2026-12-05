/**
 * F5 acceptance tests for personal experiments (PLAN.md section 30, F5, and section 22), run
 * against the real core through its contract on the "fortnight" synthetic export, with the clock
 * moved through a six-week trial and an invented afternoon fog rating logged each day:
 *
 * - a medication question is refused with an explanation (A61);
 * - the schedule reproduces from its seed and balances the weekdays (A62);
 * - the audit chain detects tampering (A64);
 * - a no-effect trial reads out as inconclusive or no meaningful difference against the
 *   threshold chosen in advance, and a trial with a real effect reads out as better (A65, A68);
 * - the readout shows the estimate under each carryover assumption and every observation (A63).
 */
import { describe, expect, it, vi } from "vitest";
import type { MeridianCore, ProtocolInput } from "@/contracts";
import { drawSchedule } from "@/experiments/schedule";
import { MemoryFs } from "@/store/fs";
import { dayMonthYear } from "@/util/format";
import { createRng } from "@/util/random";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate } from "@/util/tz";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

vi.setConfig({ testTimeout: 120_000 });

const ZONE = "Australia/Sydney";

async function start(): Promise<{ core: MeridianCore; fs: MemoryFs; clock: { now: number }; today: number }> {
  const g = generate("fortnight", 0, { format: "zip", seed: 3 });
  const clock = { now: g.truth.snapshot.exportDate + 3600 };
  const fs = new MemoryFs();
  const core = await openMeridian({ fs, now: () => clock.now, zone: ZONE });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  expect(r.outcome).toBe("published");
  return { core, fs, clock, today: localDayOf(ZONE, clock.now) };
}

function protocol(first: number, seed: string, carryoverDays = 1): ProtocolInput {
  return {
    question: "Does a 10-minute walk after lunch clear my afternoon fog?",
    conditions: ["10-minute walk after lunch", "No walk"],
    outcome: { column: "log.fog", measuredAt: "3 pm" },
    better: "lower",
    meaningfulDifference: 1,
    design: { start: isoDate(first), days: 42, blocking: "weekday", carryoverDays },
    seed,
  };
}

/** Lives through the trial: each day at 3 pm a fog rating (invented: 5, weekday wobble, noise, and `effect` on walk days), then the walk marked done or not. */
async function liveThrough(core: MeridianCore, clock: { now: number }, id: string, first: number, effect: number, seed: string): Promise<void> {
  const e = await core.experiments.get(id);
  const rng = createRng(`fog|${seed}`);
  for (const [i, a] of e.assignments.entries()) {
    const at = dayStartUtc(ZONE, first + i) + 15 * 3600;
    clock.now = at + 600;
    await core.experiments.shown({ id, date: a.date });
    const value = Math.max(0, Math.min(10, Math.round(5 + (i % 7 >= 5 ? -1 : 0) + 1.2 * rng.normal() + (a.condition === "a" ? effect : 0))));
    await core.logs.add({ kind: "rating", key: "fog", value, refersTo: { start: at, end: at + 3600 }, lane: "app" });
    await core.experiments.mark({ id, date: a.date, adherence: i === 9 ? "not_done" : "done" });
  }
  clock.now = dayStartUtc(ZONE, first + e.assignments.length) + 9 * 3600;
}

describe("F5 acceptance: personal experiments", () => {
  it("refuses a medication question with an explanation, and runs a routine one", async () => {
    const { core, today } = await start();
    const c = await core.experiments.check({ ...protocol(today, "s"), question: "Does 5 mg of melatonin at 10 pm help me fall asleep?", conditions: ["Melatonin at 10 pm", "No melatonin"] });
    expect(c.ok).toBe(false);
    expect(c.refused).toBe(
      "Meridian only runs trials of low-risk routines, such as the timing of sleep, meals, caffeine, walks, workouts, screens, light and study blocks; medicines, supplements, doses, alcohol and other drugs are for you and your doctor or pharmacist, so it will not schedule this one.",
    );
    const locked = await core.experiments.lock({ ...protocol(today, "s"), question: "Should I take my medication after dinner?" }).then(
      () => null,
      (e: { code: string; message: string }) => e,
    );
    expect(locked).toMatchObject({ code: "invalid_query", message: c.refused });
    expect(await core.experiments.list()).toEqual([]);
    expect((await core.experiments.check(protocol(today, "s"))).ok).toBe(true);
  });

  it("draws the same schedule from the same seed, before and after locking, balanced across weekdays", async () => {
    const { core, today } = await start();
    const p = protocol(today, "trial-seed-1");
    const preview = await core.experiments.schedule(p);
    expect(await core.experiments.schedule(p)).toEqual(preview);
    expect(preview.seed).toBe("trial-seed-1");
    for (const row of preview.balance) expect(row).toMatchObject({ a: 3, b: 3 });
    const e = await core.experiments.lock(p);
    expect(e.assignments.map(({ date, condition, analysed }) => ({ date, condition, analysed }))).toEqual(preview.assignments);
    // and from the seed alone, outside the core
    expect(drawSchedule(today, 42, "weekday", 1, "trial-seed-1").map((x) => x.condition)).toEqual(preview.assignments.map((a) => a.condition));
    const other = await core.experiments.schedule({ ...p, seed: "trial-seed-2" });
    expect(other.assignments.map((a) => a.condition)).not.toEqual(preview.assignments.map((a) => a.condition));
  });

  it("detects an edited line in the audit trail, and a changed protocol", async () => {
    const { core, fs, clock, today } = await start();
    const e = await core.experiments.lock(protocol(today, "audit-seed"));
    await liveThrough(core, clock, e.id, today, 0, "audit");
    const ok = await core.experiments.audit(e.id);
    // locked, then each of 42 days shown and marked
    expect(ok).toMatchObject({ intact: true, brokenAt: null, records: 1 + 42 * 2 });
    expect(ok.line).toBe(`All ${ok.records} records of the audit trail hold: nothing has changed since the trial was locked.`);

    const path = `stores/experiments/${e.id}/audit.jsonl`;
    const text = new TextDecoder().decode((await fs.readFile(path))!);
    const lines = text.trimEnd().split("\n");
    // turn the day that was not done into a done one
    const k = lines.findIndex((l) => l.includes('"not_done"'));
    expect(k).toBeGreaterThan(0);
    lines[k] = lines[k]!.replace('"not_done"', '"done"');
    await fs.writeFile(path, new TextEncoder().encode(`${lines.join("\n")}\n`));
    const bad = await core.experiments.audit(e.id);
    expect(bad).toMatchObject({ intact: false, brokenAt: k });
    expect(bad.line).toBe(`The audit trail does not hold from record ${k + 1} of ${lines.length}: the protocol or a record was changed after it was written.`);
    await fs.writeFile(path, new TextEncoder().encode(text));
    expect((await core.experiments.audit(e.id)).intact).toBe(true);

    // the threshold quietly lowered after lock
    const ppath = `stores/experiments/${e.id}/protocol.json`;
    const stored = JSON.parse(new TextDecoder().decode((await fs.readFile(ppath))!));
    stored.protocol.meaningfulDifference = 0.2;
    await fs.writeFile(ppath, new TextEncoder().encode(JSON.stringify(stored)));
    expect(await core.experiments.audit(e.id)).toMatchObject({ intact: false, brokenAt: 0 });
  });

  it("reads a no-effect trial as inconclusive or no meaningful difference, and a real effect as better", async () => {
    // the effect trial leaves no days out: a walk after lunch is not expected to carry over to the next afternoon
    for (const [effect, seed, carry] of [
      [0, "null-1", 1],
      [0, "null-2", 1],
      [-2.5, "walk-helps", 0],
    ] as const) {
      const { core, clock, today } = await start();
      const e = await core.experiments.lock(protocol(today, seed, carry));
      await liveThrough(core, clock, e.id, today, effect, seed);
      const r = await core.experiments.readout({ id: e.id });
      expect(r.interim).toBe(false);
      expect(r.observations).toHaveLength(42);
      expect(r.observations.every((o) => o.value !== null)).toBe(true);
      // the primary analysis leaves out the day after each switch when the protocol says so
      expect(r.observations.every((o) => o.analysed)).toBe(carry === 0);
      const analysed = r.observations.filter((o) => o.analysed);
      expect(r.primary.n.a + r.primary.n.b).toBe(analysed.length);
      const mean = (c: "a" | "b") => {
        const v = analysed.filter((o) => o.condition === c).map((o) => o.value!);
        return v.reduce((s, x) => s + x, 0) / v.length;
      };
      expect(r.primary.difference).toBeCloseTo(mean("a") - mean("b"), 9);
      expect(r.carryover.map((c) => c.days)).toEqual([0, 1, 2]);
      expect(r.carryover[carry]!.estimate).toEqual(r.primary);
      expect(r.carryover[0]!.estimate!.n.a + r.carryover[0]!.estimate!.n.b).toBe(42);
      expect(r.meaningfulDifference).toBe(1);
      if (effect === 0) {
        expect(["inconclusive", "no_meaningful_difference"], seed).toContain(r.verdict);
        expect(r.lines[0]).toMatch(/^(Inconclusive|No meaningful difference): the 95% interval for "10-minute walk after lunch" against "No walk", /);
      } else {
        expect(r.verdict).toBe("better");
        expect(r.primary.high).toBeLessThan(-1);
        expect(r.lines[0]).toMatch(/^"10-minute walk after lunch" looks better: afternoon fog \(0–10\) was [\d.]+ lower on its days than with "No walk", and the whole 95% interval, .+ to .+, lies beyond the 1(\.0)? you chose in advance\.$/);
      }
      expect(r.lines).toContain(`"10-minute walk after lunch" was not followed on ${r.adherence.perCondition.a.notDone} of its 21 days and "No walk" on ${r.adherence.perCondition.b.notDone} of 21; afternoon fog (0–10) is missing on 0 and 0 of them.`);
      expect(r.lines.some((l) => l.startsWith("After a switch, yesterday's routine may carry over: the difference is "))).toBe(true);
    }
  });

  it("names trials by readable dates in a replication and in a stopped trial's readout (T13)", async () => {
    const { core, clock, today } = await start();
    const first = await core.experiments.lock(protocol(today, "rep-1", 0));
    await liveThrough(core, clock, first.id, today, -2, "rep-1");
    const next = localDayOf(ZONE, clock.now);
    const second = await core.experiments.lock(protocol(next, "rep-2", 0));
    await liveThrough(core, clock, second.id, next, -2, "rep-2");
    const rep = await core.experiments.replication({ ids: [first.id, second.id] });
    expect(rep.lines[0]).toMatch(new RegExp(`^The trial from ${dayMonthYear(today)} found −[\\d.]+ \\(95% interval −[\\d.]+ to [−+]?[\\d.]+\\)\\.$`));
    expect(rep.lines[1]).toMatch(new RegExp(`^The trial from ${dayMonthYear(next)} found `));
    for (const line of rep.lines) expect(line).not.toMatch(/\d{4}-\d{2}-\d{2}|\de-\d/);

    // a third trial, stopped after ten days: no "so far", and the stop day as a date
    const third = localDayOf(ZONE, clock.now);
    const e = await core.experiments.lock(protocol(third, "stop-early", 0));
    const rng = createRng("fog|stop-early");
    for (const [i, a] of e.assignments.slice(0, 10).entries()) {
      const at = dayStartUtc(ZONE, third + i) + 15 * 3600;
      clock.now = at + 600;
      await core.logs.add({ kind: "rating", key: "fog", value: Math.round(5 + rng.normal()), refersTo: { start: at, end: at + 3600 }, lane: "app" });
      await core.experiments.mark({ id: e.id, date: a.date, adherence: i === 3 ? "not_done" : "done" });
    }
    await core.experiments.stop({ id: e.id, reason: "Exams moved" });
    clock.now += 2 * 86400;
    const r = await core.experiments.readout({ id: e.id });
    expect(r.interim).toBe(false);
    expect(r.lines).toContain(`The trial was stopped on ${dayMonthYear(third + 9)}; days after that are not counted.`);
    const adherence = r.lines.find((l) => l.includes("was not followed on"));
    expect(adherence).toMatch(/ of its \d+ days and "No walk" on /);
  });

  it("lists each running trial's condition for the day, and stops a trial on request, keeping it on record", async () => {
    const { core, clock, today } = await start();
    const p = protocol(today + 2, "today-seed");
    const e = await core.experiments.lock(p);
    expect(e.status).toBe("scheduled");
    expect(await core.experiments.today()).toEqual([]);
    clock.now = dayStartUtc(ZONE, today + 2) + 8 * 3600;
    const [t] = await core.experiments.today();
    expect(t).toEqual({ id: e.id, question: p.question, date: isoDate(today + 2), condition: e.assignments[0]!.condition, label: e.assignments[0]!.condition === "a" ? p.conditions[0] : p.conditions[1] });
    expect((await core.experiments.get(e.id)).status).toBe("running");
    const s = await core.experiments.stop({ id: e.id, reason: "Exams moved" });
    expect(s).toMatchObject({ status: "stopped", stopped: { reason: "Exams moved" } });
    expect(await core.experiments.today()).toEqual([]);
    expect(await core.experiments.list()).toEqual([{ id: e.id, question: p.question, status: "stopped", start: isoDate(today + 2), end: isoDate(today + 43) }]);
    expect((await core.experiments.audit(e.id)).intact).toBe(true);
    expect(parseIsoDate(e.protocol.design.start)).toBe(today + 2);
  });
});
