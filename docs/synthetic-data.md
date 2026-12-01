# Synthetic Apple Health exports

Every test in Meridian runs on invented data from the seeded generator in `tools/generate/`.
It simulates one person, "Alex", who lives in Sydney, wears an Apple Watch and carries an
iPhone. It then writes what Health's "Export All Health Data" would produce for Alex at a
chosen moment. With every export it returns the **ground truth**: what the file holds and
what an importer should conclude from it. The same options always give the same bytes.

Nothing here comes from a real export. The date of birth is always `1990-01-01`, and the
device names are "Alex’s Apple Watch" and "Alex’s iPhone".

## Quick start

```sh
npm run gen -- --help
npm run gen -- --list                                    # presets and their exports
npm run gen -- --preset two-exports --seed 7 --out fixtures/generated/two-exports
npm run gen -- --preset tiny --zip --snapshot 1          # one export.zip
```

Each export is written to `<out>/<label>/`. That folder holds either `apple_health_export/`
(`export.xml` plus the ECG, route and clinical files) or, with `--zip`, `export.zip`. It also
holds `truth.json`. Output must go under `fixtures/generated/` (git-ignored) or outside the
repository; the CLI refuses tracked paths.

In a test, one call returns the bytes and the truth:

```ts
import { generate } from "../../tools/generate/index";

const { bytes, truth } = generate("two-exports", 1);              // export.xml of export 1
const zip = generate("tiny", 0, { format: "zip" });               // the whole export.zip
const other = generate("tiny", 1, { seed: 7 });                   // another person, same shape
```

## API (`tools/generate/index.ts`)

The core is pure TypeScript, with no Node or DOM APIs, so it also runs in a Web Worker.
Only `cli.ts` and `node.ts` touch the file system.

```ts
generate(name: PresetName | string, index: number, opt?: GenerateOptions): Generated
renderToBytes(world: World, snapshots: SnapshotSpec[], index: number, opt?: GenerateOptions): Generated
  // GenerateOptions { seed?: number; format?: "xml" | "zip"; files?: boolean; archive?: ArchiveOptions }
  // Generated { bytes: Uint8Array; truth: Truth & { archive?: ArchiveTruth }; files: { path; bytes }[] }

buildWorld(options: WorldOptionsInput): World           // cheap; days are simulated when needed
resolveOptions(options: WorldOptionsInput): WorldOptions // the defaults filled in
preset(name: PresetName | string, seed = 1): Preset     // { name, description, options, snapshots }
getPreset(name, seed = 1): Preset                        // the same
listSnapshots(p: Preset | PresetName): SnapshotSpec[]
snapshotInstant(p: Preset, index: number): number        // UTC seconds

renderSnapshot(world: World, snapshots: SnapshotSpec[], index: number): SnapshotRender
  // .xml(): Generator<Uint8Array>   stream export.xml (consume it once)
  // .files: ArchiveFile[]           { path, chunks() } for the other members, after xml()
  // .truth: Truth                   complete once xml() has finished
archiveChunks(render: SnapshotRender, opt?: ArchiveOptions, onEntry?): Generator<Uint8Array>
  // ArchiveOptions { cdaFillerBytes?: number; zip64?: boolean; level?: number }
cdaFiller(bytes: number): Generator<Uint8Array>          // a filler export_cda.xml
concat(chunks: Iterable<Uint8Array>): Uint8Array

// tools/generate/node.ts (Node only)
writeSnapshot(world, snapshots, index, dir, opt?: { zip?: boolean; archive?: ArchiveOptions; truth?: boolean }): WrittenSnapshot
writeChunks(path: string, chunks: Iterable<Uint8Array>): number
```

Examples:

```ts
// Build a world and list a preset's exports.
const p = preset("two-exports");
const world = buildWorld(p.options);
listSnapshots(p).map((s) => s.label);                    // ["week-8", "week-9", "week-10"]

// Stream one export without holding it in memory.
const r = renderSnapshot(world, p.snapshots, 2);
for (const chunk of r.xml()) scanner.push(chunk);
const truth = r.truth;                                   // ready after the stream ends
for (const f of r.files) console.log(f.path);            // electrocardiograms/…, workout-routes/…

// The same export as zip bytes, then on disk.
const zipBytes = concat(archiveChunks(renderSnapshot(world, p.snapshots, 2)));
writeSnapshot(world, p.snapshots, 2, "fixtures/generated/w10", { zip: true });

// Your own world: any option group may be partial.
const mine = buildWorld({ startDate: "2026-02-01", density: 0.2, content: { bloodPressure: false } });
const out = renderToBytes(mine, [{ label: "only", day: 20, clock: "21:00:00" }], 0);
```

