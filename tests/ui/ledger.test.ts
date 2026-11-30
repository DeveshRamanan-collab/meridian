import { describe, expect, it } from "vitest";
import type { AiCallSummary } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { LEDGER_FILTERS, availabilityWords, featureWords, inputText, matchCall, modelWords, noteWords, outcomeWords, sizeWords, subjectWords } from "@/app/views/evidence/ledger-rules";

const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ").replace(/\u2011/g, "-");

const row = (more: Partial<AiCallSummary> = {}): AiCallSummary => ({
  id: "ai:1",
  at: 1_800_000_000,
  lane: "R",
  feature: "briefing",
  subject: "2026-W48",
  modelRequested: "claude-fable-5-2",
  modelApplied: "claude-fable-5-2",
  tierApplied: "complex",
  effort: "high",
  inputBytes: 81_000,
  outputBytes: 6_200,
  outcome: "ok",
  removed: 0,
  trimmed: [],
  toolCount: 0,
  expired: false,
  ...more,
});

describe("what a row of the ledger says", () => {
  it("names the week of a briefing and does not show a conversation's id", () => {
    expect(plain(subjectWords(row()))).toBe("Week 48, 2026 · 23–29 Nov");
    expect(subjectWords(row({ feature: "ask", subject: "conv:7" }))).toBe("A question you asked");
    expect(subjectWords(row({ subject: "something else" }))).toBe("something else");
    expect(featureWords.briefing).toBe("Weekly briefing");
    expect(featureWords.ask).toBe("Question in Ask");
  });

  it("says how the call ended, and shows a code it does not know as the core gave it", () => {
    expect(outcomeWords("ok")).toEqual({ label: "Answered", ok: true });
    expect(outcomeWords("cancelled")).toEqual({ label: "Stopped before it finished", ok: false });
    expect(outcomeWords("not_granted").ok).toBe(false);
    expect(outcomeWords("rate_limited").label).toBe("Claude was busy and did not answer");
    expect(outcomeWords("quota_exceeded")).toEqual({ label: "Did not finish (quota_exceeded)", ok: false });
  });

  it("says which model answered when it is not the one asked for", () => {
    expect(modelWords(row())).toBe("claude-fable-5-2");
    expect(modelWords(row({ modelApplied: "claude-opus-5-5" }))).toBe("claude-opus-5-5 answered; claude-fable-5-2 was asked for");
    expect(modelWords(row({ modelApplied: null, tierApplied: "complex" }))).toBe('Another model answered (the "complex" tier); claude-fable-5-2 was asked for');
    expect(modelWords(row({ modelApplied: null, tierApplied: null }))).toBe("Another model answered; claude-fable-5-2 was asked for");
    expect(modelWords(row({ modelApplied: null, outcome: "rate_limited" }))).toBe("claude-fable-5-2 was asked");
  });

  it("gives the sizes the core recorded and the rest of the record in sentences", () => {
    expect(plain(sizeWords(row()))).toMatch(/^\d+(\.\d+)? KB sent, \d+(\.\d+)? KB back$/);
    expect(noteWords(row())).toEqual([]);
    expect(noteWords(row({ toolCount: 1, removed: 1 }))).toEqual(["Claude ran 1 read-only query on your data.", "1 sentence was removed before anything was shown, because a number could not be verified."]);
    const all = noteWords(row({ toolCount: 3, removed: 2, trimmed: ["workouts before October", "notes"], expired: true }));
    expect(all).toHaveLength(4);
    expect(all[0]).toBe("Claude ran 3 read-only queries on your data.");
    expect(all[1]).toContain("2 sentences were removed");
    expect(all[2]).toBe("Shortened to fit what one call can hold: workouts before October; notes.");
    expect(all[3]).toContain("blanked");
  });
});

