import { describe, expect, it } from "vitest";
import { digestHex } from "@/util/hash";
import { monthKey, readRecord, type PlainRecord } from "@/ingest/model";
import { decodeEntities, HealthScanner, scanBytes, type ScanResult } from "@/ingest/scanner";

// Every value in this file is invented. The shapes follow docs/apple-export-format.md.

const encoder = new TextEncoder();

const PROLOG = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 17 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord|Audiogram|VisionPrescription)*)>
<!ATTLIST HealthData
  locale CDATA #REQUIRED
>
]>
`;

function doc(body: string, exportDate = "2026-03-01 09:00:00 +1100"): string {
  return (
    PROLOG +
    `<HealthData locale="en_AU">\n <ExportDate value="${exportDate}"/>\n` +
    ` <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>\n` +
    body +
    `</HealthData>\n`
  );
}

const DEVICE = (address: string) =>
  `&lt;&lt;HKDevice: 0x${address}&gt;, name:Example Watch, manufacturer:Example Inc., model:Watch, hardware:Watch9,9, software:12.0, creation date:2025-01-01 00:00:00 +0000&gt;`;

const HEART = (address = "300a1b2c0") =>
  ` <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Sam&apos;s Example Watch" sourceVersion="12.0" device="${DEVICE(address)}" unit="count/min" creationDate="2026-02-10 08:00:05 +1100" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:00:00 +1100" value="61">\n` +
  `  <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="1"/>\n </Record>\n`;

const STEPS = ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Example Phone" sourceVersion="19.2" unit="count" creationDate="2026-02-10 08:10:00 +1100" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:09:30 +1100" value="412"/>\n`;

const SLEEP = ` <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="Sam&apos;s Example Watch" sourceVersion="12.0" creationDate="2026-02-10 07:00:00 +1100" startDate="2026-02-09 23:10:00 +1100" endDate="2026-02-10 00:40:00 +1100" value="HKCategoryValueSleepAnalysisAsleepCore">\n  <MetadataEntry key="HKTimeZone" value="Australia/Sydney"/>\n </Record>\n`;

const HRV = ` <Record type="HKQuantityTypeIdentifierHeartRateVariabilitySDNN" sourceName="Sam&apos;s Example Watch" sourceVersion="12.0" device="${DEVICE("300a1b2c0")}" unit="ms" creationDate="2026-01-31 23:59:10 +1100" startDate="2026-01-31 23:58:00 +1100" endDate="2026-01-31 23:59:05 +1100" value="48.2137">\n` +
  `  <HeartRateVariabilityMetadataList>\n` +
  `   <InstantaneousBeatsPerMinute bpm="58" time="11:58:01.25 pm"/>\n` +
  `   <InstantaneousBeatsPerMinute bpm="60" time="11:58:02.31 pm"/>\n` +
  `   <InstantaneousBeatsPerMinute bpm="57" time="11:58:03.4 pm"/>\n` +
  `  </HeartRateVariabilityMetadataList>\n </Record>\n`;

const WORKOUT = ` <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="31.5" durationUnit="min" sourceName="Sam&apos;s Example Watch" sourceVersion="12.0" device="${DEVICE("300a1b2c0")}" creationDate="2026-02-11 07:02:00 +1100" startDate="2026-02-11 06:30:00 +1100" endDate="2026-02-11 07:01:30 +1100">\n` +
  `  <MetadataEntry key="HKIndoorWorkout" value="0"/>\n` +
  `  <WorkoutEvent type="HKWorkoutEventTypeSegment" date="2026-02-11 06:30:00 +1100" duration="5.1" durationUnit="min"/>\n` +
  `  <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="2026-02-11 06:30:00 +1100" endDate="2026-02-11 07:01:30 +1100" average="151.2" minimum="102" maximum="171" unit="count/min"/>\n` +
  `  <Record type="HKQuantityTypeIdentifierWorkoutEffortScore" sourceName="Sam&apos;s Example Watch" sourceVersion="12.0" unit="appleEffortScore" creationDate="2026-02-11 07:02:00 +1100" startDate="2026-02-11 06:30:00 +1100" endDate="2026-02-11 07:01:30 +1100" value="6"/>\n` +
  ` </Workout>\n`;

