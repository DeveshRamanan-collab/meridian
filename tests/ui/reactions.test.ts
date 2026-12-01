import { describe, expect, it } from "vitest";
import type { BriefingReaction } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { REACTION_ORDER, buildReaction, latestByItem, reactionKey, reactionWords, reactionsFor, snoozeUntil, type ReactionTarget } from "@/app/views/week/reaction-rules";

const target: ReactionTarget = { week: "2026-W48", item: "changed:0", metric: "sleep.onset", weekEnd: "2026-11-29" };

describe("card reactions: the rules", () => {
  it("offers the five reactions of PLAN.md 10.1, each with words", () => {
    expect(REACTION_ORDER).toEqual(["useful", "already_knew", "wrong", "tell_me_more", "snooze"]);
    for (const k of REACTION_ORDER) {
      expect(reactionWords[k].label.length).toBeGreaterThan(0);
      expect(reactionWords[k].tip.length).toBeGreaterThan(0);
    }
  });

  it("offers snooze only when the card has a metric to snooze", () => {
    expect(reactionsFor(target)).toContain("snooze");
    expect(reactionsFor({})).toEqual(["useful", "already_knew", "wrong", "tell_me_more"]);
    expect(buildReaction({ ...target, metric: undefined }, "snooze")).toBeNull();
  });

  it("ends a snooze four weeks after the week's last day, across a year end", () => {
    expect(snoozeUntil("2026-11-29")).toBe("2026-12-27");
    expect(snoozeUntil("2026-12-27")).toBe("2027-01-24");
    expect(buildReaction(target, "snooze")).toEqual({ week: "2026-W48", item: "changed:0", reaction: "snooze", snooze: { metric: "sleep.onset", until: "2026-12-27" } });
  });

  it("sends a note only when there is one, trimmed and cut to 500 characters", () => {
    expect(buildReaction(target, "wrong")).toEqual({ week: "2026-W48", item: "changed:0", reaction: "wrong" });
    expect(buildReaction(target, "wrong", "   ")).toEqual({ week: "2026-W48", item: "changed:0", reaction: "wrong" });
    expect(buildReaction(target, "wrong", "  I was travelling  ")?.note).toBe("I was travelling");
    expect(buildReaction(target, "wrong", "x".repeat(900))?.note).toHaveLength(500);
  });

  it("keeps the latest reaction for each card", () => {
    const r = (item: string, reaction: BriefingReaction["reaction"], at: number): BriefingReaction => ({ week: "2026-W48", item, reaction, at });
    const latest = latestByItem([r("changed:0", "useful", 10), r("changed:1", "wrong", 11), r("changed:0", "already_knew", 12)]);
    expect(latest.size).toBe(2);
    expect(latest.get(reactionKey("changed:0"))?.reaction).toBe("already_knew");
    expect(latest.get(reactionKey("changed:1"))?.reaction).toBe("wrong");
    // Order in the list does not matter, only the time.
    expect(latestByItem([r("changed:0", "already_knew", 12), r("changed:0", "useful", 10)]).get(reactionKey("changed:0"))?.reaction).toBe("already_knew");
  });

  it("keeps a reaction to Claude's card apart from one to the computed card about the same thing", () => {
    const id = "changed:f:sleep.duration:2026-W48";
    const r = (origin: BriefingReaction["origin"], reaction: BriefingReaction["reaction"], at: number): BriefingReaction => ({ week: "2026-W48", item: id, ...(origin ? { origin } : {}), reaction, at });
    const latest = latestByItem([r(undefined, "useful", 10), r("fable", "wrong", 11), r("deterministic", "already_knew", 12)]);
    expect(latest.size).toBe(2);
    // A reaction saved before briefings were told apart counts as one to the computed card.
    expect(reactionKey(id)).toBe(reactionKey(id, "deterministic"));
    expect(latest.get(reactionKey(id))?.reaction).toBe("already_knew");
    expect(latest.get(reactionKey(id, "fable"))?.reaction).toBe("wrong");
  });

  it("says which briefing the card was on and what the card was called, with the title as plain text cut to 200 characters", () => {
    expect(buildReaction({ ...target, origin: "fable", title: "  Shorter sleep  " }, "useful")).toEqual({ week: "2026-W48", item: "changed:0", origin: "fable", title: "Shorter sleep", reaction: "useful" });
    // The computed briefing is the default, so nothing is added for it; an empty title is left out.
    expect(buildReaction({ ...target, origin: "deterministic", title: "   " }, "useful")).toEqual({ week: "2026-W48", item: "changed:0", reaction: "useful" });
    expect(buildReaction({ ...target, title: "t".repeat(900) }, "wrong")?.title).toHaveLength(200);
  });
});

describe("card reactions: against the mock core", () => {
  it("saves a reaction, replaces it with a later one and reads both weeks apart", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    expect(await core.briefing.reactions("2026-W48")).toEqual([]);
    await core.briefing.react(buildReaction(target, "useful")!);
    await core.briefing.react(buildReaction({ ...target, item: "heldUp:abc", metric: undefined }, "wrong", "The watch was off")!);
    await core.briefing.react(buildReaction(target, "snooze")!);
    const latest = latestByItem(await core.briefing.reactions("2026-W48"));
    expect(latest.get(reactionKey("changed:0"))?.reaction).toBe("snooze");
    expect(latest.get(reactionKey("changed:0"))?.snooze).toEqual({ metric: "sleep.onset", until: "2026-12-27" });
    expect(latest.get(reactionKey("heldUp:abc"))?.note).toBe("The watch was off");
    expect(await core.briefing.reactions("2026-W47")).toEqual([]);
  });

  it("keeps one reaction for Claude's card and one for the computed card, each with its title", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const card: ReactionTarget = { ...target, item: "changed:f:sleep.onset:2026-W48", title: "Later to sleep" };
    await core.briefing.react(buildReaction(card, "useful")!);
    await core.briefing.react(buildReaction({ ...card, origin: "fable", title: "You fell asleep later" }, "wrong", "I was travelling")!);
    await core.briefing.react(buildReaction({ ...card, origin: "fable", title: "You fell asleep later" }, "already_knew")!);
    const all = await core.briefing.reactions("2026-W48");
    expect(all).toHaveLength(2);
    const latest = latestByItem(all);
    expect(latest.get(reactionKey(card.item))).toMatchObject({ reaction: "useful", title: "Later to sleep" });
    expect(latest.get(reactionKey(card.item, "fable"))).toMatchObject({ reaction: "already_knew", origin: "fable", title: "You fell asleep later" });
  });

  it("the core refuses a snooze that names no metric, which the rules never build", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    await expect(core.briefing.react({ week: "2026-W48", item: "changed:0", reaction: "snooze" })).rejects.toMatchObject({ code: "invalid_query" });
  });
});
