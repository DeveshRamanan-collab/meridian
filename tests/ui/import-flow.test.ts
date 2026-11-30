import { afterEach, describe, expect, it } from "vitest";
import type { ChangeGroup } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { isDailyCount, weekSeries, weeksBetween } from "@/app/charts/day-series";
import { windowWords } from "@/app/evidence/text";
import { cellText, orderGroups, readyToPublish } from "@/app/import/review";
import { cancelImport, closeImport, importOpen, importView, looksLikeExport, openImport, openReceipt, receiptShown, resetImportState, retryImport, setDragOver, settleReview, startImport, stateForOutcome } from "@/app/import/state";
import { formatRange } from "@/ui/format";
import { dayStartUtc, parseIsoDate } from "@/util/tz";

const group = (id: string, cls: ChangeGroup["cls"], count: number, ambiguous = false): ChangeGroup => ({
  id,
  cls,
  type: "HKQuantityTypeIdentifierStepCount",
  count,
  range: { start: 0, end: 60 },
  sources: ["Invented Watch"],
  summary: `${count} ${cls}`,
  ambiguous,
});

const exportFile = (name = "export.zip") => new File([new Uint8Array(2048)], name);
const settled = async () => {
  for (let i = 0; i < 400 && importView.value.state === "importing"; i++) await new Promise((r) => setTimeout(r, 5));
};

afterEach(() => resetImportState());

describe("what the import screen shows for each outcome", () => {
  it("maps every outcome to a state of the Portal", () => {
    expect(stateForOutcome("published")).toBe("done");
    expect(stateForOutcome("identical")).toBe("done");
    expect(stateForOutcome("staged_for_review")).toBe("review");
    expect(stateForOutcome("cancelled")).toBe("cancelled");
    expect(stateForOutcome("refused_incomplete")).toBe("failed");
    expect(stateForOutcome("failed")).toBe("failed");
  });

  it("accepts Apple's ZIP and the XML inside it, and nothing else", () => {
    expect(looksLikeExport("export.zip")).toBe(true);
    expect(looksLikeExport("Export 3.ZIP ")).toBe(true);
    expect(looksLikeExport("export.xml")).toBe(true);
    expect(looksLikeExport("holiday.jpg")).toBe(false);
    expect(looksLikeExport("export.zip.part")).toBe(false);
  });
});

describe("an import from start to receipt, on the mock core", () => {
  it("relays progress and ends on the published receipt", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    openImport();
    startImport(exportFile(), core);
    expect(importView.value.state).toBe("importing");
    expect(importView.value.fileName).toBe("export.zip");
    await settled();
    const v = importView.value;
    expect(v.state).toBe("done");
    expect(v.receipt?.outcome).toBe("published");
    expect(v.progress?.phase).toBe("done");
    expect(v.problem).toBeNull();
    // The receipt the screen holds is the one the core lists.
    const listed = await core.ingest.receipts();
    expect(listed.some((r) => r.importId === v.receipt!.importId)).toBe(true);
  });

  it("says so when the same archive is imported twice", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    startImport(exportFile(), core);
    await settled();
    startImport(exportFile(), core);
    await settled();
    expect(importView.value.state).toBe("done");
    expect(importView.value.receipt?.outcome).toBe("identical");
  });

  it("ignores a second file while one is being read", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0.05 });
    startImport(exportFile("first.zip"), core);
    startImport(exportFile("second.zip"), core);
    expect(importView.value.fileName).toBe("first.zip");
    await settled();
    expect(importView.value.receipt?.archiveName).toBe("first.zip");
  });

  it("refuses a file that is not an export without calling the core, and explains why", () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    let called = false;
    const spy = { ...core, ingest: { ...core.ingest, importArchive: () => ((called = true), core.ingest.importArchive({ kind: "path", path: "/x" })) } };
    startImport(exportFile("holiday.jpg"), spy);
    expect(called).toBe(false);
    expect(importView.value.state).toBe("failed");
    expect(importView.value.problem).toMatch(/not a Health export/);
    expect(importView.value.retryable).toBe(false);
    // "Try again" with nothing to retry goes back to the empty Portal.
    retryImport();
    expect(importView.value.state).toBe("idle");
  });

  it("cancels: nothing is published and the screen says cancelled", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0.2 });
    const before = (await core.vault.info()).head;
    startImport(exportFile(), core);
    await new Promise((r) => setTimeout(r, 30));
    cancelImport();
    await settled();
    expect(importView.value.state).toBe("cancelled");
    expect((await core.vault.info()).head).toBe(before);
  });

  it("keeps a running import when the layer is hidden, and clears a finished one", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0.05 });
    openImport();
    startImport(exportFile(), core);
    closeImport();
    expect(importOpen.value).toBe(false);
    expect(importView.value.state).toBe("importing");
    await settled();
    expect(importView.value.state).toBe("done");
    openImport();
    closeImport();
    expect(importView.value.state).toBe("idle");
  });

  it("opens a receipt by id and goes back to idle when a staged import is settled with nothing", () => {
    openReceipt("imp_x");
    expect(importOpen.value).toBe(true);
    expect(receiptShown.value).toBe("imp_x");
    settleReview(null);
    expect(importView.value.state).toBe("idle");
  });

  it("shows the drop state only over an empty Portal", () => {
    setDragOver(true);
    expect(importView.value.state).toBe("over");
    setDragOver(false);
    expect(importView.value.state).toBe("idle");
  });
});

