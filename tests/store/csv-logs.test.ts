/**
 * CSV import into the log (src/store/csv-logs.ts, NOTES S32 to S37): the guessed mapping, rows to
 * entries, skipped rows, what counts as already imported, the limits and saved mappings, on the
 * real log store over an in-memory vault.
 */
import { describe, expect, it } from "vitest";
import type { CsvMapping } from "@/contracts/csv";
import { checkMapping, CSV_LIMITS, CSV_MAPPINGS_PATH, csvLogService, keyOfHeader, mappingId } from "@/store/csv-logs";
import { MemoryFs, readText } from "@/store/fs";
import { LOGS_PATH, LogStore } from "@/store/logs";
import { localToUtc } from "@/util/tz";
import { AIR_CSV, RATINGS_CSV, STRENGTH_CSV } from "../helpers/csv";

const NOW = localToUtc("Australia/Sydney", 2026, 12, 1, 9, 0);
const ZONE = "Australia/Sydney";

async function setup() {
  const fs = new MemoryFs();
  const logs = await LogStore.open(fs, () => NOW);
  const csv = csvLogService({ fs, logs: () => logs, zone: () => ZONE, now: () => NOW });
  return { fs, logs, csv };
}

describe("the guessed mapping", () => {
  it("maps each measurement of a sensor export to its own entry", async () => {
    const { csv } = await setup();
    const i = await csv.inspect({ name: "air.csv", text: AIR_CSV });
    expect([i.delimiter, i.decimal, i.rows, i.header.length]).toEqual([",", ".", 4, 5]);
    expect(i.sample[2]).toEqual(["2026-11-20T08:10:00+11:00", "", "21.7", "49", "655"]);
    expect(i.suggested).toEqual({
      time: { column: 0, order: "ymd" },
      entries: [
        { kind: { value: "tag" }, key: { value: "pm2.5" }, amount: 1 },
        { kind: { value: "tag" }, key: { value: "temperature" }, amount: 2 },
        { kind: { value: "tag" }, key: { value: "humidity" }, amount: 3 },
        { kind: { value: "tag" }, key: { value: "co2" }, amount: 4 },
      ],
    });
    expect(i.saved).toBeNull();
    expect(i.limits).toEqual(CSV_LIMITS);
  });

  it("maps rating columns to the Log's scales, with the note", async () => {
    const { csv } = await setup();
    const i = await csv.inspect({ name: "ratings.csv", file: new Blob([RATINGS_CSV]) });
    expect(i.header).toEqual(["Date", "Energy", "Mood", "Notes"]);
    expect(i.suggested).toEqual({
      time: { column: 0, order: "dmy" },
      entries: [
        { kind: { value: "rating" }, key: { value: "energy" }, amount: 1, note: 3 },
        { kind: { value: "rating" }, key: { value: "mood" }, amount: 2, note: 3 },
      ],
    });
  });

  it("maps one row per exercise to strength entries keyed by the exercise, date and time joined", async () => {
    const { csv } = await setup();
    const i = await csv.inspect({ name: "sets.tsv", text: STRENGTH_CSV });
    expect(i.delimiter).toBe("\t");
    expect(i.suggested).toEqual({ time: { column: 0, clock: 1, order: "ymd" }, entries: [{ kind: { value: "strength" }, key: { column: 2 }, amount: 3, note: 4 }] });
    expect(keyOfHeader("Sleep quality", 0)).toBe("sleep-quality");
    expect(keyOfHeader("  ", 4)).toBe("column-5");
  });
});

