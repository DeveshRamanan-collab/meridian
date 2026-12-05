import { describe, expect, it } from "vitest";
import { lowerLabel } from "@/util/format";

describe("labels mid-sentence (NOTES V16)", () => {
  it("lowers ordinary words and keeps names with more than one capital", () => {
    expect(lowerLabel("Resting heart rate")).toBe("resting heart rate");
    expect(lowerLabel("Overnight HRV")).toBe("overnight HRV");
    expect(lowerLabel("Cardio fitness (VO2 max)")).toBe("cardio fitness (VO2 max)");
    expect(lowerLabel("Heart rate variability (SDNN)")).toBe("heart rate variability (SDNN)");
    expect(lowerLabel("REM sleep")).toBe("REM sleep");
    expect(lowerLabel("Steps on iPhone")).toBe("steps on iPhone");
  });
});
