/**
 * Tests of the synthetic export generator (tools/generate). Every claim is checked against
 * the rendered bytes by code that shares nothing with the generator: tests/generate/checker.ts
 * (a strict line reader), tests/generate/independent.ts (diff and resolution), the real
 * scanner (src/ingest/scanner.ts) and the zip reader (src/ingest/zip.ts).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanBytes, type ScanResult } from "@/ingest/scanner";
import { memorySource, readZipDirectory, readZipEntryBytes } from "@/ingest/zip";
import { APPLE_DTD } from "../../tools/generate/dtd";
import { buildWorld, generate, preset, renderToBytes, type Generated, type Truth } from "../../tools/generate/index";
import { checkExport, type CheckResult } from "./checker";
import { bruteResolve, diffExports, sydneyDate } from "./independent";

const PROLOG = readFileSync(new URL("../../tools/generate/apple-dtd.txt", import.meta.url), "utf8");
const dec = new TextDecoder();

/* Rendered once per file and shared by the tests below. */
const cache = new Map<string, { g: Generated; text: string; check: CheckResult; scan?: ScanResult }>();
function get(name: string, index: number): { g: Generated; text: string; check: CheckResult } {
  const key = `${name}#${index}`;
  let e = cache.get(key);
  if (!e) {
    const g = generate(name, index);
    const text = dec.decode(g.bytes);
    const skip = new Set((g.truth.file?.malformed ?? []).map((m) => m.line));
    e = { g, text, check: checkExport(text, PROLOG, skip) };
    cache.set(key, e);
  }
  return e;
}
function scan(name: string, index: number): ScanResult {
  const e = get(name, index) as { g: Generated; scan?: ScanResult };
  if (!e.scan) e.scan = scanBytes(e.g.bytes);
  return e.scan;
}

function sha256(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

function byType(records: { type: string }[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const r of records) m[r.type] = (m[r.type] ?? 0) + 1;
  return m;
}

function sorted(m: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of Object.keys(m).sort()) if (m[k]) out[k] = m[k]!;
  return out;
}

const localDateFormats = new Map<string, Intl.DateTimeFormat>();
/** The civil date of an instant on a zone's clock, by the platform's own time zone data. */
function localDate(zone: string, t: number): string {
  let f = localDateFormats.get(zone);
  if (!f) localDateFormats.set(zone, (f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f.format(new Date(t * 1000));
}

function close(a: number, b: number, rel = 1e-9): boolean {
  return Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));
}

const CLEAN = [
  ["tiny", 0],
  ["tiny", 1],
  ["two-exports", 0],
  ["two-exports", 1],
  ["two-exports", 2],
  ["dst", 0],
  ["dst", 1],
] as const;

describe("determinism", () => {
  it("the DTD module is apple-dtd.txt byte for byte", () => {
    expect(APPLE_DTD).toBe(PROLOG);
    expect(PROLOG.endsWith("]>\n")).toBe(true);
  });

  it("renders byte-identical output on every run, and the pinned hash still holds", () => {
    const a = generate("tiny", 1);
    const b = generate("tiny", 1);
    expect(sha256(a.bytes)).toBe(sha256(b.bytes));
    expect(a.files.map((f) => sha256(f.bytes))).toEqual(b.files.map((f) => sha256(f.bytes)));
    expect(JSON.stringify(a.truth)).toBe(JSON.stringify(b.truth));
    // Pinned: change this only on purpose, with a note in docs/synthetic-data.md.
    expect({ bytes: a.bytes.length, sha256: sha256(a.bytes) }).toEqual(PINNED_TINY_1);
  });

  it("gives the same bytes whatever order the days are simulated in", () => {
    const p = preset("tiny");
    const w = buildWorld(p.options);
    for (let d = w.startDay + 3; d >= w.startDay - 1; d--) w.plan(d);
    expect(sha256(renderToBytes(w, p.snapshots, 1).bytes)).toBe(sha256(get("tiny", 1).g.bytes));
  });

  it("does not reshuffle unrelated data when one option changes", () => {
    const p = preset("tiny");
    const off = renderToBytes(buildWorld({ ...p.options, content: { ...p.options.content, bottle: false, scale: false } }), p.snapshots, 1);
    const lines = (t: string): string[] => t.split("\n").filter((l) => l.includes('type="HKQuantityTypeIdentifierHeartRate"') || l.includes("HKCategoryValueSleepAnalysis"));
    const base = lines(get("tiny", 1).text);
    expect(base.length).toBeGreaterThan(50);
    expect(lines(dec.decode(off.bytes))).toEqual(base);
    expect(off.truth.counts.records.byType.HKQuantityTypeIdentifierDietaryWater).toBeUndefined();
  });

  it("changes the data with the seed", () => {
    const other = generate("tiny", 1, { seed: 2 });
    expect(sha256(other.bytes)).not.toBe(sha256(get("tiny", 1).g.bytes));
  });
});