A `SnapshotSpec` is `{ label, day, clock, previous?, units?, malformed?, truncateXml?,
cdaFillerBytes?, order?, zipCorrupt?, zipTruncate? }`. `day` counts from the world's first
day, `clock` is Sydney wall-clock time, and `previous` names the export that the truth's
reconciliation compares against. The option types in `tools/generate/types.ts` document
every field.

## Presets

Sizes are for seed 1 and were measured on this machine.

| Preset | History | Exports | export.xml | Plants |
|---|---|---|---|---|
| `tiny` | 3 days in June 2026, density 0.05 | `day-2`, `day-3` (reconciled against `day-2`) | 0.39 MB and 0.63 MB (1,247 records) | One ECG, unknown record types and one unknown element, 3 legitimate duplicates, a record exactly on local midnight, a late Watch sync that appears in the second export. |
| `bad-input` | the `tiny` world | `malformed`, `truncated-xml`, `corrupt-zip`, `truncated-zip` | 0.34 to 0.63 MB | Two malformed elements of each of the five kinds; export.xml cut mid-element after 60 % of its records; 8 bytes flipped inside export.xml's deflate stream; a zip cut to half its bytes. |
| `fortnight` | 14 days from 23 March 2026, full density | one | 16.9 MB (31,669 records) | The end of daylight saving on 5 April, a trip to Auckland, a late night, a nap after midnight, midnight records, a night without the Watch. |
| `two-exports` | 8 weeks from 3 August 2026, density 0.5 | `week-8`, `week-9`, `week-10`, a week apart | 40.7, 46.0 and 51.5 MB | Every reconciliation case (below). This is the main fixture. |
| `dst` | 1 April to 7 October 2026, data only on 1–13 April and 25 September–7 October | `winter` (+1000), `summer` (+1100) | 2.3 and 5.7 MB | Both 2026 Sydney daylight-saving days (25 and 23 hours), a trip to Tokyo, a nap after midnight, midnight records, a late night. |
| `patterns` | 220 days from 5 January 2026, density 0.05 | one | 49.7 MB | The six statistical patterns (below), with tags and ratings in `truth.logs`. |
| `null` | the `patterns` world | one | 48.9 MB | The same world with every pattern switched off. |
| `year` | 365 days from 1 December 2025, full density | one | 437 MB (820,110 records, 2,247 a day) | Everything a normal year holds. |
| `decade` | 3,650 days from 5 December 2016, full density | one | 4.38 GB (8.2 million records) | Streamed; grouped by type inside 28-day chunks. |

The `tiny` preset is about 0.6 MB rather than the 200 KB first planned. About 430 records a
day come from types that are written once or a few times a day whatever the density
(summaries, sleep stages, resting heart rate and so on), and three days of those already
pass 200 KB.

**`two-exports` reconciliation cases.** Export `week-9` compared with `week-8`:

- 9,556 new records and elements (a record that ended at or after the previous export is new
  even if it started before it, NOTES.md S17).
- 931 late additions. 889 come from a Watch that synced three days late, 37 are the
  corrected night's new sleep intervals, and 5 are records that ended before the previous
  export but were written after it.
- A night whose sleep stages were corrected (same times, new stage: 4 revised records), and a
  night whose times were corrected (32 intervals removed, 37 added late).
- A scale weight corrected by 2.4 kg (1 revised record).
- Two activity summaries whose days the late sync changed (2 revised; their unit changed too).
- A step-counting app's 141 records for eight days removed.
- Energy switched from kJ to kcal (18,017 records, workouts and activity summaries change unit
  and nothing else, NOTES.md S28).
- A Watch software update, and a new Watch with two days of overlap with the old one.
- The export offset changing from +1000 to +1100 when daylight saving starts on
  4 October 2026, so every date in the file changes its offset.

Export `week-10` compared with `week-9`: the iPhone renamed to "Alex’s iPhone 17 Pro",
which changes the source name on 15,430 elements (NOTES.md E9). It also holds a second late
sync that is still invisible at `week-9`.

**Planted patterns** (`patterns`; `null` has none). Each is listed with its size in
`truth.planted.patterns`:

