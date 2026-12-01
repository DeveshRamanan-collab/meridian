import { afterEach, describe, expect, it } from "vitest";
import type { Briefing, BriefingDelta, BriefingItem, CoreError, Handle, IsoWeek, MeridianCore } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { switchCore } from "@/app/core";
import { authorWords, claudeOffer, draftAfter, emptyDraft, failureWords, outdated, pickBriefing, reactionOf, usable } from "@/app/views/week/fable-rules";
import { briefingChoice, fableDraft, fableProblem, fableWritten, isWriting, resetFable, stopWriting, writeWithClaude } from "@/app/views/week/fable-state";

const WEEK = "2026-W48" as IsoWeek;
const mock = (o: { claude?: boolean; timeScale?: number; latencyMs?: number } = {}): MeridianCore => createMockMeridian({ latencyMs: 0, timeScale: 0, ...o });

const card = (title: string): BriefingItem => ({ title, body: `${title}.`, ids: [], maturity: "exact_arithmetic", confidence: "medium" }) as BriefingItem;

async function pair(): Promise<{ computed: Briefing; claude: Briefing }> {
  const c = mock();
  const computed = await c.briefing.deterministic(WEEK);
  const claude = await c.briefing.saved(WEEK);
  if (!claude) throw new Error("the mock has no saved briefing for the newest week");
  return { computed, claude };
}

const settled = async () => {
  for (let i = 0; i < 600 && isWriting(); i++) await new Promise((r) => setTimeout(r, 5));
};