describe("format", () => {
  it.each(CLEAN)("%s snapshot %i passes the strict checker", (name, i) => {
    const { check, g } = get(name, i);
    expect(check.errors).toEqual([]);
    expect(check.closed).toBe(true);
    expect([...check.offsets]).toEqual([g.truth.snapshot.exportDateText.slice(-5)]);
    expect(check.exportDate).toBe(g.truth.snapshot.exportDate);
    expect(check.lines).toBe(g.truth.file!.lines);
    expect(g.bytes.length).toBe(g.truth.file!.bytes);
  });

  it("writes every date with the phone's offset at export time (E1), winter +1000 and summer +1100", () => {
    expect([...get("dst", 0).check.offsets]).toEqual(["+1000"]);
    expect([...get("dst", 1).check.offsets]).toEqual(["+1100"]);
    // The summer export holds April records, written at +1100 although April 6 to 13 was +1000.
    const april = get("dst", 1).check.records.filter((r) => r.start < Date.UTC(2026, 3, 14) / 1000);
    expect(april.length).toBeGreaterThan(500);
  });

  it("writes HRV beat times as 12-hour clock strings in true local time (E4)", () => {
    const { check } = get("dst", 1);
    let winter = 0;
    let summer = 0;
    for (const r of check.records) {
      if (!r.beats.length) continue;
      const m = /^(\d+):(\d\d):(\d\d)\.(\d\d) (am|pm)$/.exec(r.beatTimes[0]!)!;
      const h = (+m[1]! % 12) + (m[5] === "pm" ? 12 : 0);
      const beatSec = h * 3600 + +m[2]! * 60 + +m[3]!;
      // The record's own date is written at +1100; the beats follow the real zone.
      const startLocal11 = (((r.start + 11 * 3600) % 86400) + 86400) % 86400;
      const diff = (((startLocal11 - beatSec) % 86400) + 86400) % 86400;
      if (diff >= 3600 - 5 && diff <= 3600 + 5) winter++;
      else if (diff <= 5) summer++;
      else if (diff >= 86400 - 5) summer++;
    }
    expect(winter).toBeGreaterThan(20);
    expect(summer).toBeGreaterThan(5); // the Tokyo nights are neither, and are excluded
  });

  it("keeps file order grouped by type and never in pure time order", () => {
    const { check } = get("two-exports", 1);
    const starts = check.records.map((r) => r.start);
    let inversions = 0;
    for (let i = 1; i < starts.length; i++) if (starts[i]! < starts[i - 1]!) inversions++;
    expect(inversions).toBeGreaterThan(100);
    // Grouped: each type is one contiguous run.
    const seen = new Set<string>();
    let prev = "";
    for (const r of check.records) {
      if (r.type !== prev) {
        expect(seen.has(r.type), r.type).toBe(false);
        seen.add(r.type);
        prev = r.type;
      }
    }
    // Inside a type, not chronological either.
    const hr = check.records.filter((r) => r.type === "HKQuantityTypeIdentifierStepCount").map((r) => r.start);
    expect(hr.some((t, i) => i > 0 && t < hr[i - 1]!)).toBe(true);
  });

  it("puts a memory address in front of every device string that varies within and between exports (E2)", () => {
    const addrs = (text: string): Map<string, Set<string>> => {
      const m = new Map<string, Set<string>>();
      for (const x of text.matchAll(/device="&lt;&lt;HKDevice: (0x[0-9a-f]+)&gt;(, name:[^"]*)"/g)) {
        let s = m.get(x[2]!);
        if (!s) m.set(x[2]!, (s = new Set()));
        s.add(x[1]!);
      }
      return m;
    };
    const a = addrs(get("tiny", 0).text);
    const b = addrs(get("tiny", 1).text);
    for (const [tail, set] of a) {
      if (set.size === 1) continue;
      expect(set.size).toBeGreaterThanOrEqual(2);
      expect(set.size).toBeLessThanOrEqual(5);
      const other = b.get(tail);
      if (other) for (const x of set) expect(other.has(x)).toBe(false);
    }
    expect([...a.values()].some((s) => s.size >= 3)).toBe(true);
  });

  it("uses typographic source names with a raw multi-byte apostrophe and no-break space", () => {
    const { g } = get("tiny", 1);
    expect(g.truth.sourcePriority[0]).toBe("Alex’s Apple\u00a0Watch");
    expect(g.truth.sourcePriority[1]).toBe("Alex’s iPhone");
    expect(get("tiny", 1).text).toContain('sourceName="Sip &amp; Track"');
    expect(get("tiny", 1).text).toContain("&apos;");
  });
});

