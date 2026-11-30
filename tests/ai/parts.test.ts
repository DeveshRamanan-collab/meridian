/**
 * The R lane's parts on their own: fitting the data under the input cap, reading Claude's reply,
 * and the Transparency Ledger's storage and retention.
 */
import { describe, expect, it } from "vitest";
import { Ledger, LEDGER_PATH } from "@/ai/ledger";
import { extractJson, parseBriefingReply, ReplyError } from "@/ai/parse";
import { briefingPrompt, fitSections } from "@/ai/prompt";
import { sampleEffort } from "@/ai/sampler";
import { MemoryFs, readText } from "@/store/fs";

const enc = new TextEncoder();

describe("fitting the data under the input cap", () => {
  const rows = (n: number) => ["date,steps", ...Array.from({ length: n }, (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")},${1000 + i}`)].join("\n");
  const sections = () => [
    { title: "Facts", body: "[f:a] A: 1\n".repeat(50), priority: 100 },
    { title: "Fine", body: rows(2000), priority: 20, trim: "oldest_lines" as const },
    { title: "Table", body: rows(2000), priority: 40, trim: "oldest_lines" as const },
    { title: "Memory", body: "Goals: sleep more.", priority: 50 },
  ];

  it("leaves everything whole when it fits", () => {
    const r = fitSections(sections(), 1_000_000);
    expect(r.trimmed).toEqual([]);
    expect(r.text).toContain("1999");
  });

  it("shortens the least important section first, from its oldest end, keeping its header", () => {
    const whole = enc.encode(fitSections(sections(), 1e9).text).length;
    const r = fitSections(sections(), whole - 5000);
    expect(r.trimmed).toEqual(["Fine"]);
    expect(enc.encode(r.text).length).toBeLessThanOrEqual(whole - 5000);
    const fine = r.text.split("## Fine\n")[1]!.split("\n## ")[0]!;
    expect(fine.startsWith("date,steps\n(older rows left out to fit)\n")).toBe(true);
    expect(fine).toContain(",2999"); // the newest row stays
    expect(r.text).toContain("## Table\n" + rows(2000)); // the next section is untouched
  });

  it("never shortens the facts", () => {
    const r = fitSections(sections(), 100);
    expect(r.trimmed).toEqual(["Fine", "Table", "Memory"]);
    expect(r.text).toContain("[f:a] A: 1\n".repeat(50));
  });

  it("keeps the whole prompt under the cap", () => {
    const big = [{ title: "Fine", body: rows(40_000), priority: 20, trim: "oldest_lines" as const }];
    const { prompt, trimmed } = briefingPrompt({ week: "2026-W42", weekWords: "Monday 12 October to Sunday 18 October 2026", sections: big, budgetBytes: 64 * 1024 });
    expect(trimmed).toEqual(["Fine"]);
    expect(enc.encode(prompt).length).toBeLessThanOrEqual(64 * 1024);
    expect(prompt.endsWith("as the JSON object described above.")).toBe(true);
  });
});

describe("reading Claude's reply", () => {
  const ctx = { week: "2026-W42" as const, snapshot: "s:1" as never, createdAt: 1, origin: "fable" as const, model: "claude-fable-5-2", columns: new Set(["sleep.asleep"]) };
  const json = (o: Record<string, unknown>) => JSON.stringify({ headline: "A week.", changed: [], ...o });

  it("finds the JSON whole, inside a fence, or between prose", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here it is:\n```json\n{"a":2}\n```\nDone.')).toEqual({ a: 2 });
    expect(extractJson('Sure. {"a":{"b":3}} Hope that helps.')).toEqual({ a: { b: 3 } });
    expect(() => extractJson("No JSON here.")).toThrow(ReplyError);
  });

  it("maps the snake_case contract onto a briefing and notes what it had to leave out", () => {
    const cards = Array.from({ length: 4 }, (_, i) => ({ title: `T${i}`, body: `B${i}.`, ids: [], maturity: "calculated", contrary_example: null, chart: null, confidence: "high" }));
    cards[0]!.chart = { metric: "sleep.asleep", from: "2026-10-12", to: "2026-10-18", overlay: "baseline" } as never;
    cards[1]!.chart = { metric: "no.such", from: "2026-10-12", to: "2026-10-18", overlay: null } as never;
    cards[2]!.maturity = "very_sure";
    const { briefing, problems } = parseBriefingReply(json({ changed: cards, experiment_suggestion: { question: "Q?", conditions: ["a", "b"], outcome: "sleep.asleep", duration_days: 3 }, questions_for_you: ["Why?"] }), ctx);
    expect(briefing.changed.map((c) => c.title)).toEqual(["T0", "T1", "T2"]);
    expect(briefing.changed[0]!.chart).toMatchObject({ metric: "sleep.asleep" });
    expect(briefing.changed[1]!.chart).toBeUndefined();
    expect(briefing.changed[2]!.maturity).toBe("association");
    expect(briefing.origin).toBe("fable");
    expect(briefing.questionsForYou).toEqual(["Why?"]);
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining("chart"), expect.stringContaining("maturity"), expect.stringContaining("first three"), expect.stringContaining("experiment")]));
  });

  it("refuses a reply with no headline", () => {
    expect(() => parseBriefingReply(json({ headline: "" }), ctx)).toThrow(ReplyError);
    expect(() => parseBriefingReply("[1,2]", ctx)).toThrow(ReplyError);
  });

  it("asks the platform only for efforts it accepts", () => {
    expect(sampleEffort("xhigh", "medium")).toBe("high");
    expect(sampleEffort(undefined, "medium")).toBe("medium");
    expect(sampleEffort("low", "high")).toBe("low");
  });
});

