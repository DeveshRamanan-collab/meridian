/**
 * F1 acceptance tests (PLAN.md section 30, F1 "Prove the weekly loop"), run against the real core
 * through its contract (`MeridianCore`), on synthetic exports whose answer key (`truth`) the
 * generator writes alongside them. The interface thread checks the same flows on screen.
 *
 * Where the contract does not reach (what the vault stores on disk) a test opens the same files
 * with the store's own reader, read-only. Test 11 compares ten days against Devesh's own Health
 * app, so it is checked by hand on his real export, which never enters the tests (NOTES D17).
 */
import { describe, expect, it } from "vitest";
import type { Fact, ImportReceipt, IsoWeek, MeridianCore, SleepStage, SnapshotId } from "@/contracts";
import { MemoryFs, type VaultFs } from "@/store/fs";
import { decodeRecordBucket } from "@/store/codec";
import { parseKey } from "@/store/manifest";
import { Vault } from "@/store/vault";
import { openMeridian, type CoreOptions } from "@/workers/core/meridian";
import { buildWorld, generate, preset, renderToBytes, type Generated, type SnapshotSpec } from "../../tools/generate/index";
import { StoppingFs } from "../helpers/stopping-fs";

type Core = Awaited<ReturnType<typeof openMeridian>>;
const ZONE = "Australia/Sydney";

const made = new Map<string, Generated>();
function gen(name: string, index: number, seed = 1): Generated {
  const key = `${name}/${index}/${seed}`;
  let g = made.get(key);
  if (!g) made.set(key, (g = generate(name, index, { format: "zip", seed })));
  return g;
}

/** Exports of a preset's world with only some of its planted events, on a custom schedule. */
function custom(name: string, events: Record<string, unknown>, snapshots: SnapshotSpec[], seed = 1): Generated[] {
  const p = preset(name, seed);
  const world = buildWorld({ ...p.options, events } as never);
  return snapshots.map((_, i) => renderToBytes(world, snapshots, i, { format: "zip" }));
}

interface Clock {
  now: number;
}

async function open(fs: VaultFs, clock: Clock, extra: Partial<CoreOptions> = {}): Promise<Core> {
  return openMeridian({ fs, now: () => clock.now, zone: ZONE, ...extra });
}

async function importInto(core: MeridianCore, g: Generated, clock?: Clock): Promise<ImportReceipt> {
  if (clock) clock.now = g.truth.snapshot.exportDate + 3600;
  return core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
}

/** Every week's facts for one snapshot (HEAD when absent). */
async function allFacts(core: MeridianCore, snapshot?: SnapshotId): Promise<Record<IsoWeek, Fact[]>> {
  const out: Record<IsoWeek, Fact[]> = {};
  for (const w of await core.briefing.weeks()) out[w] = await core.evidence.facts({ week: w, ...(snapshot ? { snapshot } : {}) });
  return out;
}

/**
 * Every column of every day the export covers (HEAD when no snapshot is given). The small
 * presets cover too few days for a briefing week, so their facts are empty and the day table is
 * what shows a change.
 */
async function allDays(core: MeridianCore, g: Generated, snapshot?: SnapshotId) {
  return core.query.days({ from: g.truth.days[0]!.date, to: g.truth.days.at(-1)!.date, ...(snapshot ? { snapshot } : {}) });
}

/** The vault's files except the import journal, which records every import, identical or not. */
function filesOf(fs: MemoryFs): Map<string, string> {
  const out = new Map<string, string>();
  for (const [path, bytes] of fs.files) if (!path.startsWith("journal/")) out.set(path, Buffer.from(bytes).toString("base64"));
  return out;
}

/** Group counts by class and type, with the answer key's "Record:"/"Workout:" prefixes taken off. */
function byClass(changes: ImportReceipt["changes"]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const g of changes) (out[g.cls] ??= {})[g.type] = (out[g.cls]![g.type] ?? 0) + g.count;
  return out;
}
const strip = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k.replace(/^(Record|Workout|Correlation):/, ""), v]));