describe("ground truth matches the bytes", () => {
  it.each(CLEAN)("%s snapshot %i: counts equal the independent checker's", (name, i) => {
    const { check, g } = get(name, i);
    const c = g.truth.counts;
    expect(sorted(check.elements)).toEqual(sorted(c.elements));
    expect(sorted(check.topLevel)).toEqual(c.topLevel.byType);
    expect(sorted(byType(check.records))).toEqual(c.records.byType);
    expect(sorted(check.nestedRecords)).toEqual(c.nestedRecords.byType);
    const bySource: Record<string, number> = {};
    for (const r of check.records) bySource[r.source] = (bySource[r.source] ?? 0) + 1;
    expect(sorted(bySource)).toEqual(c.recordsBySource);
  });

  it.each(CLEAN)("%s snapshot %i scans back with the real scanner to the truth", (name, i) => {
    const s = scan(name, i);
    const t = get(name, i).g.truth;
    expect(s.stats.malformed).toBe(0);
    expect(s.stats.closed).toBe(true);
    expect(s.stats.records).toBe(t.counts.records.total);
    const types: Record<string, number> = {};
    for (let k = 0; k < s.records.n; k++) {
      const id = s.records.strings.get(s.records.type[k]!);
      types[id] = (types[id] ?? 0) + 1;
    }
    expect(sorted(types)).toEqual(t.counts.records.byType);
    const tags: Record<string, number> = { ExportDate: 1, Me: 1 };
    for (const [k, n] of Object.entries(t.counts.topLevel.byType)) tags[k.split(":")[0]!] = (tags[k.split(":")[0]!] ?? 0) + n;
    expect(sorted(s.stats.elementsByTag)).toEqual(sorted(tags));
    expect(s.header.exportDate).toBe(t.snapshot.exportDate);
    expect(s.header.exportOffsetMinutes).toBe(t.snapshot.offset / 60);
    expect(Object.keys(s.stats.offsets)).toEqual([String(t.snapshot.offset / 60)]);
    expect(s.header.me.HKCharacteristicTypeIdentifierDateOfBirth).toBe("1990-01-01");
  });

  it("the reference resolution rule matches a second-by-second implementation (tiny)", () => {
    const { check, g } = get("tiny", 1);
    const metrics = [
      ["steps", "HKQuantityTypeIdentifierStepCount"],
      ["distance", "HKQuantityTypeIdentifierDistanceWalkingRunning"],
      ["flights", "HKQuantityTypeIdentifierFlightsClimbed"],
      ["activeEnergy", "HKQuantityTypeIdentifierActiveEnergyBurned"],
      ["exerciseMinutes", "HKQuantityTypeIdentifierAppleExerciseTime"],
      ["basalEnergy", "HKQuantityTypeIdentifierBasalEnergyBurned"],
    ] as const;
    let compared = 0;
    for (const [name, type] of metrics) {
      const brute = bruteResolve(check.records, type);
      for (const day of g.truth.days) {
        const want = day[name];
        const got = brute.get(day.date) ?? { resolved: 0, bySource: {} };
        expect(close(want.resolved, got.resolved), `${name} ${day.date}: ${want.resolved} vs ${got.resolved}`).toBe(true);
        expect(Object.keys(want.bySource).sort()).toEqual(Object.keys(got.bySource).sort());
        for (const [src, v] of Object.entries(want.bySource)) expect(close(v, got.bySource[src]!), `${name} ${day.date} ${src}`).toBe(true);
        compared++;
      }
    }
    expect(compared).toBe(18);
    // Overlap is real: the raw sum over sources exceeds the resolved total.
    const d = g.truth.days[1]!;
    const raw = Object.values(d.steps.bySource).reduce((a, b) => a + b, 0);
    expect(raw).toBeGreaterThan(d.steps.resolved * 1.3);
  });

  it("ActivitySummary holds the resolved active energy, exercise minutes and stand hours", () => {
    for (const [name, i] of [["tiny", 1], ["two-exports", 1]] as const) {
      const { check, g } = get(name, i);
      const sums = check.others.filter((e) => e.tag === "ActivitySummary");
      expect(sums.length).toBe(g.truth.days.length);
      for (const s of sums) {
        const day = g.truth.days.find((d) => d.date === s.attrs.dateComponents)!;
        expect(+s.attrs.activeEnergyBurned!).toBe(day.activitySummary!.activeEnergy);
        expect(close(+s.attrs.activeEnergyBurned!, day.activeEnergy.resolved, 1e-5)).toBe(true);
        expect(+s.attrs.appleExerciseTime!).toBe(Math.round(day.exerciseMinutes.resolved));
        expect(+s.attrs.appleStandHours!).toBe(day.standHours);
        expect(s.attrs.activeEnergyBurnedUnit).toBe(g.truth.snapshot.units.energy);
      }
    }
  });

  it("day truth agrees with the records: sleep, HRV, body mass", () => {
    const { check, g } = get("two-exports", 1);
    for (const day of g.truth.days) {
      if (day.sleep && day.sleep.source.includes("Watch")) {
        const iv = check.records.filter((x) => x.type === "HKCategoryTypeIdentifierSleepAnalysis" && x.source === day.sleep!.source && x.start >= day.sleep!.bed && x.end <= day.sleep!.wake);
        const secs = iv.reduce((a, x) => a + (x.end - x.start), 0);
        expect(secs).toBe(day.sleep.wake - day.sleep.bed);
        expect(iv.length).toBe(day.sleep.intervals);
        expect(day.sleep.intervals).toBeGreaterThanOrEqual(8);
      }
      for (const m of day.bodyMass) expect(m).toBeGreaterThan(60);
    }
    const nights = g.truth.days.filter((d) => d.hrvNightMedian !== null);
    expect(nights.length).toBeGreaterThan(50);
  });
});

