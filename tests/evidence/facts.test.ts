/**
 * The real evidence system on a synthetic export (./fixture.ts): facts and receipts from the
 * derived day table and the log.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Derived } from "@/derive/derive";
import type { Evidence } from "@/evidence/facts";
import { evidenceInputFromDerived, type FromDerivedOptions } from "@/evidence/fromDerived";
import { format, formatDelta, WEEK_FACTS } from "@/evidence/defs";
import { numbersIn } from "../contracts/suite";
import { loadPatterns, type PatternsWorld } from "./fixture";

let derived: Derived;
let options: FromDerivedOptions;
let ev: Evidence;
let truth: PatternsWorld["truth"];

beforeAll(async () => {
  ({ derived, options, ev, truth } = await loadPatterns());
}, 120_000);

describe("evidence on the real day table", () => {
  it("lists complete weeks newest first, each with history behind it", () => {
    const weeks = ev.weeks();
    expect(weeks.length).toBeGreaterThan(20);
    expect([...weeks].sort().reverse()).toEqual(weeks);
    const firstMonday = ev.weekMonday(weeks.at(-1)!);
    expect(firstMonday - ev.input.frame.firstDay).toBeGreaterThanOrEqual(21);
  });

  it("gives every weekly fact a display value that is its raw value rounded, and a receipt that resolves", () => {
    const week = ev.weeks()[0]!;
    const set = ev.weekFacts(week);
    expect(set.facts.length).toBeGreaterThan(40);
    for (const f of set.facts) {
      const def = WEEK_FACTS.find((d) => f.id === `f:${d.column}.week.median:${week}` || f.id === `f:${d.column}.week.total:${week}`);
      if (def && f.raw !== null) expect(f.value, f.id).toBe(format(def.fmt, f.raw));
      const r = ev.receipt(f.receipt);
      expect(r.factId).toBe(f.id);
      expect(r.snapshot).toBe(options.snapshot);
      expect(r.versions.derive).toBe(derived.version);
      expect(numbersIn(f.value).length + (f.value.length ? 0 : 1)).toBeGreaterThan(0);
    }
  });

  it("matches the day table: a week median is the median of the usable days it names", () => {
    const week = ev.weeks()[1]!;
    const { fact, recipe } = ev.fact(`f:steps.week.median:${week}`);
    const col = ev.input.frame.columns["steps"]!;
    const vals = recipe.days.map((d) => col[d - ev.input.frame.firstDay]!).sort((a, b) => a - b);
    const mid = vals.length % 2 ? vals[(vals.length - 1) / 2]! : (vals[vals.length / 2 - 1]! + vals[vals.length / 2]!) / 2;
    expect(fact.raw).toBe(mid);
    expect(fact.n.days).toBe(recipe.days.length);
    const r = ev.receipt(fact.receipt);
    expect(r.sources.length).toBeGreaterThan(0);
    expect(r.recordCount).toBeGreaterThan(0);
    expect(r.sources.every((s) => !/['’]s /.test(s.label))).toBe(true);
  });

  it("counts workouts as a weekly total compared week against week", () => {
    const week = ev.weeks()[2]!;
    const { fact } = ev.fact(`f:workout.count.week.total:${week}`);
    expect(fact.comparison?.per).toBe("week");
    expect(Number.isInteger(fact.raw)).toBe(true);
  });

  it("finds the planted associations: fog is higher after short nights and HRV lower after alcohol", () => {
    const week = ev.weeks()[0]!;
    const fog = ev.fact(`f:assoc.short_sleep.fog:${week}`).fact;
    expect(fog.raw!).toBeGreaterThan(0);
    const hrv = ev.fact(`f:assoc.alcohol.hrv:${week}`).fact;
    expect(hrv.raw!).toBeLessThan(0);
  });

  it("sees the planted resting heart rate step in the week that follows it", () => {
    const p = truth.planted.patterns.rhrChange as { date: string; delta: number };
    const weeks = ev.weeks();
    const after = weeks.filter((w) => ev.weekMonday(w) >= ev.weekMonday(weeks.at(-1)!) && ev.weekMonday(w) > Date.parse(p.date) / 86_400_000 + 7);
    const first = after.at(-1)!;
    const f = ev.fact(`f:hr.resting.week.delta:${first}`).fact;
    expect(f.raw!).toBeGreaterThan(p.delta / 2);
    expect(f.direction).toBe("up");
  });

  it("writes wrist temperature as the reading it is, and gives each week fact the catalogue's kind (NOTES V14)", () => {
    const week = ev.weeks()[0]!;
    const set = ev.weekFacts(week);
    const temp = set.facts.find((f) => f.id === `f:temp.wrist.week.median:${week}`)!;
    expect(temp.label).toBe("Sleeping wrist temperature, weekly median");
    expect(temp.raw!).toBeGreaterThan(30);
    expect(temp.value).toMatch(/^3\d\.\d\d$/);
    expect(format("temp", 35.523)).toBe("35.52");
    expect(formatDelta("temp", 0.314)).toBe("+0.31");
    for (const f of set.facts) {
      const def = WEEK_FACTS.find((d) => f.id === `f:${d.column}.week.median:${week}` || f.id === `f:${d.column}.week.total:${week}`);
      const info = ev.input.frame.info[def?.column ?? ""];
      if (def && info) expect(f.kind, f.id).toBe(info.maturity);
    }
    expect(set.facts.find((f) => f.id === `f:weight.week.median:${week}`)?.kind ?? "recorded_event").toBe("recorded_event");
  });

  it("reproduces a fact from a fresh read with the same value", () => {
    const week = ev.weeks()[0]!;
    const res = ev.reproduce(`r:sleep.asleep.week.median:${week}`, evidenceInputFromDerived(derived, options));
    expect(res.identical).toBe(true);
  });

  it("rejects unknown facts and weeks without data", () => {
    expect(() => ev.fact("f:nothing:2026-W10")).toThrow();
    expect(() => ev.weekFacts("2020-W01")).toThrow();
  });
});
