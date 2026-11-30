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
`scripts/package-artifact.mjs` turns Vite's output into that shape. `window.print()` does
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

**E3. Records nest.** A `<Record>` can appear inside `<Workout>` (effort scores) and inside
`<Correlation>`. The scanner emits these as ordinary records with a parent reference.

**E4. HRV beat times are locale clock strings** (`7:46:38.87 pm`), written in the real local
zone, so they can sit an hour away from the record's own `+1100` date. Identity uses the
beat count and the bpm sequence, never the time strings. Beats are stored as offsets from
the first beat.

**E5. File order is not chronological,** within a type or overall. Nothing may assume order.

**E6. Units follow the user's Health preferences** (energy arrived in kJ, distance in km,
workout temperature in degF, humidity as `6100 %`). A unit change in Health would rewrite
every value of a type. The reconciler classifies "same type, source and times, different
unit" as a unit change, not as revisions.

**E7. New elements in version 17:** `WorkoutZoneGroup`/`WorkoutZone`,
`WorkoutStrengthTraining`/`StrengthExercise`/`StrengthSet`/`StrengthMetric`/`Rest`,
`VisionPrescription`, `Audiogram`/`SensitivityPoint`. Unknown elements are kept generically.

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

**S4. One pass, columnar, in memory.** The scanner appends every record to per-bucket
typed-array builders while it hashes. At about 30 bytes a record this is 35 MB for a
1.15-million-record export. A spill-to-staging path for archives above roughly 20 million
records is deferred to F8, when the multi-year benchmark decides whether it is needed.