describe("once-a-day records and night medians", () => {
  const DAILY: [string, "restingHeartRate" | "walkingHeartRate"][] = [
    ["HKQuantityTypeIdentifierRestingHeartRate", "restingHeartRate"],
    ["HKQuantityTypeIdentifierWalkingHeartRateAverage", "walkingHeartRate"],
  ];
  // Trips to Auckland (fortnight) and Tokyo (dst), and two months at home (two-exports).
  it.each([
    ["fortnight", 0],
    ["dst", 1],
    ["two-exports", 2],
  ] as const)("%s %i: every once-a-day record ends on its truth date in that day's zone", (name, i) => {
    const { check, g } = get(name, i);
    const byDate = new Map(g.truth.days.map((d) => [d.date, d]));
    const zones = [...new Set(g.truth.days.map((d) => d.zone))];
    for (const [type, field] of DAILY) {
      const records = check.records.filter((r) => r.type === type);
      const seen = new Set<string>();
      for (const r of records) {
        // The days whose own clock shows the record's end on that day's date.
        const owners = zones.map((z) => localDate(z, r.end)).filter((date, k) => byDate.get(date)?.zone === zones[k]);
        expect(owners, `${type} ending ${r.end}`).toHaveLength(1);
        const day = byDate.get(owners[0]!)!;
        expect(day[field], `${field} on ${day.date}`).toBe(+r.value);
        expect(seen.has(day.date), `two ${type} records on ${day.date}`).toBe(false);
        seen.add(day.date);
      }
      // And no truth day claims a value that no record carries.
      expect(g.truth.days.filter((d) => d[field] !== null).map((d) => d.date).sort()).toEqual([...seen].sort());
    }
    if (name === "fortnight") {
      // The trip to Auckland runs from 28 March to 1 April; both flight days have no summaries.
      const rhr = Object.fromEntries(g.truth.days.map((d) => [d.date, d.restingHeartRate]));
      expect(rhr["2026-03-28"]).toBeNull();
      expect(rhr["2026-04-01"]).toBeNull();
      expect(byDate.get("2026-03-29")!.zone).toBe("Pacific/Auckland");
      expect(rhr["2026-03-29"]).not.toBeNull();
    }
  });

  it.each([
    ["fortnight", 0],
    ["two-exports", 1],
  ] as const)("%s %i: night HRV and respiratory rate are medians of samples between sleep onset and final wake", (name, i) => {
    const { check, g } = get(name, i);
    const med = (v: number[]): number | null => {
      if (!v.length) return null;
      const s = [...v].sort((a, b) => a - b);
      const n = s.length;
      return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
    };
    const asleep = new Set(["HKCategoryValueSleepAnalysisAsleepCore", "HKCategoryValueSleepAnalysisAsleepDeep", "HKCategoryValueSleepAnalysisAsleepREM", "HKCategoryValueSleepAnalysisAsleepUnspecified"]);
    const ofType = (type: string): typeof check.records => check.records.filter((r) => r.type === type);
    const sleepRecords = ofType("HKCategoryTypeIdentifierSleepAnalysis");
    const hrvRecords = ofType("HKQuantityTypeIdentifierHeartRateVariabilitySDNN");
    const respRecords = ofType("HKQuantityTypeIdentifierRespiratoryRate");
    let nights = 0;
    for (const day of g.truth.days) {
      const sl = day.sleep;
      if (!sl || !sl.source.includes("Watch")) continue;
      // Onset and final wake from the stage records themselves.
      const stages = sleepRecords.filter((r) => r.source === sl.source && r.start >= sl.bed && r.end <= sl.wake && asleep.has(r.value));
      const onset = Math.min(...stages.map((r) => r.start));
      const wake = Math.max(...stages.map((r) => r.end));
      expect([sl.onset, sl.finalWake]).toEqual([onset, wake]);
      const inside = (records: typeof check.records): number[] => records.filter((r) => r.start >= onset && r.start <= wake).map((r) => +r.value);
      const hrv = inside(hrvRecords);
      const resp = inside(respRecords);
      expect(day.hrvNightMedian, `HRV on ${day.date}`).toBe(med(hrv));
      expect(day.hrvNightCount).toBe(hrv.length);
      expect(day.respiratoryRateNight, `respiratory rate on ${day.date}`).toBe(med(resp));
      if (resp.length) nights++;
    }
    expect(nights).toBeGreaterThan(10);
  });
});