- a 4 bpm step up in resting heart rate on day 120;
- an "alcohol" tag followed by a 6 ms lower HRV the next night;
- a lag-2 association;
- a within-period versus between-period reversal over 28-day periods;
- a recording bias, where ratings are logged on 90 % of bad days and 35 % of good ones;
- an afternoon "fog" rating linked to short nights (75 % against 12 %), with
  counterexamples.

## Ground truth (`truth.json`)

`Truth` in `tools/generate/types.ts` documents every field. The main parts:

- `snapshot`: the export instant, the `ExportDate` text, the offset written on every date,
  the units in force, the file order, and the first and last date.
- `sourcePriority`: source names in resolution order (Watch, then iPhone, then others by
  name).
- `counts`: elements by name at any depth, top-level elements and records by type, nested
  records, records by source, workouts, and attachments.
- `days[]`: one entry per local Sydney day. It holds the day's hours (23, 24 or 25), its
  zone, its flags and its standing hours. For steps, distance, flights, active energy,
  exercise minutes and basal energy it holds three totals: `actual` (what Alex did),
  `bySource` (each source's raw sum) and `resolved` (the reference rule below). It also
  holds the night's sleep with seconds per stage, naps, workouts, resting and walking heart
  rate, the night HRV and respiratory rate, daylight minutes, body mass, and what the day's
  `ActivitySummary` says.
  - **Night HRV and respiratory rate** (`hrvNightMedian`, `respiratoryRateNight`) are both
    medians, as NOTES.md D7 defines them. Each is the median of that night's samples that
    start between sleep onset and final wake. Sleep onset is the start of the first asleep
    interval (core, deep, REM or unspecified), and final wake is the end of the last one;
    both are given in `sleep.onset` and `sleep.finalWake`.
  - **Resting and walking heart rate** are written once for each of Alex's days. A record
    belongs to the date its end falls on, on the clock of the day's `zone`. During a trip that
    is the destination's clock, which can differ from the Sydney date of the record's start.
    Days with a flight have neither.
  - **Standing hours, daylight minutes and body mass** count the records that start on that
    Sydney date.
- `planted`: every planted case and where it is. This covers daylight saving, the trip, late
  nights, the nap, midnight records, nights without the Watch, duplicates, unknown types,
  late syncs, sleep and weight corrections, the removed source, the rename, software
  updates, the device change, the repeated route, malformed elements, and the patterns.
  Per-record detail is given only for planted records.
- `reconciliation`: the counts by type for the change from the `previous` export. The
  categories are `added`, `late`, `revised`, `removed`, `unitChanged`, `renamed`,
  `routePathChanged` and `unchanged`. They follow NOTES.md S13, so an element is "added"
  when it starts at or after the previous export and "late" when it starts before.
  Elements are compared with dates in UTC, without the device address and without the
  route file name, because all three change with the export. `routePathChanged` counts the
  workouts whose route file was renamed; they are also counted in their own category.
- `file`: the size of export.xml, its line count, the line and byte offset of every
  malformed element, and the truncation point.
- `archive` (zip only): the members with their offsets, sizes and CRCs, plus the corruption
  and truncation details.
- `logs`: tags and ratings `{ time, kind, name, value }`. These are not Apple data and are
  never in the XML.

**The reference resolution rule** behind `resolved`, the Health app's own as checked on a real
export (NOTES.md D16):

1. A record counts unless a record from a higher-priority source (the Watch, then the iPhone,
   then other sources) overlaps it in time; then it is dropped whole. Records that only touch
   do not overlap, and a record of zero length lasts one second.
2. Split each counted record's value over the UTC-aligned one-minute bins it overlaps, in
   proportion to the seconds of overlap.
3. Sum the bins. A bin belongs to the local day that contains its start.

The test `tests/generate/independent.ts` implements the rule a second way, second by second,
and the two agree on the `tiny` preset.

## Quirks of real exports that the generator reproduces

These follow `docs/apple-export-format.md` and NOTES.md E1–E9.

- **E1, one offset per file.** Every date carries the phone's offset at export time
  (`+1100` in summer, `+1000` in winter), whatever the record's season. HRV beat times stay
  in true local time (E4), as 12-hour strings such as `7:46:38.87 pm`.
- **E2, device memory addresses.** The address in `<<HKDevice: 0x…>` takes five values per
  device within one export and changes between exports. Everything after it is stable. The
  Watch's sleep records carry no device.
- **E3, nested records written twice.** Records inside a `Workout` (the effort score) or a
  blood-pressure `Correlation` also appear at the top level.
- **E5, file order.** Records are grouped by type and are not chronological within a type.
  Correlations, workouts, activity summaries, clinical records, the audiogram and unknown
  elements follow the records.
- **E6, units.** Values follow the units in force, converted from the true value and
  printed as Apple prints them (at most six significant digits, no trailing zeros).
- **E8, the zip.** Every member is deflated with data descriptors (flag bit 3, zeros in the
  local header). The archive switches to ZIP64 when needed.
- **E9, renamed sources.** After a rename, every record the device ever wrote carries the
  new name.
- Typographic source names, with a curly apostrophe (U+2019) and a no-break space in
  "Apple Watch". There are also legitimately identical readings, unknown record types, a
  legacy-style workout with totals as attributes, and a route run repeatedly.

## Checks

```sh
npx vitest run tests/generate                              # about 20 s
MERIDIAN_SLOW=1 npx vitest run tests/generate/slow.test.ts # year and decade, about 25 s
```

- **Determinism.** Two runs are byte-identical, and the `tiny` export 1 has a pinned size
  and SHA-256 in `generator.test.ts`. Simulating the days in reverse gives the same bytes.
  Changing one option leaves unrelated data unchanged.
- **Format.** A strict checker (`tests/generate/checker.ts`) checks the prolog, one
  element per line, attribute order, escaping, the date shape, one offset per file, the
  device strings and the number format.
- **Counts.** Its counts equal the truth's, and so do the counts from the real scanner
  (`src/ingest/scanner.ts`).
- **Reconciliation.** A plain diff of two exports gives the truth's reconciliation.
- **Planted cases.** Daylight-saving hours, the trip, bad input, zip layout and
  `unzip -t`, and the planted patterns against `null` each have tests.
- **Speed.** Measured on this machine: `year` (437 MB) renders at 79 to 85 MB/s with a
  peak resident memory of 300 to 320 MB. The whole `decade` (4.38 GB) rendered at 93 MB/s
  with a peak of 351 MB, and its live heap stayed between 25 and 29 MB from start to end.
  The slow test renders the first 1.5 GB of `decade` and fails if the live heap grows by
  10 MB or more. Writing export.zip is slower, about 22 MB/s of XML, because of the
  compression.

If you change the generator's output on purpose, update `PINNED_TINY_1` in
`tests/generate/generator.test.ts` and say why in the commit message.

## Decisions and known differences

- **Invented shapes.** The format document does not give the attribute names inside
  `WorkoutStrengthTraining` and `WorkoutActivity`, nor the attributes of the unknown
  `MedicationDoseEvent` element, so these are invented. Only their presence matters to
  Meridian, which keeps unknown parts generically (NOTES.md S9).
- **ECG dates.** The "Recorded Date" line in an ECG CSV uses the export offset, like every
  date in export.xml.
- **Clinical records.** They use the received date as both start and end, because the XML
  carries only `receivedDate`.
- **The export day.** The `ActivitySummary` for the day of the export holds that day so
  far, so the next export revises it. This counts as `revised` in the reconciliation
  (for example the one revision between `tiny`'s two exports).
- **Daylight.** Every planned minute of `TimeInDaylight` is written. Records go near evenly
  spaced points of the awake, watch-on time between about 6:40 am and 5:50 pm; one that does not
  fit there goes into the next free room, or is split over the room left. Before 1 Dec 2026 a
  record that did not fit was dropped, so at the presets' low density about two thirds of the
  minutes were missing and the planted lag-2 link to deep sleep was not in the export (NOTES N7).
- **The resolution rule changed on 1 Dec 2026.** Until then a lower-priority record counted in
  the minutes where no better source had data. Devesh's Health app showed that it drops such a
  record whole (D16), so the rule changed, and with it one `ActivitySummary` in `tiny` export 1
  (its active energy on 2 Jun 2026) and the pinned hash.
- **Route file names.** A route's file name is its end time in the export's offset, so it
  changes when the offset changes, as at `week-9` of `two-exports`.
- **Metadata.** Records carry about 0.48 metadata entries each, against about 0.8 in a real
  export. HRV beats (about 1 per record) and bytes per record (about 530) match.
- **Malformed elements.** A stray `<` in text between elements is skipped by the current
  scanner without being counted, and a non-numeric value is kept as a record with a text
  value. `truth.planted.malformed[].recordKept` and `elementLost` say what a parser should
  find for each.
