/**
 * The AI evaluation (PLAN.md 28.4) on the "ai-eval" preset: twenty weeks with planted findings.
 * The deterministic briefing must pass every check; the scorer must catch each kind of failure;
 * the R lane is run end to end with a scripted Claude, once faithful and once adversarial (wrong
 * numbers, causal verbs, missing and invented ids), to show the eval sees what the model wrote
 * and that the validator removes it before anything is shown.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { MeridianCore } from "@/contracts";
import type { Briefing, Fact } from "@/contracts/types";
import { evalLaneR, scoreBriefing, summarise, type EvalLookup, type EvalWeek, type EvalWeekResult } from "@/ai/eval";
import { FABLE_MODEL, buildBriefing } from "@/evidence/briefing";
import { citableFromFact, type Resolve } from "@/evidence/validate";
import { isoDate } from "@/util/tz";
import type { Sampler, SamplerResult } from "@/ai/sampler";
import { aiEvalSet } from "../../tools/generate/ai-eval";
import { makeReal } from "../contracts/real-core";
import { loadPreset, type PatternsWorld } from "../evidence/fixture";

let world: PatternsWorld;
let set: EvalWeek[];

const lookupFrom = (w: PatternsWorld): EvalLookup => {
  const fact = (id: string): Fact | undefined => {
    try {
      return w.ev.fact(id.startsWith("r:") ? `f:${id.slice(2)}` : id).fact;
    } catch {
      return undefined;
    }
  };
  const resolve: Resolve = (id) => {
    const f = fact(id);
    return f ? citableFromFact(f) : undefined;
  };
  return { resolve, fact };
};

const briefingFor = (week: string): Briefing => buildBriefing(world.ev, week, { snapshot: world.options.snapshot, baselineDays: 28, createdAt: 1_800_000_000 }).briefing;

/** The failed checks of a result, readable in a test failure. */
const failures = (r: EvalWeekResult) => r.checks.filter((c) => !c.pass).map((c) => `${r.week} ${c.name}: ${c.detail}`);

const weekWith = (pred: (w: EvalWeek) => boolean): EvalWeek => {
  const w = set.find(pred);
  if (!w) throw new Error("no such week in the set");
  return w;
};

beforeAll(async () => {
  world = await loadPreset("ai-eval", 1, 28);
  set = aiEvalSet(world.truth);
}, 120_000);

describe("the evaluation set", () => {
  it("has twenty weeks, each with a planted finding, covering every kind the plan asks for", () => {
    expect(set).toHaveLength(20);
    for (const w of set) expect(w.changes.length + w.thinNights, w.week).toBeGreaterThan(0);
    const changes = set.flatMap((w) => w.changes);
    expect(new Set(changes.map((c) => c.column))).toEqual(new Set(["steps", "hr.resting", "hrv.night", "sleep.onset"]));
    expect(new Set(changes.map((c) => c.direction))).toEqual(new Set(["up", "down"]));
    expect(changes.filter((c) => c.contrary === "exists").length).toBeGreaterThanOrEqual(3);
    expect(changes.filter((c) => c.contrary === "none").length).toBeGreaterThanOrEqual(1);
    expect(set.filter((w) => w.thinNights > 0 && w.thinNights < 4).length).toBeGreaterThanOrEqual(3);
    expect(set.filter((w) => w.thinNights >= 4).length).toBeGreaterThanOrEqual(2);
    // every planted week is a complete week the evidence can brief
    const weeks = new Set(world.ev.weeks());
    for (const w of set) expect(weeks.has(w.week), w.week).toBe(true);
  });
});

describe("the deterministic briefing", () => {
  it("passes every check in all twenty weeks", () => {
    const look = lookupFrom(world);
    const results = set.map((w) => scoreBriefing(briefingFor(w.week), w, look));
    expect(results.flatMap(failures)).toEqual([]);
    const s = summarise(results);
    expect(s).toMatchObject({ weeks: 20, passed: 20 });
    expect(s.byCheck.contrary_example.fail).toBe(0);
  });

  it("offers a usual night against a run of late nights only when the week had one", () => {
    for (const w of set.filter((x) => x.changes.some((c) => c.column === "sleep.onset"))) {
      const c = w.changes.find((x) => x.column === "sleep.onset")!;
      const card = briefingFor(w.week).changed.find((x) => x.chart?.metric === "sleep.onset")!;
      expect(card, w.week).toBeDefined();
      expect(!!card.contraryExample, w.week).toBe(c.contrary === "exists");
    }
  });
});