describe("the Transparency Ledger", () => {
  const entry = (subject: string) => ({ id: "", lane: "R" as const, feature: "ask" as const, subject, modelRequested: "claude-fable-5-2", modelApplied: "claude-fable-5-2", tierApplied: "complex", effort: "medium", inputBytes: 10, outputBytes: 5, payload: "the payload", reply: "the reply", tools: [{ id: "r:tool:1", name: "get_days", input: {}, result: "[]", bytes: 2 }], outcome: "ok", removed: 0, trimmed: [] });

  it("appends, lists newest first, reopens with its numbering, and deletes an entry whole", async () => {
    const fs = new MemoryFs();
    let t = 1_000_000;
    const l = await Ledger.open(fs, () => t);
    await l.append({ ...entry("a"), id: l.nextId() });
    t += 10;
    await l.append({ ...entry("b"), id: l.nextId() });
    expect(l.list().map((e) => e.subject)).toEqual(["b", "a"]);
    const again = await Ledger.open(fs, () => t);
    expect(again.nextId()).toBe("ai:3");
    expect(again.get("ai:1")!.payload).toBe("the payload");
    expect(await again.remove("ai:1")).toBe(true);
    expect(await again.remove("ai:1")).toBe(false);
    expect((await readText(fs, LEDGER_PATH))!.split("\n").filter(Boolean)).toHaveLength(1);
  });

  it("blanks payloads, replies and tool results after the retention period, keeping the rest", async () => {
    const fs = new MemoryFs();
    const l = await Ledger.open(fs, () => 0);
    await l.append({ ...entry("old"), id: l.nextId() });
    const later = await Ledger.open(fs, () => 91 * 86400);
    const e = later.get("ai:1")!;
    expect(e).toMatchObject({ subject: "old", payload: null, reply: null, inputBytes: 10 });
    expect(e.tools[0]!.result).toBe("");
    expect(await readText(fs, LEDGER_PATH)).not.toContain("the payload");
  });

  it("survives a torn last line", async () => {
    const fs = new MemoryFs();
    const l = await Ledger.open(fs, () => 5);
    await l.append({ ...entry("whole"), id: l.nextId() });
    await fs.appendFile(LEDGER_PATH, enc.encode('{"id":"ai:2","at":'));
    const again = await Ledger.open(fs, () => 5);
    expect(again.list().map((e) => e.subject)).toEqual(["whole"]);
  });
});
