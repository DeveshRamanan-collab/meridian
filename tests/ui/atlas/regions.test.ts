import { describe, expect, it } from "vitest";
import { isRegionId, mirrorRegion, regionById, regionGroups, regionIndex, regions } from "@/ui/atlas/regions";
import { coverageNote, directionGlyph, hoverText, regionState, valueText, washOf, type RegionValue } from "@/ui/atlas/values";

describe("atlas region table", () => {
  it("has about forty regions with unique ids and labels", () => {
    expect(regions.length).toBeGreaterThanOrEqual(34);
    expect(regions.length).toBeLessThanOrEqual(44);
    expect(new Set(regions.map((r) => r.id)).size).toBe(regions.length);
    expect(new Set(regions.map((r) => r.label)).size).toBe(regions.length);
    regions.forEach((r, i) => {
      expect(regionById[r.id]).toBe(r);
      expect(regionIndex[r.id]).toBe(i);
    });
  });

  it("names the regions the plan lists", () => {
    for (const id of ["head", "eyes", "neck", "chest", "heart", "lungs", "abdomen", "upperBack", "lowerBack"]) expect(isRegionId(id)).toBe(true);
    for (const part of ["Ear", "Shoulder", "UpperArm", "Forearm", "Wrist", "Hand", "Hip", "Thigh", "Knee", "Shin", "Calf", "Ankle", "Foot"]) {
      expect(isRegionId(`left${part}`)).toBe(true);
      expect(isRegionId(`right${part}`)).toBe(true);
    }
    expect(isRegionId("tail")).toBe(false);
  });

  it("pairs every left region with a right one that differs only in side", () => {
    for (const r of regions) {
      const other = regionById[mirrorRegion(r.id)];
      if (!r.side) {
        expect(other).toBe(r);
        continue;
      }
      expect(other.side).toBe(r.side === "left" ? "right" : "left");
      expect(mirrorRegion(other.id)).toBe(r.id);
      expect(other.group).toBe(r.group);
      expect(other.evidence).toEqual(r.evidence);
      expect(other.families).toEqual(r.families);
      expect(other.label.replace(/^Right/, "Left")).toBe(r.label.replace(/^Right/, "Left"));
    }
  });

  it("gives every region evidence, a family, a metric hint and a known group", () => {
    const groups = new Set(regionGroups.map((g) => g.group));
    for (const r of regions) {
      expect(r.evidence.length, r.id).toBeGreaterThan(0);
      expect(r.families.length, r.id).toBeGreaterThan(0);
      expect(r.metricHints.length, r.id).toBeGreaterThan(0);
      expect(groups.has(r.group)).toBe(true);
    }
    expect(regionById.leftEar.evidence).toEqual(["Headphone audio exposure (iPhone)", "Environmental sound (Apple Watch)", "Audiograms"]);
    expect(regions.filter((r) => r.internal).map((r) => r.id)).toEqual(["heart", "lungs"]);
  });
});

describe("atlas value rules", () => {
  const value = (deviation: number | null, coverage = 1, label?: string, verdict?: RegionValue["verdict"]): RegionValue => ({ deviation, coverage, colorKey: "heart", label, verdict });

  it("treats a missing value or a null deviation as nothing measured, and hatches it", () => {
    for (const v of [undefined, null, value(null)]) {
      expect(regionState(v)).toBe("empty");
      expect(washOf(v)).toMatchObject({ strength: 0, hatched: true });
      expect(valueText(v)).toBe("nothing measured yet");
      expect(coverageNote(v)).toBe("nothing measured");
      expect(directionGlyph(v)).toBe("");
    }
  });

  it("hatches coverage below one half and weakens its wash", () => {
    expect(regionState(value(0.5, 0.49))).toBe("sparse");
    expect(regionState(value(0.5, 0.5))).toBe("measured");
    expect(washOf(value(0.5, 0.3)).hatched).toBe(true);
    expect(washOf(value(0.5, 0.3)).strength).toBeLessThan(washOf(value(0.5, 0.9)).strength);
    expect(coverageNote(value(0.5, 0.3))).toBe("insufficient coverage");
  });

  it("colours a region as worse only when it is handed that verdict", () => {
    expect(washOf(value(0.8))).toMatchObject({ key: "heart", tint: 1, hatched: false });
    expect(washOf(value(-0.8))).toMatchObject({ key: "heart", tint: 1 });
    expect(washOf(value(-0.8, 1, undefined, "better"))).toMatchObject({ key: "heart", tint: 1 });
    expect(washOf(value(0.8, 1, undefined, "worse"))).toMatchObject({ key: "worse", tint: 1 });
    expect(washOf(value(-0.8, 1, undefined, "worse"))).toMatchObject({ key: "worse", tint: 1 });
    expect(washOf(value(0.01)).tint).toBe(0);
    expect(washOf(value(1)).strength).toBeGreaterThan(washOf(value(0.3)).strength);
    expect(washOf(value(5)).strength).toBe(washOf(value(1)).strength);
    expect([directionGlyph(value(0.5)), directionGlyph(value(-0.5)), directionGlyph(value(0))]).toEqual(["▲", "▼", "●"]);
  });

  it("says above or below without a verdict, and better or worse only with one", () => {
    expect(valueText(value(0.5))).toBe("above your normal");
    expect(valueText(value(-0.5))).toBe("below your normal");
    expect(valueText(value(-0.5, 1, undefined, "better"))).toBe("better than your normal");
    expect(valueText(value(0.5, 1, undefined, "worse"))).toBe("worse than your normal");
    expect(valueText(value(0.02, 1, undefined, "worse"))).toBe("about your normal");
  });

  it("writes the hover label the plan gives as its example", () => {
    expect(hoverText(regionById.heart, value(0.4, 1, "resting 52 bpm, 2 below your normal"))).toBe("Heart · resting 52 bpm, 2 below your normal");
    expect(hoverText(regionById.leftEar, value(null))).toBe("Left ear · nothing measured yet");
    expect(hoverText(regionById.abdomen, value(0.2, 0.2, "meals logged on 3 of 7 days"))).toBe("Abdomen · meals logged on 3 of 7 days · insufficient coverage");
  });
});
