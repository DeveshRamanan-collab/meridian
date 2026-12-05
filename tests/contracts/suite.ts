/**
 * The contract suite: behaviour any `MeridianCore` must show, whatever data it holds. It runs on
 * the mock now (mock.test.ts) and is meant to run on the real core once the worker lands.
 *
 * It finds its own dates from the core (the HEAD snapshot, the briefing weeks, the display zone),
 * so it assumes nothing about the data except that there is some: a few weeks of steps, heart
 * rate and sleep, and at least one published snapshot.
 */
import { beforeAll, describe, expect, it as vitestIt } from "vitest";
import type { Briefing, CoreError, EngineMethod, ImportPhase, ImportProgress, MeridianCore } from "@/contracts";
import { dayStartUtc, isoDate, isoWeekOf, localDayOf, parseIsoDate, transitionsBetween, weekStartOf } from "@/util/tz";
import { check, ENGINE_PARAMS, ENGINE_SHAPES, FACT_SHAPE, RAW_SHAPE, RECEIPT_SHAPE, SERIES_SHAPE, SESSION_SHAPE } from "./shapes";

export interface SuiteCaps {
  /** A core with nothing imported, for the no_snapshot checks. */
  makeEmpty?: () => MeridianCore | Promise<MeridianCore>;
  /** The core can import arbitrary bytes (the mock can; the real core needs a real export). */
  importsAnyFile?: boolean;
  /**
   * Tests this core does not pass yet, by name, with the reason in a comment where the suite is
   * run. They are reported as skipped, so the gap stays visible.
   */
  pending?: string[];
}

type MakeCore = (opts: { seed: number }) => MeridianCore | Promise<MeridianCore>;

const PHASE_ORDER: ImportPhase[] = ["digest", "unzip", "scan", "attachments", "diff", "stage", "derive", "facts", "review", "publish", "done"];

export async function errorOf(p: Promise<unknown>): Promise<CoreError> {
  try {
    await p;
  } catch (e) {
    return e as CoreError;
  }
  throw new Error("expected the call to reject");
}

/** Numbers written in a text, ignoring [f:…] and [r:…] citations. */
export function numbersIn(text: string): string[] {
  return text.replace(/\[[fr]:[^\]]*\]/g, " ").match(/\d[\d,.:]*/g)?.map((t) => t.replace(/[.,:]$/, "")) ?? [];
}

export function citationsIn(text: string): string[] {
  return [...text.matchAll(/\[([fr]:[^\]]+)\]/g)].map((m) => m[1]!);
}

/** Every text of a briefing that may carry numbers, with the ids it cites. */
export function briefingTexts(b: Briefing): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  b.changed.forEach((it, i) => {
    out.push({ where: `changed[${i}].body`, text: it.body });
    if (it.contraryExample) out.push({ where: `changed[${i}].contraryExample`, text: it.contraryExample.body });
  });
  b.heldUp.forEach((h, i) => out.push({ where: `heldUp[${i}]`, text: h.body }));
  if (b.planVsActual) out.push({ where: "planVsActual", text: b.planVsActual.body });
  b.measureNext.forEach((m, i) => out.push({ where: `measureNext[${i}].why`, text: m.why }));
  return out;
}

