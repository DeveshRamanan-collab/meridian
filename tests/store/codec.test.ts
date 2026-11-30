import { describe, expect, it } from "vitest";
import { readRecord } from "@/ingest/model";
import { scanBytes } from "@/ingest/scanner";
import { digestHex } from "@/util/hash";
import { monthKey } from "@/ingest/model";
import {
  CodecError,
  decodeElementBucket,
  decodeRecordBucket,
  digestOfElements,
  encodeElementBucket,
  encodeRecordBucket,
} from "@/store/codec";
import { exportXml, HR, utc, week, SLEEP, STEPS } from "../helpers/export";

const enc = new TextEncoder();

function scanText(text: string) {
  return scanBytes(enc.encode(text));
}

function rowsOfBucket(r: ReturnType<typeof scanText>, b: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < r.records.n; i++) if (r.records.bucket[i] === b) out.push(i);
  return out;
}

describe("record bucket objects", () => {
  const recs = week("2026-02-02T00:00:00Z", 7, 24);
  // Awkward values: text, empty text, missing value, a missing creation date, fractions, beats, extras.
  recs.push({ type: HR, unit: "count/min", start: utc("2026-02-03T10:00:00Z"), value: 61.123456789 });
  recs.push({ type: HR, unit: "count/min", start: utc("2026-02-03T10:00:00Z"), value: 61.123456789 }); // identical twin
  recs.push({ type: HR, unit: "count/min", start: utc("2026-02-03T11:00:00Z"), value: "" });
  recs.push({ type: HR, unit: "count/min", start: utc("2026-02-03T12:00:00Z"), value: null, creation: null });
  recs.push({
    type: "HKQuantityTypeIdentifierHeartRateVariabilitySDNN",
    unit: "ms",
    start: utc("2026-02-04T12:00:00Z"),
    end: utc("2026-02-04T12:01:00Z"),
    value: 48.2137,
    beats: [
      { bpm: 58, time: "11:00:01.25 pm" },
      { bpm: 60.5, time: "11:00:02.31 pm" },
    ],
  });
  const r = scanText(exportXml({ exportDate: utc("2026-02-10T00:00:00Z"), records: recs }));

  it("decodes every bucket to the same records and the same identities", () => {
    expect(r.records.n).toBe(recs.length);
    r.buckets.forEach((b, id) => {
      const rows = rowsOfBucket(r, id);
      const type = r.records.strings.get(b.typeId);
      const month = monthKey(b.monthIndex);
      const bytes = encodeRecordBucket(r.records, rows, type, month);
      const decoded = decodeRecordBucket(bytes);
      expect(decoded.header.count).toBe(rows.length);
      expect(decoded.header.digest).toBe(digestHex(b.count, r.bucketSums, id * 4));
      const before = rows.map((i) => readRecord(r.records, i)).sort((x, y) => (x.identity < y.identity ? -1 : 1));
      const after: ReturnType<typeof readRecord>[] = [];
      for (let i = 0; i < decoded.table.n; i++) after.push(readRecord(decoded.table, i));
      after.sort((x, y) => (x.identity < y.identity ? -1 : 1));
      expect(after).toEqual(before);
    });
  });

  it("encodes the same content to the same bytes whatever the row order", () => {
    const b = r.buckets.findIndex((x) => r.records.strings.get(x.typeId) === HR);
    const rows = rowsOfBucket(r, b);
    const a = encodeRecordBucket(r.records, rows, HR, "2026-02");
    const z = encodeRecordBucket(r.records, [...rows].reverse(), HR, "2026-02");
    expect(Buffer.from(a).equals(Buffer.from(z))).toBe(true);
  });

  it("is much smaller than the XML it came from", () => {
    const rows = rowsOfBucket(r, r.buckets.findIndex((x) => r.records.strings.get(x.typeId) === STEPS));
    const bytes = encodeRecordBucket(r.records, rows, STEPS, "2026-02");
    expect(bytes.length / rows.length).toBeLessThan(40);
  });

  it("rejects damaged objects", () => {
    const b = r.buckets.findIndex((x) => r.records.strings.get(x.typeId) === SLEEP);
    const bytes = encodeRecordBucket(r.records, rowsOfBucket(r, b), SLEEP, "2026-02");
    expect(() => decodeRecordBucket(bytes.subarray(0, 20))).toThrow(CodecError);
    const flipped = bytes.slice();
    flipped[0] = 0;
    expect(() => decodeRecordBucket(flipped)).toThrow(CodecError);
  });
});

describe("element bucket objects", () => {
  it("round-trips workouts", () => {
    const r = scanText(
      exportXml({
        exportDate: utc("2026-02-10T00:00:00Z"),
        records: [],
        workouts: [
          { activity: "Running", start: utc("2026-02-03T20:00:00Z"), end: utc("2026-02-03T20:40:00Z") },
          { activity: "Walking", start: utc("2026-02-01T20:00:00Z"), end: utc("2026-02-01T20:30:00Z") },
        ],
      }),
    );
    const workouts = r.elements.filter((e) => e.tag === "Workout");
    expect(workouts.length).toBe(2);
    const bytes = encodeElementBucket(workouts, "Workout", "2026-02");
    const d = decodeElementBucket(bytes);
    expect(d.header.count).toBe(2);
    expect(d.header.digest).toBe(digestOfElements(workouts));
    expect(d.nodes).toEqual([...workouts].sort((a, b) => a.start - b.start).map((w) => w.node));
  });
});
