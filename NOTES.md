# Meridian decision log

One decision or lesson per entry, with its reason. Update an entry rather than adding a
duplicate. Where an entry changes PLAN.md, it names the section.

## Platform

**P1. Permissions last one published version.** (30 Nov 2026, from `desktop.d.ts`, contract 0.2.99.)
An Allow on an installed artifact lasts until a newer published version loads; the next call
that needs it asks again. So every republish costs the user one Allow click. We publish
milestone builds, not every change, and verify everything else in headless Chromium against
a mock of the `desktop` API whose shapes come from the type definitions.

**P2. Claude cannot click Install or Allow for the user,** and computer use cannot resolve
the Claude desktop app. Mac checks are run by the user; the app writes a self-test report to
`~/Downloads/Meridian/` that Claude reads through folder access.

**P3. The publish skeleton wraps the page.** The published file must not contain
`<!doctype>`, `<html>`, `<head>` or `<body>`; it starts with `<title>` and `<style>`.
`scripts/build.mjs` (esbuild; workers are bundled to strings and started from Blob URLs)
writes the page in that shape. `window.print()` does
nothing in a viewer frame; printing goes through `desktop.window.print()` only.

## Apple Health export (calibrated on a real export, HealthKit Export Version 17)

**E1. The offset on every date is the phone's offset at export time, not the record's.**
A summer export writes `+1100` on winter records too. PLAN.md 16.5 and 18 assume each
record carries its original offset; that is wrong for real exports. Decision: store UTC
seconds only, rebuild local time from the display zone's rules (default Australia/Sydney),
and treat `HKTimeZone` metadata (present on sleep and workout records) as the only
per-record evidence of where the user was. Record identity never includes the offset,
otherwise a winter export would look like a revision of every record.

**E2. The `device` attribute starts with a memory address** (`<<HKDevice: 0x…>, name:…`)
that differs between records and between exports. Identity and the device dictionary use
the device string with that address removed.

**E3. Records nest, and the nested ones are duplicates.** A `<Record>` can appear inside
`<Workout>` (effort scores) and inside `<Correlation>`. Every nested record in the real
export also appears at the top level (365 nested, the same two types 384 times at top level),
and Apple's DTD says the same of correlation children. Decision: a nested record stays inside
its parent's tree and is never emitted as a record, so nothing is counted twice.

**E4. HRV beat times are locale clock strings** (`7:46:38.87 pm` or `11:46:38.87 pm`; a
24-hour locale would write `19:46:38,87`), written in the real local zone, so they can sit an
hour away from the record's own `+1100` date. Identity uses the beat count and the bpm
sequence, never the time strings. Each beat keeps its clock time as centiseconds since local
midnight, or -1 if the text is in a form the scanner does not know.

**E5. File order is not chronological,** within a type or overall. Nothing may assume order.

**E6. Units follow the user's Health preferences** (energy arrived in kJ, distance in km,
workout temperature in degF, humidity as `6100 %`). A unit change in Health would rewrite
every value of a type. The reconciler classifies "same type, source and times, different
unit" as a unit change, not as revisions.

**E7. New elements in version 17:** `WorkoutZoneGroup`/`WorkoutZone`,
`WorkoutStrengthTraining`/`StrengthExercise`/`StrengthSet`/`StrengthMetric`/`Rest`,
`VisionPrescription`, `Audiogram`/`SensitivityPoint`. Unknown elements are kept generically.

**E8. The zip uses data descriptors.** All 40 entries of the real `export.zip` are deflated
with general-purpose flag bit 3 set, so local file headers carry no sizes. A streaming
unzipper that trusts local headers cannot find where an entry ends. Decision: read the
central directory at the end of the archive (with ZIP64 support) and inflate each entry from
its recorded offset and compressed size.

**E9. `sourceName` is the device's current name,** so renaming a phone or watch rewrites the
source on every record it ever wrote. The reconciler detects "same type, times and value,
different source, for every record of that source" and reports one rename, not a million
revisions. The `creation date:` inside the device text belongs to the device entry and is
stable; only the `0x…` address varies.

## Ingest and store

**S1. Buckets are keyed by (element kind, type, UTC month of the start instant),** not local
month as PLAN.md 16.5 says. A bucket key must not change when the display zone changes.

**S2. Identity is defined over parsed values, not raw bytes,** so the same function runs on
a record from XML and on a record read back from an object. That is what lets a changed
bucket be diffed against its stored version without keeping identity columns on disk.

**S3. Objects are self-contained.** Each bucket object carries its own string dictionaries
and is named by its bucket digest (count plus a 128-bit multiset sum). PLAN.md 17.2 put
dictionaries in the manifest, which would make the same bucket encode differently in
different imports and defeat sharing between snapshots.

**S4. One pass, columnar, in memory.** The scanner appends every record, in file order, to
one struct-of-arrays table (`RecordTable`) with a bucket-id column, and accumulates each
bucket's count and identity sums as it goes. Measured on the real export: 90 bytes a record
of column capacity (196 MB for 1.15 million records after doubling), 365 MB/s in Node on the
4-core cloud container. A spill-to-staging path for archives above roughly 10 million
records is deferred to F8, when the multi-year benchmark decides whether it is needed.

**S5. The scanner copies each chunk into its own buffer and ends it with sentinel bytes**
(`"`, `'`, `<`, `>`, `=`, space, newline), so the hot loops test one byte per step with no
bounds check and check for "ran past the end" once, after the loop. An element cut by a chunk
boundary is re-parsed from its start when more bytes arrive, so nothing is committed (rows,
beats, counters) until the whole element has parsed. Two bugs came from breaking that rule:
nested-element counts were once incremented during the parse, and an empty input once
scanned a buffer with no sentinel.

**S6. Repeated attribute text is interned by hashing its bytes in place** (two 32-bit hashes
plus the length, no byte comparison, no string decode after the first sighting). The device
attribute is hashed with the memory address skipped. A deliberate collision would need a
crafted file and could only mislabel text inside that same file, so it crosses no boundary.

**S7. Numbers take a fast path only where it is exact.** A value with at most 15 significant
digits and at most 22 fractional digits is `mantissa / 10^k`, which IEEE division rounds
to the same double as `Number(text)`. Anything else goes through `Number()`. A value that is
not a number is kept as text; `value=""` is distinct from a missing value.

**S8. Damaged input is skipped and counted, never fatal.** An element that cannot be parsed
is recorded (byte offset, reason, first 160 bytes) and the scanner resumes at the next thing
that looks like the start of a top-level element. A single element larger than 32 MB is
treated as damage. Input that ends before `</HealthData>` yields an incomplete snapshot.

**S9. Parts of a record this version does not know are kept, not dropped.** An unknown
attribute or child element is stored with the record as a small parsed tree and takes part
in identity through its canonical text (attributes sorted, dates reduced to UTC, device
address removed), so a later version can read what an earlier one imported.