describe("reviewing a staged import on the mock core", () => {
  it("publishes once both waiting groups have an answer, and discards on request", async () => {
    const core = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const staged = (await core.ingest.receipts()).find((r) => r.outcome === "staged_for_review")!;
    const groups = orderGroups(staged.changes);
    const waiting = groups.filter((g) => g.ambiguous);
    expect(waiting.length).toBeGreaterThan(0);
    // The groups that wait come first.
    expect(groups.slice(0, waiting.length).every((g) => g.ambiguous)).toBe(true);
    expect(readyToPublish(groups, {})).toBe(false);
    const answers = Object.fromEntries(waiting.map((g) => [g.id, "keep_previous" as const]));
    expect(readyToPublish(groups, answers)).toBe(true);
    const page = await core.ingest.changeRecords(staged.importId, waiting[0]!.id);
    expect(page.rows.length).toBeGreaterThan(0);
    const after = await core.ingest.decide(
      staged.importId,
      waiting.map((g) => ({ groupId: g.id, decision: "keep_previous" as const })),
    );
    expect(after.outcome).toBe("published");
    settleReview(after);
    expect(importView.value.state).toBe("done");
  });
});

describe("the plain helpers of the review", () => {
  it("orders by class, then by size", () => {
    const out = orderGroups([group("a", "new", 5), group("b", "revision", 1), group("c", "new", 9), group("d", "possible_removal", 2)]);
    expect(out.map((g) => g.id)).toEqual(["d", "b", "c", "a"]);
  });

  it("is ready when nothing waits", () => {
    expect(readyToPublish([group("a", "new", 5)], {})).toBe(true);
    expect(readyToPublish([group("a", "revision", 5, true)], { a: "accept" })).toBe(true);
  });

  it("shows a record cell as text only, cut when long", () => {
    expect(cellText(null)).toBe("");
    expect(cellText(72)).toBe("72");
    expect(cellText("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
    expect(cellText("x".repeat(300))).toHaveLength(118);
    expect(cellText({ a: 1 })).toBe('{"a":1}');
  });
});

describe("words and chart choices that came with the mock core", () => {
  it("writes a comparison window given as two dates in words, and leaves other text alone", () => {
    expect(windowWords("2026-10-26..2026-11-22")).toBe("26 Oct to 22 Nov");
    expect(windowWords("2025-12-08..2026-01-04")).toBe("8 Dec 2025 to 4 Jan 2026");
    expect(windowWords("previous four weeks")).toBe("previous four weeks");
  });

  it("lists the weeks a span of days touches, across a year end", () => {
    expect(weeksBetween("2026-10-26", "2026-11-29")).toEqual(["2026-W44", "2026-W45", "2026-W46", "2026-W47", "2026-W48"]);
    expect(weeksBetween("2026-11-25", "2026-11-25")).toEqual(["2026-W48"]);
    // A span that starts mid-week still ends with the week that holds its last day.
    expect(weeksBetween("2026-11-19", "2026-11-23")).toEqual(["2026-W47", "2026-W48"]);
    expect(weeksBetween("2026-12-21", "2027-01-10")).toEqual(["2026-W52", "2026-W53", "2027-W01"]);
  });

  it("turns the engine's weekly values into one bin per week without adding anything up", () => {
    const range = (w: string) => ({ start: Number(w.slice(-2)) * 1000, end: Number(w.slice(-2)) * 1000 + 700 });
    const s = weekSeries(
      [
        { week: "2026-W46", value: 7, coverage: 1 },
        { week: "2026-W47", value: null, coverage: 0 },
        { week: "2026-W48", value: 4, coverage: 0.5 },
      ],
      { metric: "workout.count", snapshot: "s1", unit: "count", maturity: "exact_arithmetic" },
      range,
    )!;
    expect(Array.from(s.last)).toEqual([7, NaN, 4]);
    expect(Array.from(s.count)).toEqual([1, 0, 1]);
    expect(Array.from(s.starts!)).toEqual([46000, 47000, 48000]);
    expect(s.step).toBe(7 * 86400);
    expect(s.coverage[2]).toBeCloseTo(0.5);
    expect(weekSeries([], { metric: "x", snapshot: "s1", unit: "count", maturity: "calculated" }, range)).toBeNull();
  });

  it("draws counts of recorded events as bars and nothing else", () => {
    expect(isDailyCount({ unit: "count", maturity: "recorded_event" })).toBe(true);
    expect(isDailyCount({ unit: "count", maturity: "device_estimate" })).toBe(false);
    expect(isDailyCount({ unit: "min", maturity: "recorded_event" })).toBe(false);
    expect(isDailyCount(undefined)).toBe(false);
  });

  it("names a whole local day by its date alone", () => {
    const zone = "Australia/Sydney";
    const start = dayStartUtc(zone, parseIsoDate("2026-11-03"));
    const end = dayStartUtc(zone, parseIsoDate("2026-11-04"));
    expect(formatRange({ start, end }, zone)).toBe("Tue 3 Nov");
    expect(formatRange({ start, end: start + 3600 }, zone)).toMatch(/^Tue 3 Nov, /);
  });
});
