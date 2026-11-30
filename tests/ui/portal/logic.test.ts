import { describe, expect, it } from "vitest";
import type { ChangeGroup } from "@/contracts";
import {
  MB,
  Throughput,
  allocateParticles,
  bytesFraction,
  estimateRemainingSeconds,
  overallFraction,
  particleTarget,
  railPosition,
  railSteps,
  receiptCounts,
  recordsPerParticle,
  remainingLabel,
  reviewHeadline,
} from "@/ui/portal/logic";

const group = (cls: ChangeGroup["cls"], count: number, more: Partial<ChangeGroup> = {}): ChangeGroup => ({
  id: `${cls}-${count}`,
  cls,
  type: "HKQuantityTypeIdentifierStepCount",
  count,
  range: { start: 0, end: 1 },
  sources: [],
  summary: "",
  ambiguous: false,
  ...more,
});

describe("import progress", () => {
  it("has no bytes fraction when the total is unknown", () => {
    expect(bytesFraction({ bytesRead: 10, bytesTotal: null })).toBeNull();
    expect(bytesFraction({ bytesRead: 300 * MB, bytesTotal: 600 * MB })).toBe(0.5);
    expect(bytesFraction({ bytesRead: 900 * MB, bytesTotal: 600 * MB })).toBe(1);
  });

  it("never moves backwards as the phases advance", () => {
    const phases = ["digest", "unzip", "scan", "attachments", "diff", "stage", "derive", "facts", "publish"] as const;
    let last = -1;
    for (const phase of phases) {
      for (const read of [0, 300 * MB, 600 * MB]) {
        const f = overallFraction({ phase, bytesRead: read, bytesTotal: 600 * MB });
        expect(f).toBeGreaterThanOrEqual(last);
        expect(f).toBeLessThanOrEqual(1);
        last = f;
      }
    }
    expect(overallFraction(null)).toBe(0);
  });

  it("marks one step current and the earlier ones done", () => {
    const steps = railSteps("diff");
    expect(steps.filter((s) => s.status === "current")).toHaveLength(1);
    const at = steps.findIndex((s) => s.status === "current");
    expect(steps.slice(0, at).every((s) => s.status === "done")).toBe(true);
    expect(steps.slice(at + 1).every((s) => s.status === "todo")).toBe(true);
    expect(railPosition("diff")).toEqual({ step: at + 1, of: steps.length });
  });
});

describe("time remaining", () => {
  it("refuses to invent a number when nothing is known", () => {
    expect(estimateRemainingSeconds(10, null, 5)).toBeNull();
    expect(estimateRemainingSeconds(10, 100, 0)).toBeNull();
    expect(estimateRemainingSeconds(100, 100, 0)).toBe(0);
    expect(estimateRemainingSeconds(50 * MB, 100 * MB, 10 * MB)).toBe(5);
  });

  it("words the estimate plainly", () => {
    expect(remainingLabel(null)).toBe("Estimating");
    expect(remainingLabel(0.4)).toBe("Less than a second");
    // The number and its unit are joined by a non-breaking space.
    expect(remainingLabel(5.2)).toMatch(/^About 5\ss$/u);
  });

  it("smooths the reading rate from the bytes actually read", () => {
    const t = new Throughput();
    for (let i = 0; i <= 20; i++) t.push(i * 250, i * 25 * MB);
    // 25 MB every quarter second is 100 MB a second.
    expect(t.mbPerSecond).not.toBeNull();
    expect(t.mbPerSecond!).toBeGreaterThan(90);
    expect(t.mbPerSecond!).toBeLessThan(110);
    expect(t.series.length).toBeGreaterThan(0);
    t.reset();
    expect(t.bytesPerSecond).toBeNull();
  });
});

describe("particles", () => {
  it("shares the budget exactly and gives every family at least one", () => {
    const out = allocateParticles({ heart: 412_300, activity: 388_112, mind: 7, body: 1 }, 1000);
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(out.body).toBeGreaterThanOrEqual(1);
    expect(out.heart!).toBeGreaterThan(out.activity!);
  });

  it("does not depend on the order of the families", () => {
    const a = allocateParticles({ heart: 5, sleep: 3, body: 2 }, 7);
    const b = allocateParticles({ body: 2, sleep: 3, heart: 5 }, 7);
    expect(a).toEqual(b);
  });

  it("ignores empty families and an empty budget", () => {
    expect(allocateParticles({ heart: 0, sleep: Number.NaN }, 100)).toEqual({});
    expect(allocateParticles({ heart: 10 }, 0)).toEqual({});
  });

  it("never shows more particles than records", () => {
    expect(particleTarget({ phase: "scan", bytesRead: 600 * MB, bytesTotal: 600 * MB, records: 12 })).toBe(12);
    expect(particleTarget({ phase: "digest", bytesRead: 0, bytesTotal: 600 * MB, records: 0 })).toBe(0);
  });

  it("rounds records per particle to two significant figures", () => {
    expect(recordsPerParticle(1_100_000, 20_000)).toBe(55);
    expect(recordsPerParticle(10, 20)).toBe(1);
    expect(recordsPerParticle(0, 20)).toBeNull();
  });
});

describe("the receipt summary", () => {
  it("tallies records by class and counts what still needs a decision", () => {
    const c = receiptCounts({
      recordsScanned: 1000,
      malformedSkipped: 2,
      changes: [
        group("new", 800),
        group("new", 12),
        group("revision", 14),
        group("possible_removal", 3, { ambiguous: true }),
        group("possible_removal", 5, { ambiguous: true, decision: "accept" }),
        group("unknown_type", 9, { type: "HKNewThing" }),
        group("unknown_type", 4, { type: "HKNewThing" }),
      ],
    });
    expect(c.byClass.new).toBe(812);
    expect(c.byClass.revision).toBe(14);
    expect(c.byClass.possible_removal).toBe(8);
    expect(c.unknownTypes).toBe(1);
    expect(c.needsReview).toBe(1);
    expect(c.malformedSkipped).toBe(2);
  });

  it("words the review headline for one and for many", () => {
    expect(reviewHeadline(1)).toBe("1 difference needs your review");
    expect(reviewHeadline(3)).toBe("3 differences need your review");
  });
});