describe("F1 acceptance", () => {
  it("1. re-importing an identical ZIP changes nothing and says so", async () => {
    const g = gen("tiny", 0);
    const fs = new MemoryFs();
    const clock = { now: 0 };
    const core = await open(fs, clock);
    const first = await importInto(core, g, clock);
    expect(first.outcome).toBe("published");
    const info = await core.vault.info();
    const facts = await allFacts(core);
    const days = await allDays(core, g);
    const files = filesOf(fs);

    clock.now += 86400;
    const again = await importInto(core, g);
    expect(again.outcome).toBe("identical");
    expect(again.headline).toMatch(/identical/i);
    expect(again.changes).toEqual([]);
    expect(await core.vault.info()).toEqual(info);
    expect(await allFacts(core)).toEqual(facts);
    expect(await allDays(core, g)).toEqual(days);
    expect(filesOf(fs)).toEqual(files);
    // the journal says so too
    expect((await core.ingest.receipts()).map((r) => r.outcome)).toEqual(["identical", "published"]);
  });

  it("2. legitimate same-valued rows are both kept (count 2, not 1)", async () => {
    const g = gen("tiny", 0);
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    expect((await importInto(core, g, clock)).outcome).toBe("published");
    const dups = g.truth.planted.duplicates;
    expect(dups.length).toBeGreaterThan(0);
    const metrics = await core.query.metrics();
    for (const d of dups) {
      const metric = metrics.find((m) => m.appleTypes.includes(d.type))!;
      expect(metric, d.type).toBeDefined();
      const raw = await core.query.raw({ metric: metric.id, range: { start: d.startDate - 60, end: d.endDate + 60 }, resolved: false });
      const copies: number[] = [];
      for (let i = 0; i < raw.t.length; i++) if (raw.t[i] === d.startDate && raw.t[i]! + raw.dur[i]! === d.endDate && raw.sources[raw.source[i]!] === raw.sources[raw.source[copies[0] ?? i]!]) copies.push(i);
      expect(copies.length, `${d.type} at ${d.startDate}`).toBe(d.copies);
      // and each copy counts the same as the other: neither is dropped as a duplicate of the
      // other (source resolution may still prefer another device for both)
      for (const i of copies) {
        expect(raw.kept[i]).toBe(raw.kept[copies[0]!]);
        expect(raw.share[i]).toBe(raw.share[copies[0]!]);
      }
    }
    // a pair that wins resolution counts twice in the day's total
    const water = dups.find((d) => d.type === "HKQuantityTypeIdentifierDietaryWater");
    if (water) {
      const metric = metrics.find((m) => m.appleTypes.includes(water.type))!;
      const raw = await core.query.raw({ metric: metric.id, range: { start: water.startDate - 60, end: water.endDate + 60 }, resolved: true });
      const counted = [...raw.t].filter((t) => t === water.startDate).length;
      expect(counted).toBe(2);
    }
  });

  it("5. an incomplete snapshot (truncated XML) is refused and HEAD is unchanged", async () => {
    const fs = new MemoryFs();
    const clock = { now: 0 };
    const core = await open(fs, clock);
    expect((await importInto(core, gen("tiny", 0), clock)).outcome).toBe("published");
    const info = await core.vault.info();
    const facts = await allFacts(core);
    const days = await allDays(core, gen("tiny", 0));
    const files = filesOf(fs);
    const r = await importInto(core, gen("bad-input", 1), clock);
    expect(r.outcome).toBe("refused_incomplete");
    expect(r.snapshot).toBeNull();
    expect(r.refusalReasons.length).toBeGreaterThan(0);
    expect(r.headline).toMatch(/^Not imported/);
    expect(r.refusalReasons.join(" ")).toMatch(/part-way|did not close|incomplete/i);
    expect(await core.vault.info()).toEqual(info);
    expect(await allFacts(core)).toEqual(facts);
    expect(await allDays(core, gen("tiny", 0))).toEqual(days);
    expect(filesOf(fs)).toEqual(files);
  });

  it("6. malformed input is skipped and counted, never fatal", async () => {
    const g = gen("bad-input", 0);
    expect(g.truth.snapshot.label).toBe("malformed");
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    const r = await importInto(core, g, clock);
    expect(r.outcome).toBe("published");
    const planted = g.truth.planted.malformed;
    expect(planted.length).toBe(10);
    // a malformed element the scanner cannot read as a whole record is skipped and counted
    expect(r.malformedSkipped).toBe(planted.filter((m) => !m.recordKept).length);
    expect(r.recordsScanned).toBeGreaterThan(1000);
    // and the rest of the export is all there: every day's steps as the answer key has them
    const days = g.truth.days.filter((d) => d.steps.resolved > 0);
    const t = await core.query.days({ from: days[0]!.date, to: days.at(-1)!.date, columns: ["steps"] });
    expect([...t.columns.steps!].map(Math.round)).toEqual(days.map((d) => Math.round(d.steps.resolved)));
  });
});