const EFFORT_TOP = ` <Record type="HKQuantityTypeIdentifierWorkoutEffortScore" sourceName="Sam&apos;s Example Watch" sourceVersion="12.0" unit="appleEffortScore" creationDate="2026-02-11 07:02:00 +1100" startDate="2026-02-11 06:30:00 +1100" endDate="2026-02-11 07:01:30 +1100" value="6"/>\n`;

const SUMMARY = ` <ActivitySummary dateComponents="2026-02-10" activeEnergyBurned="512.3" activeEnergyBurnedGoal="600" activeEnergyBurnedUnit="kcal" appleMoveTime="0" appleMoveTimeGoal="0" appleExerciseTime="34" appleExerciseTimeGoal="30" appleStandHours="11" appleStandHoursGoal="12"/>\n`;

const FULL = doc(HEART() + STEPS + SLEEP + HRV + WORKOUT + EFFORT_TOP + SUMMARY);

function scan(text: string, chunk?: number): ScanResult {
  return scanBytes(encoder.encode(text), chunk);
}

function rows(r: ScanResult): PlainRecord[] {
  const out: PlainRecord[] = [];
  for (let i = 0; i < r.records.n; i++) out.push(readRecord(r.records, i));
  return out;
}

/** Everything a scan produced, in a form that two scans can be compared by. */
function fingerprint(r: ScanResult) {
  const digests: Record<string, string> = {};
  r.buckets.forEach((b, id) => {
    digests[`${r.records.strings.get(b.typeId)}|${monthKey(b.monthIndex)}`] = digestHex(b.count, r.bucketSums, id * 4);
  });
  return {
    header: r.header,
    rows: rows(r),
    digests,
    elements: r.elements.map((e) => ({ ...e, hash: Array.from(e.hash) })),
    stats: { ...r.stats, bytes: 0 },
  };
}

const utc = (iso: string) => Date.parse(iso) / 1000;

describe("a well-formed export", () => {
  const r = scan(FULL);

  it("reads the header", () => {
    expect(r.header.formatVersion).toBe("17");
    expect(r.header.locale).toBe("en_AU");
    expect(r.header.exportDate).toBe(utc("2026-02-28T22:00:00Z"));
    expect(r.header.exportOffsetMinutes).toBe(660);
    expect(r.header.me.HKCharacteristicTypeIdentifierDateOfBirth).toBe("1990-01-01");
    expect(r.stats.closed).toBe(true);
    expect(r.stats.truncated).toBe(false);
    expect(r.stats.malformed).toBe(0);
  });

  it("reads every top-level record into the table", () => {
    const all = rows(r);
    expect(all.map((x) => x.type)).toEqual([
      "HKQuantityTypeIdentifierHeartRate",
      "HKQuantityTypeIdentifierStepCount",
      "HKCategoryTypeIdentifierSleepAnalysis",
      "HKQuantityTypeIdentifierHeartRateVariabilitySDNN",
      "HKQuantityTypeIdentifierWorkoutEffortScore",
    ]);
    const heart = all[0]!;
    expect(heart.source).toBe("Sam's Example Watch");
    expect(heart.version).toBe("12.0");
    expect(heart.unit).toBe("count/min");
    expect(heart.value).toBe(61);
    expect(heart.start).toBe(utc("2026-02-09T21:00:00Z"));
    expect(heart.end).toBe(heart.start);
    expect(heart.creation).toBe(heart.start + 5);
    expect(heart.tz).toBe(660);
    expect(heart.metadata).toEqual([["HKMetadataKeyHeartRateMotionContext", "1"]]);
    expect(heart.device.startsWith("<<HKDevice>, name:Example Watch")).toBe(true);
    expect(heart.device).not.toContain("0x");

    const steps = all[1]!;
    expect(steps.device).toBe("");
    expect(steps.metadata).toEqual([]);
    expect(steps.end - steps.start).toBe(570);

    const sleep = all[2]!;
    expect(sleep.value).toBe("HKCategoryValueSleepAnalysisAsleepCore");
    expect(sleep.metadata).toEqual([["HKTimeZone", "Australia/Sydney"]]);
  });

  it("reads heart-rate-variability beats", () => {
    const hrv = rows(r)[3]!;
    expect(hrv.value).toBe(48.2137);
    expect(hrv.beats).toEqual([
      { bpm: 58, centis: ((23 * 60 + 58) * 60 + 1) * 100 + 25 },
      { bpm: 60, centis: ((23 * 60 + 58) * 60 + 2) * 100 + 31 },
      { bpm: 57, centis: ((23 * 60 + 58) * 60 + 3) * 100 + 40 },
    ]);
    expect(r.records.beats.count).toBe(3);
  });

  it("keeps a record nested in a workout inside the workout only", () => {
    // The same effort score appears at the top level too, and must be counted once.
    expect(r.stats.records).toBe(5);
    expect(r.stats.elementsByTag).toEqual({ ExportDate: 1, Me: 1, Workout: 1, ActivitySummary: 1, Record: 5 });
    expect(r.stats.nestedByTag.Record).toBe(1);
    const workout = r.elements[0]!;
    expect(workout.tag).toBe("Workout");
    expect(workout.subtype).toBe("HKWorkoutActivityTypeRunning");
    expect(workout.month).toBe("2026-02");
    expect(workout.start).toBe(utc("2026-02-10T19:30:00Z"));
    expect(workout.node[2].map((c) => c[0])).toEqual(["MetadataEntry", "WorkoutEvent", "WorkoutStatistics", "Record"]);
  });

  it("dates an activity summary by its calendar day", () => {
    const summary = r.elements[1]!;
    expect(summary.tag).toBe("ActivitySummary");
    expect(summary.start).toBe(utc("2026-02-10T00:00:00Z"));
    expect(summary.month).toBe("2026-02");
  });

  it("groups records by type and UTC month", () => {
    const keys = r.buckets.map((b) => `${r.records.strings.get(b.typeId)}|${monthKey(b.monthIndex)}|${b.count}`);
    expect(keys).toEqual([
      "HKQuantityTypeIdentifierHeartRate|2026-02|1",
      "HKQuantityTypeIdentifierStepCount|2026-02|1",
      "HKCategoryTypeIdentifierSleepAnalysis|2026-02|1",
      // 23:58 on 31 January in Sydney is 12:58 UTC on 31 January.
      "HKQuantityTypeIdentifierHeartRateVariabilitySDNN|2026-01|1",
      "HKQuantityTypeIdentifierWorkoutEffortScore|2026-02|1",
    ]);
    expect(r.stats.offsets).toEqual({ "660": 5 });
  });
});