describe("importing", () => {
  it("adds entries from a CSV, skips what it cannot read and adds nothing the second time", async () => {
    const { csv, logs, fs } = await setup();
    const first = await csv.import({ name: "ratings.csv", text: RATINGS_CSV, mapping: (await csv.inspect({ name: "ratings.csv", text: RATINGS_CSV })).suggested, save: true });
    // rows 2, 3 and 6 give two ratings each; row 4's mood of 12 and row 5's 31 November are skipped
    expect([first.rows, first.added, first.present, first.blank, first.skippedCount]).toEqual([5, 6, 0, 0, 2]);
    expect(first.skipped).toEqual([
      { row: 4, column: 2, reason: "bad_value", text: "“12” is not a rating from 0 to 10." },
      { row: 5, column: 0, reason: "bad_time", text: "“31/11/2026” is not a date or a date and time (read as day, month, year)." },
    ]);
    const day21 = localToUtc(ZONE, 2026, 11, 21);
    expect(first.first).toBe(day21);
    expect(first.last).toBe(localToUtc(ZONE, 2026, 11, 25));
    const all = logs.list({ start: day21, end: localToUtc(ZONE, 2026, 11, 25) });
    expect(all).toHaveLength(6);
    expect(all[0]).toMatchObject({ kind: "rating", key: "energy", value: 6, lane: "csv", recordedAt: NOW, refersTo: { start: day21, end: localToUtc(ZONE, 2026, 11, 22) }, note: "Slept badly; long day" });
    expect(all.every((e) => e.lane === "csv" && e.version === 1)).toBe(true);
    expect(first.saved).toMatchObject({ id: mappingId(["Date", "Energy", "Mood", "Notes"]), header: ["Date", "Energy", "Mood", "Notes"], name: "ratings.csv", savedAt: NOW });

    // the same file again, with the saved mapping: nothing new
    const again = await csv.import({ name: "ratings (1).csv", text: RATINGS_CSV });
    expect([again.added, again.present, again.skippedCount]).toEqual([0, 6, 2]);
    expect(logs.list({ start: day21, end: localToUtc(ZONE, 2026, 11, 25) })).toHaveLength(6);

    // a withdrawn or edited entry still counts as imported; a longer export adds only its new row
    await logs.withdraw(all[0]!.id);
    await logs.edit(all[1]!.id, { value: 9 });
    const longer = await csv.import({ name: "ratings.csv", text: `${RATINGS_CSV}25/11/2026;4;4;\r\n` });
    expect([longer.added, longer.present]).toEqual([2, 6]);
    expect(longer.sample.map((e) => [e.key, e.value])).toEqual([
      ["energy", 4],
      ["mood", 4],
    ]);
    // one append per import, not one per entry
    expect((await readText(fs, LOGS_PATH))!.trim().split("\n")).toHaveLength(6 + 2 + 2);
  });

  it("reads offsets, a split date and time in the zone, blank cells and duplicate rows", async () => {
    const { csv, logs } = await setup();
    const air = await csv.import({ name: "air.csv", text: AIR_CSV, mapping: (await csv.inspect({ name: "air.csv", text: AIR_CSV })).suggested, zone: "Europe/London" });
    expect([air.added, air.blank, air.skippedCount]).toEqual([15, 1, 0]);
    // the cells carry +11:00, so the zone does not apply
    expect(air.first).toBe(Date.UTC(2026, 10, 19, 21, 0) / 1000);
    const sets = await csv.import({ name: "sets.tsv", text: STRENGTH_CSV, mapping: { time: { column: 0, clock: 1 }, entries: [{ kind: { value: "strength" }, key: { column: 2 }, amount: 3, note: 4 }] }, zone: "Europe/London" });
    expect(sets.added).toBe(4);
    const squat = sets.sample[0]!;
    expect(squat).toMatchObject({ kind: "strength", key: "Back squat", value: 80, note: "Felt heavy\nlast set slow", refersTo: { start: Date.UTC(2026, 10, 18, 18, 30) / 1000, end: Date.UTC(2026, 10, 18, 18, 30) / 1000 } });
    // two identical rows are two entries, and both count as present next time
    const twice = "When,Coffee\n2026-11-25 08:00,1\n2026-11-25 08:00,1\n";
    const m: CsvMapping = { time: { column: 0 }, entries: [{ kind: { value: "tag" }, key: { value: "coffee" }, amount: 1 }] };
    expect((await csv.import({ name: "c.csv", text: twice, mapping: m })).added).toBe(2);
    const more = await csv.import({ name: "c.csv", text: `${twice}2026-11-25 08:00,1\n`, mapping: m });
    expect([more.added, more.present]).toEqual([1, 2]);
    expect(logs.csvOrigins()).toHaveLength(15 + 4 + 3);
  });

  it("previews without writing and refuses bad mappings, zones and oversized files", async () => {
    const { csv, logs, fs } = await setup();
    const m = (await csv.inspect({ name: "air.csv", text: AIR_CSV })).suggested;
    const dry = await csv.import({ name: "air.csv", text: AIR_CSV, mapping: m, dryRun: true });
    expect([dry.dryRun, dry.added, dry.sample.length, dry.saved]).toEqual([true, 15, 5, null]);
    expect(logs.csvOrigins()).toHaveLength(0);
    expect(await fs.exists(LOGS_PATH)).toBe(false);
    const code = async (p: Promise<unknown>) => p.then(() => "ok", (e: { code: string }) => e.code);
    expect(await code(csv.import({ name: "air.csv", text: AIR_CSV, mapping: m, dryRun: true, save: true }))).toBe("invalid_query");
    expect(await code(csv.import({ name: "air.csv", text: AIR_CSV, mapping: m, zone: "Mars/Olympus" }))).toBe("invalid_query");
    expect(await code(csv.import({ name: "air.csv", text: AIR_CSV }))).toBe("invalid_query"); // no mapping saved
    expect(await code(csv.import({ name: "air.csv", text: AIR_CSV, mapping: { ...m, time: { column: 9 } } }))).toBe("invalid_query");
    expect(await code(csv.import({ name: "air.csv", text: AIR_CSV, mapping: { ...m, entries: [{ kind: { value: "soreness" }, key: { value: "x" } }] } }))).toBe("invalid_query");
    expect(await code(csv.inspect({ name: "empty.csv", text: "" }))).toBe("invalid_query");
    const big = new Blob([new Uint8Array(CSV_LIMITS.maxBytes + 1)]);
    const err = await csv.inspect({ name: "big.csv", file: big }).catch((e) => e);
    expect(err).toMatchObject({ code: "invalid_query", detail: { limit: "maxBytes" } });
    const rows = `t,v\n${"2026-11-25 08:00,1\n".repeat(CSV_LIMITS.maxRows + 1)}`;
    expect(await csv.inspect({ name: "rows.csv", text: rows }).catch((e) => e.detail)).toEqual({ limit: "maxRows" });
    expect(() => checkMapping({ time: { column: 0, clock: 0 }, entries: [{ kind: { value: "tag" }, key: { value: "a" } }] }, 2)).toThrow(/different column/);
  });

  it("keeps formula-looking cells as plain text", async () => {
    const { csv } = await setup();
    const text = 'When,Note\n2026-11-25 08:00,"=HYPERLINK(""https://example.invalid"")"\n2026-11-25 09:00,<img src=x onerror=alert(1)>\n';
    const r = await csv.import({ name: "n.csv", text, mapping: { time: { column: 0 }, entries: [{ kind: { value: "note" }, key: { value: "note" }, amount: 1 }] } });
    expect(r.sample.map((e) => e.value)).toEqual(['=HYPERLINK("https://example.invalid")', "<img src=x onerror=alert(1)>"]);
  });
});

