import { describe, expect, it } from "vitest";
import type { BriefingReaction } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { REACTION_ORDER, buildReaction, latestByItem, reactionWords, reactionsFor, snoozeUntil, type ReactionTarget } from "@/app/views/week/reaction-rules";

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
    expect(latest.get("changed:0")?.reaction).toBe("already_knew");
    expect(latest.get("changed:1")?.reaction).toBe("wrong");
    // Order in the list does not matter, only the time.
    expect(latestByItem([r("changed:0", "already_knew", 12), r("changed:0", "useful", 10)]).get("changed:0")?.reaction).toBe("already_knew");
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
    expect(latest.get("changed:0")?.reaction).toBe("snooze");
    expect(latest.get("changed:0")?.snooze).toEqual({ metric: "sleep.onset", until: "2026-12-27" });
    expect(latest.get("heldUp:abc")?.note).toBe("The watch was off");
    expect(await core.briefing.reactions("2026-W47")).toEqual([]);
  });

  it("the core refuses a snooze that names no metric, which the rules never build", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    await expect(core.briefing.react({ week: "2026-W48", item: "changed:0", reaction: "snooze" })).rejects.toMatchObject({ code: "invalid_query" });
  });
});