export function contractSuite(name: string, makeCore: MakeCore, caps: SuiteCaps = {}): void {
  const it = (title: string, fn: () => Promise<void>, timeout?: number) => (caps.pending?.includes(title) ? vitestIt.skip : vitestIt)(title, fn, timeout);
  describe(`contract: ${name}`, () => {
    let core: MeridianCore;
    let zone: string;
    let headId: string;
    let lastDay: number; // last complete local day of HEAD
    let latestWeek: string;

    beforeAll(async () => {
      core = await makeCore({ seed: 7 });
      const info = await core.vault.info();
      zone = (await core.vault.settings()).displayZone;
      headId = info.head!;
      const head = info.snapshots.find((s) => s.id === headId)!;
      lastDay = localDayOf(zone, head.exportDate) - 1;
      latestWeek = (await core.briefing.weeks())[0]!;
    });

    const dayRange = (d: number) => ({ start: dayStartUtc(zone, d), end: dayStartUtc(zone, d + 1) });

    it("is deterministic: the same seed gives the same data", async () => {
      const a = await makeCore({ seed: 11 });
      const b = await makeCore({ seed: 11 });
      const ia = await a.vault.info();
      const ib = await b.vault.info();
      const da = localDayOf(zone, ia.snapshots.find((s) => s.id === ia.head)!.exportDate) - 1;
      const q = { from: isoDate(da - 13), to: isoDate(da), columns: ["steps", "hr.resting", "sleep.asleep", "sleep.onset"] };
      const ta = await a.query.days(q);
      const tb = await b.query.days(q);
      for (const c of q.columns) expect(Array.from(tb.columns[c]!), c).toEqual(Array.from(ta.columns[c]!));
      const sa = await a.query.series({ metric: "hr", range: dayRange(da), step: 300 });
      const sb = await b.query.series({ metric: "hr", range: dayRange(da), step: 300 });
      expect(Array.from(sb.sum)).toEqual(Array.from(sa.sum));
      expect(ib.head).toBe(ia.head);
    });

    it("day table totals equal the day series and the hourly series", async () => {
      const from = lastDay - 13;
      const t = await core.query.days({ from: isoDate(from), to: isoDate(lastDay), columns: ["steps", "energy.active"] });
      expect(t.snapshot).toBe(headId);
      expect(t.dates.length).toBe(14);
      for (const metric of ["steps", "energy.active"]) {
        const day = await core.query.series({ metric, range: { start: dayStartUtc(zone, from), end: dayStartUtc(zone, lastDay + 1) }, step: 86400 });
        expect(check(day, SERIES_SHAPE)).toEqual([]);
        expect(day.sum.length).toBe(14);
        for (let i = 0; i < 14; i++) {
          const want = t.columns[metric]![i]!;
          expect(day.starts![i]).toBe(dayStartUtc(zone, from + i));
          if (!Number.isFinite(want)) continue;
          expect(day.sum[i]!, `${metric} day ${t.dates[i]}`).toBeCloseTo(want, 6);
          const hours = await core.query.series({ metric, range: dayRange(from + i), step: 3600 });
          let s = 0;
          for (let k = 0; k < hours.sum.length; k++) if (hours.count[k]) s += hours.sum[k]!;
          expect(s, `${metric} hours of ${t.dates[i]}`).toBeCloseTo(want, 6);
        }
      }
    });

    it("the counted share of raw points adds up to the resolved total and the day table", async () => {
      const d = lastDay - 2;
      const t = await core.query.days({ from: isoDate(d), to: isoDate(d), columns: ["steps"] });
      const res = await core.query.resolution({ metric: "steps", date: isoDate(d) });
      const raw = await core.query.raw({ metric: "steps", range: dayRange(d), resolved: false });
      expect(check(raw, RAW_SHAPE)).toEqual([]);
      let kept = 0;
      let all = 0;
      for (let i = 0; i < raw.v.length; i++) {
        all += raw.v[i]!;
        expect(raw.share[i]!).toBeGreaterThanOrEqual(0);
        expect(raw.share[i]!).toBeLessThanOrEqual(1);
        if (raw.share[i] === 0 || raw.share[i] === 1) expect(raw.kept[i]).toBe(raw.share[i]);
        kept += raw.v[i]! * raw.share[i]!;
      }
      expect(all).toBeGreaterThan(kept); // two sources overlap, so some points lose
      expect(kept).toBeCloseTo(res.resolvedTotal, 6);
      expect(kept).toBeCloseTo(t.columns.steps![0]!, 6);
      const totals = Object.values(res.totalsBySource).reduce((a, b) => a + b, 0);
      expect(totals).toBeCloseTo(all, 6);
      // replaying with another priority changes the winners but not the minutes covered
      const sources = await core.query.sources();
      const flipped = await core.query.resolution({ metric: "steps", date: isoDate(d), priority: [...sources.map((s) => s.id)].reverse() });
      expect(flipped.bins.length).toBe(res.bins.length);
    });

    it("sleep sessions match the day table and the night view", async () => {
      const from = lastDay - 20;
      const ss = await core.query.sleepSessions({ from: isoDate(from), to: isoDate(lastDay) });
      for (const s of ss) expect(check(s, SESSION_SHAPE), s.id).toEqual([]);
      expect(ss.some((s) => s.kind === "nap")).toBe(false); // naps only when asked
      const t = await core.query.days({ from: isoDate(from), to: isoDate(lastDay), columns: ["sleep.asleep", "sleep.inbed", "sleep.onset", "sleep.wake", "sleep.efficiency"] });
      for (let i = 0; i < t.dates.length; i++) {
        const date = t.dates[i]!;
        const of = ss.filter((s) => s.date === date && s.kind !== "nap");
        const main = of.find((s) => s.kind === "main");
        if (!main) {
          expect(Number.isNaN(t.columns["sleep.asleep"]![i]!), date).toBe(true);
          continue;
        }
        expect(main.id).toBe(`ev:sleep:${date}`);
        const asleep = of.reduce((a, s) => a + (s.asleepMin ?? 0), 0);
        expect(t.columns["sleep.asleep"]![i]!, date).toBeCloseTo(asleep, 6);
        expect(t.columns["sleep.onset"]![i]!, date).toBeCloseTo(main.onsetClock!, 6);
        expect(t.columns["sleep.wake"]![i]!, date).toBeCloseTo(main.wakeClock!, 6);
        const eff = t.columns["sleep.efficiency"]![i]!;
        expect(eff).toBeGreaterThan(0);
        expect(eff).toBeLessThanOrEqual(1);
        const night = await core.query.night(date);
        expect(night.session?.id).toBe(main.id);
      }
      const withNaps = await core.query.sleepSessions({ from: isoDate(from - 60), to: isoDate(lastDay), includeNaps: true });
      for (const n of withNaps.filter((s) => s.kind === "nap")) expect(n.id.startsWith(`ev:nap:${n.date}`)).toBe(true);
    });

    it("hourly bins follow daylight saving: 23 and 25 hours", async () => {
      const info = await core.vault.info();
      const head = info.snapshots.find((s) => s.id === headId)!;
      const trs = transitionsBetween(zone, head.firstRecord + 86400, head.exportDate - 86400);
      if (!trs.length) return;
      for (const tr of trs) {
        const d = localDayOf(zone, tr.at);
        const s = await core.query.series({ metric: "hr", range: dayRange(d), step: 3600 });
        expect(s.count.length, isoDate(d)).toBe(tr.after > tr.before ? 23 : 25);
        const day = await core.query.series({ metric: "steps", range: dayRange(d), step: 86400 });
        expect(day.sum.length).toBe(1);
        expect(day.starts![0]).toBe(dayStartUtc(zone, d));
      }
    });

    it("every number in every weekly briefing is a cited fact's value, and every citation resolves", async () => {
      const weeks = await core.briefing.weeks();
      expect(weeks.length).toBeGreaterThan(4);
      const resolved = new Map<string, string>();
      for (const week of weeks) {
        const b = await core.briefing.deterministic(week);
        expect(b.week).toBe(week);
        expect(b.origin).toBe("deterministic");
        expect(/\d/.test(b.headline), `${week} headline: ${b.headline}`).toBe(false);
        for (const { where, text } of briefingTexts(b)) {
          const ids = citationsIn(text);
          const values: string[] = [];
          for (const id of ids) {
            if (!resolved.has(id)) {
              const f = id.startsWith("f:") ? await core.evidence.fact(id) : null;
              resolved.set(id, f ? f.value : "");
            }
            values.push(resolved.get(id)!);
          }
          for (const n of numbersIn(text)) expect(values.some((v) => v.includes(n)), `${week} ${where}: "${n}" not in a cited fact (${values.join(" | ")}) — ${text}`).toBe(true);
        }
        for (const it of b.changed) for (const id of it.ids) expect(resolved.has(id) || (await core.evidence.fact(id)).id === id).toBe(true);
      }
    });

    it("every fact's receipt resolves, and reproducing it gives the same value", async () => {
      const facts = await core.evidence.facts({ week: latestWeek });
      expect(facts.length).toBeGreaterThan(10);
      for (const f of facts) {
        expect(check(f, FACT_SHAPE), f.id).toEqual([]);
        const r = await core.evidence.receipt(f.receipt);
        expect(r.factId).toBe(f.id);
        expect(r.snapshot).toBe(f.snapshot);
      }
      const dayFacts = await core.evidence.facts({ date: isoDate(lastDay - 1) });
      for (const f of dayFacts) expect((await core.evidence.receipt(f.receipt)).id).toBe(f.receipt);
      const rep = await core.evidence.reproduce(facts[0]!.receipt);
      expect(rep.identical).toBe(true);
    });

    it("every engine method returns its typed result, reports progress and is citable", async () => {
      for (const method of Object.keys(ENGINE_SHAPES) as EngineMethod[]) {
        const h = core.engine.run(method, ENGINE_PARAMS[method] ?? {});
        const steps: string[] = [];
        h.onProgress((p) => steps.push(p.step));
        const r = await h.done;
        expect(r.method).toBe(method);
        expect(r.snapshot).toBe(headId);
        expect(r.summary).toMatch(/^[A-Z0-9].*\.$/);
        expect(check(r.result, ENGINE_SHAPES[method]), method).toEqual([]);
        expect(steps.length, method).toBeGreaterThan(0);
        const receipt = await core.evidence.receipt(r.id);
        expect(receipt.id).toBe(r.id);
        expect((await core.evidence.reproduce(r.id)).identical).toBe(true);
      }
      const bad = await errorOf(core.engine.run("changepoints", { metric: "no.such.column" }).done);
      expect(bad.code).toBe("invalid_query");
    });

    it("rejects with the contract's error codes", async () => {
      expect((await errorOf(core.query.series({ metric: "nope", range: { start: 0, end: 10 } }))).code).toBe("invalid_query");
      expect((await errorOf(core.query.days({ from: "2026-02-30", to: "2026-03-01" }))).code).toBe("invalid_query");
      expect((await errorOf(core.query.days({ from: isoDate(lastDay), to: isoDate(lastDay - 3) }))).code).toBe("invalid_query");
      expect((await errorOf(core.query.raw({ metric: "steps", range: { start: 0, end: 200000 } }))).code).toBe("invalid_query");
      expect((await errorOf(core.evidence.fact("f:nothing.here:2026-W01"))).code).toBe("not_found");
      expect((await errorOf(core.evidence.receipt("r:nothing.here:2026-W01"))).code).toBe("not_found");
      expect((await errorOf(core.query.workout("ev:workout:000000000000"))).code).toBe("not_found");
      expect((await errorOf(core.vault.setViewSnapshot("s_nope"))).code).toBe("not_found");
      expect((await errorOf(core.logs.edit("log:nope", { value: 3 }))).code).toBe("not_found");
      if (caps.makeEmpty) {
        const empty = await caps.makeEmpty();
        expect((await errorOf(empty.query.days({ from: isoDate(lastDay), to: isoDate(lastDay) }))).code).toBe("no_snapshot");
        expect((await errorOf(empty.briefing.weeks())).code).toBe("no_snapshot");
        expect((await empty.vault.info()).head).toBeNull();
        const p = await empty.vault.previewSettings({ sleepDateRule: "start_date" });
        expect(p).toMatchObject({ from: "", to: "", sessions: [], days: [], weeks: [] });
      }
    });

    it("pointing reads at an older snapshot changes the stamp, and null returns to HEAD", async () => {
      const c = await makeCore({ seed: 7 });
      const info = await c.vault.info();
      const older = info.snapshots.find((s) => s.status === "superseded");
      if (!older) return;
      await c.vault.setViewSnapshot(older.id);
      const q = { from: isoDate(lastDay - 3), to: isoDate(lastDay - 3), columns: ["steps"] };
      expect((await c.query.days(q)).snapshot).toBe(older.id);
      expect((await c.query.series({ metric: "steps", range: dayRange(lastDay - 30), step: 3600 })).snapshot).toBe(older.id);
      expect((await c.vault.info()).head).toBe(info.head); // HEAD does not move
      await c.vault.setViewSnapshot(null);
      expect((await c.query.days(q)).snapshot).toBe(info.head);
    });

    it("experiments refuse medicines, draw the schedule from its seed, lock with an audit trail, preview precision and stop on request", async () => {
      const c = await makeCore({ seed: 7 });
      // far enough ahead to be in the future on either core's clock (a Monday)
      const start = "2030-01-07";
      const p = {
        question: "Does a walk after lunch clear afternoon fog?",
        conditions: ["Walk after lunch", "No walk"] as [string, string],
        outcome: { column: "log.fog", measuredAt: "3 pm" },
        better: "lower" as const,
        meaningfulDifference: 1,
        design: { start, days: 28, blocking: "weekday" as const, carryoverDays: 1 },
        seed: "suite-1",
      };
      const refused = await c.experiments.check({ ...p, question: "Does 1 mg of melatonin help?" });
      expect(refused).toMatchObject({ ok: false, problems: [] });
      expect(refused.refused).toMatch(/^Meridian only runs trials of low-risk routines/);
      expect((await errorOf(c.experiments.lock({ ...p, question: "Does 1 mg of melatonin help?" }))).code).toBe("invalid_query");
      expect((await c.experiments.check({ ...p, outcome: { column: "no.such" } })).problems).toEqual(['"no.such" is not a measure or rating Meridian knows.']);
      const s1 = await c.experiments.schedule(p);
      expect(await c.experiments.schedule(p)).toEqual(s1);
      expect(s1.assignments).toHaveLength(28);
      for (const row of s1.balance) expect(row).toMatchObject({ a: 2, b: 2 });
      const counted = s1.analysed.a + s1.analysed.b;
      if (2 * counted < 28) expect(s1.warning).toMatch(new RegExp(`^Only ${counted} of the 28 days count once the day after each switch is left out, `));
      else expect(s1.warning).toBeNull();
      expect((await c.experiments.schedule({ ...p, design: { ...p.design, carryoverDays: 0 } })).warning).toBeNull();
      const e = await c.experiments.lock(p);
      expect(e.id).toMatch(/^exp-[0-9a-f]{12}$/);
      expect(e.protocolHash).toMatch(/^[0-9a-f]{64}$/);
      expect(e.status).toBe("scheduled");
      expect(e.assignments.map(({ date, condition, analysed }) => ({ date, condition, analysed }))).toEqual(s1.assignments);
      expect(e.assignments.every((a) => a.adherence === null && !a.shown)).toBe(true);
      expect(await c.experiments.list()).toEqual([{ id: e.id, question: p.question, status: "scheduled", start, end: "2030-02-03" }]);
      const [t] = await c.experiments.today({ date: start });
      expect(t).toMatchObject({ id: e.id, date: start, condition: s1.assignments[0]!.condition });
      await c.experiments.shown({ id: e.id, date: start });
      await c.experiments.shown({ id: e.id, date: start });
      expect((await c.experiments.get(e.id)).assignments[0]!.shown).toBe(true);
      expect((await errorOf(c.experiments.mark({ id: e.id, date: start, adherence: "done" }))).code).toBe("invalid_query");
      expect((await errorOf(c.experiments.shown({ id: e.id, date: "2030-03-01" }))).code).toBe("invalid_query");
      expect(await c.experiments.audit(e.id)).toMatchObject({ id: e.id, intact: true, records: 2, brokenAt: null, line: "All 2 records of the audit trail hold: nothing has changed since the trial was locked." });
      // precision from the synthetic history of time asleep
      const pre = await c.experiments.precision({ ...p, outcome: { column: "sleep.asleep" }, better: "higher", meaningfulDifference: 30 });
      expect(pre.fit).not.toBeNull();
      expect(pre.lengths.map((l) => l.days)).toEqual([14, 28, 42]);
      for (const l of pre.lengths) {
        // NaN when most simulated trials of that length could not bound the difference (NOTES T14)
        if (!Number.isNaN(l.medianWidth)) expect(l.medianWidth).toBeGreaterThan(0);
        expect(l.detect).toBeGreaterThanOrEqual(0);
        expect(l.detect).toBeLessThanOrEqual(1);
      }
      expect(pre.lengths[2]!.medianWidth).toBeLessThan(pre.lengths[1]!.medianWidth);
      expect(pre.lengths[2]!.detect).toBeGreaterThan(pre.lengths[0]!.detect);
      expect(pre.lines[0]).toMatch(/^With 2 weeks /);
      const stopped = await c.experiments.stop({ id: e.id, reason: "Exams moved" });
      expect(stopped).toMatchObject({ status: "stopped", stopped: { reason: "Exams moved" } });
      expect(await c.experiments.today({ date: start })).toEqual([]);
      expect((await errorOf(c.experiments.get("exp-000000000000"))).code).toBe("not_found");
      expect((await errorOf(c.experiments.readout({ id: e.id }))).code).toBe("not_found");
    });

    it("insights evaluate the newest snapshot, run definitions and keep saved questions and bookmarks", async () => {
      const inbox = await core.insights.inbox();
      expect(inbox.snapshot).toBe(headId);
      expect(Object.keys(inbox.counts).sort()).toEqual(["candidate", "dismissed", "replicated", "retired", "shown", "snoozed", "supported", "weakened"]);
      expect(inbox.lines.length).toBeGreaterThan(0);
      expect((await core.insights.report()).snapshot).toBe(headId);
      expect((await errorOf(core.insights.get("ins:no.such"))).code).toBe("not_found");
      const definition = { kind: "engine" as const, version: 1 as const, method: "baseline" as const, params: { metric: "hr.resting" } };
      const a = await core.insights.answer({ definition });
      expect(a).toMatchObject({ snapshot: headId, through: isoDate(lastDay), unit: "count/min", reads: { columns: ["hr.resting"], from: isoDate(lastDay - 27), to: isoDate(lastDay) } });
      expect(a.value).toEqual(expect.any(Number));
      expect(a.digest).toMatch(/^[0-9a-f]{64}$/);
      expect((await errorOf(core.insights.answer({ definition: { kind: "mq", version: 1 } as never }))).code).toBe("invalid_query");
      const q = await core.insights.saveQuestion({ question: "What is my usual resting heart rate?", definition });
      expect(q.latest.answer.digest).toBe(a.digest);
      const e = await core.insights.editQuestion({ id: q.id, question: q.question, definition: { ...definition, params: { metric: "hr.resting", days: 60 } } });
      expect(e.version).toBe(2);
      expect(e.latest.changed).toMatchObject({ evidence: false, previous: { version: 1, snapshot: headId } });
      await core.insights.removeQuestion(q.id);
      const b = await core.insights.bookmark({ name: "Resting heart rate", selection: { snapshot: headId, ranges: [{ start: dayStartUtc(zone, lastDay - 27), end: dayStartUtc(zone, lastDay + 1) }], alignment: "clock", metrics: ["hr.resting"], origin: { view: "explore", gesture: "brush" } }, definition });
      expect(b.snapshot).toBe(headId);
      expect(await core.insights.openBookmark(b.id)).toMatchObject({ reproduced: true, answer: b.answer });
      expect(await core.insights.rerunBookmark({ id: b.id })).toMatchObject({ same: true, valueChange: 0, diff: { newDays: [], revisedCount: 0 } });
      await core.insights.removeBookmark(b.id);
      expect(await core.insights.bookmarks()).toEqual([]);
    });

    it("log entries keep every version", async () => {
      const c = await makeCore({ seed: 7 });
      const at = dayStartUtc(zone, lastDay) + 15 * 3600;
      const e = await c.logs.add({ kind: "rating", key: "fog", value: 6, refersTo: { start: at, end: at + 4 * 3600 }, lane: "app" });
      expect(e.version).toBe(1);
      const e2 = await c.logs.edit(e.id, { value: 4, note: "Better after lunch" });
      expect(e2.version).toBe(2);
      expect(e2.value).toBe(4);
      const hist = await c.logs.history(e.id);
      expect(hist.map((x) => x.version)).toEqual([1, 2]);
      expect(hist[0]!.value).toBe(6);
      const list = await c.logs.list({ range: { start: at - 3600, end: at + 3600 } });
      const mine = list.filter((x) => x.id === e.id);
      expect(mine.length).toBe(1);
      expect(mine[0]!.version).toBe(2);
    });

    it("receipts are well formed and snapshots agree with them", async () => {
      const rs = await core.ingest.receipts();
      expect(rs.length).toBeGreaterThan(0);
      for (const r of rs) expect(check(r, RECEIPT_SHAPE), r.importId).toEqual([]);
      const info = await core.vault.info();
      const ids = new Set(info.snapshots.map((s) => s.id));
      for (const r of rs) if (r.snapshot && r.outcome !== "cancelled") expect(ids.has(r.snapshot), r.importId).toBe(true);
      const headReceipt = rs.find((r) => r.snapshot === info.head && r.outcome === "published")!;
      const head = info.snapshots.find((s) => s.id === info.head)!;
      expect(head.archiveDigest).toBe(headReceipt.archiveDigest);
      expect(head.recordCount).toBe(headReceipt.recordsScanned);
      expect(info.snapshots.filter((s) => s.status === "published").length).toBe(1);
      // a first import's headline counts what the receipt's change table counts, naming records apart from workouts and summaries
      for (const r of rs.filter((x) => x.headline.startsWith("First import"))) {
        const ns = [...r.headline.matchAll(/([\d,]+) /g)].map((m) => Number(m[1]!.replace(/,/g, "")));
        expect(ns.reduce((a, b) => a + b, 0), r.headline).toBe(r.changes.reduce((sum, g) => sum + g.count, 0));
        expect(r.headline).toMatch(/^First import: [\d,]+ records?(, [\d,]+ [a-z ]+)*( and [\d,]+ [a-z ]+)?\.$/);
      }
    });

    if (caps.importsAnyFile) {
      it("an import walks the phases in order and publishes a new HEAD", async () => {
        const c = await makeCore({ seed: 7 });
        const before = (await c.vault.info()).head;
        let notified: string | null = null;
        c.ingest.onImported((r) => (notified = r.importId));
        let changed = 0;
        c.vault.onChange(() => changed++);
        const h = c.ingest.importArchive({ kind: "file", file: new Blob(["a new export"]), name: "export.zip" });
        const seen: ImportProgress[] = [];
        h.onProgress((p) => seen.push(p));
        const r = await h.done;
        expect(check(r, RECEIPT_SHAPE)).toEqual([]);
        expect(r.outcome).toBe("published");
        expect(r.previous).toBe(before);
        const phases = seen.map((p) => p.phase).filter((p, i, a) => a[i - 1] !== p);
        expect(phases[0]).toBe("digest");
        expect(phases[phases.length - 1]).toBe("done");
        const idx = phases.map((p) => PHASE_ORDER.indexOf(p));
        expect(idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1]!))).toBe(true);
        for (let i = 1; i < seen.length; i++) expect(seen[i]!.elapsedMs).toBeGreaterThanOrEqual(seen[i - 1]!.elapsedMs);
        const info = await c.vault.info();
        expect(info.head).toBe(r.snapshot);
        expect(info.head).not.toBe(before);
        expect(notified).toBe(r.importId);
        expect(changed).toBeGreaterThan(0);
        expect((await c.query.days({ from: isoDate(lastDay), to: isoDate(lastDay), columns: ["steps"] })).snapshot).toBe(r.snapshot);
        // the same file again is identical and does not move HEAD
        const again = await c.ingest.importArchive({ kind: "file", file: new Blob(["a new export"]), name: "export.zip" }).done;
        expect(again.outcome).toBe("identical");
        expect((await c.vault.info()).head).toBe(r.snapshot);
      });

      it("a cancelled import changes nothing", async () => {
        const c = await makeCore({ seed: 7 });
        const before = (await c.vault.info()).head;
        let notified = 0;
        c.ingest.onImported(() => notified++);
        const h = c.ingest.importArchive({ kind: "file", file: new Blob(["another export"]), name: "export.zip" });
        h.cancel();
        const r = await h.done;
        expect(r.outcome).toBe("cancelled");
        expect(r.snapshot).toBeNull();
        expect((await c.vault.info()).head).toBe(before);
        expect(notified).toBe(0);
      });
    }

    it("an import staged for review publishes only after every ambiguous change is decided", async () => {
      const c = await makeCore({ seed: 7 });
      const staged = (await c.ingest.receipts()).find((r) => r.outcome === "staged_for_review");
      if (!staged) return;
      const groups = await c.ingest.changes(staged.importId);
      const ambiguous = groups.filter((g) => g.ambiguous);
      expect(ambiguous.length).toBeGreaterThan(0);
      for (const g of ambiguous) {
        const page = await c.ingest.changeRecords(staged.importId, g.id);
        expect(page.rows.length).toBe(Math.min(100, g.count));
      }
      const partial = await errorOf(c.ingest.decide(staged.importId, [{ groupId: ambiguous[0]!.id, decision: "accept" }]));
      expect(ambiguous.length === 1 || partial.code === "invalid_query").toBe(true);
      const r = await c.ingest.decide(
        staged.importId,
        ambiguous.map((g) => ({ groupId: g.id, decision: "accept" as const })),
      );
      expect(r.outcome).toBe("published");
      expect(r.snapshot).toBe(staged.snapshot);
      const info = await c.vault.info();
      expect(info.head).toBe(staged.snapshot);
      expect(info.snapshots.find((s) => s.id === staged.previous)?.status).toBe("superseded");
      expect((await errorOf(c.ingest.decide(staged.importId, []))).code).toBe("invalid_query");
    });

    it("settings validate and persist", async () => {
      const c = await makeCore({ seed: 7 });
      const s = await c.vault.settings();
      expect(s.weekStart).toBe(1);
      expect(s.sleepDateRule).toBe("wake_date");
      expect(s.baselineDays).toBe(28);
      expect(s.fullDataMode).toBe(true);
      expect(s.goals).toEqual(["sleep", "energy_fog", "training"]);
      const next = await c.vault.updateSettings({ baselineDays: 60 });
      expect(next.baselineDays).toBe(60);
      expect((await c.vault.settings()).baselineDays).toBe(60);
      expect((await errorOf(c.vault.updateSettings({ baselineDays: 45 as 28 }))).code).toBe("invalid_query");
      expect((await errorOf(c.vault.updateSettings({ displayZone: "Mars/Olympus_Mons" }))).code).toBe("invalid_query");
      expect(s.goalsInOwnWords).toBe("");
      const words = "Sleep before 11 on weeknights; <b>not</b> markup, just text.";
      expect((await c.vault.updateSettings({ goalsInOwnWords: words })).goalsInOwnWords).toBe(words);
      expect((await c.vault.settings()).goalsInOwnWords).toBe(words);
      expect((await errorOf(c.vault.updateSettings({ goalsInOwnWords: "x".repeat(2001) }))).code).toBe("invalid_query");
      expect(s.briefAfterImport).toBe(true);
      expect((await c.vault.updateSettings({ briefAfterImport: false })).briefAfterImport).toBe(false);
      expect((await c.vault.settings()).briefAfterImport).toBe(false);
      expect((await errorOf(c.vault.updateSettings({ briefAfterImport: "yes" as unknown as boolean }))).code).toBe("invalid_query");
    });

    it("previews a sleep-date rule change, and applying it gives exactly the preview", async () => {
      const c = await makeCore({ seed: 7 });
      const changes: unknown[] = [];
      const off = c.vault.onChange((i) => changes.push(i));
      const p = await c.vault.previewSettings({ sleepDateRule: "start_date" });
      expect(p.rederives).toBe(true);
      expect(p.settings.sleepDateRule).toBe("start_date");
      expect((await c.vault.settings()).sleepDateRule).toBe("wake_date"); // nothing applied
      expect(changes).toEqual([]);
      expect(p.columns).toEqual(["sleep.asleep", "sleep.inbed", "sleep.naps", "sleep.nap_min"]);
      expect(p.from <= p.to).toBe(true);
      // Main sleep moves from the date of waking to the date it started: the evening before.
      const moved = p.sessions.filter((x) => x.before?.kind === "main" && x.after?.kind === "main" && x.before.date !== x.after.date);
      expect(moved.length).toBeGreaterThan(10);
      for (const m of moved) expect(m.after!.date < m.before!.date).toBe(true);
      // Each row carries the clock it is dated by: the start's local date is the new label, the wake's the old.
      const localDate = (t: number, offsetMinutes: number) => isoDate(Math.floor((t + offsetMinutes * 60) / 86400));
      for (const m of moved) {
        expect(localDate(m.start, m.startOffsetMinutes!), String(m.start)).toBe(m.after!.date);
        expect(localDate(m.end, m.endOffsetMinutes!), String(m.end)).toBe(m.before!.date);
      }
      for (const x of p.sessions) expect(Number.isInteger(x.startOffsetMinutes) && Math.abs(x.endOffsetMinutes!) <= 14 * 60).toBe(true);
      expect(p.days.length).toBeGreaterThan(0);

      const before = await c.query.days({ from: p.from, to: p.to, columns: p.columns });
      await c.vault.updateSettings({ sleepDateRule: "start_date" });
      const after = await c.query.days({ from: p.from, to: p.to, columns: p.columns });
      const same = (a: number, b: number) => (Number.isNaN(a) && Number.isNaN(b)) || Math.abs(a - b) < 1e-9;
      const named = new Map(p.days.map((d) => [`${d.date}|${d.column}`, d]));
      let checked = 0;
      after.dates.forEach((date, i) => {
        for (const col of p.columns) {
          const b = before.columns[col]![i]!;
          const a = after.columns[col]![i]!;
          const d = named.get(`${date}|${col}`);
          if (d) {
            expect(same(d.before, b), `${date} ${col} before`).toBe(true);
            expect(same(d.after, a), `${date} ${col} after`).toBe(true);
            checked++;
          } else expect(same(a, b), `${date} ${col} unchanged`).toBe(true);
        }
      });
      expect(checked).toBe(p.days.length);
      // Weekly totals are the sums of the same days.
      for (const w of p.weeks.slice(0, 8)) {
        const i0 = after.dates.indexOf(w.weekStart);
        if (i0 < 0) continue;
        const sum = (t: typeof after) => {
          const v = Array.from(t.columns[w.column]!.slice(i0, i0 + 7)).filter(Number.isFinite);
          return v.length ? v.reduce((x, y) => x + y, 0) : NaN;
        };
        expect(same(sum(before), w.before) && same(sum(after), w.after), `${w.weekStart} ${w.column}`).toBe(true);
      }
      off();

      const quiet = await c.vault.previewSettings({ goals: ["sleep"] });
      expect(quiet).toMatchObject({ rederives: false, sessions: [], days: [], weeks: [] });
      expect((await errorOf(c.vault.previewSettings({ sleepDateRule: "noon" as "wake_date" }))).code).toBe("invalid_query");
      expect((await errorOf(c.vault.previewSettings({}, { columns: ["no.such.column"] }))).code).toBe("invalid_query");
    });

    it("backup and restore report progress and finish", async () => {
      const b = core.vault.backup();
      const prog: number[] = [];
      b.onProgress((p) => prog.push(p.bytes));
      const out = await b.done;
      expect(out.bytes).toBeGreaterThan(0);
      expect(out.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(prog[prog.length - 1]).toBe(out.bytes);
      const info = await core.vault.restore(out.path).done;
      expect(info.head).toBe(headId);
    });

    it("reads several facts at once, in order, and rejects an unknown id", async () => {
      const facts = (await core.evidence.facts({ week: latestWeek })).slice(0, 4);
      expect(facts.length).toBeGreaterThan(1);
      const ids = facts.map((f) => f.id).reverse();
      expect((await core.evidence.factsByIds(ids)).map((f) => f.id)).toEqual(ids);
      expect((await errorOf(core.evidence.factsByIds([ids[0]!, "f:no.such:2026-W01"]))).code).toBe("not_found");
    });

    it("lists briefing weeks newest first", async () => {
      const weeks = await core.briefing.weeks();
      expect(weeks.length).toBeGreaterThan(1);
      expect([...weeks].sort().reverse()).toEqual(weeks);
    });

    it("says what span a baseline covers, and charts a weekly total in weekly bins", async () => {
      const facts = await core.evidence.facts({ week: latestWeek });
      const compared = facts.filter((f) => f.comparison);
      expect(compared.length).toBeGreaterThan(0);
      for (const f of compared) expect(["day", "week"], f.id).toContain(f.comparison!.per);
      const briefing = await core.briefing.deterministic(latestWeek);
      const byId = new Map(facts.map((f) => [f.id, f]));
      let checked = 0;
      for (const item of briefing.changed) {
        if (!item.chart) continue;
        expect(["day", "week"]).toContain(item.chart.step);
        const primary = item.ids.map((id) => byId.get(id)).find((f) => f?.comparison && f.metric === item.chart!.metric);
        if (!primary) continue;
        expect(item.chart.step, item.title).toBe(primary.comparison!.per);
        checked += 1;
      }
      expect(checked).toBeGreaterThan(0);
    });

    it("draws your normal behind a series: the same bins, the median inside its band, nothing before there is history", async () => {
      const settings = await core.vault.settings();
      // one day, against the days before it, recomputed here from the day series
      const one = await core.query.baselineBand({ metric: "steps", range: dayRange(lastDay), step: 86400, baselineDays: 28 });
      const before = await core.query.series({ metric: "steps", range: { start: dayStartUtc(zone, lastDay - 28), end: dayStartUtc(zone, lastDay) }, step: 86400 });
      const totals = [...before.count].flatMap((c, i) => (c > 0 ? [before.sum[i]!] : []));
      expect(totals.length).toBeGreaterThanOrEqual(3);
      const sorted = totals.slice().sort((a, b) => a - b);
      const mid = sorted.length >> 1;
      const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
      expect(one.center[0]).toBeCloseTo(median, 6);
      expect(one.windowDays).toBe(28);
      expect(one.starts[0]).toBe(dayStartUtc(zone, lastDay));

      // a stretch that starts before the first data: same bins as the series, band only once there is history
      const steps = (await core.query.metrics()).find((m) => m.id === "steps")!;
      const firstDay = localDayOf(zone, steps.first!);
      for (const [metric, step, start] of [["steps", 86400, firstDay - 5], ["hr", 86400, firstDay - 5], ["steps", 604800, lastDay - 181]] as const) {
        const range = { start: dayStartUtc(zone, start), end: dayStartUtc(zone, lastDay + 1) };
        const [series, band] = await Promise.all([core.query.series({ metric, range, step }), core.query.baselineBand({ metric, range, step })]);
        const where = `${metric} at ${step}`;
        expect(band.metric, where).toBe(metric);
        expect(band.snapshot, where).toBe(series.snapshot);
        expect(band.step, where).toBe(step);
        expect(band.windowDays, where).toBe(settings.baselineDays);
        expect([...band.starts], where).toEqual([...(series.starts ?? series.count.map((_, i) => series.t0 + i * step))]);
        for (let i = 0; i < band.starts.length; i++) {
          if (!Number.isFinite(band.center[i]!)) continue;
          expect(band.low[i]!, where).toBeLessThanOrEqual(band.center[i]!);
          expect(band.center[i]!, where).toBeLessThanOrEqual(band.high[i]!);
        }
        expect(Number.isFinite(band.center[band.starts.length - 1]!), where).toBe(true);
        if (step === 86400) expect(band.center.slice(0, 8).every((v) => Number.isNaN(v)), where).toBe(true);
        expect(band.words, where).toMatch(/median/);
      }
      expect((await errorOf(core.query.baselineBand({ metric: "steps", range: dayRange(lastDay), step: 3600 as 86400 }))).code).toBe("invalid_query");
      expect((await errorOf(core.query.baselineBand({ metric: "steps", range: dayRange(lastDay), step: 86400, baselineDays: 3 }))).code).toBe("invalid_query");
      expect((await errorOf(core.query.baselineBand({ metric: "nope", range: dayRange(lastDay), step: 86400 }))).code).toBe("invalid_query");
    });

    it("gives each metric's week against your normal, backed by a fact, with a verdict only where the catalogue judges", async () => {
      const metrics = (await core.query.metrics()).filter((m) => ["hr.resting", "steps", "weight"].includes(m.id));
      const asked = ["hr.resting", "steps", "sleep.asleep", "hrv.night", "no.such.metric"];
      const states = await core.evidence.metricStates({ week: latestWeek, metrics: asked });
      expect(states.map((s) => s.metric)).toEqual(asked);
      for (const s of states) {
        expect(s.week).toBe(latestWeek);
        expect(s.coverage).toBeGreaterThanOrEqual(0);
        expect(s.coverage).toBeLessThanOrEqual(1);
        expect(typeof s.label).toBe("string");
        if (s.factId === null) {
          expect(s.value).toBeNull();
          expect(s.verdict).toBeUndefined();
          continue;
        }
        const f = await core.evidence.fact(s.factId);
        expect(s.value).toBe(f.raw);
        expect(s.baseline).toBe(f.comparison?.baselineRaw ?? null);
        if (s.value !== null && s.baseline !== null) expect(s.deviation).toBeCloseTo(s.value - s.baseline, 9);
        if (s.verdict) expect(f.meaningful).toBe(true);
      }
      expect(states.at(-1)!.factId).toBeNull();
      expect(metrics.find((m) => m.id === "hr.resting")?.better).toBe("lower");
      expect(metrics.find((m) => m.id === "steps")?.better).toBe("higher");
      expect(metrics.find((m) => m.id === "weight")?.better).toBeUndefined();
    });

    it("gives one metric's state for several weeks in one call, ordered by week then metric", async () => {
      const weeks = (await core.briefing.weeks()).slice(0, 3);
      const asked = ["hr.resting", "steps"];
      const states = await core.evidence.metricStates({ weeks, metrics: asked });
      expect(states.map((s) => [s.week, s.metric])).toEqual(weeks.flatMap((w) => asked.map((m) => [w, m])));
      const one = await core.evidence.metricStates({ week: weeks[1]!, metrics: asked });
      expect(states.slice(2, 4)).toEqual(one);
    });

    it("lists every day column, including the ones that are not metrics", async () => {
      const cols = await core.query.dayColumns();
      const ids = cols.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ["steps", "hr.resting", "sleep.asleep", "workout.count", "cov.heart"]) expect(ids, id).toContain(id);
      for (const c of cols) {
        expect(c.label.length, c.id).toBeGreaterThan(0);
        expect(typeof c.unit).toBe("string");
      }
      const table = await core.query.days({ from: isoDate(lastDay), to: isoDate(lastDay), columns: ["workout.count"] });
      expect(Object.keys(table.columns)).toContain("workout.count");
    });

    it("stores one reaction per briefing card, the latest winning", async () => {
      const c = await makeCore({ seed: 7 });
      await c.briefing.react({ week: latestWeek, item: "changed:0", reaction: "useful" });
      const r = await c.briefing.react({ week: latestWeek, item: "changed:0", reaction: "already_knew", note: "Saw it on my watch" });
      await c.briefing.react({ week: latestWeek, item: "changed:1", reaction: "snooze", snooze: { metric: "steps", until: "2027-01-01" } });
      expect(r.at).toBeGreaterThan(0);
      const list = await c.briefing.reactions(latestWeek);
      expect(list.map((x) => [x.item, x.reaction])).toEqual([
        ["changed:0", "already_knew"],
        ["changed:1", "snooze"],
      ]);
      expect((await errorOf(c.briefing.react({ week: latestWeek, item: "changed:2", reaction: "snooze" }))).code).toBe("invalid_query");
      // Claude's briefing keeps its own reactions, keyed by the card's first id, with the card's title
      await c.briefing.react({ week: latestWeek, item: "changed:f:steps", origin: "fable", title: "Steps fell", reaction: "wrong" });
      await c.briefing.react({ week: latestWeek, item: "changed:0", origin: "fable", reaction: "useful" });
      const both = await c.briefing.reactions(latestWeek);
      expect(both.map((x) => [x.origin ?? "deterministic", x.item, x.reaction])).toEqual([
        ["deterministic", "changed:0", "already_knew"],
        ["deterministic", "changed:1", "snooze"],
        ["fable", "changed:f:steps", "wrong"],
        ["fable", "changed:0", "useful"],
      ]);
      expect(both[2]!.title).toBe("Steps fell");
      expect((await errorOf(c.briefing.react({ week: latestWeek, item: "changed:0", origin: "claude" as "fable", reaction: "useful" }))).code).toBe("invalid_query");
      expect((await errorOf(c.briefing.react({ week: latestWeek, item: "changed:0", title: "x".repeat(201), reaction: "useful" }))).code).toBe("invalid_query");
    });

    it("answers a question with numbers that all come from cited facts, and keeps the conversation", async () => {
      const c = await makeCore({ seed: 7 });
      const h = c.ask.ask({ question: "How was my resting heart rate this week?" });
      const deltas: string[] = [];
      h.onProgress((d) => deltas.push(d.type));
      const a = await h.done;
      expect(deltas).toContain("query");
      expect(deltas.at(-1)).toBe("done");
      expect(a.queries[0]!.definitions.length).toBeGreaterThan(0);
      const values: string[] = [];
      for (const id of citationsIn(a.body)) values.push((await c.evidence.fact(id)).value, (await c.evidence.fact(id)).comparison?.baseline ?? "");
      for (const n of numbersIn(a.body)) expect(values.some((v) => v.includes(n)), `"${n}" not in a cited fact — ${a.body}`).toBe(true);
      const follow = await c.ask.ask({ question: "And my sleep?", conversationId: a.conversationId }).done;
      expect(follow.conversationId).toBe(a.conversationId);
      expect((await c.ask.conversation(a.conversationId)).map((x) => x.id)).toEqual([a.id, follow.id]);
      expect((await c.ask.conversations())[0]!.id).toBe(a.conversationId);
      expect((await errorOf(c.ask.ask({ question: "" }).done)).code).toBe("invalid_query");
    });

    it("says whether Claude is available and keeps a Transparency Ledger that can be read and pruned", async () => {
      const c = await makeCore({ seed: 7 });
      const st = await c.ai.status();
      expect(typeof st.claude).toBe("boolean");
      expect(typeof st.tools).toBe("boolean");
      expect(st.model).toBe("claude-fable-5-2");
      if (!st.claude) expect(st.tools).toBe(false);
      const rows = await c.ai.ledger();
      expect(Array.isArray(rows)).toBe(true);
      for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.at).toBeGreaterThanOrEqual(rows[i]!.at);
      for (const r of rows) {
        expect(r).not.toHaveProperty("payload");
        const full = await c.ai.ledgerEntry(r.id);
        expect(full.tools.length).toBe(r.toolCount);
      }
      expect((await errorOf(c.ai.ledgerEntry("ai:no-such-call"))).code).toBe("not_found");
      expect((await errorOf(c.ai.forget("ai:no-such-call"))).code).toBe("not_found");
      expect((await errorOf(c.ai.ledger({ feature: "dream" as never }))).code).toBe("invalid_query");
      if (st.claude) {
        const week = (await c.briefing.weeks())[0]!;
        const b = await c.briefing.fable(week).done;
        const [row] = await c.ai.ledger({ feature: "briefing" });
        expect(row!.id).toBe(b.ledgerId);
        expect(row).toMatchObject({ feature: "briefing", subject: week, modelRequested: "claude-fable-5-2" });
        expect((await c.ai.ledgerEntry(row!.id)).payload).toEqual(expect.any(String));
        await c.ai.forget(row!.id);
        expect((await c.ai.ledger()).map((r) => r.id)).not.toContain(row!.id);
        // an answer from Claude links to its own record; every other saved briefing's record exists
        // (the one just forgotten keeps its id, which now reads not_found)
        const answer = await c.ask.ask({ question: "How did I sleep this week?" }).done;
        expect(answer.ledgerId).toBe((await c.ai.ledger({ feature: "ask" }))[0]!.id);
        for (const w of await c.briefing.weeks()) {
          const saved = await c.briefing.saved(w);
          if (!saved?.ledgerId) continue;
          if (saved.ledgerId === row!.id) expect((await errorOf(c.ai.ledgerEntry(saved.ledgerId))).code).toBe("not_found");
          else expect((await c.ai.ledgerEntry(saved.ledgerId)).feature).toBe("briefing");
        }
      } else {
        expect((await errorOf(c.briefing.fable((await c.briefing.weeks())[0]!).done)).code).toBe("permission_denied");
        expect((await c.ask.ask({ question: "How did I sleep this week?" }).done).ledgerId).toBeUndefined();
      }
    });

    it("keeps a soreness pin with its log entry and refuses a pin without a region", async () => {
      const c = await makeCore({ seed: 7 });
      const at = dayStartUtc(zone, lastDay) + 9 * 3600;
      const e = await c.logs.add({ kind: "soreness", key: "soreness", value: 4, refersTo: { start: at, end: at }, lane: "app", pin: { region: "forearm.left", point: [0.1, 1.2, 0.05], intensity: 4, type: "ache" } });
      expect(e.pin).toEqual({ region: "forearm.left", point: [0.1, 1.2, 0.05], intensity: 4, type: "ache" });
      const bad = await errorOf(c.logs.add({ kind: "soreness", key: "soreness", value: 4, refersTo: { start: at, end: at }, lane: "app", pin: { region: "", intensity: 4, type: "ache" } }));
      expect(bad.code).toBe("invalid_query");
    });

    it("lists an entry about a moment at a range's first second", async () => {
      const c = await makeCore({ seed: 7 });
      const at = dayStartUtc(zone, lastDay) + 10 * 3600 + 17;
      const e = await c.logs.add({ kind: "rating", key: "energy", value: 7, refersTo: { start: at, end: at }, lane: "app" });
      expect((await c.logs.list({ range: { start: at, end: at + 60 } })).map((x) => x.id)).toContain(e.id);
      expect((await c.logs.list({ range: { start: at - 60, end: at } })).map((x) => x.id)).not.toContain(e.id);
    });

    it("withdraws a log entry, keeps its history and restores it", async () => {
      const c = await makeCore({ seed: 7 });
      const at = dayStartUtc(zone, lastDay) + 11 * 3600;
      const range = { start: at - 60, end: at + 60 };
      const e = await c.logs.add({ kind: "tag", key: "late-coffee", value: null, refersTo: { start: at, end: at }, lane: "app" });
      const w = await c.logs.withdraw(e.id);
      expect(w.withdrawn).toBe(true);
      expect((await c.logs.list({ range })).map((x) => x.id)).not.toContain(e.id);
      // a later visit lists it to put back
      const e2 = await c.logs.add({ kind: "rating", key: "fog", value: 4, refersTo: { start: at + 3600, end: at + 3600 }, lane: "app" });
      await c.logs.withdraw(e2.id);
      expect((await c.logs.withdrawn()).map((x) => [x.id, x.version, x.withdrawn])).toEqual([
        [e2.id, 2, true],
        [e.id, 2, true],
      ]);
      expect((await c.logs.withdrawn({ range })).map((x) => x.id)).toEqual([e.id]);
      expect((await errorOf(c.logs.edit(e.id, { note: "too late" }))).code).toBe("invalid_query");
      const r = await c.logs.restore(e.id);
      expect(r.version).toBe(3);
      expect((await c.logs.list({ range })).map((x) => x.id)).toContain(e.id);
      expect((await c.logs.history(e.id)).map((x) => x.withdrawn === true)).toEqual([false, true, false]);
      expect((await c.logs.withdrawn()).map((x) => x.id)).toEqual([e2.id]);
      expect((await errorOf(c.logs.withdraw("log:nope"))).code).toBe("not_found");
    });

    it("gives a soreness region's episodes with the workouts before them", async () => {
      const c = await makeCore({ seed: 7 });
      const ws = await c.query.workouts({ range: { start: dayStartUtc(zone, lastDay - 13), end: dayStartUtc(zone, lastDay + 1) } });
      expect(ws.length).toBeGreaterThan(0);
      const w = ws[ws.length - 1]!;
      const t = w.end + 10 * 3600;
      const add = (at: number, intensity: number) =>
        c.logs.add({ kind: "soreness", key: "soreness", value: intensity, refersTo: { start: at, end: at }, lane: "app", pin: { region: "forearm.left", intensity, type: "tight" } });
      await add(t, 5);
      await add(t + 86400, 6);
      await add(t + 2 * 86400, 0);
      const h = await c.logs.regionHistory({ region: "forearm.left", label: "left forearm" });
      expect(h.note).toBe("A workout label cannot tell which muscle was loaded.");
      expect([h.windowHours, h.gapDays]).toEqual([72, 7]);
      expect(h.episodes).toHaveLength(1);
      const e = h.episodes[0]!;
      expect([e.peak, e.daysToSymptomFree, e.resolvedAt]).toEqual([6, 2, t + 2 * 86400]);
      const s = e.sessions.find((x) => x.id === w.id)!;
      expect(s.hoursBefore).toBeCloseTo((t - w.start) / 3600, 1);
      expect(e.text.startsWith("Left forearm: sore from ")).toBe(true);
      expect((await c.logs.regionHistory({ region: "calf.right" })).episodes).toEqual([]);
      expect((await errorOf(c.logs.regionHistory({ region: "" }))).code).toBe("invalid_query");
    });

    // ─────────────────────────────────────────────────── CSV import with column mapping (PLAN.md 23.3, B10)

    it("imports a CSV with a mapping, saves the mapping and reuses it", async () => {
      const c = await makeCore({ seed: 7 });
      // an invented sensor export: a date-time with its offset, then two measurements
      const text = "Time,PM2.5 (µg/m³),Humidity (%)\n2026-11-20T08:00:00+11:00,4.2,48\n2026-11-20T08:05:00+11:00,,49\nyesterday,5.0,50\n";
      const file = new Blob([text]);
      const seen = await c.logs.csvInspect({ name: "air.csv", file });
      expect([seen.delimiter, seen.rows, seen.header]).toEqual([",", 3, ["Time", "PM2.5 (µg/m³)", "Humidity (%)"]]);
      expect(seen.columns.map((x) => x.type)).toEqual(["datetime", "number", "number"]);
      expect(seen.columns[0]!.parses).toBeCloseTo(2 / 3, 5);
      expect(seen.sample[1]).toEqual(["2026-11-20T08:05:00+11:00", "", "49"]);
      expect(seen.suggested.time.column).toBe(0);
      expect(seen.suggested.entries.map((e) => [e.key.value, e.amount])).toEqual([
        ["pm2.5", 1],
        ["humidity", 2],
      ]);
      expect(seen.saved).toBeNull();
      const at = Date.UTC(2026, 10, 19, 21, 0) / 1000;
      const dry = await c.logs.csvImport({ name: "air.csv", file, mapping: seen.suggested, dryRun: true });
      expect([dry.added, dry.blank, dry.skippedCount]).toEqual([3, 1, 1]);
      expect((await c.logs.list({ range: { start: at - 60, end: at + 3600 } })).filter((e) => e.lane === "csv")).toEqual([]);
      const r = await c.logs.csvImport({ name: "air.csv", file, mapping: seen.suggested, save: true });
      expect([r.dryRun, r.rows, r.added, r.present, r.blank, r.first, r.last]).toEqual([false, 3, 3, 0, 1, at, at + 300]);
      expect(r.skipped).toEqual([{ row: 4, column: 0, reason: "bad_time", text: "“yesterday” is not a date or a date and time." }]);
      const listed = (await c.logs.list({ range: { start: at - 60, end: at + 3600 } })).filter((e) => e.lane === "csv");
      expect(listed.map((e) => [e.kind, e.key, e.value, e.refersTo.start, e.refersTo.end])).toEqual([
        ["tag", "pm2.5", 4.2, at, at],
        ["tag", "humidity", 48, at, at],
        ["tag", "humidity", 49, at + 300, at + 300],
      ]);
      expect(new Set(listed.map((e) => e.recordedAt)).size).toBe(1); // all recorded at the moment of the import
      // the next file with these columns opens mapped, and importing it again adds nothing
      const saved = await c.logs.csvMappings();
      expect(saved.map((m) => [m.name, m.header])).toEqual([["air.csv", ["Time", "PM2.5 (µg/m³)", "Humidity (%)"]]]);
      const next = await c.logs.csvInspect({ name: "air (2).csv", text });
      expect(next.saved).toEqual(saved[0]);
      const again = await c.logs.csvImport({ name: "air (2).csv", text });
      expect([again.added, again.present]).toEqual([0, 3]);
      await c.logs.csvRemoveMapping(saved[0]!.id);
      expect(await c.logs.csvMappings()).toEqual([]);
      expect((await errorOf(c.logs.csvRemoveMapping(saved[0]!.id))).code).toBe("not_found");
    });

    it("reads a semicolon CSV with a byte-order mark and day-first dates in the zone given, and refuses bad mappings", async () => {
      const c = await makeCore({ seed: 7 });
      const text = "\uFEFFDate;Energy;Notes\r\n21/11/2026;6;\"Long day; slept late\"\r\n22/11/2026;11;\r\n";
      const seen = await c.logs.csvInspect({ name: "ratings.csv", text });
      expect([seen.delimiter, seen.header[0], seen.columns[0]!.type, seen.columns[0]!.order]).toEqual([";", "Date", "date", "dmy"]);
      expect(seen.suggested.entries).toEqual([{ kind: { value: "rating" }, key: { value: "energy" }, amount: 1, note: 2 }]);
      const r = await c.logs.csvImport({ name: "ratings.csv", text, mapping: seen.suggested, zone: "Europe/London" });
      expect([r.added, r.skippedCount, r.skipped[0]!.reason, r.skipped[0]!.row]).toEqual([1, 1, "bad_value", 3]);
      const day = Date.UTC(2026, 10, 21) / 1000;
      expect(r.sample.map((e) => [e.kind, e.key, e.value, e.note, e.lane, e.refersTo.start, e.refersTo.end])).toEqual([["rating", "energy", 6, "Long day; slept late", "csv", day, day + 86400]]);
      const bad = async (mapping: unknown) => (await errorOf(c.logs.csvImport({ name: "ratings.csv", text, mapping: mapping as never }))).code;
      expect(await bad({ time: { column: 7 }, entries: seen.suggested.entries })).toBe("invalid_query");
      expect(await bad({ time: { column: 0 }, entries: [] })).toBe("invalid_query");
      expect(await bad({ time: { column: 0 }, entries: [{ kind: { value: "soreness" }, key: { value: "x" } }] })).toBe("invalid_query");
      expect((await errorOf(c.logs.csvImport({ name: "ratings.csv", text, mapping: seen.suggested, zone: "Nowhere/Else" }))).code).toBe("invalid_query");
      expect((await errorOf(c.logs.csvInspect({ name: "empty.csv", text: "" }))).code).toBe("invalid_query");
    });

    // ─────────────────────────────────────────────────── the What if? planner (PLAN.md 21)

    /** The week after the export's week: the first week a plan is for. */
    const planWeek = () => {
      const w = isoWeekOf(weekStartOf(lastDay + 1) + 7);
      return `${w.isoYear}-W${String(w.week).padStart(2, "0")}`;
    };

    it("lays the usual week onto next week: seven nights by weekday with their spreads, as blocks", async () => {
      const week = planWeek();
      const u = await core.planner.usualWeek(week);
      expect(u).toMatchObject({ week, snapshot: headId, zone });
      expect(u.nights.map((n) => n.wakeWeekday)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(u.fromWeeks.length).toBeGreaterThanOrEqual(1);
      expect(u.fromWeeks.length).toBeLessThanOrEqual(8);
      for (const w of u.fromWeeks) expect(w < week).toBe(true);
      for (const n of u.nights) {
        if (!n.bedtime || !n.wake) continue;
        expect(n.bedtime.low).toBeLessThanOrEqual(n.bedtime.median);
        expect(n.bedtime.median).toBeLessThanOrEqual(n.bedtime.high);
        expect(n.bedtime.median).toBeGreaterThan(18 * 60);
        expect(n.bedtime.median).toBeLessThan(28 * 60);
        expect(n.wake.median).toBeGreaterThan(3 * 60);
        expect(n.wake.median).toBeLessThan(13 * 60);
      }
      expect(u.nights.filter((n) => n.bedtime && n.wake).length).toBeGreaterThanOrEqual(5);
      const sleep = u.blocks.filter((b) => b.kind === "sleep");
      expect(sleep.length).toBeGreaterThanOrEqual(5);
      expect(new Set(u.blocks.map((b) => b.id)).size).toBe(u.blocks.length);
      for (const b of u.blocks) expect(b).toMatchObject({ source: "usual", locked: false });
      const a = await core.planner.arithmetic({ week, blocks: u.blocks, base: u.blocks });
      expect(a.sleepChangeMin).toBe(0);
      expect(a.nights).toHaveLength(7);
      expect(a.nights.reduce((s, n) => s + n.inBedMin, 0)).toBe(a.sleepOpportunityMin);
      expect(a.totals.sleep).toBe(a.sleepOpportunityMin);
      expect(a.days.reduce((s, d) => s + d.freeMin, 0)).toBe(a.freeMin);
      expect((await errorOf(core.planner.usualWeek("next week"))).code).toBe("invalid_query");
    });

    it("adds exactly 3 h 00 min when lights-out moves from 1:00 to 12:15 on four nights with a 9:00 wake", async () => {
      const week = "2027-W10"; // no daylight-saving change in any zone the suite uses
      const night = (w: number, bed: number) => ({ id: `n${w}`, kind: "sleep" as const, start: w * 1440 + bed, end: w * 1440 + 540, locked: false, source: "you" as const });
      const base = [0, 1, 2, 3, 4, 5, 6].map((w) => night(w, 60));
      const plan = base.map((b, w) => (w >= 1 && w <= 4 ? night(w, 15) : b));
      const a = await core.planner.arithmetic({ week, blocks: plan, base, zone: "Australia/Sydney" });
      expect(a.sleepChangeMin).toBe(180);
      expect(a.nights.map((n) => n.changeMin)).toEqual([0, 45, 45, 45, 45, 0, 0]);
      expect(a.lines).toContain("Change = +3 h 00 min (45 min × 4 nights).");
      expect(a.blocked).toBe(false);
    });

    it("shows a collision with the gym's travel time, and two commitments at once, before any benefit", async () => {
      const week = "2027-W10";
      const gym = { id: "gym", kind: "workout" as const, start: 2 * 1440 + 18 * 60, end: 2 * 1440 + 19 * 60, locked: true, bufferBefore: 30, bufferAfter: 30, source: "you" as const, label: "Gym" };
      const klass = { id: "class", kind: "class" as const, start: 2 * 1440 + 16 * 60, end: 2 * 1440 + 17 * 60 + 45, locked: true, source: "you" as const };
      const a = await core.planner.arithmetic({ week, blocks: [gym, klass], zone: "Australia/Sydney" });
      expect(a.blocked).toBe(true);
      expect(a.conflicts).toEqual([expect.objectContaining({ kind: "buffer", minutes: 15, locked: true })]);
      expect(a.lines[0]).toBe(a.conflicts[0]!.text);
      const m1 = { id: "m1", kind: "commitment" as const, start: 3 * 1440 + 600, end: 3 * 1440 + 660, locked: true, source: "you" as const };
      const m2 = { ...m1, id: "m2", start: 3 * 1440 + 630, end: 3 * 1440 + 690 };
      const b = await core.planner.arithmetic({ week, blocks: [m1, m2], zone: "Australia/Sydney" });
      expect(b.conflicts).toEqual([expect.objectContaining({ a: "m1", b: "m2", kind: "overlap", minutes: 30 })]);
      // a night shift across midnight counts on both days it touches
      const shift = { id: "s", kind: "shift" as const, start: 1320, end: 1440 + 360, locked: true, source: "you" as const };
      const c = await core.planner.arithmetic({ week, blocks: [shift], zone: "Australia/Sydney" });
      expect(c.totals.shift).toBe(480);
      expect(c.days[0]!.freeMin).toBe(1440 - 120);
      expect(c.days[1]!.freeMin).toBe(1440 - 360);
      expect((await errorOf(core.planner.arithmetic({ week, blocks: [{ ...shift, end: shift.start }] }))).code).toBe("invalid_query");
    });

    it("A52: compares the usual week with two alternatives, with a locked class identical in all three", async () => {
      const week = planWeek();
      const u = await core.planner.usualWeek(week);
      const klass = { id: "class-wed", kind: "class" as const, start: 2 * 1440 + 600, end: 2 * 1440 + 720, locked: true, source: "calendar" as const };
      const usual = [...u.blocks, klass];
      const earlier = usual.map((b) => (b.kind === "sleep" ? { ...b, start: b.start - 30 } : b));
      const moved = usual.map((b) => (b.id === "class-wed" ? { ...b, start: b.start + 120, end: b.end + 120 } : b));
      const c = await core.planner.compare({ week, plans: [{ title: "Usual week", blocks: usual }, { title: "Earlier", blocks: earlier }, { title: "Moved class", blocks: moved }], constraints: [{ type: "noOverlap" }] });
      expect(c.columns).toHaveLength(3);
      for (const col of c.columns) expect(col.blocks.filter((b) => b.kind === "class")).toEqual([klass]);
      expect(c.columns[2]!.restored).toEqual([expect.objectContaining({ id: "class-wed", was: "moved" })]);
      // every night 30 minutes earlier, measured against the usual week exactly as the arithmetic measures it
      expect(c.columns[1]!.arithmetic.sleepChangeMin).toBe((await core.planner.arithmetic({ week, blocks: earlier, base: usual })).sleepChangeMin);
      expect(c.columns[1]!.arithmetic.sleepChangeMin).toBe(30 * c.columns[0]!.arithmetic.nights.filter((n) => n.inBedMin > 0).length);
      expect(c.columns[0]!.arithmetic).toEqual(await core.planner.arithmetic({ week, blocks: c.columns[0]!.blocks, constraints: [{ type: "noOverlap" }] }));
      expect((await errorOf(core.planner.compare({ week, plans: [{ title: "Only one", blocks: usual }] }))).code).toBe("invalid_query");
    });

    it("saves, lists, reads, updates and archives a scenario, and leaves history as it was", async () => {
      const c = await makeCore({ seed: 7 });
      const week = planWeek();
      const before = await c.query.days({ from: isoDate(lastDay - 6), to: isoDate(lastDay), columns: ["steps", "sleep.asleep"] });
      const infoBefore = await c.vault.info();
      const u = await c.planner.usualWeek(week);
      const s = await c.planner.save({ title: "Earlier nights", week, base: "usual", blocks: u.blocks, baseBlocks: u.blocks, constraints: [{ type: "noOverlap" }], priorities: [{ kind: "sleep_opportunity", weight: 1 }] });
      expect(s.id).toMatch(/^plan-[0-9a-f]{12}$/);
      expect(s).toMatchObject({ title: "Earlier nights", week, zone, saved: [] });
      expect(await c.planner.scenarios()).toEqual([{ id: s.id, title: "Earlier nights", week, updatedAt: s.updatedAt, blocks: u.blocks.length }]);
      expect(await c.planner.scenario(s.id)).toEqual(s);
      const moved = s.blocks.map((b) => (b.kind === "sleep" ? { ...b, start: b.start - 30, source: "you" as const } : b));
      const s2 = await c.planner.save({ ...s, blocks: moved });
      expect(s2).toMatchObject({ id: s.id, createdAt: s.createdAt });
      expect((await c.planner.scenario(s.id)).blocks).toEqual(moved);
      expect((await errorOf(c.planner.save({ ...s, week: "soon" }))).code).toBe("invalid_query");
      expect((await errorOf(c.planner.save({ ...s, blocks: [...s.blocks, s.blocks[0]!] }))).code).toBe("invalid_query");
      expect((await errorOf(c.planner.save({ ...s, id: "plan-000000000000" }))).code).toBe("not_found");
      await c.planner.archive(s.id);
      expect(await c.planner.scenarios()).toEqual([]);
      expect((await errorOf(c.planner.scenario(s.id))).code).toBe("not_found");
      expect((await errorOf(c.planner.scenario("../settings"))).code).toBe("not_found");
      // history is untouched
      const after = await c.query.days({ from: isoDate(lastDay - 6), to: isoDate(lastDay), columns: ["steps", "sleep.asleep"] });
      for (const col of ["steps", "sleep.asleep"]) expect(Array.from(after.columns[col]!)).toEqual(Array.from(before.columns[col]!));
      expect((await c.vault.info()).snapshots).toEqual(infoBefore.snapshots);
    });

    it("shows comparable past nights and a gated forecast or what to log for four earlier nights (F3 test 1)", async () => {
      const week = planWeek();
      const u = await core.planner.usualWeek(week);
      const moved = ["usual-sleep-1", "usual-sleep-2", "usual-sleep-3", "usual-sleep-4"].filter((id) => u.blocks.some((b) => b.id === id));
      const plan = u.blocks.map((b) => (moved.includes(b.id) ? { ...b, start: b.start - 45, source: "you" as const } : b));
      const a = await core.planner.arithmetic({ week, blocks: plan, base: u.blocks });
      expect(a.sleepChangeMin).toBe(45 * moved.length);
      const h = await core.planner.history({ week, blocks: plan, base: u.blocks });
      expect(h).toMatchObject({ week, snapshot: headId, zone });
      expect(h.nights.map((n) => n.date)).toEqual(a.nights.map((n) => n.date));
      expect(h.changedNights).toEqual(a.nights.filter((n) => n.changeMin !== 0).map((n) => n.date));
      expect(h.historyNights).toBeGreaterThan(0);
      for (const n of h.nights.filter((x) => x.changed)) {
        expect(n.analogues.length).toBeGreaterThan(0);
        for (const x of n.analogues) {
          expect(x.date >= h.from && x.date <= h.to).toBe(true);
          expect(x.distance).toBeGreaterThanOrEqual(0);
          expect(x.distance).toBeLessThanOrEqual(1);
          expect(Object.keys(x.outcomes).sort()).toEqual(h.outcomes.map((o) => o.id).sort());
        }
        if (n.outsideExperience) expect(n.outlook).toEqual([]);
      }
      const f = await core.planner.forecast({ week, blocks: plan, base: u.blocks });
      expect(f).toMatchObject({ week, snapshot: headId, zone, level: 0.8 });
      expect(f.outcomes.length).toBeGreaterThan(0);
      for (const o of f.outcomes) {
        if (o.gate.passed) {
          expect(o.days).toHaveLength(7);
          for (const d of o.days) if (d.estimate !== null) expect(d.low! <= d.estimate && d.estimate <= d.high!).toBe(true);
        } else {
          expect(o.days).toEqual([]);
          expect(o.whatToLog !== null || o.gate.reason === "no_skill").toBe(true);
        }
        expect(o.text.length).toBeGreaterThan(0);
      }
    });

    it("shows the arithmetic and lists unsupported outcomes for a night outside your experience, with no estimate (F3 test 5)", async () => {
      const week = planWeek();
      const u = await core.planner.usualWeek(week);
      const plan = u.blocks.filter((b) => b.id !== "usual-sleep-3").concat([{ id: "long", kind: "sleep", start: 2 * 1440 + 18 * 60, end: 3 * 1440 + 12 * 60, locked: false, source: "you" }]);
      const a = await core.planner.arithmetic({ week, blocks: plan, base: u.blocks });
      expect(a.nights[3]!.blockIds).toEqual(["long"]);
      expect(a.nights[3]!.inBedMin).toBeGreaterThanOrEqual(17 * 60);
      const h = await core.planner.history({ week, blocks: plan, base: u.blocks });
      expect(h.nights[3]).toMatchObject({ changed: true, outsideExperience: true, outlook: [] });
      expect(h.outsideExperience).toBe(true);
      expect(h.unsupported).toEqual(h.outcomes.map((o) => o.label));
      expect(h.lines[0]).toMatch(/^Outside your experience/);
      const f = await core.planner.forecast({ week, blocks: plan, base: u.blocks });
      for (const o of f.outcomes) if (o.days.length) expect(o.days[3]).toMatchObject({ estimate: null, low: null, high: null, baseEstimate: null, withheld: "outside your experience" });
      expect((await errorOf(core.planner.history({ week: "soon", blocks: [] }))).code).toBe("invalid_query");
      expect((await errorOf(core.planner.forecast({ week, blocks: [{ ...plan[0]!, end: plan[0]!.start }] }))).code).toBe("invalid_query");
      expect((await errorOf(core.planner.history({ week, blocks: plan, zone: "Mars/Olympus" }))).code).toBe("invalid_query");
    });

    it("finds the smallest change for three more hours of sleep opportunity, and where 30 minutes would come from", async () => {
      const week = planWeek();
      const u = await core.planner.usualWeek(week);
      const s = await core.planner.minimumChange({ week, blocks: u.blocks, goal: { type: "sleepOpportunity", addMin: 180, maxPerNightMin: 45 } });
      expect(s).toMatchObject({ week, zone, method: "exact", feasible: true, gap: 0 });
      expect(s.room).toHaveLength(7);
      expect(s.best!.gainMin).toBeGreaterThanOrEqual(180);
      expect(s.tieCount).toBeGreaterThanOrEqual(1 + s.ties.length);
      const a = await core.planner.arithmetic({ week, blocks: s.best!.blocks, base: u.blocks });
      expect(a.sleepChangeMin).toBe(s.best!.gainMin);
      expect(a.sleepChangeMin).toBe(s.arithmetic!.sleepChangeMin);
      expect((await errorOf(core.planner.minimumChange({ week, blocks: u.blocks, goal: { type: "sleepOpportunity", addMin: -5 } }))).code).toBe("invalid_query");
      const t = await core.planner.substitute({ week, blocks: u.blocks, add: { kind: "workout", minutes: 30, day: 1, label: "Walk" } });
      expect(t.options.map((o) => o.source)).toEqual(["leisure", "gap", "sleep"]);
      const sleep = t.options[2]!;
      if (sleep.feasible) expect([sleep.sleepChangeMin, sleep.freeChangeMin]).toEqual([-30, 0]);
      const gap = t.options[1]!;
      if (gap.feasible) expect([gap.sleepChangeMin, gap.freeChangeMin, gap.leisureChangeMin]).toEqual([0, -30, 0]);
      expect((await errorOf(core.planner.substitute({ week, blocks: u.blocks, add: { kind: "sleep" as "study", minutes: 30, day: 1 } }))).code).toBe("invalid_query");
    });

    it("lays out the trade-off frontier of the usual week, each week checked by the arithmetic", async () => {
      const week = planWeek();
      const u = await core.planner.usualWeek(week);
      const f = await core.planner.frontier({ week, blocks: u.blocks });
      expect(f).toMatchObject({ week, zone });
      expect(f.points[0]).toMatchObject({ id: "current", cost: 0, measures: f.measures });
      expect(f.points.length).toBeGreaterThan(1);
      expect(f.shown[0]).toBe("current");
      for (const id of f.shown) expect(f.points.some((p) => p.id === id)).toBe(true);
      const p = f.points[1]!;
      const a = await core.planner.arithmetic({ week, blocks: p.blocks, base: u.blocks });
      expect(a.conflicts).toEqual([]);
      expect(a.sleepChangeMin).toBe(p.change.sleep_opportunity);
      expect(a.totals.workout - f.measures.workout_hours).toBe(p.change.workout_hours);
      expect((await errorOf(core.planner.frontier({ week, blocks: u.blocks, priorities: [{ kind: "naps" as "study_hours", weight: 1 }] }))).code).toBe("invalid_query");
    });

    it("saves a scenario for its week, frozen as shown, and reads plan versus actual against it", async () => {
      const c = await makeCore({ seed: 7 });
      const week = planWeek();
      const u = await c.planner.usualWeek(week);
      const s = await c.planner.save({ title: "Next week", week, base: "usual", blocks: u.blocks, baseBlocks: u.blocks, constraints: [], priorities: [] });
      const shown = await c.planner.forecast({ week, blocks: u.blocks, base: u.blocks });
      const saved = await c.planner.saveForWeek({ id: s.id });
      expect(saved).toMatchObject({ scenarioId: s.id, title: "Next week", week, zone, blocks: u.blocks, withheld: null });
      expect(saved.forecast).toEqual(shown);
      expect(saved.history!.snapshot).toBe(headId);
      expect(saved.versions.snapshot).toBe(headId);
      expect(await c.planner.savedPlan(saved.id)).toEqual(saved);
      expect((await c.planner.savedPlans({ week })).map((x) => x.id)).toEqual([saved.id]);
      expect((await c.planner.scenario(s.id)).saved).toEqual([{ id: saved.id, at: saved.savedAt }]);
      // the plan is for the week after the import, so nothing is recorded yet
      const v = await c.planner.versusActual({ saved: saved.id });
      expect(v).toMatchObject({ saved: saved.id, week, snapshot: headId, modelChanged: false });
      expect(v.days.map((d) => d.status)).toEqual(Array(7).fill("not_yet"));
      if (caps.importsAnyFile) {
        const r = await c.ingest.importArchive({ kind: "file", file: new Blob(["a later export"]), name: "export.zip" }).done;
        expect(r.outcome).toBe("published");
        expect(await c.planner.savedPlan(saved.id)).toEqual(saved);
      }
      expect((await errorOf(c.planner.savedPlan("saved-000000000000"))).code).toBe("not_found");
      expect((await errorOf(c.planner.saveForWeek({ id: "plan-000000000000" }))).code).toBe("not_found");
    });

    it("lays next week's calendar onto the plan by your rules, leaving titles out unless kept", async () => {
      const c = await makeCore({ seed: 7 });
      const week = planWeek();
      const monday = weekStartOf(lastDay + 1) + 7;
      const ymd = (d: number, hh: string) => `${isoDate(d).replace(/-/g, "")}T${hh}0000`;
      const ics = [
        "BEGIN:VCALENDAR",
        "X-WR-CALNAME:Uni",
        "BEGIN:VEVENT",
        "SUMMARY:Lecture 4",
        `DTSTART:${ymd(monday + 1, "09")}`,
        `DTEND:${ymd(monday + 1, "11")}`,
        "END:VEVENT",
        "BEGIN:VEVENT",
        "SUMMARY:Pub quiz night <b>",
        `DTSTART:${ymd(monday + 3, "19")}`,
        "DURATION:PT2H",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
      const defaults = await c.planner.calendarRules();
      expect(defaults[0]).toEqual({ field: "title", contains: "exam", category: "exam" });
      const w = await c.planner.calendarWeek({ week, source: { kind: "ics", text: ics } });
      expect(w).toMatchObject({ week, zone, calendar: "Uni" });
      // floating times are read in the display zone; "quiz" is an exam by the default rules
      expect(w.blocks.map((b) => [b.kind, b.label, b.start, b.end, b.source])).toEqual([
        ["class", "Class", 1440 + 540, 1440 + 660, "calendar"],
        ["commitment", "Exam", 3 * 1440 + 1140, 3 * 1440 + 1260, "calendar"],
      ]);
      expect(JSON.stringify(w)).not.toMatch(/Lecture 4|Pub/);
      expect((await c.planner.arithmetic({ week, blocks: w.blocks })).conflicts).toEqual([]);
      const mine = await c.planner.setCalendarRules([{ field: "title", contains: "pub", category: "social" }]);
      expect(await c.planner.calendarRules()).toEqual(mine);
      const k = await c.planner.calendarWeek({ week, source: { kind: "ics", text: ics }, keepTitles: true });
      expect(k.events.map((e) => [e.category, e.title])).toEqual([
        ["other", "Lecture 4"],
        ["social", "Pub quiz night <b>"],
      ]);
      expect((await errorOf(c.planner.setCalendarRules([{ field: "title", contains: "", category: "class" }]))).code).toBe("invalid_query");
      expect((await errorOf(c.planner.calendarWeek({ week: "soon", source: { kind: "ics", text: ics } }))).code).toBe("invalid_query");
      expect((await errorOf(c.planner.calendarWeek({ week, source: { kind: "ics", text: "not a calendar" } }))).code).toBe("invalid_query");
      expect((await errorOf(c.planner.calendarWeek({ week, source: { kind: "ics", text: ics }, zone: "Mars/Olympus" }))).code).toBe("invalid_query");
    });

    it("forecasts the next night only where it beats the weekday median, with a fan that stops where its skill ends", async () => {
      const n = await core.forecasts.next();
      expect(n).toMatchObject({ snapshot: headId, zone, level: 0.8 });
      const through = parseIsoDate(n.through);
      // the export's own day counts once its night is over
      expect([lastDay, lastDay + 1]).toContain(through);
      expect(n.outcomes.length).toBeGreaterThan(0);
      expect(n.lines).toEqual(n.outcomes.map((o) => o.text));
      for (const o of n.outcomes) {
        expect(["sleep.onset", "sleep.asleep"]).toContain(o.outcome);
        expect(o.status).toBe(o.retired ? "retired" : o.gate.passed ? "shown" : "hidden");
        expect(o.gate.passed).toBe(o.gate.reason === "passed");
        expect(o.history.length).toBeGreaterThan(0);
        expect(o.history.length).toBeLessThanOrEqual(16);
        expect(o.history.at(-1)).toMatchObject({ passed: o.gate.passed, skill: o.gate.skill, testDays: o.gate.testDays });
        const end = parseIsoDate(o.history.at(-1)!.through);
        expect(end).toBeLessThanOrEqual(through);
        if (o.next) {
          expect(o.next.date).toBe(isoDate(end + 1));
          expect(o.next.estimate === null).toBe(o.status !== "shown");
          if (o.next.estimate !== null) expect(o.next.low! <= o.next.estimate && o.next.estimate <= o.next.high!).toBe(true);
        }
        const f = await core.forecasts.fan({ outcome: o.outcome });
        expect(f).toMatchObject({ snapshot: headId, outcome: o.outcome, label: o.label, level: 0.8, status: o.status });
        expect(f.horizons.map((p) => [p.horizonDays, p.date])).toEqual([1, 7, 14, 28].map((h) => [h, isoDate(end + h)]));
        expect(f.horizons[0]!.gate).toEqual(o.gate);
        expect(f.horizons[0]!.estimate).toBe(o.next?.estimate ?? null);
        // nothing is drawn past the first horizon without skill, nor at all unless shown
        const cut = o.status === "shown" ? f.horizons.findIndex((p) => !p.gate.passed) : 0;
        if (cut >= 0) for (const p of f.horizons.slice(cut)) expect(p.estimate).toBeNull();
        const drawn = f.horizons.filter((p) => p.estimate !== null);
        expect(f.reachDays).toBe(drawn.length ? drawn.at(-1)!.horizonDays : null);
        expect(f.text.length).toBeGreaterThan(0);
      }
      expect((await core.forecasts.next({ snapshot: headId })).outcomes).toEqual(n.outcomes);
      expect((await errorOf(core.forecasts.fan({ outcome: "steps" as never }))).code).toBe("invalid_query");
      expect((await errorOf(core.forecasts.next({ snapshot: "s_2001-01-01T00:00:00Z_none" }))).code).toBe("not_found");
      if (caps.makeEmpty) expect((await errorOf((await caps.makeEmpty()).forecasts.next())).code).toBe("no_snapshot");
    });

    it("draws trend lines for several measures in one call, carried on only as far as they may be, with a reason for each part left out", async () => {
      const metrics = ["steps", "hr.resting", "sleep.onset", "no.such.metric"];
      const a = await core.forecasts.trends({ metrics });
      expect(a).toMatchObject({ snapshot: headId, zone, to: isoDate(lastDay), level: 0.8 });
      expect(a.version.length).toBeGreaterThan(0);
      expect(a.items.map((i) => i.metric)).toEqual(metrics);
      for (const i of a.items) {
        const from = parseIsoDate(i.from);
        expect(i.to).toBe(isoDate(lastDay));
        expect(from).toBeGreaterThanOrEqual(lastDay - 83);
        expect(i.expectedDays).toBe(lastDay - from + 1);
        expect(i.days).toBe(i.points.length);
        const days = i.points.map((p) => parseIsoDate(p.date));
        expect(days).toEqual([...days].sort((x, y) => x - y));
        for (const d of days) expect(d >= from && d <= lastDay).toBe(true);
        expect(i.later).toEqual([]);
        expect(i.fit === null).toBe(i.withheld.fit !== null);
        expect(i.projection === null).toBe(i.withheld.projection !== null);
        if (i.withheld.projection) expect(i.lines).toContain(i.withheld.projection);
        expect(i.lines.length).toBeGreaterThan(0);
        if (i.fit) expect([i.fit.start.date, i.fit.end.date]).toEqual([i.from, i.to]);
        const p = i.projection;
        if (p) {
          expect(p.level).toBe(0.8);
          expect(p.horizonDays).toBeLessThanOrEqual(Math.min(28, Math.floor(i.expectedDays / 3)));
          expect(p.points[0]!.date).toBe(i.to);
          expect(p.points.at(-1)!.date).toBe(isoDate(lastDay + p.horizonDays));
          for (const x of p.points) expect(x.low <= x.value && x.value <= x.high).toBe(true);
          expect(p.check.inside).toBeLessThanOrEqual(p.check.days);
          if (p.carries === "line") expect(p.points[0]!.value).toBeCloseTo(i.fit!.end.value, 6);
          else expect(p.points[0]!.value).toBe(i.baseline);
        }
      }
      const onset = a.items[2]!;
      if (onset.fit) expect(onset.withheld.projection).toMatch(/^Times of day are not carried on/);
      expect(a.items[3]).toMatchObject({ label: "no.such.metric", points: [], fit: null, projection: null, lines: ["Nothing is recorded for no.such.metric in this vault."] });
      expect((await core.forecasts.trends({ metrics, snapshot: headId })).items).toEqual(a.items);
      // a past end: the recorded days after it come back to be drawn apart
      const past = await core.forecasts.trends({ metrics: ["steps"], to: isoDate(lastDay - 14), spanDays: 28, horizonDays: 21 });
      expect(past.to).toBe(isoDate(lastDay - 14));
      for (const x of past.items[0]!.later) expect(parseIsoDate(x.date) > lastDay - 14 && parseIsoDate(x.date) <= lastDay).toBe(true);
      expect(past.items[0]!.later.length).toBeGreaterThan(0);
      // an end after the newest complete day is the newest complete day
      expect((await core.forecasts.trends({ metrics: ["steps"], to: isoDate(lastDay + 30) })).to).toBe(isoDate(lastDay));
      for (const bad of [{ metrics: "steps" }, { metrics: ["steps"], spanDays: 10 }, { metrics: ["steps"], horizonDays: 200 }, { metrics: ["steps"], to: "soon" }, { metrics: Array.from({ length: 41 }, () => "steps") }]) {
        expect((await errorOf(core.forecasts.trends(bad as never))).code).toBe("invalid_query");
      }
      expect((await errorOf(core.forecasts.trends({ metrics: ["steps"], snapshot: "s_2001-01-01T00:00:00Z_none" }))).code).toBe("not_found");
      if (caps.makeEmpty) expect((await errorOf((await caps.makeEmpty()).forecasts.trends({ metrics: ["steps"] }))).code).toBe("no_snapshot");
    });

    it("records what each import forecast, once, and scores the shown forecasts at later imports", async () => {
      const c = await makeCore({ seed: 7 });
      const head = (await c.vault.info()).head!;
      const records = await c.forecasts.records();
      expect(records.map((r) => r.madeAt)).toEqual(records.map((r) => r.madeAt).sort((a, b) => b - a));
      const mine = records.find((r) => r.snapshot === head)!;
      expect(mine.id).toMatch(/^fc-/);
      // the record keeps what was shown
      const n = await c.forecasts.next();
      for (const o of n.outcomes) {
        const p = mine.points.find((x) => x.outcome === o.outcome && x.horizonDays === 1);
        if (o.next?.estimate != null) expect(p).toMatchObject({ date: o.next.date, shown: true, estimate: o.next.estimate, low: o.next.low, high: o.next.high });
        else if (p) expect(p.shown).toBe(false);
      }
      for (const r of records) for (const p of r.points) expect([p.estimate, p.low, p.high, p.baseline].every(Number.isFinite)).toBe(true);
      // reading never records
      expect(await c.forecasts.records()).toEqual(records);
      const cal = await c.forecasts.calibration();
      expect(cal.snapshot).toBe(head);
      expect(cal.records).toBe(records.length - 1);
      if (!cal.records) expect(cal.lines[0]).toMatch(/^No import has recorded forecasts yet/);
      for (const o of cal.outcomes) {
        expect(o.level).toBe(0.8);
        expect(o.live.scored).toBeLessThanOrEqual(o.live.recorded);
        expect(o.live.inside).toBeLessThanOrEqual(o.live.scored);
        expect(o.live.coverage === null).toBe(o.live.scored === 0);
        expect(o.live.byHorizon.reduce((u, h) => u + h.scored, 0)).toBe(o.live.scored);
        expect(cal.lines).toContain(o.text);
      }
      if (caps.importsAnyFile) {
        const r = await c.ingest.importArchive({ kind: "file", file: new Blob(["a later export"]), name: "export.zip" }).done;
        expect(r.outcome).toBe("published");
        const after = await c.forecasts.records();
        expect(after.length).toBe(records.length + 1);
        expect(after[0]!.snapshot).toBe(r.snapshot);
        // earlier records are never changed
        expect(after.slice(1)).toEqual(records);
        expect((await c.forecasts.calibration()).records).toBe(records.length);
      }
    });

    it("brings a new rating into the history panel without a new import", async () => {
      const c = await makeCore({ seed: 7 });
      const week = planWeek();
      const u = await c.planner.usualWeek(week);
      const before = await c.planner.history({ week, blocks: u.blocks });
      const night = before.nights.find((n) => n.analogues.length)!;
      const a0 = night.analogues[0]!;
      const t = dayStartUtc(zone, parseIsoDate(a0.date)) + 15 * 3600;
      await c.logs.add({ kind: "rating", key: "fog", value: 10, refersTo: { start: t, end: t }, lane: "app" });
      const after = await c.planner.history({ week, blocks: u.blocks });
      const a1 = after.nights.find((n) => n.date === night.date)!.analogues.find((x) => x.date === a0.date)!;
      expect(a1.outcomes["log.fog"]!).toBeGreaterThan(a0.outcomes["log.fog"] ?? -1);
    });
  });
}