describe("finding a call", () => {
  it("matches every word against what the row shows, whatever the case", () => {
    expect(matchCall(row(), "")).toBe(true);
    expect(matchCall(row(), "   ")).toBe(true);
    expect(matchCall(row(), "week 48")).toBe(true);
    expect(matchCall(row(), "WEEK 48 fable")).toBe(true);
    expect(matchCall(row(), "week 47")).toBe(false);
    expect(matchCall(row({ outcome: "cancelled" }), "stopped")).toBe(true);
    expect(matchCall(row({ feature: "ask", subject: "conv:7" }), "question")).toBe(true);
    expect(matchCall(row({ feature: "ask", subject: "conv:7" }), "briefing")).toBe(false);
  });

  it("keeps to the kind of call asked for", () => {
    expect(LEDGER_FILTERS.map((f) => f.value)).toEqual(["all", "briefing", "ask"]);
    expect(matchCall(row(), "", "briefing")).toBe(true);
    expect(matchCall(row(), "", "ask")).toBe(false);
    expect(matchCall(row({ feature: "ask" }), "", "ask")).toBe(true);
    expect(matchCall(row(), "week 48", "ask")).toBe(false);
  });
});

describe("what was given to a query, as text", () => {
  it("shows a string as it is and anything else as indented JSON, without failing on a loop", () => {
    expect(inputText("select 1")).toBe("select 1");
    expect(inputText({ metric: "sleep.asleep", days: 7 })).toBe('{\n "metric": "sleep.asleep",\n "days": 7\n}');
    expect(inputText(undefined)).toBe("");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(inputText(loop)).toBe("[object Object]");
    // Markup stays the characters it is; the page puts it in a text node.
    expect(inputText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("whether Claude can be asked", () => {
  it("says nothing until the core has answered", () => {
    expect(availabilityWords(undefined)).toBeNull();
  });

  it("says what happens without Claude, and what Claude can do with and without queries", () => {
    const off = availabilityWords({ claude: false, tools: false, model: "claude-fable-5-2" })!;
    expect(off.ok).toBe(false);
    expect(off.label).toBe("Claude cannot be asked in this window");
    expect(off.note).toContain("Nothing is sent");
    const on = availabilityWords({ claude: true, tools: true, model: "claude-fable-5-2" })!;
    expect(on.ok).toBe(true);
    // The model's id is kept on one line: its hyphens do not break.
    expect(on.note).not.toContain("claude-fable-5-2");
    expect(plain(on.note)).toContain("claude-fable-5-2");
    expect(on.note).toContain("read-only queries");
    expect(availabilityWords({ claude: true, tools: false, model: "claude-fable-5-2" })!.note).toContain("cannot run queries of its own");
  });
});

describe("the mock core's ledger, as the screen reads it", () => {
  it("lists a briefing and a question newest first, opens one in full and forgets it", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    // the demo vault starts with the records of its two saved Claude briefings
    const seeded = (await c.ai.ledger()).map((r) => r.id);
    expect(seeded).toHaveLength(2);
    const b = await c.briefing.fable("2026-W48" as never).done;
    await c.ask.ask({ question: "How did I sleep this week?", mode: "fable" }).done;
    await c.ask.ask({ question: "And the week before?", mode: "offline" }).done;
    const rows = (await c.ai.ledger()).filter((r) => !seeded.includes(r.id));
    expect(rows.map((r) => r.feature)).toEqual(["ask", "briefing"]);
    expect((await c.ai.ledger()).slice(0, 2).map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(rows.filter((r) => matchCall(r, "", "briefing")).map((r) => r.id)).toEqual([b.ledgerId]);
    const entry = await c.ai.ledgerEntry(b.ledgerId!);
    expect(typeof entry.payload).toBe("string");
    expect(entry.reply).toContain(b.headline);
    await c.ai.forget(b.ledgerId!);
    expect((await c.ai.ledger()).filter((r) => !seeded.includes(r.id)).map((r) => r.feature)).toEqual(["ask"]);
    await expect(c.ai.ledgerEntry(b.ledgerId!)).rejects.toMatchObject({ code: "not_found" });
  });

  it("says whether Claude can be asked", async () => {
    expect((await createMockMeridian({ latencyMs: 0 }).ai.status()).claude).toBe(true);
    expect(availabilityWords(await createMockMeridian({ latencyMs: 0, claude: false }).ai.status())!.ok).toBe(false);
  });
});
