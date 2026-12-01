/**
 * The deterministic briefing on real (synthetic) data, and the validator of PLAN.md 20.4: the
 * briefing must pass it untouched, and the validator must remove each kind of bad sentence.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { Briefing, Fact } from "@/contracts/types";
import { buildBriefing } from "@/evidence/briefing";
import type { Evidence } from "@/evidence/facts";
import { checkSentence, citableFromFact, numbersOf, sentencesOf, validateBriefing, validateText, type Citable, type Resolve } from "@/evidence/validate";
import { briefingTexts, citationsIn, numbersIn } from "../contracts/suite";
import { loadPatterns, type PatternsWorld } from "./fixture";

let ev: Evidence;
let world: PatternsWorld;
const resolveFrom =
  (e: Evidence): Resolve =>
  (id) => {
    try {
      return citableFromFact(e.fact(id.startsWith("r:") ? `f:${id.slice(2)}` : id).fact);
    } catch {
      return undefined;
    }
  };

beforeAll(async () => {
  world = await loadPatterns();
  ev = world.ev;
}, 120_000);

function briefingFor(week: string): Briefing {
  return buildBriefing(ev, week, { snapshot: world.options.snapshot, baselineDays: 60, createdAt: 1_800_000_000 }).briefing;
}

describe("deterministic briefing on the real day table", () => {
  it("passes the validator untouched in every week, and every number is a cited fact's", () => {
    const resolve = resolveFrom(ev);
    let cards = 0;
    for (const week of ev.weeks()) {
      const b = briefingFor(week);
      const v = validateBriefing(b, resolve);
      expect(v.removed, `${week}: ${JSON.stringify(v.removed)}`).toEqual([]);
      expect(v.briefing).toEqual(b);
      expect(b.origin).toBe("deterministic");
      expect(/\d/.test(b.headline), b.headline).toBe(false);
      for (const { where, text } of briefingTexts(b)) {
        const ids = citationsIn(text);
        const values = ids.flatMap((id) => {
          const f = ev.fact(id).fact;
          return [f.value, f.comparison?.baseline ?? "", f.comparison?.delta ?? ""];
        });
        for (const n of numbersIn(text)) expect(values.some((x) => x.includes(n)), `${week} ${where}: "${n}" — ${text}`).toBe(true);
      }
      cards += b.changed.length;
      for (const c of b.changed) expect(c.chart?.step).toBe(c.chart?.metric === "workout.count" ? "week" : "day");
    }
    expect(cards).toBeGreaterThan(0);
  });

  it("reports the planted resting heart rate step in the week after it, as a change", () => {
    const p = world.truth.planted.patterns.rhrChange as { date: string; delta: number };
    const stepDay = Date.parse(p.date) / 86_400_000;
    const week = ev.weeks().filter((w) => ev.weekMonday(w) > stepDay).at(-1)!;
    const b = briefingFor(week);
    const card = b.changed.find((c) => c.chart?.metric === "hr.resting");
    expect(card, `${week}: ${b.headline}`).toBeDefined();
    expect(card!.title).toBe("Resting heart rate was higher");
    expect(b.headline).toContain("resting heart rate was higher");
  });

  it("holds up the planted associations with association language", () => {
    const b = briefingFor(ev.weeks()[0]!);
    const ids = b.heldUp.map((h) => h.insightId);
    expect(ids).toEqual(["ins:short-sleep-fog", "ins:alcohol-hrv"]);
    expect(b.heldUp.find((h) => h.insightId === "ins:short-sleep-fog")!.status).toBe("supported");
    expect(b.heldUp.find((h) => h.insightId === "ins:alcohol-hrv")!.status).toBe("supported");
  });
});

describe("validator (PLAN.md 20.4)", () => {
  const fact = (over: Partial<Fact> & { id: string }): Fact =>
    ({ label: "", value: "", raw: null, unit: "none", kind: "device_estimate", n: {}, coverage: null, sources: [], exclusions: [], snapshot: "s", versions: { importer: "1", derive: "1", method: "m" }, receipt: "", scope: {}, ...over }) as Fact;
  const facts = new Map<string, Fact>([
    ["f:hrv:W1", fact({ id: "f:hrv:W1", value: "52.4", comparison: { baseline: "48", baselineRaw: 48, per: "day", window: "", rule: "" } })],
    ["f:steps:W1", fact({ id: "f:steps:W1", value: "9,812" })],
    ["f:onset:W1", fact({ id: "f:onset:W1", value: "00:52" })],
    ["f:sleep:W1", fact({ id: "f:sleep:W1", value: "7 h 05 min" })],
    ["f:assoc:W1", fact({ id: "f:assoc:W1", value: "+2", kind: "association" })],
    ["f:day:2026-05-12", fact({ id: "f:day:2026-05-12", value: "6 h 10 min", scope: { date: "2026-05-12" } })],
  ]);
  const resolve: Resolve = (id) => {
    const f = facts.get(id);
    return f ? citableFromFact(f) : undefined;
  };

  it("keeps numbers that match a cited value at its rounding or coarser", () => {
    expect(checkSentence("Your HRV was 52.4 ms [f:hrv:W1], against 48 ms [f:hrv:W1].", resolve)).toBeNull();
    expect(checkSentence("Your HRV was about 52 ms [f:hrv:W1].", resolve)).toBeNull();
    expect(checkSentence("You took 9,812 steps a day [f:steps:W1], or 9812 without the comma.", resolve)).toBeNull();
    expect(checkSentence("You slept 7 h 05 min [f:sleep:W1].", resolve)).toBeNull();
    expect(checkSentence("You fell asleep at 00:52 [f:onset:W1], that is 12:52 am.", resolve)).toBeNull();
    expect(checkSentence("On 12 May 2026 you slept 6 h 10 min [f:day:2026-05-12].", resolve)).toBeNull();
  });

  it("removes a wrong number, an uncited number, an unknown id and a number finer than its display", () => {
    expect(checkSentence("Your HRV was 53 ms [f:hrv:W1].", resolve)).toMatch(/53 does not match/);
    expect(checkSentence("Your HRV was 52.41 ms [f:hrv:W1].", resolve)).toMatch(/52.41 does not match/);
    expect(checkSentence("You slept 7 hours.", resolve)).toMatch(/without citing/);
    expect(checkSentence("Fine [f:nothing:W1].", resolve)).toMatch(/not in the evidence/);
    expect(checkSentence("You fell asleep at 01:52 [f:onset:W1].", resolve)).toMatch(/does not match/);
  });

  it("removes causal wording for an association and exactness claims for a device estimate", () => {
    expect(checkSentence("Short nights caused the fog, by 2 points [f:assoc:W1].", resolve)).toMatch(/Causal wording/);
    expect(checkSentence("Fog was higher after short nights, linked with 2 points more [f:assoc:W1].", resolve)).toBeNull();
    expect(checkSentence("Your watch measured exactly 9,812 steps [f:steps:W1].", resolve)).toMatch(/exact measurement/);
    // causal wording with no citation at all, or citing a calculation, is removed too (NOTES V7)
    expect(checkSentence("Alcohol caused your lower HRV.", resolve)).toMatch(/Causal wording/);
    expect(checkSentence("Your steps fell to 9,812 [f:steps:W1] because of the rain.", resolve)).toMatch(/Causal wording/);
    // unless it is a disclaimer; a disclaimer citing an association is still removed
    expect(checkSentence("The data cannot show whether alcohol caused it.", resolve)).toBeNull();
    expect(checkSentence("This does not show that short nights caused the fog, by 2 points [f:assoc:W1].", resolve)).toMatch(/Causal wording for an association/);
  });

  it("splits sentences without breaking decimals, times or citations, and keeps the passing ones", () => {
    expect(sentencesOf("HRV was 52.4 ms [f:hrv:W1]. You fell asleep at 00:52 [f:onset:W1]. Good.")).toEqual(["HRV was 52.4 ms [f:hrv:W1].", "You fell asleep at 00:52 [f:onset:W1].", "Good."]);
    const r = validateText("HRV was 52.4 ms [f:hrv:W1]. It caused nothing, 3 times. Steps were 9,812 [f:steps:W1].", resolve);
    expect(r.text).toBe("HRV was 52.4 ms [f:hrv:W1]. Steps were 9,812 [f:steps:W1].");
    expect(r.removed).toHaveLength(1);
    expect(numbersOf("at 12:05 pm, 1,234.5 and 7").map((n) => [n.clock, n.value])).toEqual([[725, NaN], [null, 1234.5], [null, 7]]);
  });

  it("drops a card whose body fails entirely and reports what it removed", () => {
    const b = briefingFor(ev.weeks()[0]!);
    const bad: Briefing = {
      ...b,
      headline: "Your week was calmer.",
      changed: [
        { title: "Made up", body: "Your HRV was 99 ms [f:hrv.night.week.median:2000-W01].", ids: ["f:hrv.night.week.median:2000-W01"], maturity: "device_estimate", chart: { metric: "hrv.night", from: "2026-01-01", to: "2026-01-07", overlay: null, step: "day" }, confidence: "low" },
        ...b.changed,
      ],
    };
    const v = validateBriefing(bad, resolveFrom(ev));
    expect(v.briefing.changed).toEqual(b.changed);
    expect(v.removed).toHaveLength(1);
    expect(v.removed[0]!.reason).toMatch(/not in the evidence/);
    expect(v.briefing.removed.at(-1)).toEqual(v.removed[0]);
  });

  it("treats a tool result like a fact", () => {
    const tool: Citable = { id: "r:q1", values: ["4 nights", "7 h 40 min"], kind: "exact_arithmetic", dates: [] };
    const r: Resolve = (id) => (id === "r:q1" ? tool : undefined);
    expect(checkSentence("You had 4 nights over 7 h 40 min [r:q1].", r)).toBeNull();
    expect(checkSentence("You had 5 nights over 7 h 40 min [r:q1].", r)).toMatch(/5 does not match/);
  });
});