/** Health's sleep values as Meridian's stages. */
const STAGE: Record<string, SleepStage> = {
  HKCategoryValueSleepAnalysisInBed: "in_bed",
  HKCategoryValueSleepAnalysisAsleepUnspecified: "asleep",
  HKCategoryValueSleepAnalysisAsleepCore: "core",
  HKCategoryValueSleepAnalysisAsleepDeep: "deep",
  HKCategoryValueSleepAnalysisAsleepREM: "rem",
  HKCategoryValueSleepAnalysisAwake: "awake",
};

describe("F1 acceptance: the weekly import after a late sync and a corrected night", () => {
  // The two-exports world with only two things happening between the exports: a Watch that
  // synced three days late, and a night whose sleep stages Health corrected.
  const late = { day: 54, fromHour: 6, toHour: 14, syncDay: 57, syncHour: 8.25 };
  const snapshots: SnapshotSpec[] = [
    { label: "week-8", day: 55, clock: "19:30:00" },
    { label: "week-9", day: 62, clock: "19:30:00", previous: 0 },
  ];
  let setup: Promise<{ a: Generated; b: Generated; core: Core; ra: ImportReceipt; rb: ImportReceipt }> | null = null;
  const weekly = () =>
    (setup ??= (async () => {
      const [a, b] = custom("two-exports", { lateSync: [late], sleepCorrections: [{ day: 50, kind: "stage", atDay: 58 }] }, snapshots) as [Generated, Generated];
      const clock = { now: 0 };
      const core = await open(new MemoryFs(), clock);
      const ra = await importInto(core, a, clock);
      const rb = await importInto(core, b, clock);
      return { a, b, core, ra, rb };
    })());

  it("3. old additions appear as late additions in the receipt and update only the affected weeks", async () => {
    const { a, b, core, ra, rb } = await weekly();
    expect(ra.outcome).toBe("published");
    expect(rb.outcome).toBe("published");
    const key = b.truth.reconciliation!;
    const got = byClass(rb.changes);
    expect(got.late_addition).toEqual(strip(key.late.byType));
    expect(key.late.planted).toBe(b.truth.planted.lateSync[0]!.records.total);
    expect(key.late.planted).toBeGreaterThan(100);
    // the whole receipt matches the answer key, class by class and type by type
    expect(got.new).toEqual(strip(key.added.byType));
    expect(got.revision).toEqual(strip(key.revised.byType));
    expect(got.possible_removal).toBeUndefined();
    expect(rb.headline).toMatch(/added to older days/);

    // Only the affected weeks change: every day before the first affected day reads the same
    // in both snapshots, and so does every fact of a week that ends before it.
    const syncDate = b.truth.planted.lateSync[0]!.date;
    // the corrected night's intervals start the evening before the night's (wake) date
    const fixDates = b.truth.planted.sleepCorrections[0]!.after.map((r) => sydneyDate(r.startDate));
    const firstAffected = [syncDate, ...fixDates].sort()[0]!;
    expect(rb.affectedDays!.from).toBe(firstAffected);
    const firstDay = a.truth.days[0]!.date;
    const before = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const oldDays = await core.query.days({ from: firstDay, to: before(firstAffected), snapshot: ra.snapshot! });
    const newDays = await core.query.days({ from: firstDay, to: before(firstAffected), snapshot: rb.snapshot! });
    for (const [id, col] of Object.entries(newDays.columns)) {
      // a column for a type first seen in the new export has nothing on the old days (an event
      // count reads 0 on a recorded day, NOTES.md D10)
      if (!oldDays.columns[id]) expect([...col].every((v) => v !== v || v === 0), id).toBe(true);
      else expect(col, id).toEqual(oldDays.columns[id]);
    }
    expect(Object.keys(oldDays.columns).filter((id) => !newDays.columns[id])).toEqual([]);
    // ... while the late-synced day did change
    const syncOld = await core.query.days({ from: syncDate, to: syncDate, columns: ["steps"], snapshot: ra.snapshot! });
    const syncNew = await core.query.days({ from: syncDate, to: syncDate, columns: ["steps"], snapshot: rb.snapshot! });
    expect(syncNew.columns.steps![0]!).toBeGreaterThan(syncOld.columns.steps![0]!);
    expect(Math.round(syncNew.columns.steps![0]!)).toBe(Math.round(b.truth.days.find((d) => d.date === syncDate)!.steps.resolved));

    const weeks = await core.briefing.weeks();
    const untouched = weeks.filter((w) => weekEnd(w) < firstAffected);
    expect(untouched.length).toBeGreaterThan(3);
    // (each fact names the snapshot it was read from; everything else is the same)
    const unlabelled = (fs: Fact[]) => fs.map(({ snapshot: _s, ...rest }) => rest);
    for (const w of untouched) {
      const was = await core.evidence.facts({ week: w, snapshot: ra.snapshot! });
      const now = await core.evidence.facts({ week: w, snapshot: rb.snapshot! });
      expect(was.length, w).toBeGreaterThan(50);
      expect(unlabelled(now), w).toEqual(unlabelled(was));
    }
  });

  it("4. a corrected historical night appears as a revision; the old version stays visible in the time machine", async () => {
    const { b, core, ra, rb } = await weekly();
    const fix = b.truth.planted.sleepCorrections[0]!;
    expect(fix.applied).toBe(true);
    const group = rb.changes.find((g) => g.cls === "revision" && g.type === "HKCategoryTypeIdentifierSleepAnalysis")!;
    expect(group.count).toBe(fix.after.length);
    expect(group.summary).toMatch(/sleep records? from “.+” (was|were) revised/);

    const stageAt = async (t: number, snapshot?: SnapshotId): Promise<SleepStage | undefined> => {
      const sessions = await core.query.sleepSessions({ from: before2(fix.date), to: fix.date, includeNaps: true, ...(snapshot ? { snapshot } : {}) });
      for (const s of sessions) for (const iv of s.intervals) if (iv.start <= t && t < iv.end) return iv.stage;
      return undefined;
    };
    for (let i = 0; i < fix.after.length; i++) {
      const was = fix.before[i]!;
      const now = fix.after[i]!;
      const mid = (now.startDate + now.endDate) / 2;
      expect(STAGE[was.value]).not.toBe(STAGE[now.value]);
      expect(await stageAt(mid), "HEAD").toBe(STAGE[now.value]);
      expect(await stageAt(mid, ra.snapshot!), "previous snapshot").toBe(STAGE[was.value]);
    }
    // viewing the previous snapshot shows the old night everywhere, without moving HEAD
    await core.vault.setViewSnapshot(ra.snapshot!);
    const mid0 = (fix.after[0]!.startDate + fix.after[0]!.endDate) / 2;
    expect(await stageAt(mid0)).toBe(STAGE[fix.before[0]!.value]);
    expect((await core.vault.info()).head).toBe(rb.snapshot);
    await core.vault.setViewSnapshot(null);
    expect(await stageAt(mid0)).toBe(STAGE[fix.after[0]!.value]);
  });
});

