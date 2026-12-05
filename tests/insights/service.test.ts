/**
 * The insights service through the core's contract, on the mock (the same service code runs in the
 * real core; NOTES I9): the inbox and its actions, thresholds, definitions and their checks, saved
 * questions with versions, and bookmarks. Text you type is kept as data, exactly as typed.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { MeridianCore, QueryDefinition, Selection } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { checkDefinition, primaryValue } from "@/insights/definitions";
import { isoDate, localDayOf, parseIsoDate } from "@/util/tz";
import { errorOf } from "../contracts/suite";

const baseline: QueryDefinition = { kind: "engine", version: 1, method: "baseline", params: { metric: "hr.resting" } };

function selection(snapshot: string): Selection {
  return { snapshot, ranges: [{ start: 0, end: 86400 }], alignment: "clock", metrics: ["hr.resting"], origin: { view: "explore", gesture: "brush" } };
}

describe("checking a definition", () => {
  it("accepts the engine and day-table kinds and refuses anything else with the reason", () => {
    expect(checkDefinition(baseline).definition).toEqual(baseline);
    expect(checkDefinition({ kind: "days", version: 1, from: "2026-01-01", to: "2026-01-31", columns: ["steps", "steps"] }).definition).toEqual({ kind: "days", version: 1, from: "2026-01-01", to: "2026-01-31", columns: ["steps"] });
    const bad = (def: unknown, terms: unknown = [], filters: unknown = {}) => {
      try {
        checkDefinition(def, terms, filters);
      } catch (e) {
        return (e as { code: string; message: string }).message;
      }
      return null;
    };
    expect(bad({ kind: "mq", version: 1, query: "x" })).toBe("Unknown definition kind mq.");
    expect(bad({ ...baseline, version: 2 })).toBe("This definition's version is not one Meridian knows (version 1).");
    expect(bad({ ...baseline, method: "rm -rf" })).toBe("Unknown engine method rm -rf.");
    expect(bad({ kind: "days", version: 1, from: "2026-02-30", to: "2026-03-01", columns: ["steps"] })).toBe("from must be a date written YYYY-MM-DD.");
    expect(bad(baseline, [], { where: [{ column: "steps", op: ">", value: 5000 }] })).toBe("Filters and term rules apply to day-table reads and cohort counts; this method takes none.");
    expect(bad({ kind: "engine", version: 1, method: "cohort_count", params: {} }, [], { where: [{ column: "steps", op: ">" }] })).toBe("The rule on steps in filters needs a number to compare with.");
    expect(bad(baseline, [{ term: "x".repeat(201), meaning: "y" }])).toBe("Term 1 needs a term and a meaning, 200 characters at most each.");
  });

  it("reads the main number of each method's result", () => {
    expect(primaryValue("baseline", { median: 54, unit: "count/min" })).toEqual({ value: 54, unit: "count/min" });
    expect(primaryValue("cohort_count", { days: 12 })).toEqual({ value: 12, unit: "count" });
    expect(primaryValue("matched_days", { effect: { estimate: -3.5, unit: "ms" } })).toEqual({ value: -3.5, unit: "ms" });
    expect(primaryValue("some_new_method", { x: 1 })).toEqual({ value: null, unit: null });
  });
});

describe("the insights service (mock core)", () => {
  let core: MeridianCore;
  let head: string;
  let last: number;
  beforeAll(async () => {
    core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const info = await core.vault.info();
    head = info.head!;
    last = localDayOf((await core.vault.settings()).displayZone, info.snapshots.find((s) => s.id === head)!.exportDate) - 1;
  });

  it("evaluates the snapshots on first use and orders the inbox", async () => {
    const inbox = await core.insights.inbox();
    expect(inbox.snapshot).toBe(head);
    expect(inbox.lines[0]).toMatch(/^The import with data through \d+ \w+ 2026/);
    const n = Object.values(inbox.counts).reduce((a, b) => a + b, 0);
    expect(n).toBeGreaterThan(0);
    // no candidate, dismissed or snoozed insight in the inbox; scores fall
    for (const i of inbox.insights) expect(["shown", "supported", "replicated", "weakened", "retired"]).toContain(i.state);
    for (let k = 1; k < inbox.insights.length; k++) if (inbox.insights[k]!.state !== "retired") expect(inbox.insights[k]!.score.total).toBeLessThanOrEqual(inbox.insights[k - 1]!.score.total);
    const report = await core.insights.report();
    expect(report.snapshot).toBe(head);
    expect((await errorOf(core.insights.report({ snapshot: "s_nope" }))).code).toBe("not_found");
    expect((await errorOf(core.insights.get("ins:nope"))).code).toBe("not_found");
  });

  it("dismisses, snoozes, restores and pins, and records each with a reason", async () => {
    const [first] = await core.insights.list();
    expect(first).toBeDefined();
    const d = await core.insights.dismiss(first!.id);
    expect(d.state).toBe("dismissed");
    expect(d.transitions.at(-1)).toMatchObject({ cause: "dismiss", to: "dismissed" });
    expect(d.transitions.at(-1)!.reason).toMatch(/^You dismissed it at .+\. It comes back if its estimate moves by more than .+\.$/);
    expect((await core.insights.inbox()).insights.map((i) => i.id)).not.toContain(first!.id);
    expect((await core.insights.list({ states: ["dismissed"] })).map((i) => i.id)).toEqual([first!.id]);
    expect((await errorOf(core.insights.snooze({ id: first!.id, until: isoDate(last + 10) }))).message).toBe("This insight is dismissed; bring it back before snoozing it.");
    const r = await core.insights.restore(first!.id);
    expect(r.state).toBe(r.status);
    expect((await errorOf(core.insights.snooze({ id: first!.id, until: "2020-01-01" }))).message).toBe("until is before today.");
    expect((await errorOf(core.insights.snooze({ id: first!.id, until: "soon" }))).code).toBe("invalid_query");
    const s = await core.insights.snooze({ id: first!.id, until: isoDate(last + 10) });
    expect(s.state).toBe("snoozed");
    expect(s.snoozedUntil).toBe(isoDate(last + 10));
    await core.insights.restore(first!.id);
    await core.insights.pin({ id: first!.id, pinned: true });
    const inbox = await core.insights.inbox();
    expect(inbox.insights[0]!.id).toBe(first!.id);
    expect(inbox.insights[0]!.pinned).toBe(true);
    await core.insights.pin({ id: first!.id, pinned: false });
    expect((await core.insights.get(first!.id)).transitions.filter((t) => t.cause === "pin").map((t) => t.reason)).toEqual(["You pinned it.", "You unpinned it."]);
  });

  it("lists thresholds and takes yours", async () => {
    const before = await core.insights.thresholds();
    const steps = before.find((t) => t.column === "steps")!;
    expect(steps).toMatchObject({ value: 2500, default: 2500, custom: false });
    const after = await core.insights.setThreshold({ column: "steps", value: 4000 });
    expect(after.find((t) => t.column === "steps")).toMatchObject({ value: 4000, default: 2500, custom: true });
    expect((await core.insights.setThreshold({ column: "steps", value: null })).find((t) => t.column === "steps")!.custom).toBe(false);
    expect((await errorOf(core.insights.setThreshold({ column: "steps", value: -1 }))).code).toBe("invalid_query");
    expect((await errorOf(core.insights.setThreshold({ column: "no.such", value: 1 }))).code).toBe("invalid_query");
  });

  it("answers a definition through the engine or the day table, with filters", async () => {
    const a = await core.insights.answer({ definition: baseline });
    expect(a.snapshot).toBe(head);
    expect(a.through).toBe(isoDate(last));
    expect(a.value).toEqual(expect.any(Number));
    expect(a.receipt).toBeDefined();
    expect(a.reads).toEqual({ columns: ["hr.resting"], from: isoDate(last - 27), to: isoDate(last) });
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/);
    expect((await core.insights.answer({ definition: baseline })).digest).toBe(a.digest);
    const from = isoDate(last - 13);
    const days = await core.insights.answer({ definition: { kind: "days", version: 1, from, to: isoDate(last), columns: ["steps"] }, filters: { where: [{ column: "steps", op: ">", value: 1e9 }] } });
    expect(days.value).toBe(0);
    expect(days.text).toBe(`0 of the 14 days from ${from} to ${isoDate(last)} pass the filters; 0 of them have steps.`);
    const count = await core.insights.answer({ definition: { kind: "engine", version: 1, method: "cohort_count", params: { from, to: isoDate(last) } }, terms: [{ term: "weekend", meaning: "Saturday or Sunday" }], filters: { weekdays: [5, 6] } });
    expect(count.value).toBe(4);
    // the method's own weekdays and the filter's must both hold: Saturdays only
    const saturdays = await core.insights.answer({ definition: { kind: "engine", version: 1, method: "cohort_count", params: { from, to: isoDate(last), weekdays: [5] } }, filters: { weekdays: [5, 6] } });
    expect(saturdays.value).toBe(2);
  });

  it("saves a question, keeps its versions and says when an edit changed the answer", async () => {
    const words = 'Is my resting heart rate <b>"normal"</b>?';
    const q = await core.insights.saveQuestion({ question: words, definition: baseline });
    expect(q.question).toBe(words);
    expect(q.id).toMatch(/^q-[0-9a-f]{12}$/);
    expect(q.version).toBe(1);
    expect(q.latest).toMatchObject({ cause: "saved", changed: { definition: false, evidence: false, previous: null } });
    expect(q.latest.lines[0]).toMatch(/^Saved\. On the data through /);
    // the same definition in new words is the same version
    const same = await core.insights.editQuestion({ id: q.id, question: "Resting heart rate: normal?", definition: baseline });
    expect(same.version).toBe(1);
    expect(same.question).toBe("Resting heart rate: normal?");
    const e = await core.insights.editQuestion({ id: q.id, question: "Resting heart rate over 90 days?", definition: { ...baseline, params: { metric: "hr.resting", days: 90 } } });
    expect(e.version).toBe(2);
    expect(e.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(e.latest.cause).toBe("edit");
    expect(e.latest.changed.evidence).toBe(false);
    expect(e.latest.changed.definition).toBe(e.latest.answer.digest !== q.latest.answer.digest);
    expect(e.latest.changed.previous).toMatchObject({ version: 1, snapshot: head });
    await core.insights.pin({ id: q.id, pinned: true });
    expect((await core.insights.inbox()).questions.map((x) => x.id)).toEqual([q.id]);
    expect((await core.insights.questions()).map((x) => x.id)).toContain(q.id);
    expect((await core.insights.question(q.id)).answers).toHaveLength(2);
    await core.insights.removeQuestion(q.id);
    expect((await errorOf(core.insights.question(q.id))).code).toBe("not_found");
    expect((await errorOf(core.insights.saveQuestion({ question: " ", definition: baseline }))).message).toBe("The question is empty.");
    expect((await errorOf(core.insights.saveQuestion({ question: "x".repeat(301), definition: baseline }))).message).toBe("The question is longer than 300 characters.");
  });

  it("bookmarks a view, reopens it as saved and re-runs it", async () => {
    const info = await core.vault.info();
    const older = info.snapshots.filter((s) => s.status === "superseded").sort((a, b) => b.exportDate - a.exportDate)[1]!;
    const b = await core.insights.bookmark({ name: "RHR <script>", selection: selection(older.id), definition: baseline, snapshot: older.id });
    expect(b.snapshot).toBe(older.id);
    expect(b.name).toBe("RHR <script>");
    expect(b.kind).toBe("engine");
    const v = await core.insights.openBookmark(b.id);
    expect(v.reproduced).toBe(true);
    expect(v.answer).toEqual(b.answer);
    const r = await core.insights.rerunBookmark({ id: b.id });
    expect(r.latest.snapshot).toBe(head);
    expect(r.saved).toEqual(b.answer);
    expect(r.diff.newDays.length).toBeGreaterThan(0);
    expect(r.lines.at(-2)).toBe(`Saved: ${b.answer.text}`);
    expect((await core.insights.bookmarks()).map((x) => x.id)).toContain(b.id);
    await core.insights.removeBookmark(b.id);
    expect((await errorOf(core.insights.openBookmark(b.id))).code).toBe("not_found");
    expect((await errorOf(core.insights.bookmark({ name: "x", selection: { ...selection(head), alignment: "sideways" } as unknown as Selection, definition: baseline }))).message).toBe("The selection has an unknown alignment.");
    expect(parseIsoDate(r.latest.through)).toBeGreaterThan(parseIsoDate(b.answer.through));
  });
});