describe("chunk boundaries", () => {
  const whole = fingerprint(scan(FULL, 1 << 20));
  const bytes = encoder.encode(FULL);

  it("gives the same result when the stream is cut at any single byte", () => {
    for (let cut = 1; cut < bytes.length; cut++) {
      const s = new HealthScanner();
      s.push(bytes.subarray(0, cut));
      s.push(bytes.subarray(cut));
      const got = fingerprint(s.finish());
      if (JSON.stringify(got) !== JSON.stringify(whole)) {
        expect(got, `cut at byte ${cut}`).toEqual(whole);
      }
    }
  });

  it("gives the same result for tiny and irregular chunks", () => {
    for (const size of [1, 2, 3, 7, 64, 255, 1000]) {
      expect(fingerprint(scan(FULL, size)), `chunk size ${size}`).toEqual(whole);
    }
    let x = 99;
    const s = new HealthScanner();
    for (let at = 0; at < bytes.length; ) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      const n = 1 + (x % 97);
      s.push(bytes.subarray(at, Math.min(bytes.length, at + n)));
      at += n;
    }
    expect(fingerprint(s.finish())).toEqual(whole);
  });

  it("does not keep a reference to the caller's buffer", () => {
    const s = new HealthScanner();
    const copy = bytes.slice();
    s.push(copy.subarray(0, 700));
    copy.fill(0, 0, 700);
    s.push(copy.subarray(700));
    expect(fingerprint(s.finish())).toEqual(whole);
  });
});