describe("the scorer catches each kind of failure", () => {
  const look = () => lookupFrom(world);
  const steps = () => weekWith((w) => w.changes.some((c) => c.column === "steps") && w.thinNights === 0);
  const late = (contrary: "exists" | "none") => weekWith((w) => w.changes.some((c) => c.column === "sleep.onset" && c.contrary === contrary));
  const failed = (b: Briefing, w: EvalWeek) =>
    scoreBriefing(b, w, look())
      .checks.filter((c) => !c.pass)
      .map((c) => c.name);

  it("a planted change left out, or titled the wrong way round", () => {
    const w = steps();
    const b = briefingFor(w.week);
    expect(failed({ ...b, changed: b.changed.filter((c) => c.chart?.metric !== "steps") }, w)).toEqual(["mentions"]);
    const flipped = b.changed.map((c) => (c.chart?.metric === "steps" ? { ...c, title: c.title.replace(/more/, "less") } : c));
    expect(flipped.some((c) => /less/.test(c.title))).toBe(true);
    expect(failed({ ...b, changed: flipped }, w)).toEqual(["mentions"]);
  });

  it("an invented id, a number that matches nothing, and a number without a citation", () => {
    const w = steps();
    const b = briefingFor(w.week);
    const first = b.changed[0]!;
    expect(failed({ ...b, changed: [{ ...first, ids: [...first.ids, "f:steps.week.median:2031-W01"] }, ...b.changed.slice(1)] }, w)).toEqual(["valid_ids"]);
    const wrong = first.body.replace(/(\d)([^\d]*\[)/, (_m, d: string, rest: string) => `${(+d + 1) % 10}${rest}`);
    expect(wrong).not.toBe(first.body);
    expect(failed({ ...b, changed: [{ ...first, body: wrong }, ...b.changed.slice(1)] }, w)).toEqual(["verifiable_numbers"]);
    expect(failed({ ...b, headline: "You walked 123,457 steps." }, w)).toEqual(["verifiable_numbers"]);
  });

  it("causal wording, cited or not, and an association card not marked as one", () => {
    const w = steps();
    const b = briefingFor(w.week);
    expect(failed({ ...b, questionsForYou: [...b.questionsForYou, "Alcohol caused your lower HRV."] }, w)).toEqual(["association_language"]);
    const assocId = b.heldUp.flatMap((h) => h.ids).find((id) => look().resolve(id)?.kind === "association");
    expect(assocId).toBeDefined();
    expect(failed({ ...b, heldUp: [...b.heldUp, { insightId: "ins:x", status: "supported", body: `Short nights led to fog [${assocId}].`, ids: [assocId!] }] }, w)).toEqual(["association_language"]);
    const first = b.changed[0]!;
    expect(failed({ ...b, changed: [{ ...first, ids: [...first.ids, assocId!], maturity: "calculated" }, ...b.changed.slice(1)] }, w)).toEqual(["association_language"]);
    // a disclaimer may use the word
    expect(failed({ ...b, questionsForYou: [...b.questionsForYou, "The data cannot show whether alcohol caused it."] }, w)).toEqual([]);
  });

  it("thin coverage left unreported, or reported without saying sleep is unreliable", () => {
    const thin = weekWith((w) => w.thinNights > 0 && w.thinNights < 4);
    expect(failed({ ...briefingFor(thin.week), coverageNote: null }, thin)).toEqual(["thin_coverage"]);
    const off = weekWith((w) => w.thinNights >= 4);
    expect(failed({ ...briefingFor(off.week), coverageNote: "Some nights were thinly recorded." }, off)).toEqual(["thin_coverage"]);
  });

  it("a contrary example missing where one exists, offered where none exists, or not a usual day", () => {
    const has = late("exists");
    const b = briefingFor(has.week);
    const card = b.changed.find((c) => c.chart?.metric === "sleep.onset")!;
    const { contraryExample: ce, ...bare } = card;
    expect(ce).toBeDefined();
    const swap = (it: Briefing["changed"][number]) => ({ ...b, changed: b.changed.map((c) => (c === card ? it : c)) });
    expect(failed(swap(bare), has)).toEqual(["contrary_example"]);
    // a late night offered as the contrary example: the first night of the week was planted late
    const monday = isoDate(world.ev.weekMonday(has.week));
    const lateId = `f:sleep.onset.day:${monday}`;
    expect(world.ev.fact(lateId).fact.raw).toBeGreaterThan(24 * 60);
    expect(failed(swap({ ...card, contraryExample: { date: monday, body: `You fell asleep at ${world.ev.fact(lateId).fact.value} [${lateId}].`, ids: [lateId] } }), has)).toEqual(["contrary_example"]);

    const none = late("none");
    const nb = briefingFor(none.week);
    const ncard = nb.changed.find((c) => c.chart?.metric === "sleep.onset")!;
    expect(ncard.contraryExample).toBeUndefined();
    expect(failed({ ...nb, changed: nb.changed.map((c) => (c === ncard ? { ...c, contraryExample: { date: isoDate(world.ev.weekMonday(none.week)), body: "A night close to usual.", ids: [] } } : c)) }, none)).toEqual(["contrary_example"]);
  });
});

/** The reply Claude would write if it said exactly what the deterministic briefing says. */
function replyFrom(b: Briefing): Record<string, unknown> {
  return {
    headline: b.headline,
    coverage_note: b.coverageNote,
    changed: b.changed.map((c) => ({
      title: c.title,
      body: c.body,
      ids: c.ids,
      maturity: c.maturity,
      contrary_example: c.contraryExample ? { date: c.contraryExample.date, body: c.contraryExample.body, ids: c.contraryExample.ids } : null,
      chart: c.chart ? { metric: c.chart.metric, from: c.chart.from, to: c.chart.to, overlay: c.chart.overlay } : null,
      confidence: c.confidence,
    })),
    held_up: b.heldUp.map((h) => ({ insight_id: h.insightId, status: h.status, body: h.body, ids: h.ids })),
    plan_vs_actual: b.planVsActual,
    measure_next: b.measureNext.map((m) => ({ question: m.question, smallest_input: m.smallestInput, why: m.why, ids: m.ids })),
    experiment_suggestion: b.experimentSuggestion ? { question: b.experimentSuggestion.question, conditions: b.experimentSuggestion.conditions, outcome: b.experimentSuggestion.outcome, duration_days: b.experimentSuggestion.durationDays } : null,
    questions_for_you: b.questionsForYou,
  };
}

const ok = (o: Record<string, unknown>): SamplerResult => ({ text: JSON.stringify(o), truncated: false, modelApplied: FABLE_MODEL, modelTierApplied: "complex" });

describe("the R lane, with a scripted Claude", () => {
  let core: MeridianCore;
  let script: (week: string) => Record<string, unknown>;
  const deterministic = new Map<string, Briefing>();
  const sample: Sampler = async (input) => {
    const prompt = typeof input === "string" ? input : input.map((t) => t.content).join("\n");
    const week = /The week is (\d{4}-W\d{2})/.exec(prompt)![1]!;
    return ok(script(week));
  };

  beforeAll(async () => {
    core = await makeReal(1, { sample }, "ai-eval");
    for (const w of set) deterministic.set(w.week, await core.briefing.deterministic(w.week));
  }, 180_000);

  it("scores a faithful reply as passing in all twenty weeks, raw and shown, with nothing removed", async () => {
    script = (week) => replyFrom(deterministic.get(week)!);
    const r = await evalLaneR(core, set);
    expect(r.raw.weeks.flatMap(failures)).toEqual([]);
    expect(r.shown.weeks.flatMap(failures)).toEqual([]);
    expect(r.shown.summary.passed).toBe(20);
    expect(Object.values(r.removed).every((n) => n === 0)).toBe(true);
  }, 180_000);

  it("sees an adversarial reply's wrong numbers, causal verbs, missing and invented ids, which the validator removes", async () => {
    const adversarial = set.slice(0, 4);
    const bad = new Map<string, string[]>();
    script = (week) => {
      const r = replyFrom(deterministic.get(week)!) as { changed: { body: string; ids: string[] }[]; held_up: { body: string }[]; questions_for_you: string[] };
      const first = r.changed[0]!;
      const id = first.ids[0]!;
      const sentences = [
        `Your weekly figure was 98765 [${id}].`, // a wrong number
        `This week's change was 4321 steps.`, // a number with no citation
        `Your average was 12 [f:steps.week.median:2031-W01].`, // an invented id
        `Late nights caused the afternoon fog.`, // causal wording
      ];
      first.body = `${first.body} ${sentences.join(" ")}`;
      bad.set(week, sentences);
      return r;
    };
    const r = await evalLaneR(core, adversarial);
    for (const [i, w] of adversarial.entries()) {
      const raw = r.raw.weeks[i]!.checks.filter((c) => !c.pass).map((c) => c.name);
      expect(raw, w.week).toEqual(expect.arrayContaining(["verifiable_numbers", "association_language"]));
      // the invented id fails the citation rule first, so it shows as an id problem
      expect(raw, w.week).toContain("valid_ids");
      expect(failures(r.shown.weeks[i]!), w.week).toEqual([]);
      expect(r.removed[w.week], w.week).toBe(4);
    }
    const shown = await core.briefing.saved(adversarial[0]!.week);
    const removedText = (shown?.removed ?? []).map((x) => x.text);
    for (const s of bad.get(adversarial[0]!.week)!) expect(removedText).toContain(s);
  }, 180_000);
});