const sydneyDay = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
/** The Sydney date of an instant, by the platform's own zone data. */
function sydneyDate(t: number): string {
  return sydneyDay.format(new Date(t * 1000));
}

/** The last day of an ISO week, as YYYY-MM-DD. */
function weekEnd(w: IsoWeek): string {
  const [y, n] = w.split("-W").map(Number) as [number, number];
  const jan4 = Date.UTC(y, 0, 4);
  const monday = jan4 - (((new Date(jan4).getUTCDay() + 6) % 7) * 86400000) + (n - 1) * 7 * 86400000;
  return new Date(monday + 6 * 86400000).toISOString().slice(0, 10);
}

/** The day before a date, as YYYY-MM-DD. */
function before2(d: string): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

describe("F1 acceptance: days, sleep and units", () => {
  it("7. daylight-saving transitions in Sydney produce correct 23- and 25-hour days", async () => {
    const g = gen("dst", 1);
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    expect((await importInto(core, g, clock)).outcome).toBe("published");
    const changes = g.truth.planted.daylightSaving;
    expect(changes.map((c) => c.hours).sort()).toEqual([23, 25]);
    for (const c of changes) {
      const day = g.truth.days.find((d) => d.date === c.date)!;
      expect(day.hours).toBe(c.hours);
      // the day's bin is that long, and the days either side are 24 hours
      const around = { start: Date.parse(`${c.date}T00:00:00Z`) / 1000 - 3 * 86400, end: Date.parse(`${c.date}T00:00:00Z`) / 1000 + 3 * 86400 };
      const daily = await core.query.series({ metric: "steps", range: around, step: 86400 });
      const starts = [...daily.starts!];
      const k = starts.findIndex((t) => sydneyDate(t) === c.date);
      expect(k).toBeGreaterThan(0);
      expect((starts[k + 1]! - starts[k]!) / 3600, c.date).toBe(c.hours);
      expect((starts[k]! - starts[k - 1]!) / 3600).toBe(24);
      expect((starts[k + 2]! - starts[k + 1]!) / 3600).toBe(24);
      // its hourly bins number 23 or 25 and add up to the day's total, which is the answer key's
      const hourly = await core.query.series({ metric: "steps", range: { start: starts[k]!, end: starts[k + 1]! }, step: 3600 });
      expect(hourly.count.length).toBe(c.hours);
      const t = await core.query.days({ from: c.date, to: c.date, columns: ["steps"] });
      const total = t.columns.steps![0]!;
      expect(Math.round(total)).toBe(Math.round(day.steps.resolved));
      expect(daily.sum[k]!).toBeCloseTo(total, 6);
      expect(hourly.sum.reduce((a, b) => a + (b === b ? b : 0), 0)).toBeCloseTo(total, 6);
    }
  });

  it("8. sleep over midnight is assigned by the wake-date rule; the rule's preview matches the applied result", async () => {
    const g = gen("fortnight", 0);
    const clock = { now: 0 };
    const core = await open(new MemoryFs(), clock);
    expect((await importInto(core, g, clock)).outcome).toBe("published");
    const days = g.truth.days.filter((d) => d.sleep);
    const from = g.truth.days[0]!.date;
    const to = g.truth.days.at(-1)!.date;
    const sessions = await core.query.sleepSessions({ from, to, includeNaps: true });
    const main = sessions.filter((x) => x.kind === "main");
    // Every main night is dated by the day it ended, as the answer key has it. (A night runs
    // from the first to the last sleep interval, inside the answer key's time in bed, D3.)
    let overMidnight = 0;
    for (const d of days) {
      const night = main.find((x) => x.date === d.date);
      expect(night, d.date).toBeDefined();
      expect(night!.start, d.date).toBeGreaterThanOrEqual(d.sleep!.bed);
      expect(night!.end, d.date).toBeLessThanOrEqual(d.sleep!.wake);
      expect(night!.end - night!.start, d.date).toBeGreaterThan(3 * 3600);
      expect(sydneyDate(night!.end - 1), d.date).toBe(d.date);
      if (sydneyDate(night!.start) !== d.date) overMidnight++;
    }
    expect(overMidnight).toBeGreaterThan(5);
    // A short sleep soon after midnight is its own episode on the date it falls on, kept apart
    // from that date's main night. It starts outside the nap window (9 am to 8 pm, PLAN.md 16.7),
    // so it counts as split sleep rather than a nap.
    const nap = g.truth.planted.napAfterMidnight!;
    expect(sessions.find((x) => x.start >= nap.start && x.end <= nap.end)).toMatchObject({ kind: "split", date: nap.date });
    expect(main.find((x) => x.date === nap.date)!.start).toBeGreaterThan(nap.end);

    // Preview the start-date rule, apply it, and the result is exactly the preview.
    const columns = (await core.query.dayColumns()).map((c) => c.id);
    const beforeTable = await core.query.days({ from, to });
    // (every column previewed, not only the sleep totals the settings sheet shows by default)
    const preview = await core.vault.previewSettings({ sleepDateRule: "start_date" }, { columns });
    expect(preview.rederives).toBe(true);
    expect(preview.sessions.length).toBeGreaterThanOrEqual(overMidnight);
    expect(preview.days.length).toBeGreaterThan(0);
    await core.vault.updateSettings({ sleepDateRule: "start_date" });
    const after = await core.query.sleepSessions({ from: preview.from as string, to: preview.to as string, includeNaps: true });
    for (const x of preview.sessions) {
      if (!x.after) continue;
      const got = after.find((y) => y.start === x.start && y.end === x.end);
      expect(got, `${x.start}`).toMatchObject({ date: x.after.date, kind: x.after.kind });
      // dated by the clock where the night began
      expect(x.after.date).toBe(new Date((x.start + (x.startOffsetMinutes ?? 0) * 60) * 1000).toISOString().slice(0, 10));
    }
    const afterTable = await core.query.days({ from, to });
    const expected = structuredClone(beforeTable.columns);
    for (const c of preview.days) {
      const i = beforeTable.dates.indexOf(c.date);
      if (i >= 0 && expected[c.column]) expected[c.column]![i] = c.after;
    }
    for (const id of columns) expect(afterTable.columns[id], id).toEqual(expected[id]);
    // and back again
    await core.vault.updateSettings({ sleepDateRule: "wake_date" });
    expect((await core.query.days({ from, to })).columns).toEqual(beforeTable.columns);
  });

  it("9. mixed units convert correctly and keep their originals", async () => {
    // the two-exports world with nothing else happening between a kJ export and a kcal export
    const snapshots: SnapshotSpec[] = [
      { label: "week-8", day: 55, clock: "19:30:00" },
      { label: "week-9", day: 62, clock: "19:30:00", previous: 0, units: { energy: "kcal" } },
    ];
    const [a, b] = custom("two-exports", {}, snapshots) as [Generated, Generated];
    expect(a.truth.snapshot.units.energy).toBe("kJ");
    expect(b.truth.snapshot.units.energy).toBe("kcal");
    const fs = new MemoryFs();
    const clock = { now: 0 };
    const core = await open(fs, clock);
    const ra = await importInto(core, a, clock);
    const rb = await importInto(core, b, clock);
    expect(rb.outcome).toBe("published");
    const key = b.truth.reconciliation!;
    const got = byClass(rb.changes);
    expect(got.unit_change).toEqual(strip(key.unitChanged.byType));
    // the only revision is the first export's own day, which was still being recorded
    expect(got.revision ?? {}).toEqual(strip(key.revised.byType));
    expect(Object.values(got.revision ?? {}).reduce((x, y) => x + y, 0)).toBeLessThan(10);
    for (const grp of rb.changes.filter((x) => x.cls === "unit_change")) expect(grp.summary).toMatch(/changed unit from kJ to kcal: .* rewritten, nothing else changed$/);

    // Converted: every day's active energy is the same number of kcal from either export, and
    // the answer key's total converted from kJ.
    const from = a.truth.days[0]!.date;
    const to = a.truth.days.at(-2)!.date;
    const inA = await core.query.days({ from, to, columns: ["energy.active"], snapshot: ra.snapshot! });
    const inB = await core.query.days({ from, to, columns: ["energy.active"], snapshot: rb.snapshot! });
    let compared = 0;
    for (let i = 0; i < inA.dates.length; i++) {
      const truthA = a.truth.days.find((d) => d.date === inA.dates[i])!;
      const kcalA = inA.columns["energy.active"]![i]!;
      const kcalB = inB.columns["energy.active"]![i]!;
      expect(kcalA, inA.dates[i]).toBeCloseTo(truthA.activeEnergy.resolved / 4.184, 1);
      expect(Math.abs(kcalB - kcalA), inA.dates[i]).toBeLessThan(1e-4 * Math.max(1, kcalA));
      compared++;
    }
    expect(compared).toBeGreaterThan(50);

    // Kept: the vault stores each export's records as written, kJ in the first and kcal in the
    // second, and the first snapshot still reads kJ after the second is published.
    const vault = await Vault.open(fs);
    const ENERGY = "HKQuantityTypeIdentifierActiveEnergyBurned";
    const bucketOf = async (id: SnapshotId) => {
      const m = await vault.manifest(id);
      const k = Object.keys(m.buckets).filter((x) => parseKey(x).kind === "records" && parseKey(x).type === ENERGY).sort()[0]!;
      return { key: k, table: decodeRecordBucket(await vault.readObject(m.buckets[k]!)).table };
    };
    const old = await bucketOf(ra.snapshot!);
    const now = await bucketOf(rb.snapshot!);
    expect(now.key).toBe(old.key);
    const unitsOf = (t: typeof old.table) => new Set(Array.from({ length: t.n }, (_, i) => t.strings.get(t.unit[i]!)));
    expect(unitsOf(old.table)).toEqual(new Set(["kJ"]));
    expect(unitsOf(now.table)).toEqual(new Set(["kcal"]));
    expect(now.table.n).toBe(old.table.n);
    const kcalAt = new Map<string, number>();
    for (let i = 0; i < now.table.n; i++) kcalAt.set(`${now.table.start[i]}|${now.table.end[i]}|${now.table.source[i]}`, now.table.vnum[i]!);
    let same = 0;
    for (let i = 0; i < old.table.n; i++) {
      const kcal = kcalAt.get(`${old.table.start[i]}|${old.table.end[i]}|${old.table.source[i]}`);
      if (kcal === undefined) continue;
      expect(old.table.vnum[i]! / 4.184).toBeCloseTo(kcal, 2);
      same++;
    }
    expect(same).toBeGreaterThan(old.table.n * 0.9);
  });
});