describe("saved mappings", () => {
  it("are found by header, ignoring case and spaces, listed newest first and removed", async () => {
    let now = NOW;
    const fs = new MemoryFs();
    const logs = await LogStore.open(fs, () => now);
    const csv = csvLogService({ fs, logs: () => logs, zone: () => ZONE, now: () => now });
    const m = (await csv.inspect({ name: "air.csv", text: AIR_CSV })).suggested;
    await csv.import({ name: "air.csv", text: AIR_CSV, mapping: m, save: true });
    now += 60;
    const r = (await csv.inspect({ name: "ratings.csv", text: RATINGS_CSV })).suggested;
    await csv.import({ name: "ratings.csv", text: RATINGS_CSV, mapping: r, save: true });
    expect((await csv.mappings()).map((x) => x.name)).toEqual(["ratings.csv", "air.csv"]);
    const renamed = AIR_CSV.replace("Timestamp,PM2.5", " TIMESTAMP , pm2.5");
    const again = await csv.inspect({ name: "air-2.csv", text: renamed });
    expect(again.saved?.mapping).toEqual(m);
    // saving for the same header replaces
    await csv.import({ name: "air-2.csv", text: renamed, mapping: { ...m, entries: m.entries.slice(0, 1) }, save: true });
    expect((await csv.mappings()).map((x) => [x.name, x.mapping.entries.length])).toEqual([
      ["air-2.csv", 1],
      ["ratings.csv", 2],
    ]);
    await csv.removeMapping(again.saved!.id);
    expect((await csv.mappings()).map((x) => x.name)).toEqual(["ratings.csv"]);
    expect(await csv.removeMapping(again.saved!.id).catch((e) => e.code)).toBe("not_found");
    expect(JSON.parse((await readText(fs, CSV_MAPPINGS_PATH))!).v).toBe(1);
  });
});
