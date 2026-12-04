import { describe, expect, it } from "vitest";
import { sampleLabel, splitCitations, stripCitations } from "@/app/evidence/text";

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
