import { describe, expect, it } from "vitest";
import type { Fact } from "@/contracts";
import { claimEvidence, sampleLabel, splitCitations, stripCitations } from "@/app/evidence/text";

describe("citations in briefing text", () => {
  it("splits text into runs and citation ids, in order", () => {
    const parts = splitCitations("Onset was 12:52 am [f:sleep.onset.week.median], later than usual [r:onset-w48].");
    expect(parts).toEqual([{ text: "Onset was 12:52 am" }, { id: "f:sleep.onset.week.median" }, { text: ", later than usual" }, { id: "r:onset-w48" }, { text: "." }]);
  });

  it("leaves text without markers alone, including other square brackets", () => {
    expect(splitCitations("Nothing changed [see note].")).toEqual([{ text: "Nothing changed [see note]." }]);
    expect(splitCitations("")).toEqual([]);
  });

  it("never turns markup in the text into anything but text", () => {
    const parts = splitCitations('<img src=x onerror="alert(1)"> [f:a]');
    expect(parts[0]).toEqual({ text: '<img src=x onerror="alert(1)">' });
    expect(parts[1]).toEqual({ id: "f:a" });
  });

  it("removes markers for labels and copying", () => {
    expect(stripCitations("Steps were 9,480 [f:steps.week.mean] a day [r:x].")).toBe("Steps were 9,480 a day.");
  });
});

describe("sample counts", () => {
  it("puts nights or days first, with the total when known", () => {
    expect(sampleLabel({ nights: 5, of: 7 })).toBe("5 of 7 nights");
    expect(sampleLabel({ days: 1 })).toBe("1 day");
    expect(sampleLabel({ nights: 31, of: 214 })).toBe("31 of 214 nights");
  });

  it("falls back to samples, then to nothing", () => {
    expect(sampleLabel({ samples: 1200 })).toBe("1,200 samples");
    expect(sampleLabel({ samples: 1 })).toBe("1 sample");
    expect(sampleLabel({})).toBeNull();
  });
});

describe("what a claim's title opens", () => {
  const fact = (id: string, receipt: string) => ({ id, receipt }) as Fact;
  const read = new Map([
    ["f:sleep.onset.week.median", fact("f:sleep.onset.week.median", "r:onset-w48")],
    ["f:steps.week.mean", fact("f:steps.week.mean", "r:steps-w48")],
  ]);

  it("names the first fact it cites and that fact's receipt", () => {
    expect(claimEvidence(["f:sleep.onset.week.median", "f:steps.week.mean"], read)).toEqual({ fact: "f:sleep.onset.week.median", receipt: "r:onset-w48" });
    expect(claimEvidence(["r:tool-1", "f:steps.week.mean"], read)).toEqual({ fact: "f:steps.week.mean", receipt: "r:steps-w48" });
  });

  it("still names its fact before the week's facts have been read", () => {
    // The briefing is on the page a moment before its facts. A title pressed in that moment opened a drawer with no fact, which never filled in.
    expect(claimEvidence(["f:sleep.onset.week.median", "f:steps.week.mean"], new Map())).toEqual({ fact: "f:sleep.onset.week.median" });
    expect(claimEvidence(["r:tool-1", "f:steps.week.mean"], new Map())).toEqual({ fact: "f:steps.week.mean" });
  });

  it("takes the first fact that was read when an earlier one was not", () => {
    expect(claimEvidence(["f:gone", "f:steps.week.mean"], read)).toEqual({ fact: "f:steps.week.mean", receipt: "r:steps-w48" });
  });

  it("opens the first receipt when the claim cites no fact, and nothing when it cites nothing", () => {
    expect(claimEvidence(["r:tool-1", "r:tool-2"], read)).toEqual({ receipt: "r:tool-1" });
    expect(claimEvidence([], read)).toEqual({ receipt: undefined });
  });
});