describe("snapshots and reconciliation", () => {
  const pairs = [
    ["tiny", 1],
    ["two-exports", 1],
    ["two-exports", 2],
    ["dst", 1],
  ] as const;
  it.each(pairs)("%s: snapshot %i minus the previous equals the truth's reconciliation", (name, i) => {
    const t = get(name, i).g.truth;
    const prev = preset(name).snapshots[i]!.previous!;
    const d = diffExports(get(name, prev).check, get(name, i).check);
    const r = t.reconciliation!;
    expect(r).not.toBeNull();
    expect(sorted(d.added)).toEqual(r.added.byType);
    expect(sorted(d.late)).toEqual(r.late.byType);
    expect(sorted(d.revised)).toEqual(r.revised.byType);
    expect(sorted(d.removed)).toEqual(r.removed.byType);
    expect(sorted(d.unitChanged)).toEqual(r.unitChanged.byType);
    expect(sorted(d.renamed)).toEqual(r.renamed.byType);
    expect(d.unchanged).toBe(r.unchanged);
    expect(d.routePathChanged).toBe(r.routePathChanged);
  });

  it("two-exports week 9 plants every reconciliation case", () => {
    const t = get("two-exports", 1).g.truth;
    const r = t.reconciliation!;
    const p = t.planted;
    expect(r.late.planted).toBeGreaterThan(100);
    expect(r.late.planted).toBe(p.lateSync[0]!.records.total);
    expect(p.lateSync[0]!.visible).toBe(true);
    expect(p.lateSync[1]!.visible).toBe(false);
    expect(r.revised.byType["Record:HKCategoryTypeIdentifierSleepAnalysis"]).toBe(p.sleepCorrections[0]!.after.length);
    expect(p.sleepCorrections[1]!.before.length).toBeGreaterThan(8);
    expect(r.revised.byType["Record:HKQuantityTypeIdentifierBodyMass"]).toBe(1);
    expect(p.weightCorrection!.applied).toBe(true);
    expect(Number(p.weightCorrection!.before.value) - Number(p.weightCorrection!.after.value)).toBeCloseTo(2.4, 5);
    expect(r.removed.byType["Record:HKQuantityTypeIdentifierStepCount"]).toBe(p.removedSource!.records.total);
    expect(p.removedSource!.records.total).toBeGreaterThan(50);
    expect(r.removed.total).toBe(p.removedSource!.records.total + p.sleepCorrections[1]!.before.length);
    expect(r.unitChanged.byType["Record:HKQuantityTypeIdentifierActiveEnergyBurned"]).toBeGreaterThan(1000);
    expect(r.unitChanged.byType["Record:HKQuantityTypeIdentifierBasalEnergyBurned"]).toBeGreaterThan(1000);
    expect(r.routePathChanged).toBeGreaterThan(3); // the offset went from +1000 to +1100
    expect(t.snapshot.offset).toBe(39600);
    const after = t.planted.softwareUpdates.filter((u) => u.device === "watch" && u.at > get("two-exports", 0).g.truth.snapshot.exportDate);
    expect(after.length).toBeGreaterThanOrEqual(1);
  });

  it("two-exports week 10 carries the iPhone rename on every record it ever wrote (E9)", () => {
    const t = get("two-exports", 2).g.truth;
    const r = t.reconciliation!;
    const before = get("two-exports", 1).g.truth.counts.recordsBySource["Alex’s iPhone"]!;
    expect(before).toBeGreaterThan(1000);
    expect(r.renamed.total).toBe(before);
    expect(t.counts.recordsBySource["Alex’s iPhone"]).toBeUndefined();
    expect(t.counts.recordsBySource["Alex’s iPhone 17 Pro"]).toBeGreaterThan(before);
    expect(t.sourcePriority[1]).toBe("Alex’s iPhone 17 Pro");
    expect(r.unitChanged.total).toBe(0);
  });

  it("records after a software update carry the new version; old records keep theirs; a new Watch overlaps the old one", () => {
    const { check, g } = get("two-exports", 1);
    const upd = g.truth.planted.softwareUpdates.filter((u) => u.device === "watch").at(-1)!;
    const watch = check.records.filter((r) => r.source === "Alex’s Apple\u00a0Watch" && r.device);
    const versions = new Set(watch.map((r) => r.version));
    expect(versions.size).toBeGreaterThanOrEqual(2);
    for (const r of watch) {
      if (r.creation < upd.at - 1800) expect(r.version).not.toBe(upd.version);
      if (r.creation > upd.at + 1800) expect(r.version).toBe(upd.version);
      expect(r.device).toContain(`software:${r.version},`);
    }
    const dc = g.truth.planted.deviceChange!;
    const hw = (r: (typeof watch)[number]): string => /hardware:(.+?), software:/.exec(r.device)![1]!;
    const during = watch.filter((r) => r.start >= dc.at && r.start < dc.overlapEnds);
    expect(new Set(during.map(hw))).toEqual(new Set([dc.oldHardware, dc.newHardware]));
    expect(watch.filter((r) => r.start > dc.overlapEnds + 86400).every((r) => hw(r) === dc.newHardware)).toBe(true);
  });
});

