import { afterEach, describe, expect, it } from "vitest";
import type { AskAnswer } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { askExamples } from "@/app/ask/examples";
import { applyDelta, askMode, askQuestion, claudeCanAnswer, finish, isAnswering, newConversation, resetAsk, setAskMode, setClaudeAvailable, stopAnswer, turns, type Turn } from "@/app/ask/state";

const blank = (): Turn => ({ key: 1, question: "How did I sleep?", mode: "fable", state: "running", status: "Starting", queries: [], body: "", charts: [], removed: [], answer: null, problem: null });

const answer = (more: Partial<AskAnswer> = {}): AskAnswer => ({
  id: "ask:1",
  conversationId: "conv:1",
  question: "How did I sleep?",
  mode: "fable",
  body: "Time asleep was 6 h 2 min this week [f:sleep.asleep.week.median:2026-W48].",
  ids: ["f:sleep.asleep.week.median:2026-W48"],
  queries: [{ plain: "Compare this week's time asleep with your normal", definitions: [{ term: "this week", meaning: "2026-11-23 to 2026-11-29" }] }],
  charts: [{ metric: "sleep.asleep", from: "2026-10-26", to: "2026-11-29", overlay: "baseline" }],
  goTo: [],
  removed: [],
  fallback: false,
  createdAt: 0,
  ...more,
});

const settled = async () => {
  for (let i = 0; i < 400 && isAnswering(); i++) await new Promise((r) => setTimeout(r, 5));
};

afterEach(() => resetAsk());

describe("folding the answer stream into a turn", () => {
  it("shows the step, the query, the sentences and the charts as they arrive", () => {
    let t = blank();
    t = applyDelta(t, { type: "status", text: "Reading this week's facts" });
    expect(t.status).toBe("Reading this week's facts");
    t = applyDelta(t, { type: "query", plain: "Compare sleep with your normal", definitions: [{ term: "your normal", meaning: "the median of the 28 days before" }] });
    t = applyDelta(t, { type: "text", text: "First sentence." });
    t = applyDelta(t, { type: "text", text: "Second sentence." });
    t = applyDelta(t, { type: "chart", chart: { metric: "sleep.asleep", from: "2026-10-26", to: "2026-11-29", overlay: null } });
    t = applyDelta(t, { type: "removed", text: "Late nights caused the fog.", reason: "Causal wording for an association." });
    expect(t.queries).toHaveLength(1);
    expect(t.body).toBe("First sentence. Second sentence.");
    expect(t.charts).toHaveLength(1);
    expect(t.removed).toEqual([{ text: "Late nights caused the fog.", reason: "Causal wording for an association." }]);
    expect(t.state).toBe("running");
  });

  it("replaces what streamed with the finished, validated answer", () => {
    const t = finish({ ...blank(), body: "Half a sent", status: "Writing" }, answer());
    expect(t.state).toBe("done");
    expect(t.status).toBe("");
    expect(t.body).toBe(answer().body);
    expect(t.queries[0]!.definitions[0]!.term).toBe("this week");
    expect(t.answer?.id).toBe("ask:1");
  });

  it("turns an error delta into a failed turn that says why", () => {
    const t = applyDelta(blank(), { type: "error", code: "offline", message: "Claude could not be reached." });
    expect(t.state).toBe("failed");
    expect(t.problem).toBe("Claude could not be reached.");
  });
});