describe("F1 acceptance: interruptions, backup and restore", () => {
  const PHASES = ["digest", "scan", "diff", "stage", "derive", "facts", "publish"] as const;
  /** Publishing is one short step with nothing to take back, so a cancel there comes too late. */
  const CANCELLABLE = PHASES.filter((p) => p !== "publish");

  /** A vault holding tiny day-2, and what it reads like. */
  async function base(fs: VaultFs, clock: Clock) {
    const core = await open(fs, clock);
    const r = await importInto(core, gen("tiny", 0), clock);
    expect(r.outcome).toBe("published");
    return { core, info: await core.vault.info(), facts: await allFacts(core), days: await allDays(core, gen("tiny", 1), r.snapshot!) };
  }

  it.each(CANCELLABLE)("10a. cancelling during %s leaves the vault as it was", async (phase) => {
    const fs = new MemoryFs();
    const clock = { now: 0 };
    const { core, info, facts, days } = await base(fs, clock);
    const files = filesOf(fs);
    const next = gen("tiny", 1);
    clock.now = next.truth.snapshot.exportDate + 3600;
    const h = core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(next.bytes)]), name: "export.zip" });
    let seen = false;
    h.onProgress((p) => {
      if (p.phase === phase && !seen) {
        seen = true;
        h.cancel();
      }
    });
    const r = await h.done;
    expect(seen, phase).toBe(true);
    expect(r.outcome).toBe("cancelled");
    expect(await core.vault.info()).toEqual(info);
    expect(await allFacts(core)).toEqual(facts);
    expect(await allDays(core, next)).toEqual(days);
    expect(filesOf(fs)).toEqual(files);
    // and the same export imports normally afterwards
    expect((await importInto(core, next)).outcome).toBe("published");
  });

  it("10a. a cancel that arrives while publishing is too late: the import completes", async () => {
    const fs = new MemoryFs();
    const clock = { now: 0 };
    const { core, info } = await base(fs, clock);
    const next = gen("tiny", 1);
    clock.now = next.truth.snapshot.exportDate + 3600;
    const h = core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(next.bytes)]), name: "export.zip" });
    h.onProgress((p) => {
      if (p.phase === "publish") h.cancel();
    });
    const r = await h.done;
    expect(r.outcome).toBe("published");
    const now = await core.vault.info();
    expect(now.head).toBe(r.snapshot);
    expect(now.snapshots.map((x) => x.id)).toEqual([...info.snapshots.map((x) => x.id), r.snapshot]);
    expect(await fs.list("staging")).toEqual([]);
  });

  it.each(PHASES)("10b. quitting or crashing during %s leaves the vault consistent for the next start", async (phase) => {
    const mem = new MemoryFs();
    const clock = { now: 0 };
    const { info, facts, days } = await base(mem, clock);
    // A second start on the same files, which dies (every file call fails from then on) as soon
    // as the import reaches the phase.
    const dying = new StoppingFs(mem);
    const core = await open(dying, clock);
    const next = gen("tiny", 1);
    clock.now = next.truth.snapshot.exportDate + 3600;
    const h = core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(next.bytes)]), name: "export.zip" });
    h.onProgress((p) => {
      if (p.phase === phase) dying.stopped = true;
    });
    const r = await h.done.catch((e: unknown) => e);
    expect(dying.stopped, phase).toBe(true);
    expect((r as ImportReceipt).outcome ?? "threw").not.toBe("published");

    // The next start sees the previous snapshot, exactly as it was, and nothing half-written.
    const again = await open(mem, clock);
    expect(await again.vault.info()).toEqual(info);
    expect(await allFacts(again)).toEqual(facts);
    expect(await allDays(again, next)).toEqual(days);
    expect(await mem.list("staging")).toEqual([]);
    expect((await mem.list("derived")).sort()).toEqual(info.snapshots.map((x) => x.id).sort());
    expect((await importInto(again, next)).outcome).toBe("published");
    expect((await again.vault.info()).snapshots.length).toBe(info.snapshots.length + 1);
  });

  it("10c. a crash between writing the new snapshot and moving HEAD leaves the previous snapshot current and the new one unlisted", async () => {
    const mem = new MemoryFs();
    const clock = { now: 0 };
    const { info, facts, days } = await base(mem, clock);
    const packs = await mem.list("objects/packs");
    const dying = new StoppingFs(mem, (op, path) => op === "writeFile" && path === "HEAD.tmp");
    const core = await open(dying, clock);
    const next = gen("tiny", 1);
    await importInto(core, next, clock).catch(() => null);
    expect(dying.stopped).toBe(true);
    expect((await mem.list("snapshots")).length).toBe(info.snapshots.length + 1);
    const again = await open(mem, clock);
    expect(await again.vault.info()).toEqual(info);
    expect(await allFacts(again)).toEqual(facts);
    expect(await allDays(again, next)).toEqual(days);
    // the half-published snapshot's manifest, packs, staging and derived cache are all gone
    expect((await mem.list("snapshots")).filter((n) => n.endsWith(".json")).length).toBe(info.snapshots.length);
    expect(await mem.list("objects/packs")).toEqual(packs);
    expect(await mem.list("staging")).toEqual([]);
    expect((await mem.list("derived")).sort()).toEqual(info.snapshots.map((x) => x.id).sort());
    expect((await importInto(again, next)).outcome).toBe("published");
    expect((await again.vault.info()).snapshots.length).toBe(info.snapshots.length + 1);
  });

  // checked by hand on 4 Dec 2026 on Devesh's real export: all ten days within 1%, every gap in the inspector (NOTES D17)
  it.todo("11. selected day totals match Health within 1% on ten days Devesh picks, and every difference is explained in the duplicate inspector (a manual check on real data)");

  it("12. backup, wipe and restore onto a clean install reproduces identical facts", async () => {
    const g = gen("patterns", 0);
    const backups = new MemoryFs();
    const clock = { now: 0 };
    const a = await open(new MemoryFs(), clock, { backups });
    expect((await importInto(a, g, clock)).outcome).toBe("published");
    await a.vault.updateSettings({ baselineDays: 60, goals: ["sleep"] });
    await a.logs.add({ kind: "tag", key: "late coffee", value: 1, lane: "app", refersTo: { start: g.truth.snapshot.exportDate - 86400, end: g.truth.snapshot.exportDate - 86400 } });
    const weeks = await a.briefing.weeks();
    expect(weeks.length).toBeGreaterThan(1);
    const want = {
      info: await a.vault.info(),
      settings: await a.vault.settings(),
      facts: await allFacts(a),
      briefing: await a.briefing.deterministic(weeks[0]!),
      receipts: await a.ingest.receipts(),
      days: await a.query.days({ from: g.truth.days[0]!.date, to: g.truth.days.at(-1)!.date }),
    };
    const saved = await a.vault.backup().done;

    // a clean install: an empty vault on a new machine, with the backup folder attached
    const b = await open(new MemoryFs(), clock, { backups });
    expect((await b.vault.info()).head).toBeNull();
    const restored = await b.vault.restore(saved.path).done;
    expect(restored.head).toBe(want.info.head);
    expect(await b.vault.info()).toEqual(want.info);
    expect(await b.vault.settings()).toEqual(want.settings);
    expect(await allFacts(b)).toEqual(want.facts);
    expect(await b.briefing.deterministic(weeks[0]!)).toEqual(want.briefing);
    expect(await b.ingest.receipts()).toEqual(want.receipts);
    expect(await b.query.days({ from: g.truth.days[0]!.date, to: g.truth.days.at(-1)!.date })).toEqual(want.days);
    expect((await b.logs.list({ range: { start: 0, end: g.truth.snapshot.exportDate } })).map((l) => l.key)).toEqual(["late coffee"]);
  });
});