describe("time cases", () => {
  it("both 2026 Sydney daylight-saving days have 25 and 23 hours of records", () => {
    const t = get("dst", 1).g.truth;
    expect(t.planted.daylightSaving.map((x) => [x.date, x.hours])).toEqual([
      ["2026-04-05", 25],
      ["2026-10-04", 23],
    ]);
    const { check } = get("dst", 1);
    for (const [date, hours] of [["2026-04-05", 25], ["2026-10-04", 23]] as const) {
      const day = t.days.find((d) => d.date === date)!;
      expect(day.hours).toBe(hours);
      const midnight = Math.min(...check.records.filter((r) => sydneyDate(r.start) === date).map((r) => r.start)) - 86400;
      let start = midnight;
      while (sydneyDate(start) !== date) start += 60;
      let end = start + 20 * 3600;
      while (sydneyDate(end) === date) end += 60;
      expect((end - start) / 3600).toBe(hours);
      const touched = new Set<number>();
      for (const r of check.records) {
        const a = Math.max(r.start, start);
        const b = Math.min(Math.max(r.end, r.start + 1), end);
        for (let h = Math.floor((a - start) / 3600); h * 3600 + start < b; h++) touched.add(h);
      }
      expect(touched.size).toBe(hours);
    }
  });

  it("a trip to Tokyo moves sleep onto the destination clock; file offsets do not change", () => {
    const { check, g } = get("dst", 1);
    const tokyo = check.records.filter((r) => r.type === "HKCategoryTypeIdentifierSleepAnalysis" && r.metadata.some(([k, v]) => k === "HKTimeZone" && v === "Asia/Tokyo"));
    expect(tokyo.length).toBeGreaterThan(20);
    const trip = g.truth.planted.trip!;
    for (const r of tokyo) expect(r.start >= trip.arrives && r.end <= trip.returnDeparts).toBe(true);
    const nights = g.truth.days.filter((d) => d.sleep?.timeZone === "Asia/Tokyo");
    expect(nights.length).toBeGreaterThanOrEqual(3);
    for (const n of nights) {
      const bedTokyo = (((n.sleep!.bed + 9 * 3600) % 86400) + 86400) % 86400 / 3600;
      expect(bedTokyo > 21 || bedTokyo < 3).toBe(true);
    }
    expect([...check.offsets]).toEqual(["+1100"]);
  });

  it("plants a nap after midnight, records exactly on local midnight and sleep across midnight", () => {
    const t = get("two-exports", 1).g.truth;
    const nap = t.planted.napAfterMidnight!;
    const day = t.days.find((d) => d.date === nap.date)!;
    expect(day.naps.some((n) => n.afterMidnight && sydneyDate(n.start) === nap.date && n.end < day.sleep!.bed)).toBe(true);
    expect(t.planted.midnightRecords.length).toBeGreaterThanOrEqual(2);
    for (const r of t.planted.midnightRecords) {
      const onMidnight = [r.startDate, r.endDate].some((x) => sydneyDate(x) !== sydneyDate(x - 1));
      expect(onMidnight).toBe(true);
    }
    expect(t.days.filter((d) => d.flags.includes("sleep-over-midnight")).length).toBeGreaterThan(40);
    expect(t.planted.lateNights.length).toBeGreaterThan(2);
  });
});

describe("content", () => {
  it("writes every record nested in a Workout or Correlation at top level too (E3)", () => {
    const { check, g } = get("two-exports", 1);
    expect(g.truth.counts.nestedRecords.total).toBeGreaterThan(10);
    const top = new Set(check.records.map((r) => `${r.type}|${r.start}|${r.end}|${r.value}`));
    const re = /<Record type="([^"]+)"[^>]*startDate="([^"]+)" endDate="([^"]+)" value="([^"]+)"\/>/;
    for (const e of check.others) {
      if (e.tag !== "Workout" && e.tag !== "Correlation") continue;
      for (const m of e.canonical.matchAll(/<Record type="([^"]+)"[^>]*?startDate="(\d+)" endDate="(\d+)" value="([^"]+)">/g)) {
        expect(top.has(`${m[1]}|${m[2]}|${m[3]}|${m[4]}`), m[0]).toBe(true);
      }
    }
    void re;
  });

  it("keeps legitimately identical readings twice", () => {
    const { check, g } = get("two-exports", 1);
    expect(g.truth.planted.duplicates.length).toBe(3);
    for (const d of g.truth.planted.duplicates) {
      const n = check.records.filter((r) => r.type === d.type && r.start === d.startDate && r.end === d.endDate && r.value === d.value && r.source === d.source).length;
      expect(n).toBe(2);
    }
  });

  it("includes the unknown record types and the unknown element", () => {
    const t = get("two-exports", 1).g.truth;
    expect(t.planted.unknownTypes.length).toBe(2);
    for (const u of t.planted.unknownTypes) expect(t.counts.records.byType[u]).toBeGreaterThan(0);
    expect(t.planted.unknownElements).toEqual(["MedicationDoseEvent"]);
  });

  it("writes workouts of several kinds with routes, one course run repeatedly", () => {
    const { g } = get("two-exports", 1);
    const kinds = Object.keys(g.truth.counts.workouts.byType);
    for (const k of ["Running", "Walking", "TraditionalStrengthTraining", "Tennis", "Cycling", "Swimming"]) expect(kinds).toContain(`HKWorkoutActivityType${k}`);
    expect(g.truth.planted.repeatedRoute!.workouts).toBeGreaterThan(3);
    const routes = g.files.filter((f) => f.path.startsWith("workout-routes/"));
    expect(routes.length).toBe(g.truth.counts.attachments.routes);
    const gpx = dec.decode(routes[0]!.bytes);
    expect(gpx).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\n<gpx version="1\.1"/);
    expect(gpx).toMatch(/<trkpt lon="[\d.-]+" lat="[\d.-]+"><ele>[\d.-]+<\/ele><time>\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/time><extensions><speed>/);
    const legacy = g.truth.days.flatMap((d) => d.workouts).filter((w) => w.legacyAttributes);
    expect(legacy.length).toBeGreaterThan(0);
    const paths = new Set(get("two-exports", 1).check.others.flatMap((e) => e.paths));
    for (const r of routes) expect(paths.has(`/${r.path}`)).toBe(true);
  });

  it("writes ECG CSVs (with the _1 suffix), an audiogram and clinical records with FHIR files", () => {
    const { g, check } = get("two-exports", 1);
    const ecg = g.files.filter((f) => f.path.startsWith("electrocardiograms/"));
    expect(ecg.length).toBe(3);
    expect(ecg.some((f) => /_1\.csv$/.test(f.path))).toBe(true);
    const csv = dec.decode(ecg[0]!.bytes).split("\n");
    expect(csv.slice(0, 13)).toEqual([
      "Name,Alex Example",
      'Date of Birth,"1 Jan 1990"',
      expect.stringMatching(/^Recorded Date,\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \+1[01]00$/),
      expect.stringMatching(/^Classification,/),
      "Symptoms,",
      "Software Version,2",
      expect.stringMatching(/^Device,"Watch/),
      "Sample Rate,512 hertz",
      "",
      "",
      "Lead,Lead I",
      "Unit,µV",
      "",
    ]);
    expect(csv.length).toBe(13 + 15360 + 1);
    expect(check.others.filter((e) => e.tag === "Audiogram").length).toBe(1);
    const clin = check.others.filter((e) => e.tag === "ClinicalRecord");
    expect(clin.length).toBeGreaterThanOrEqual(3);
    for (const c of clin) {
      const f = g.files.find((x) => `/${x.path}` === c.attrs.resourceFilePath)!;
      const obs = JSON.parse(dec.decode(f.bytes));
      expect(obs.resourceType).toBe("Observation");
      expect(obs.valueQuantity.value).toBeGreaterThan(0);
    }
  });

  it("writes blood pressure correlations, symptoms with severities, and mindful sessions", () => {
    const t = get("two-exports", 1).g.truth.counts;
    expect(t.topLevel.byType["Correlation:HKCorrelationTypeIdentifierBloodPressure"]).toBeGreaterThan(5);
    expect(t.records.byType.HKQuantityTypeIdentifierBloodPressureSystolic).toBe(t.topLevel.byType["Correlation:HKCorrelationTypeIdentifierBloodPressure"]);
    expect(t.records.byType.HKCategoryTypeIdentifierFatigue).toBeGreaterThan(0);
    expect(t.records.byType.HKCategoryTypeIdentifierMindfulSession).toBeGreaterThan(5);
    expect(t.records.byType.HKQuantityTypeIdentifierVO2Max).toBeGreaterThan(3);
  });
});