afterEach(async () => {
  resetFable();
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

describe("what has arrived while Claude writes", () => {
  it("keeps the step, the headline, each card at its position and each removed sentence", () => {
    let d = emptyDraft(WEEK);
    expect(d.status).toBe("Starting");
    d = draftAfter(d, { type: "status", text: "Checking every number against the facts" });
    d = draftAfter(d, { type: "headline", text: "A later week." });
    d = draftAfter(d, { type: "item", section: "changed", index: 1, item: card("Second") });
    d = draftAfter(d, { type: "item", section: "changed", index: 0, item: card("First") });
    d = draftAfter(d, { type: "removed", text: "Late nights caused it.", reason: "Causal wording for an association." });
    expect(d.status).toBe("Checking every number against the facts");
    expect(d.headline).toBe("A later week.");
    expect(d.changed.map((c) => c?.title)).toEqual(["First", "Second"]);
    expect(d.removed).toEqual([{ text: "Late nights caused it.", reason: "Causal wording for an association." }]);
  });

  it("leaves the draft alone for a card of another section, a position that is not a whole number, and the last piece", async () => {
    const { claude } = await pair();
    const d = draftAfter(emptyDraft(WEEK), { type: "headline", text: "A later week." });
    expect(draftAfter(d, { type: "item", section: "heldUp", index: 0, item: card("Held") })).toBe(d);
    expect(draftAfter(d, { type: "item", section: "changed", index: -1, item: card("Bad") })).toBe(d);
    expect(draftAfter(d, { type: "item", section: "changed", index: 0.5, item: card("Bad") })).toBe(d);
    expect(draftAfter(d, { type: "done", briefing: claude })).toBe(d);
    expect(draftAfter(d, { type: "error", code: "rate_limited", message: "Busy." })).toBe(d);
  });
});

describe("which briefing is on screen", () => {
  it("shows the computed one when Claude has written nothing", async () => {
    const { computed } = await pair();
    for (const saved of [null, undefined]) {
      const pick = pickBriefing(computed, saved, "claude", null);
      expect(pick.shown).toBe(computed);
      expect(pick).toMatchObject({ from: "computed", hasClaude: false, outdated: false });
      expect(pick.cards.map((c) => [c.from, c.index])).toEqual(computed.changed.map((_, i) => ["computed", i]));
    }
  });

  it("shows Claude's for the same week and snapshot, and the computed one when that is asked for", async () => {
    const { computed, claude } = await pair();
    expect(usable(claude, computed)).toBe(true);
    const theirs = pickBriefing(computed, claude, "claude", null);
    expect(theirs.shown).toBe(claude);
    expect(theirs).toMatchObject({ from: "claude", hasClaude: true, outdated: false });
    expect(theirs.cards.every((c) => c.from === "claude")).toBe(true);
    const mine = pickBriefing(computed, claude, "computed", null);
    expect(mine.shown).toBe(computed);
    expect(mine).toMatchObject({ from: "computed", hasClaude: true });
  });

  it("never shows a briefing written from another snapshot, another week, or one that is not Claude's", async () => {
    const { computed, claude } = await pair();
    const earlier = { ...claude, snapshot: "s:earlier" };
    expect(usable(earlier, computed)).toBe(false);
    expect(outdated(earlier, computed)).toBe(true);
    expect(pickBriefing(computed, earlier, "claude", null)).toMatchObject({ from: "computed", hasClaude: false, outdated: true });
    const otherWeek = { ...claude, week: "2026-W47" as IsoWeek };
    expect(usable(otherWeek, computed)).toBe(false);
    expect(outdated(otherWeek, computed)).toBe(false);
    expect(usable({ ...computed }, computed)).toBe(false);
    expect(pickBriefing(computed, { ...computed }, "claude", null).from).toBe("computed");
  });

  it("replaces the headline and each card in place as Claude's arrive, and keeps the rest computed", async () => {
    const { computed } = await pair();
    expect(computed.changed.length).toBeGreaterThanOrEqual(2);
    let draft = emptyDraft(WEEK);
    const before = pickBriefing(computed, null, "claude", draft);
    expect(before.from).toBe("writing");
    expect(before.shown.headline).toBe(computed.headline);
    expect(before.shown.changed).toEqual(computed.changed);
    expect(before.cards.every((c) => c.from === "computed")).toBe(true);

    draft = draftAfter(draft, { type: "headline", text: "Claude's headline." });
    draft = draftAfter(draft, { type: "item", section: "changed", index: 1, item: card("Claude's second") });
    draft = draftAfter(draft, { type: "removed", text: "A guess.", reason: "No fact behind it." });
    const during = pickBriefing(computed, null, "claude", draft);
    expect(during.shown.headline).toBe("Claude's headline.");
    expect(during.shown.changed).toHaveLength(computed.changed.length);
    expect(during.cards[0]).toMatchObject({ from: "computed", index: 0, item: computed.changed[0] });
    expect(during.cards[1]).toMatchObject({ from: "claude", index: 1 });
    expect(during.cards[1]!.item.title).toBe("Claude's second");
    expect(during.shown.removed).toEqual([{ text: "A guess.", reason: "No fact behind it." }]);
    // The rest of the screen is still the computed briefing.
    expect(during.shown.heldUp).toBe(computed.heldUp);
    expect(during.shown.snapshot).toBe(computed.snapshot);
  });

  it("shows a card Claude adds beyond the computed ones, and ignores a draft for another week", async () => {
    const { computed, claude } = await pair();
    const n = computed.changed.length;
    const draft = draftAfter(emptyDraft(WEEK), { type: "item", section: "changed", index: n + 1, item: card("One more") });
    const pick = pickBriefing(computed, null, "claude", draft);
    expect(pick.cards).toHaveLength(n + 1);
    expect(pick.cards[n]).toMatchObject({ from: "claude", index: n + 1 });
    const elsewhere = pickBriefing(computed, claude, "claude", emptyDraft("2026-W47" as IsoWeek));
    expect(elsewhere.from).toBe("claude");
  });
});

describe("words and keys", () => {
  it("keeps a card's reaction under the card's own first evidence id and the briefing it was on", () => {
    const item = { ...card("Shorter sleep"), ids: ["f:sleep.duration:2026-W48", "r:abc"] };
    expect(reactionOf({ item, from: "computed", index: 2 })).toEqual({ item: "changed:f:sleep.duration:2026-W48", origin: "deterministic" });
    // The same card moved to another place by a rewritten briefing keeps its reaction; Claude's card keeps its own.
    expect(reactionOf({ item, from: "computed", index: 0 }).item).toBe("changed:f:sleep.duration:2026-W48");
    expect(reactionOf({ item, from: "claude", index: 0 })).toEqual({ item: "changed:f:sleep.duration:2026-W48", origin: "fable" });
    // A card with no evidence id can only be told apart by its place.
    expect(reactionOf({ item: { ...item, ids: [] }, from: "computed", index: 1 }).item).toBe("changed:1");
  });

  it("says who wrote the briefing on screen", async () => {
    const { computed, claude } = await pair();
    expect(authorWords(computed, "computed")).toMatchObject({ label: "Computed on this Mac", claude: false });
    expect(authorWords(claude, "claude")).toMatchObject({ label: "Written by Claude, numbers checked", claude: true });
    expect(authorWords(computed, "writing")).toMatchObject({ label: "Claude is writing", claude: true });
    const other = authorWords({ origin: "fallback_model", model: "claude-opus-5-5" }, "claude");
    expect(other.label).toBe("Written by another Claude model, numbers checked");
    expect(other.tip).toContain("claude-opus-5-5");
    expect(authorWords({ origin: "fallback_model" }, "claude").tip).toContain("another model");
  });

  it("says why Claude did not write, and that the computed briefing is unchanged", () => {
    expect(failureWords("cancelled", "Cancelled.")).toBe("Stopped. The computed briefing is unchanged.");
    expect(failureWords("permission_denied", "Claude is not available in this view.")).toBe("Claude cannot be asked in this window. Claude is not available in this view.");
    expect(failureWords("rate_limited", " Claude is busy. ")).toBe("Claude did not finish this briefing. Claude is busy. The computed briefing is unchanged.");
    expect(failureWords("internal", "")).toBe("Claude did not finish this briefing. The computed briefing is unchanged.");
  });
});

describe("what the Week screen offers about Claude", () => {
  it("offers writing only with Claude, on the latest import, and when nothing is being written", async () => {
    const { computed, claude } = await pair();
    const none = pickBriefing(computed, null, "claude", null);
    expect(claudeOffer({ claude: true, atHead: true, pick: none, draft: null })).toEqual({ canWrite: true, writeLabel: "Ask Claude to write this week", canChoose: false, busyElsewhere: null, note: null });
    expect(claudeOffer({ claude: false, atHead: true, pick: none, draft: null }).canWrite).toBe(false);
    expect(claudeOffer({ claude: undefined, atHead: true, pick: none, draft: null }).canWrite).toBe(false);
    expect(claudeOffer({ claude: true, atHead: false, pick: none, draft: null }).canWrite).toBe(false);
    const draft = emptyDraft(WEEK);
    const writing = claudeOffer({ claude: true, atHead: true, pick: pickBriefing(computed, claude, "claude", draft), draft });
    expect(writing).toMatchObject({ canWrite: false, canChoose: false, busyElsewhere: null });
  });

  it("offers the choice between the two once Claude's exists, even where Claude cannot be asked", async () => {
    const { computed, claude } = await pair();
    const pick = pickBriefing(computed, claude, "claude", null);
    expect(claudeOffer({ claude: true, atHead: true, pick, draft: null })).toMatchObject({ canWrite: true, canChoose: true, writeLabel: "Ask Claude to write it again" });
    expect(claudeOffer({ claude: false, atHead: false, pick, draft: null })).toMatchObject({ canWrite: false, canChoose: true });
  });

  it("says when Claude is writing another week, and when its briefing is from another import", async () => {
    const { computed, claude } = await pair();
    const other = emptyDraft("2026-W47" as IsoWeek);
    const busy = claudeOffer({ claude: true, atHead: true, pick: pickBriefing(computed, null, "claude", other), draft: other });
    expect(busy).toMatchObject({ canWrite: false, busyElsewhere: "2026-W47" });
    const old = pickBriefing(computed, { ...claude, snapshot: "s:earlier" }, "claude", null);
    const atHead = claudeOffer({ claude: true, atHead: true, pick: old, draft: null });
    expect(atHead.note).toContain("before your latest import");
    expect(atHead.writeLabel).toBe("Ask Claude to write it again");
    expect(claudeOffer({ claude: true, atHead: false, pick: old, draft: null }).note).toContain("a later import than the one on screen");
  });
});

describe("asking Claude to write the week", () => {
  it("fills the draft as pieces arrive and ends with Claude's briefing, saved and in the ledger", async () => {
    const c = mock({ timeScale: 0.05 });
    const seen: string[] = [];
    const stop = fableDraft.subscribe((d) => d && seen.push(`${d.status}|${d.headline ?? ""}|${d.changed.filter(Boolean).length}`));
    briefingChoice.value = "computed";
    expect(writeWithClaude(WEEK, c)).toBe(true);
    expect(isWriting()).toBe(true);
    expect(fableDraft.value?.week).toBe(WEEK);
    expect(briefingChoice.value).toBe("claude");
    // One at a time.
    expect(writeWithClaude(WEEK, c)).toBe(false);
    await settled();
    stop();
    expect(fableDraft.value).toBeNull();
    expect(fableProblem.value).toBeNull();
    const written = fableWritten.value!;
    expect(written.origin).toBe("fable");
    expect(written.week).toBe(WEEK);
    expect(new Set(seen).size).toBeGreaterThan(3);
    expect(seen[seen.length - 1]).toContain(`|${written.headline}|${written.changed.length}`);
    expect(await c.briefing.saved(WEEK)).toEqual(written);
    const rows = await c.ai.ledger({ feature: "briefing" });
    expect(rows[0]).toMatchObject({ id: written.ledgerId, subject: WEEK, outcome: "ok" });
    const computed = await c.briefing.deterministic(WEEK);
    expect(pickBriefing(computed, written, briefingChoice.value, fableDraft.value).from).toBe("claude");
  });

  it("stops on request, says so and keeps nothing", async () => {
    const c = mock({ latencyMs: 20, timeScale: 1 });
    // the demo vault's own saved Claude briefings are already in the list
    const before = (await c.ai.ledger()).map((r) => r.id);
    writeWithClaude(WEEK, c);
    await new Promise((r) => setTimeout(r, 40));
    stopWriting();
    await settled();
    expect(fableDraft.value).toBeNull();
    expect(fableWritten.value).toBeNull();
    expect(fableProblem.value).toEqual({ week: WEEK, text: "Stopped. The computed briefing is unchanged." });
    expect((await c.ai.ledger()).map((r) => r.id)).toEqual(before);
    // Asking again clears what the last attempt said.
    writeWithClaude(WEEK, mock());
    expect(fableProblem.value).toBeNull();
    await settled();
  });

  it("says so when Claude cannot be asked, whether the core refuses at once or as it starts", async () => {
    const refusal: CoreError = { code: "permission_denied", message: "Claude is not available in this view; the deterministic briefing is available." };
    const rejecting = (): Handle<Briefing, BriefingDelta> => {
      const done = Promise.reject(refusal);
      done.catch(() => {});
      return { id: "fable:refused", done, onProgress: () => () => {}, cancel: () => {} };
    };
    const base = mock();
    writeWithClaude(WEEK, { ...base, briefing: { ...base.briefing, fable: rejecting } });
    await settled();
    await new Promise((r) => setTimeout(r, 0));
    expect(fableProblem.value?.text).toBe(`Claude cannot be asked in this window. ${refusal.message}`);
    expect(fableDraft.value).toBeNull();
    expect(isWriting()).toBe(false);

    const throwing = { ...base, briefing: { ...base.briefing, fable: () => { throw refusal; } } } as MeridianCore;
    expect(writeWithClaude(WEEK, throwing)).toBe(false);
    expect(fableProblem.value?.text).toContain("Claude cannot be asked in this window.");
    expect(writeWithClaude(WEEK, null)).toBe(false);
  });

  it("forgets the briefing, the draft and the problem when another vault takes over", async () => {
    const c = mock();
    writeWithClaude(WEEK, c);
    await settled();
    expect(fableWritten.value).not.toBeNull();
    briefingChoice.value = "computed";
    await switchCore(async () => mock());
    expect(fableWritten.value).toBeNull();
    expect(briefingChoice.value).toBe("claude");
    // A briefing still being written for the vault that left is dropped, not shown in the next one.
    writeWithClaude(WEEK, mock({ latencyMs: 20, timeScale: 1 }));
    await new Promise((r) => setTimeout(r, 30));
    await switchCore(async () => mock());
    expect(fableDraft.value).toBeNull();
    expect(isWriting()).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(fableWritten.value).toBeNull();
    expect(fableProblem.value).toBeNull();
  });
});