describe("a conversation on the mock core", () => {
  it("answers with cited text, the query it ran, a chart and a place to go", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    askQuestion("How did I sleep this week?", { core });
    expect(turns.value).toHaveLength(1);
    expect(turns.value[0]!.state).toBe("running");
    await settled();
    const t = turns.value[0]!;
    expect(t.state).toBe("done");
    expect(t.body).toMatch(/\[f:sleep\.asleep\.week\.median:/);
    expect(t.queries[0]!.plain).toMatch(/time asleep/i);
    expect(t.charts[0]!.metric).toBe("sleep.asleep");
    expect(t.answer!.goTo.length).toBeGreaterThan(0);
    // Every citation in the text is a fact the core can produce.
    const facts = await core.evidence.factsByIds(t.answer!.ids);
    expect(facts.map((f) => f.id)).toEqual(t.answer!.ids);
  });

  it("continues the same conversation on a follow-up and starts a new one on request", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    askQuestion("How did I sleep this week?", { core });
    await settled();
    askQuestion("And my resting heart rate?", { core });
    await settled();
    const [a, b] = turns.value;
    expect(b!.answer!.conversationId).toBe(a!.answer!.conversationId);
    expect(await core.ask.conversation(a!.answer!.conversationId)).toHaveLength(2);
    newConversation();
    expect(turns.value).toHaveLength(0);
    askQuestion("Steps?", { core });
    await settled();
    expect(turns.value[0]!.answer!.conversationId).not.toBe(a!.answer!.conversationId);
  });

  it("asks again under edited definitions", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    askQuestion("How did I sleep this week?", { core, definitions: [{ term: "your normal", meaning: "the median of the 56 days before the week" }] });
    await settled();
    expect(turns.value[0]!.queries[0]!.definitions).toEqual([{ term: "your normal", meaning: "the median of the 56 days before the week" }]);
  });

  it("carries the chosen mode, ignores an empty question and a second question while answering", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0.2 });
    setAskMode("offline");
    askQuestion("   ", { core });
    expect(turns.value).toHaveLength(0);
    askQuestion("How did I sleep this week?", { core });
    askQuestion("Another?", { core });
    expect(turns.value).toHaveLength(1);
    await settled();
    expect(turns.value[0]!.answer!.mode).toBe("offline");
  });

  it("answers on this Mac whatever was chosen while Claude cannot be asked, and gives the choice back afterwards", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0, claude: false });
    setAskMode("fable_deep");
    expect(askMode.value).toBe("fable_deep");
    expect(claudeCanAnswer.value).toBe(true);
    setClaudeAvailable(false);
    expect(askMode.value).toBe("offline");
    expect(claudeCanAnswer.value).toBe(false);
    askQuestion("How did I sleep this week?", { core });
    expect(turns.value[0]!.mode).toBe("offline");
    await settled();
    expect(turns.value[0]!.answer!.mode).toBe("offline");
    // Nothing went to Claude, so no question is in the list of what was sent.
    expect(await core.ai.ledger({ feature: "ask" })).toHaveLength(0);
    setClaudeAvailable(true);
    expect(askMode.value).toBe("fable_deep");
    setClaudeAvailable(undefined);
    expect(claudeCanAnswer.value).toBe(true);
  });

  it("records a question Claude answered in the list of what was sent", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    askQuestion("How did I sleep this week?", { core });
    await settled();
    const rows = await core.ai.ledger({ feature: "ask" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ feature: "ask", outcome: "ok" });
    expect(turns.value[0]!.answer!.ledgerId).toBe(rows[0]!.id);
  });

  it("stops on request and says so, without an answer", async () => {
    const core = createMockMeridian({ latencyMs: 20, timeScale: 1 });
    askQuestion("How did I sleep this week?", { core });
    await new Promise((r) => setTimeout(r, 30));
    stopAnswer();
    await settled();
    expect(turns.value[0]!.state).toBe("stopped");
    expect(turns.value[0]!.answer).toBeNull();
  });
});

describe("the questions offered before anything is asked", () => {
  const columns = (...ids: string[]) => new Set(ids);

  it("offers four, each about something every vault holds", () => {
    const offered = askExamples(columns("sleep.asleep", "hr.resting", "steps"));
    expect(offered).toHaveLength(4);
    expect(offered).toContain("Were my steps different this week?");
    expect(offered.join(" ")).not.toMatch(/fog/i);
  });

  it("asks about afternoon fog only where the vault holds that rating", () => {
    const offered = askExamples(columns("sleep.asleep", "log.fog"));
    expect(offered).toHaveLength(4);
    expect(offered).toContain("Was my afternoon fog different this week?");
    expect(offered).not.toContain("Were my steps different this week?");
  });

  it("offers the same first three either way, so the panel does not reshuffle when a rating is first logged", () => {
    expect(askExamples(columns()).slice(0, 3)).toEqual(askExamples(columns("log.fog")).slice(0, 3));
  });
});