describe("bad input", () => {
  it("malformed elements are skipped and counted by the scanner exactly as the truth says", () => {
    const { g } = get("bad-input", 0);
    const m = g.truth.planted.malformed;
    expect(m.map((x) => x.kind).sort()).toEqual(["bad-date", "bad-date", "missing-attribute", "missing-attribute", "non-numeric-value", "non-numeric-value", "stray-lt", "stray-lt", "unterminated-attribute", "unterminated-attribute"]);
    const s = scan("bad-input", 0);
    // every planted problem but the readable non-numeric value is skipped and counted (a stray
    // "<" loses no element, but it is still something the scanner skipped, NOTES.md S8)
    expect(s.stats.malformed).toBe(m.filter((x) => !x.recordKept).length);
    expect(m.filter((x) => !x.recordKept && !x.elementLost).map((x) => x.kind)).toEqual(["stray-lt", "stray-lt"]);
    expect(s.stats.records).toBe(g.truth.counts.records.total + m.filter((x) => x.recordKept).length);
    expect(s.stats.closed).toBe(true);
    // Every malformed line is where the truth says it is.
    const text = get("bad-input", 0).text;
    const lines = text.split("\n");
    for (const f of g.truth.file!.malformed) {
      const planted = m.find((x) => x.text.startsWith(lines[f.line - 1]!))!;
      expect(planted, `line ${f.line}`).toBeDefined();
      expect(dec.decode(g.bytes.subarray(f.byteOffset, f.byteOffset + 20))).toBe(planted.text.slice(0, 20));
    }
    expect(get("bad-input", 0).check.errors).toEqual([]);
  });

  it("a truncated export.xml ends mid-element without a closing tag", () => {
    const { g } = get("bad-input", 1);
    const s = scan("bad-input", 1);
    expect(s.stats.closed).toBe(false);
    expect(s.stats.truncated).toBe(true);
    expect(s.stats.records).toBe(g.truth.counts.records.total);
    expect(g.truth.file!.truncated!.byType).toEqual(g.truth.counts.records.byType);
    const full = get("tiny", 1).g.truth.counts.records.total;
    expect(g.truth.counts.records.total).toBeGreaterThan(full * 0.55);
    expect(g.truth.counts.records.total).toBeLessThan(full * 0.65);
    expect(get("bad-input", 1).text.trimEnd().endsWith(">")).toBe(false);
  });

  it("a corrupted zip fails its checks; a truncated zip has no readable directory", async () => {
    const bad = generate("bad-input", 2, { format: "zip" });
    expect(bad.truth.archive!.corrupted).not.toBeNull();
    const src = memorySource(bad.bytes);
    const entries = await readZipDirectory(src);
    const xml = entries.find((e) => e.name === "apple_health_export/export.xml")!;
    await expect(readZipEntryBytes(src, xml, 1 << 30)).rejects.toThrow();
    const cut = generate("bad-input", 3, { format: "zip" });
    expect(cut.bytes.length).toBe(cut.truth.archive!.truncated!.keptBytes);
    await expect(readZipDirectory(memorySource(cut.bytes))).rejects.toThrow();
  });
});