describe("record identity", () => {
  const identities = (text: string) => rows(scan(text)).map((x) => x.identity);

  it("ignores the UTC offset the export was written with", () => {
    // The same instants, written as a phone in Sydney and as the same phone in Singapore.
    const sydney = doc(
      ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Example Phone" sourceVersion="19.2" unit="count" creationDate="2026-02-10 08:10:00 +1100" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:09:30 +1100" value="412"/>\n`,
    );
    const singapore = doc(
      ` <Record type="HKQuantityTypeIdentifierStepCount" sourceName="Example Phone" sourceVersion="19.2" unit="count" creationDate="2026-02-10 05:10:00 +0800" startDate="2026-02-10 05:00:00 +0800" endDate="2026-02-10 05:09:30 +0800" value="412"/>\n`,
      "2026-03-01 06:00:00 +0800",
    );
    expect(identities(singapore)).toEqual(identities(sydney));
    expect(fingerprint(scan(singapore)).digests).toEqual(fingerprint(scan(sydney)).digests);
    expect(rows(scan(singapore))[0]!.tz).toBe(480);
  });

  it("ignores the memory address in the device text and nothing else in it", () => {
    const a = identities(doc(HEART("300a1b2c0")));
    const b = identities(doc(HEART("7f9e8d7c6b5a")));
    expect(b).toEqual(a);
    const otherSoftware = identities(doc(HEART().replace("software:12.0", "software:12.1")));
    expect(otherSoftware).not.toEqual(a);
  });

  it("ignores attribute order, metadata order and the wording of beat times", () => {
    const base = ` <Record type="T" sourceName="S" unit="u" creationDate="2026-02-10 08:00:00 +1100" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="5">\n  <MetadataEntry key="b" value="2"/>\n  <MetadataEntry key="a" value="1"/>\n  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute bpm="61" time="8:00:01.00 am"/></HeartRateVariabilityMetadataList>\n </Record>\n`;
    const shuffled = ` <Record value="5" endDate="2026-02-10 08:01:00 +1100" startDate="2026-02-10 08:00:00 +1100" creationDate="2026-02-10 08:00:00 +1100" unit="u" sourceName="S" type="T">\n  <MetadataEntry value="1" key="a"/>\n  <MetadataEntry key="b" value="2"/>\n  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute time="08:00:01,00" bpm="61"/></HeartRateVariabilityMetadataList>\n </Record>\n`;
    expect(identities(doc(shuffled))).toEqual(identities(doc(base)));
  });

  it("changes when any meaningful field changes", () => {
    const base = identities(doc(HEART()))[0]!;
    const variants = [
      HEART().replace('value="61"', 'value="62"'),
      HEART().replace('unit="count/min"', 'unit="count/s"'),
      HEART().replace("Sam&apos;s Example Watch", "Sam&apos;s Other Watch"),
      HEART().replace('sourceVersion="12.0"', 'sourceVersion="12.1"'),
      HEART().replace('startDate="2026-02-10 08:00:00', 'startDate="2026-02-10 07:59:59'),
      HEART().replace('endDate="2026-02-10 08:00:00', 'endDate="2026-02-10 08:00:01'),
      HEART().replace('creationDate="2026-02-10 08:00:05', 'creationDate="2026-02-10 08:00:06'),
      HEART().replace('MotionContext" value="1"', 'MotionContext" value="2"'),
      HEART().replace("HKQuantityTypeIdentifierHeartRate", "HKQuantityTypeIdentifierRestingHeartRate"),
      HEART().replace(/ device="[^"]*"/, ""),
      HEART().replace(/\n  <MetadataEntry[^\n]*/, ""),
    ];
    const seen = new Set([base]);
    for (const v of variants) {
      const id = identities(doc(v))[0]!;
      expect(seen.has(id), v).toBe(false);
      seen.add(id);
    }
  });

  it("tells a text value from the same digits as a number, and a missing value from an empty one", () => {
    const rec = (valueAttr: string) =>
      doc(` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100"${valueAttr}/>\n`);
    const ids = [rec(""), rec(' value=""'), rec(' value="0"'), rec(' value="zero"')].map((d) => identities(d)[0]!);
    expect(new Set(ids).size).toBe(4);
    expect(rows(scan(rec("")))[0]!.value).toBeNull();
    expect(rows(scan(rec(' value=""')))[0]!.value).toBe("");
  });

  it("counts two identical readings twice", () => {
    const one = fingerprint(scan(doc(STEPS))).digests;
    const two = fingerprint(scan(doc(STEPS + STEPS))).digests;
    const key = "HKQuantityTypeIdentifierStepCount|2026-02";
    expect(two[key]!.slice(0, 8)).toBe("00000002");
    expect(two[key]).not.toBe(one[key]);
  });

  it("does not depend on the order of records in the file", () => {
    const forward = fingerprint(scan(doc(HEART() + STEPS + HEART("abc") + SLEEP))).digests;
    const backward = fingerprint(scan(doc(SLEEP + HEART("def") + STEPS + HEART()))).digests;
    expect(backward).toEqual(forward);
  });
});

describe("values", () => {
  it("parses decimals exactly as Number() does", () => {
    const texts = ["0", "-0", "1", "61", "0.5", "-12.75", "48.2137", "0.0000001234", "123456789012345", "1234567890123456789",
      "0.1", "0.2", "0.30000000000000004", "72.59999999999999", "1e3", "1.5E-7", "+4", ".5", "5.", "000123.4500", "9007199254740993",
      "179.99999999999997", "4.35", "1.005", "8.345", "0.000001", "123456.789012345678901234567"];
    let x = 7;
    for (let i = 0; i < 3000; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      const whole = x % 100000;
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      const digits = x % 12;
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      texts.push(`${x % 3 === 0 ? "-" : ""}${whole}${digits ? "." + String(x).padStart(10, "0").slice(0, digits) : ""}`);
    }
    const body = texts
      .map((t) => ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="${t}"/>\n`)
      .join("");
    const got = rows(scan(doc(body)));
    expect(got).toHaveLength(texts.length);
    for (let i = 0; i < texts.length; i++) {
      expect(Object.is(got[i]!.value, Number(texts[i])) || (got[i]!.value === 0 && Number(texts[i]) === 0), texts[i]).toBe(true);
    }
  });

  it("keeps values that are not numbers as text", () => {
    const body = ["HKCategoryValueNotApplicable", "NaN", "Infinity", "12 mg", "1,5", "--1", "0x10"]
      .map((t) => ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="${t}"/>\n`)
      .join("");
    expect(rows(scan(doc(body))).map((x) => x.value)).toEqual(["HKCategoryValueNotApplicable", "NaN", "Infinity", "12 mg", "1,5", "--1", "0x10"]);
  });

  it("decodes entities and keeps non-ASCII text across chunk boundaries", () => {
    const body = ` <Record type="T" sourceName="Zoë &amp; José&#8217;s &#x231A; &lt;Watch&gt;" unit="µg/m³" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="1">\n  <MetadataEntry key="note" value="a &quot;quoted&quot; café"/>\n </Record>\n`;
    for (const chunk of [1 << 20, 1, 3, 5]) {
      const rec = rows(scan(doc(body), chunk))[0]!;
      expect(rec.source).toBe("Zoë & José’s ⌚ <Watch>");
      expect(rec.unit).toBe("µg/m³");
      expect(rec.metadata).toEqual([["note", 'a "quoted" café']]);
    }
    expect(decodeEntities("&unknown; &#0; &amp;amp;")).toBe("&unknown; &#0; &amp;");
  });

  it("accepts single-quoted attributes and ISO dates", () => {
    const body = ` <Record type='T' sourceName='S "two"' startDate='2026-02-10T08:00:00.5+11:00' endDate='2026-02-09T21:01:00Z' value='3'/>\n`;
    const rec = rows(scan(doc(body)))[0]!;
    expect(rec.source).toBe('S "two"');
    expect(rec.start).toBe(utc("2026-02-09T21:00:00Z") + 0.5);
    expect(rec.end).toBe(utc("2026-02-09T21:01:00Z"));
    expect(rec.creation).toBeNull();
  });

  it("reads beat clock times in 12-hour and 24-hour forms", () => {
    const beat = (time: string) =>
      rows(scan(doc(` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="1">\n  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute bpm="60" time="${time}"/></HeartRateVariabilityMetadataList>\n </Record>\n`)))[0]!
        .beats[0]!.centis;
    const at = (h: number, m: number, s: number, c: number) => ((h * 60 + m) * 60 + s) * 100 + c;
    expect(beat("7:46:38.87 pm")).toBe(at(19, 46, 38, 87));
    expect(beat("12:00:00.00 am")).toBe(at(0, 0, 0, 0));
    expect(beat("12:30:00.50 pm")).toBe(at(12, 30, 0, 50));
    expect(beat("11:59:59.99 PM")).toBe(at(23, 59, 59, 99));
    expect(beat("19:46:38,87")).toBe(at(19, 46, 38, 87));
    expect(beat("7:46:38.8 pm")).toBe(at(19, 46, 38, 80));
    expect(beat("07:46:38")).toBe(at(7, 46, 38, 0));
    expect(beat("soon")).toBe(-1);
    expect(beat("25:00:00.00")).toBe(-1);
  });
});

describe("things this version does not know", () => {
  it("keeps unknown attributes and children of a record, and they count toward identity", () => {
    const plain = ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="1"/>\n`;
    const extra = ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="1" confidence="high">\n  <FutureThing level="3"><Inner when="2026-02-10 08:00:30 +1100"/></FutureThing>\n </Record>\n`;
    const sameInstantElsewhere = extra.replace("2026-02-10 08:00:30 +1100", "2026-02-10 05:00:30 +0800");
    const a = rows(scan(doc(plain)))[0]!;
    const b = rows(scan(doc(extra)))[0]!;
    const c = rows(scan(doc(sameInstantElsewhere)))[0]!;
    expect(b.extras.map((x) => JSON.parse(x))).toEqual([
      ["@", [["confidence", "high"]], []],
      ["FutureThing", [["level", "3"]], [["Inner", [["when", "2026-02-10 08:00:30 +1100"]], []]]],
    ]);
    expect(b.identity).not.toBe(a.identity);
    expect(c.identity).toBe(b.identity);
  });

  it("keeps unknown top-level elements as generic elements", () => {
    const r = scan(doc(` <FutureElement type="HKFutureType" startDate="2026-02-10 08:00:00 +1100">some text<Child a="1"/></FutureElement>\n` + STEPS));
    expect(r.stats.records).toBe(1);
    expect(r.elements).toHaveLength(1);
    expect(r.elements[0]).toMatchObject({ tag: "FutureElement", subtype: "HKFutureType", month: "2026-02" });
    expect(r.elements[0]!.node[2]).toEqual([
      ["#text", [["value", "some text"]], []],
      ["Child", [["a", "1"]], []],
    ]);
  });

  it("gives an undated element the month 0000-00", () => {
    const r = scan(doc(` <Audiogram type="HKDataTypeIdentifierAudiogram" sourceName="S"/>\n`));
    expect(r.elements[0]).toMatchObject({ tag: "Audiogram", month: "0000-00" });
  });
});

describe("damaged input", () => {
  const good = (n: number) =>
    ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="${n}"/>\n`;

  const cases: [name: string, broken: string][] = [
    ["an attribute with no quotes", ` <Record type=T sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9"/>\n`],
    ["an unreadable date", ` <Record type="T" sourceName="S" startDate="yesterday" endDate="2026-02-10 08:01:00 +1100" value="9"/>\n`],
    ["a month that does not exist", ` <Record type="T" sourceName="S" startDate="2026-13-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9"/>\n`],
    ["a record with no type", ` <Record sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9"/>\n`],
    ["a record with no end date", ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" value="9"/>\n`],
    ["a record that is never closed", ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9"\n`],
    ["a quote that is never closed", ` <Record type="T sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9"/>\n`],
    ["the wrong close tag", ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9">\n </Workout>\n`],
    ["a beat with no bpm", ` <Record type="T" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9">\n  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute time="8:00:00.00 am"/></HeartRateVariabilityMetadataList>\n </Record>\n`],
    ["a workout with mismatched children", ` <Workout workoutActivityType="X" startDate="2026-02-10 08:00:00 +1100"><WorkoutEvent></Workout>\n`],
    ["binary noise", ` <Record \u0000\u0001\u0002 <<<< >>>> "' =\n`],
  ];

  for (const [name, broken] of cases) {
    it(`skips ${name} and keeps everything around it`, () => {
      for (const chunk of [1 << 20, 1, 13]) {
        const r = scan(doc(good(1) + broken + good(2) + STEPS + good(3)), chunk);
        expect(rows(r).map((x) => x.value), `chunk ${chunk}`).toEqual([1, 2, 412, 3]);
        expect(r.stats.malformed, `chunk ${chunk}`).toBe(1);
        expect(r.stats.malformedSamples).toHaveLength(1);
        expect(r.stats.malformedSamples[0]!.reason).not.toBe("");
        expect(r.stats.closed).toBe(true);
        expect(r.stats.truncated).toBe(false);
      }
    });
  }

  it("leaves no trace of a skipped record's beats or bucket", () => {
    const broken = ` <Record type="Never" sourceName="S" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100" value="9">\n  <HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute bpm="50" time="8:00:00.00 am"/><Oops/></HeartRateVariabilityMetadataList>\n </Record>\n`;
    const r = scan(doc(broken + HRV));
    expect(r.stats.malformed).toBe(1);
    expect(r.records.beats.count).toBe(3);
    expect(rows(r)[0]!.beats.map((b) => b.bpm)).toEqual([58, 60, 57]);
    expect(r.buckets).toHaveLength(1);
  });

  it("reports the byte offset and a short snippet of what it skipped", () => {
    const text = doc(good(1) + ` <Record type="T" startDate="never" endDate="never"/>\n` + good(2));
    const r = scan(text, 17);
    const sample = r.stats.malformedSamples[0]!;
    expect(sample.offset).toBe(encoder.encode(text.slice(0, text.indexOf('<Record type="T" startDate="never"'))).length);
    expect(sample.snippet.startsWith('<Record type="T" startDate="never"')).toBe(true);
    expect(sample.snippet.length).toBeLessThanOrEqual(160);
  });

  it("marks input that stops before the closing tag as not closed", () => {
    const text = doc(good(1) + good(2));
    const cutClean = text.slice(0, text.indexOf("</HealthData>"));
    const a = scan(cutClean);
    expect(a.stats.closed).toBe(false);
    expect(a.stats.truncated).toBe(false);
    expect(rows(a).map((x) => x.value)).toEqual([1, 2]);

    const cutInside = text.slice(0, text.lastIndexOf("endDate") + 12);
    const b = scan(cutInside, 9);
    expect(b.stats.closed).toBe(false);
    expect(b.stats.truncated).toBe(true);
    expect(rows(b).map((x) => x.value)).toEqual([1]);
    expect(b.stats.malformed).toBe(1);
  });

  it("ignores anything after the closing tag and anything that is not a health export", () => {
    const r = scan(doc(good(1)) + good(2));
    expect(rows(r).map((x) => x.value)).toEqual([1]);
    const other = scan(`<?xml version="1.0"?><ClinicalDocument><Record type="T" startDate="2026-02-10 08:00:00 +1100" endDate="2026-02-10 08:01:00 +1100"/></ClinicalDocument>`);
    expect(other.stats.records).toBe(0);
    expect(other.stats.closed).toBe(false);
    expect(scan("").stats).toMatchObject({ records: 0, closed: false, truncated: false, malformed: 0 });
  });

  it("gives up on a single element larger than 32 MB without buffering the rest of the file", () => {
    const s = new HealthScanner();
    s.push(encoder.encode(PROLOG + `<HealthData locale="en_AU">\n` + good(1) + ` <Workout note="`));
    const filler = new Uint8Array(4 << 20).fill(120);
    for (let i = 0; i < 9; i++) s.push(filler);
    s.push(encoder.encode(`"/>\n` + good(2) + `</HealthData>`));
    const r = s.finish();
    expect(rows(r).map((x) => x.value)).toEqual([1, 2]);
    expect(r.stats.malformed).toBe(1);
    expect(r.stats.malformedSamples[0]!.reason).toContain("32 MB");
    expect(r.stats.closed).toBe(true);
  });

  it("refuses input after finish", () => {
    const s = new HealthScanner();
    s.finish();
    expect(() => s.push(encoder.encode("<a/>"))).toThrow();
  });
});

describe("many records", () => {
  it("grows its tables and keeps bucket digests consistent with per-record identities", () => {
    let body = "";
    const types = ["A", "B", "C"];
    for (let i = 0; i < 20000; i++) {
      const day = 1 + (i % 28);
      const month = 1 + (i % 12);
      body += ` <Record type="${types[Math.floor(i / 12) % 3]}" sourceName="S${i % 5}" unit="u" startDate="2025-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} 12:00:00 +0000" endDate="2025-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} 12:00:01 +0000" value="${i}">\n  <MetadataEntry key="k" value="v${i % 700}"/>\n </Record>\n`;
    }
    const r = scan(doc(body), 65536);
    expect(r.stats.records).toBe(20000);
    expect(r.buckets).toHaveLength(36);
    const sums = new Uint32Array(r.buckets.length * 4);
    const counts = new Array<number>(r.buckets.length).fill(0);
    for (let i = 0; i < r.records.n; i++) {
      const b = r.records.bucket[i]!;
      counts[b]!++;
      for (let k = 0; k < 4; k++) sums[b * 4 + k] = sums[b * 4 + k]! + r.records.hash[i * 4 + k]!;
    }
    r.buckets.forEach((b, id) => {
      expect(b.count).toBe(counts[id]);
      expect(digestHex(b.count, r.bucketSums, id * 4)).toBe(digestHex(counts[id]!, sums, id * 4));
    });
    expect(new Set(rows(r).map((x) => x.identity)).size).toBe(20000);
  });
});
