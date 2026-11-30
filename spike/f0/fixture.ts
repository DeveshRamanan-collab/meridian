/**
 * A small synthetic Apple Health export for the F0 page's own tests, in the shape
 * docs/apple-export-format.md describes. Every value is invented. Source names carry the
 * multi-byte characters real ones do (U+2019, U+00A0, accented letters, CJK), so the tests
 * see whether text chunks from a child process carry them intact.
 *
 * The fixture also lists the strings that must never reach the F0 report: source names,
 * record type names, one distinctive value per record, and the file names in the archive.
 */

import { makeZip } from "../../tests/helpers/zip";

export const FIXTURE_SOURCES = ["Zoë’s iPhone", "Ádám’s Apple Watch", "小林のiPhone", "Søren’s Ring"];

export const FIXTURE_TYPES = [
  "HKQuantityTypeIdentifierStepCount",
  "HKQuantityTypeIdentifierHeartRate",
  "HKQuantityTypeIdentifierHeartRateVariabilitySDNN",
  "HKQuantityTypeIdentifierActiveEnergyBurned",
  "HKCategoryTypeIdentifierSleepAnalysis",
];

const UNITS: Record<string, string | undefined> = {
  HKQuantityTypeIdentifierStepCount: "count",
  HKQuantityTypeIdentifierHeartRate: "count/min",
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: "ms",
  HKQuantityTypeIdentifierActiveEnergyBurned: "kJ",
};

export const FIXTURE_ENTRY_NAMES = [
  "apple_health_export/export.xml",
  "apple_health_export/export_cda.xml",
  "apple_health_export/electrocardiograms/ecg_2025-05-23.csv",
];

export interface Fixture {
  zip: Uint8Array;
  records: number;
  xmlBytes: number;
  /** Strings from the export that the report must not contain. */
  privateStrings: string[];
}

/** A fixed pseudo-random sequence, so the fixture is the same on every run. */
function random(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

const escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function stamp(day: number, minute: number): string {
  const date = new Date(Date.UTC(2026, 5, 1 + day, 0, minute));
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `2026-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:00 +1100`;
}

export function buildFixture(records = 400): Fixture {
  const next = random(0x5eed);
  const values: string[] = [];
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!DOCTYPE HealthData [",
    "<!-- HealthKit Export Version: 17 -->",
    "<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary)*)>",
    "]>",
    '<HealthData locale="en_AU">',
    ' <ExportDate value="2026-11-30 09:00:00 +1100"/>',
    ' <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>',
  ];
  for (let i = 0; i < records; i++) {
    const type = FIXTURE_TYPES[i % FIXTURE_TYPES.length];
    const source = FIXTURE_SOURCES[Math.floor(next() * FIXTURE_SOURCES.length)];
    const unit = UNITS[type];
    const start = stamp(i % 28, Math.floor(next() * 1400));
    // Distinctive invented values (seven significant digits never appear by accident).
    const value =
      type === "HKCategoryTypeIdentifierSleepAnalysis" ? "HKCategoryValueSleepAnalysisAsleepCore" : (1000 + next() * 8000).toFixed(3);
    if (!value.startsWith("HK")) values.push(value);
    const device =
      unit === undefined
        ? ""
        : ` device="${escape(`<<HKDevice: 0x7a${(i * 7919).toString(16)}>, name:Phone, manufacturer:Example Co., model:Phone, software:26.1>`)}"`;
    const attributes =
      `type="${type}" sourceName="${escape(source)}" sourceVersion="26.1"${device}` +
      `${unit ? ` unit="${unit}"` : ""} creationDate="${start}" startDate="${start}" endDate="${start}" value="${value}"`;
    if (type === "HKQuantityTypeIdentifierHeartRateVariabilitySDNN") {
      lines.push(` <Record ${attributes}>`, '  <MetadataEntry key="HKAlgorithmVersion" value="2"/>', "  <HeartRateVariabilityMetadataList>");
      for (let beat = 0; beat < 3; beat++) lines.push(`   <InstantaneousBeatsPerMinute bpm="${60 + beat}" time="7:46:3${beat}.50 pm"/>`);
      lines.push("  </HeartRateVariabilityMetadataList>", " </Record>");
    } else if (type === "HKQuantityTypeIdentifierHeartRate") {
      lines.push(` <Record ${attributes}>`, '  <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="1"/>', " </Record>");
    } else {
      lines.push(` <Record ${attributes}/>`);
    }
  }
  lines.push("</HealthData>", "");
  const xml = new TextEncoder().encode(lines.join("\n"));

  // The CDA copy is stored uncompressed so the archive is big enough (about 200 KB) for the
  // low read cap test to need the split path.
  const cda = ['<?xml version="1.0" encoding="UTF-8"?>', "<ClinicalDocument>"];
  for (let i = 0; cda.join("\n").length < 180_000; i++) {
    cda.push(`<entry><observation><code code="F0-${i}"/><value value="${(next() * 100).toFixed(2)}"/></observation></entry>`);
  }
  cda.push("</ClinicalDocument>", "");
  const ecg = ["Name,Fixture Person", "Sample Rate,512 hertz", ...Array.from({ length: 200 }, () => (next() * 300 - 150).toFixed(3))];

  const zip = makeZip(
    [
      { name: FIXTURE_ENTRY_NAMES[0], data: xml },
      { name: FIXTURE_ENTRY_NAMES[1], data: new TextEncoder().encode(cda.join("\n")), stored: true },
      { name: FIXTURE_ENTRY_NAMES[2], data: new TextEncoder().encode(ecg.join("\n")) },
    ],
    { dataDescriptors: true },
  );
  return {
    zip,
    records,
    xmlBytes: xml.length,
    privateStrings: [
      ...FIXTURE_SOURCES,
      ...FIXTURE_SOURCES.map((name) => escape(name)),
      ...FIXTURE_TYPES,
      ...values.slice(0, 50),
      "HKCategoryValueSleepAnalysisAsleepCore",
      "Fixture Person",
      "ecg_2025-05-23",
    ],
  };
}