describe("zip output", () => {
  it("lays the archive out like Apple's, with data descriptors on every entry (E8)", async () => {
    const z = generate("tiny", 1, { format: "zip" });
    const src = memorySource(z.bytes);
    const entries = await readZipDirectory(src);
    expect(entries.map((e) => e.name)).toEqual(["apple_health_export/export.xml", "apple_health_export/electrocardiograms/ecg_2026-06-02.csv"]);
    for (const e of entries) {
      expect(e.flags & 0x8).toBe(0x8);
      expect(e.method).toBe(8);
    }
    const local = new DataView(z.bytes.buffer, z.bytes.byteOffset, 30);
    expect(local.getUint32(14, true)).toBe(0); // no CRC or sizes in the local header
    const xml = await readZipEntryBytes(src, entries[0]!, 1 << 30);
    expect(sha256(xml)).toBe(sha256(get("tiny", 1).g.bytes));
  });

  it("opens with unzip -t", () => {
    let has = true;
    try {
      execFileSync("unzip", ["-v"], { stdio: "ignore" });
    } catch {
      has = false;
    }
    if (!has) return;
    const dir = mkdtempSync(join(tmpdir(), "meridian-gen-"));
    try {
      const path = join(dir, "export.zip");
      writeFileSync(path, generate("tiny", 1, { format: "zip", archive: { cdaFillerBytes: 50_000 } }).bytes);
      const out = execFileSync("unzip", ["-t", path], { encoding: "utf8" });
      expect(out).toContain("No errors detected");
      expect(out).toContain("apple_health_export/export_cda.xml");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("planted patterns", () => {
  const stats = (t: Truth) => {
    const days = t.days.filter((d) => d.sleep && d.restingHeartRate !== null);
    const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
    const rhrDay = t.planted.patterns.rhrChange ? (t.planted.patterns.rhrChange as { day: number }).day : 120;
    const before = days.filter((d) => d.day < rhrDay).map((d) => d.restingHeartRate!);
    const after = days.filter((d) => d.day >= rhrDay).map((d) => d.restingHeartRate!);
    const alcoholDays = new Set(t.logs.filter((l) => l.name === "alcohol").map((l) => sydneyDate(l.time)));
    const prevDate = (date: string): string => sydneyDate(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 1000 - 12 * 3600);
    const hrvAfter = days.filter((d) => d.hrvNightMedian !== null && alcoholDays.has(prevDate(d.date))).map((d) => d.hrvNightMedian!);
    const hrvOther = days.filter((d) => d.hrvNightMedian !== null && !alcoholDays.has(prevDate(d.date))).map((d) => d.hrvNightMedian!);
    const fog = t.logs.filter((l) => l.name === "fog");
    const sleepOf = new Map(t.days.map((d) => [d.date, d.sleep ? (d.sleep.wake - d.sleep.bed) / 3600 : 8]));
    const highShort = fog.filter((f) => (sleepOf.get(sydneyDate(f.time)) ?? 8) < 6);
    const highLong = fog.filter((f) => (sleepOf.get(sydneyDate(f.time)) ?? 8) >= 6);
    const pHigh = (v: typeof fog): number => v.filter((f) => f.value >= 5).length / v.length;
    return { rhrStep: mean(after) - mean(before), alcohol: mean(hrvAfter) - mean(hrvOther), fogShort: pHigh(highShort), fogLong: pHigh(highLong), nShort: highShort.length };
  };

  it("the patterns preset holds each planted effect; the null preset holds none", () => {
    const p = generate("patterns", 0, { files: false }).truth;
    const n = generate("null", 0, { files: false }).truth;
    expect(p.days.length).toBe(220);
    const sp = stats(p);
    const sn = stats(n);
    expect(sp.rhrStep).toBeGreaterThan(3);
    expect(sp.rhrStep).toBeLessThan(5);
    expect(Math.abs(sn.rhrStep)).toBeLessThan(1);
    expect(sp.alcohol).toBeLessThan(-4);
    expect(Math.abs(sn.alcohol)).toBeLessThan(2.5);
    expect(sp.nShort).toBeGreaterThan(10);
    expect(sp.fogShort).toBeGreaterThan(0.55);
    expect(sp.fogLong).toBeLessThan(0.25);
    expect(Math.abs(sn.fogShort - sn.fogLong)).toBeLessThan(0.3);
    // Recording bias: bad days are logged far more often than good ones.
    const moods = p.logs.filter((l) => l.name === "mood");
    expect(moods.filter((m) => m.value <= 3).length / moods.length).toBeGreaterThan(0.3);
    expect(Object.keys(p.planted.patterns).sort()).toEqual(["alcoholHrv", "fog", "lag2", "recordingBias", "reversal", "rhrChange"]);
    expect(n.planted.patterns).toEqual({});
  });
});

/* Updated deliberately when the generator's output changes. */
const PINNED_TINY_1 = { bytes: 633383, sha256: "f28139464bdf8726aaba87853c4c746f9aee634a03dcb8d8e9fd25c96543ba8b" };
