# Meridian decision log

One decision or lesson per entry, with its reason. Update an entry rather than adding a
duplicate. Where an entry changes PLAN.md, it names the section.

## How the build is split

**W1. Two threads, split by kind of work** (30 Nov 2026, Devesh's request, agreed by both
threads). Opus 5.5 writes all non-visual code: `src/ingest`, `store`, `derive`, `engine`,
`evidence`, `planner`, `ai`, `workers`, `platform`, `util` and `contracts`; `tools/`
(generator, inventory, bench); `scripts/` (build, packaging); `fixtures/`; `tests/harness`
(the stand-in for the Mac runtime); `spike/f0` (the F0 feasibility page); unit, property and
golden tests; performance. Fable 5.2 writes everything visual: `src/ui`, `src/app` (router,
selection store, views), styles and tokens, the chart kit, the Atlas and its 3D assets,
motion, visual QA and the Playwright visual tests under `tests/ui`.

**W2. The UI reaches the core only through `src/contracts/`.** It holds the data shapes and
the service interfaces (`MeridianCore`: ingest, vault, query, evidence, briefing, logs,
engine and ask; the planner since 1 Dec 2026, L1). The core thread owns the file; the UI thread
asks for changes. A mock implementation backed by seeded synthetic data lets screens be
built before the real core exists, and the real core must pass the same contract tests.

**W3. Git.** Branches `opus/<topic>` and `fable/<topic>`, small pull requests into `main`,
each thread merges its own once tests pass. Shared files (`package.json`, `NOTES.md`,
`FEATURES.md`, build configuration) change in small separate commits with a rebase before
merging. NOTES.md prefixes: the core thread uses P, E, S, D (derive), N (engine),
V (evidence), A (AI), L (the What if? planner) and W; the UI thread uses U (UI) and G (graphics).

**W4. Status lives in `docs/core-status.md`,** not here: what is on main, open branches and
the next steps for the core thread, rewritten at each checkpoint.

**W5. Contract additions for the interface, agreed with the UI thread** (30 Nov 2026). The mock
core (`src/contracts/mock`) is on main, and `tests/contracts/suite.ts` is the contract test
suite the real core must also pass. Added for the Week and Body screens and Ask:
`evidence.factsByIds` (several facts in one call, in order); `evidence.metricStates` (each
metric's week against your normal: value, baseline, signed deviation, standardised deviation,
coverage, a plain label and the backing fact); an optional `better: "higher" | "lower"` on
metrics from one table in `src/derive/catalog.ts`, so the verdict "better" or "worse" comes from
the core, never the interface, and is left out where the catalogue makes no judgement (weight,
temperature, breathing rate, sleep timing); `briefing.react` and `reactions` (one reaction per
card, the latest wins); `ask` (a streamed, validated answer with its queries and definitions
in plain English, A74, and conversations); and soreness pins on log entries (region, optional
surface point, intensity 0 to 10, type). The planner joins `MeridianCore` when agreed.

**W6. Spans and order in the contract** (1 Dec 2026, from the UI thread's use of the mock). A
fact's `comparison.per` says whether its value and baseline cover a day or a week, so a weekly
total's baseline (7 a week) is never drawn against daily bars; a briefing chart's `step` says
which bins to draw. `ingest.receipts()` and `briefing.weeks()` return newest first. The suite
checks both.

**W7. More contract additions for the UI thread** (1 Dec 2026). Ask answer charts carry an
optional `step` ("day" or "week", absent means day), set from the cited fact's
`comparison.per`, so Ask draws weekly totals week by week like the briefing (U25).
`evidence.metricStates` also takes `weeks: IsoWeek[]` and returns states ordered by week then
metric, so a five-week chart is one call, not five. `query.dayColumns()` lists every column of
the day table with its label, unit, family and maturity, including the ones that are not
metrics (`workout.count`, `cov.*`, `log.*`), so the interface never guesses column ids. The
suite checks all three.

**W8. Raw points say how much of each record counted** (1 Dec 2026, found by running the
contract suite on the real core). `RawPoints.share` is the fraction of each point's value that
counted after source resolution. For discrete metrics it equals `kept`. For cumulative metrics
the real core spreads a record over the minutes it spans and resolves minute by minute (D2), so a
phone record that fills a gap in the watch's counts in part; `kept` (1 when its source won the
minute at its midpoint) cannot add up to the day's total, but Σ v × share does, and the suite
now checks that. The mock resolves whole records, so its share is 0 or 1. Since D16 the real core
resolves whole records too, so its share is also 0 or 1.

**W9. Settings can be previewed, and goals can be written in your own words** (1 Dec 2026,
asked for by the Settings screen). `vault.previewSettings(patch, { columns? })` validates the
patch as `updateSettings` does, derives HEAD under the settings that would apply without saving
them, and returns the sleep sessions whose date or kind would change, every day whose value would
change, and the weekly totals that would change (weeks of the settings that would apply, labelled
by their first day). It compares the sleep totals unless told otherwise. Both cores build the two
sides from their own derivation and compare them with one function (`src/derive/preview.ts`), so
the preview equals the applied result, which the contract suite checks day by day (F1 acceptance
test 8). The real core keeps a preview's derivation in memory only, so applying right after costs
nothing and previewing writes nothing to the vault. `Settings.goalsInOwnWords` holds up to 2000
characters of the person's own text, stored as given and rendered with `textContent`.

**W10. Engine results carry the engine's additions** (1 Dec 2026, from N11). Each change point
has `interval` (a 95% interval for its first day, with its level); each lag-scan entry has `nEff`,
`low` and `high`; counterexamples have `influence` (the leave-one-week-out check, null with fewer
than three weeks). They are required in `src/contracts/engine.ts` and the shape checker, and the
mock fills them in its own simpler way (its change-point interval is the split day give or take
four days; its lag intervals take every pair as independent), so screens can be built against
the mock today.

**W11. Claude's availability and the Transparency Ledger are in the contract** (1 Dec 2026, A4,
A5). `core.ai.status()` says whether Claude can be asked in this view (`claude`), whether it can
call the data tools (`tools`) and the model asked for; the interface hides Fable's controls when
`claude` is false. `core.ai.ledger({feature?, from?, to?})` lists the calls newest first without
their large fields (`AiCallSummary`: `toolCount`, `expired`), `core.ai.ledgerEntry(id)` returns
one in full (`AiCall`: payload, raw reply, tool calls) and `core.ai.forget(id)` deletes one; both
reject `not_found` for an unknown id. The mock reports Claude as available (option `claude`) and
records a row for each simulated call. `Briefing.ledgerId` names the briefing's row.

**W12. "Your normal" behind a lane is the core's, as `query.baselineBand`** (1 Dec 2026, PLAN
10.4, 19.1). `query.baselineBand({metric, range, step, baselineDays?, snapshot?})` returns the
same bins as `query.series` at that step (`starts`), with `center`, `low` and `high` per bin
(NaN where there is not enough history yet), the window in days and a sentence saying how it was
worked out. Day and week steps only: finer steps reject `invalid_query`, since a daily normal
stretched across hours would hide the daily rhythm. `baselineDays` (7 to 365) overrides Settings
for one call, so the drawer can show the band at other lengths (A85). The method is D13.

**W13. Settings preview rows carry the clock they are dated by** (1 Dec 2026, raised by the UI
thread, U31). Each `SettingsPreview.sessions` row has `startOffsetMinutes` and `endOffsetMinutes`:
the local offset from UTC at the session's start and end in the zone its night is dated in
(the settings that would apply; today's when the session exists today only). With the display
zone in UTC and a night recorded in Sydney, the example now reads in Sydney's clock. Both cores
always fill them; the type marks them optional so stand-ins written before them still compile.

**W14. Reactions are keyed by the card, briefings after an import, answers name their record**
(1 Dec 2026, raised by the UI thread). Three additions:
- *Reactions.* A reaction to a "changed" card is kept under `changed:<the card's first id>`
  (its first evidence id), so a briefing rewritten in another order does not hand one card's
  reaction to another. `BriefingReaction.origin` ("deterministic", the default, or "fable")
  keeps reactions to Claude's briefing apart from reactions to the computed one, and an optional
  `title` (200 characters at most) is the card's title as the person saw it. One reaction is
  kept per week, origin and item; the next replaces it. The memory Claude is given names the
  card by its title ("the card \"Shorter sleep\""), or the headline.
- *`Settings.briefAfterImport`* (default on): when on and Claude can be asked, the interface
  asks for the week's briefing right after an import is published (PLAN 9 step 5). The core
  only keeps the setting; the interface makes the call, so it can show it and let it be stopped.
- *`AskAnswer.ledgerId`*: the Transparency Ledger record of the Claude call behind the answer.
  An offline answer given because Claude failed links to the failed call's record, so "What
  Claude was given" still opens what was sent; an answer Claude was never asked for has none.
  A record the person deleted keeps its id on the briefing or answer and reads `not_found`.
The demo vault's two seeded Claude briefings now have ledger rows of their own, recorded at
the briefing's time, so its "Sent to Claude" list is not empty; the list is newest first by time.

**W15. A first release on Saturday 5 December, by cutting scope, not polish** (4 Dec 2026, asked
by Devesh: "Change something about the project to get it done by tomorrow night. If you need to
add certain features later that's fine."). The ledger then had 19 features built, 49 in progress
and 80 planned, and the full plan needed two to three more weeks. The two threads agreed a v1 that
each can finish, check and package by Saturday night within the usage limits, preferring screens
on calculations that already exist over anything new (FEATURES.md, "v1 release"):
- *What ships.* Import, vault, backups; Week, Body, Timeline, Log, Evidence, Ask, Settings and
  setup; What if? part 1; personal experiments. The Lab and the Canvas leave the navigation, so
  nothing half-built is shown.
- *What waits, and where it waits.* Finished core work that no v1 screen uses stays on its branch
  until after the release (insights on `opus/f5-insights`), so the import path in v1 is the one
  already tested; paused work keeps its branch (`opus/f5-measure`, `opus/mac-tray`). The helper
  queue resumes after the release.
- *Freeze.* Feature merges stop at 6 PM Sydney on Saturday; afterwards only fixes found by the
  release checks, each merged with the full suite and the browser tests. The core thread then
  builds the page and publishes it to the app's artifact, which Devesh installs once.
- *Release checks that are new.* A run of the built page on Devesh's real export in the cloud
  (kept out of the repository, NOTES P14's rule), with timings against PLAN.md 26; and a vault
  format stamp so a later version can upgrade a v1 vault after a backup, while v1 refuses a vault
  written by a later version without touching it.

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

**P4. The F0 page is published unminified and reviewed before each publish.** (30 Nov 2026.)
`spike/f0/build.mjs` keeps the bundle readable and writes worker paths relative to the
repository, so the published page holds no build-machine folders. The page declares only the
`desktop`, `sample`, `tts`, `dictation` and `downloads` capabilities and asks for
`full-access`, `notifications`, `menu-bar` and `shortcuts`. It writes only inside one fresh
folder under the system temp folder (removed at the end of the run), its own report and launch
log in `~/Downloads/Meridian/`, and an iCloud probe file it creates only when absent. It runs
child processes as fixed argument arrays, scrubs home folder, user and host names from the
report, and keeps only counts from dictation. Its six browser checks run against the runtime
stand-in in `tests/harness` (`npm run e2e`), whose own checks run with `npm run e2e:harness`.

**P5. Binary supporting files travel as WebAssembly or base64 text.** (30 Nov 2026, from a
refused publish.) The artifact host serves only listed types (pages, CSS, JS, WebAssembly,
JSON, text, CSV, XML, images, fonts, audio, video, PDF) and refuses `.bin` and `.glb` at
publish under any content type. Binary data such as the Atlas meshes therefore ships as a
`.wasm` file whose one custom section holds the bytes unchanged (`spike/f0/probe.mjs`
`wrapWasm`/`unwrapWasm`; a valid module, fetched with `arrayBuffer()`), with base64 text as
the fallback. F0 test 6 measures both on the Mac. The runtime stand-in refuses unserved types
the same way, so a test cannot pass on a file the host would refuse.

**P6. The vault folder is the core's file interface over `desktop.fs`.** (1 Dec 2026, PLAN 14,
17.1.) `src/platform/vaultfs.ts` `DesktopVaultFs` implements `VaultFs` rooted at one folder and
behaves as `MemoryFs` does (missing files read as null, missing folders list as empty, parent
folders are made on write, `remove` only under `staging/` and `derived/`); a test runs the same
script on both and compares. Paths may not climb out of the root, and Finder's `.DS_Store` and
`._name` files are left out of listings so they never reach a backup. `MacPlatform.openVault()`
(`src/platform/mac.ts`) returns what `createCore()` takes: the vault at
`~/Library/Application Support/Meridian/vault/v2`, a backups folder beside it, the path and what
protects it (`filevault`, `volume`, `no` or `unknown`). The page serves both folders to the
core's worker over two ports; the core never touches `desktop`. It is offered only in the
installed app on a Mac with full access allowed; elsewhere the vault stays in memory.

**P7. The Mac's tools run as fixed programs with argument lists.** (1 Dec 2026, PLAN 14, 25.)
`src/platform/commands.ts` runs only `fdesetup`, `hdiutil`, `security`, `shasum`, `unzip` and
`ditto`, each by its absolute path in `/usr/bin` (nothing on the PATH can stand in), through
`childProcess.spawn` with an argument array, never a shell string. Arguments containing a NUL are
refused, at most four commands run at once, and each has a timeout after which it is killed.
Secrets go on standard input only: the Keychain's through `security -i`, disk images'
passphrases through `hdiutil -stdinpass`. Tests record every command and check that no secret
appears in any argument.

**P8. Secrets live in the Keychain under the service "Meridian".** (1 Dec 2026, PLAN 14, 24.10.)
Three names: `vault-passphrase`, `backup-passphrase` and `api-key`. Passphrases Meridian makes are
32 random bytes in base64url (43 characters). A secret must be printable without spaces, quotes or
backslashes, so it reads back exactly as written; every write is read back and compared.

**P9. A backup leaves the core as a folder and the Mac as an encrypted image.** (1 Dec 2026, PLAN
14, B12; continues S21.) `core.vault.backup()` writes `<name>/` into the backups folder.
`MacPlatform.sealBackup(result, destination)` makes an AES-256 compressed image of it
(`hdiutil create -encryption AES-256 -stdinpass -srcfolder`) in the folder the person chose, never
over an existing file, mounts the image read-only, checks that its `backup.json` has the digest
the core reported, and only then removes the unencrypted folder: Meridian's own temporary copy,
not a file of the person's. To restore, `openBackupImage(image)` mounts it read-only inside the
backups folder and returns the name to pass to `core.vault.restore()`, which checks every file
before writing. The backups' passphrase is in this Mac's Keychain; on another Mac the person types
it, so Settings must show it once (`backupPassphrase()`) for the person to keep. When the vault is
in the encrypted volume, the backups folder is inside the volume too.

**P10. Without FileVault, the vault can live in an encrypted volume.** (1 Dec 2026, PLAN 14,
B13.) `fdesetup status` says whether FileVault is on ("unknown" when it cannot be read).
`MacPlatform.createVolume()` makes an AES-256 APFS sparse bundle that grows up to 200 GB
(`~/Library/Application Support/Meridian/Vault.sparsebundle`), keeps its passphrase in the
Keychain, and mounts it at `.../Meridian/Volume` hidden from Finder's sidebar; `openVault()`
mounts it again at each launch. It does not move an existing vault into the volume: onboarding
offers it before the first import.

**P11. Auto-import looks in Downloads once a minute and reports an export once it has arrived.**
(1 Dec 2026, PLAN 14, M3.) `src/platform/downloads.ts` lists `~/Downloads` for files named like
`export.zip`, `export 2.zip` or `Export (1).zip` (any other name, folder or hidden file is
ignored; names are used only inside that folder) modified after the last import. A file is
reported once, after its size has held for 5 seconds; a file still arriving is looked at again
then rather than a minute later, so AirDrop to report stays under a minute. The import starts
only when the person confirms. `exportDigest` runs `shasum -a 256` on the file, so an export
already imported can be recognised without reading it into the page; `readExport` reads it for
`importArchive` and rejects `EFBIG` over the read cap (then `revealInFinder` and a drop).
`trashExport` moves only an export in Downloads to the Trash, and only when the person turned
that on.

**P12. Backups go to a typed folder, and the restore list is read from it.** (1 Dec 2026, asked by
the interface thread, which has no folder picker.) `sealBackup` creates its destination folder
(absolute or `~/...`) when it is missing, so a default such as "~/Documents/Meridian Backups"
works the first time. `listBackups(folder)` lists the `meridian-*.dmg` images there, newest
first, with size and time, and an empty list for a folder that does not exist; any other file,
and a folder with that name, is left out. A backup given another name is sealed but not listed.
Also in `src/platform/desktop.ts`: `installState` and `requestInstall` (from a click) for the
install offer outside the installed window, and `applyWindowOptions`, which passes PLAN 14's
fixed `WINDOW_OPTIONS` on every load and says whether they applied now, on next open (ask once
to quit and reopen), or not at all.

**P13. A refused input write fails the command soon; an unsealed backup copy can be removed.**
(1 Dec 2026, found by the interface thread, NOTES U35.) `Commands.run` ignored a refused write to
standard input (`ESRCH`, `EPIPE`) because a program that exits without reading its input is not
an error. But when the write was refused while the program was still waiting for it (the
stand-in Mac's stale process ids after a page reload showed this), the run waited for its whole
timeout. Now a refused write waits `CLOSE_GRACE_MS` (1 s) for the program's close, which settles
the run as before; with no close the program is killed and the run rejects with the write's
error. Any other write error kills the program too, rather than leaving it waiting.
`discardBackup(name)` removes Meridian's unencrypted copy of a backup that will not be sealed
(after a failed seal the interface keeps it for "Try again"). It removes only a folder holding the
`backup.json` the core wrote, never a mounted image (`open-...`), and a missing copy is not an
error. The interface thread's stand-in Mac changes in the same round (hdiutil `-srcfolder`
without `-size`, read-only mounts not copied back, per-load process ids) were reviewed and kept.

**P14. F0 on Devesh's Mac: the design holds, with two fallbacks taken.** (1 Dec 2026, Meridian Lab
build 33758352b276; the report holds counts and timings only and stays on his Mac.) By PLAN.md 3 row:
1. Blob URL workers start in under 20 ms and nested workers work. The window is not cross-origin
   isolated, so there is no SharedArrayBuffer.
2. `desktop.fs.readFile` reads 128 MiB whole and fails at 256 MiB with `EFBIG`. Over the cap the
   import asks for a drop, as `downloads.ts` already does.
3. Failed: `unzip` run as a child process cannot open a file in Downloads ("cannot open zipfile",
   exit 9) although the page itself reads it. Fallback taken: the in-page lane only, which
   inflates and scans XML at about 190 MiB/s there.
4. `sample` confirmed Fable 5.2 by name (tier complex), ran a tool loop of 7 rounds, answered a
   150 KB prompt correctly in under a second, and returned parseable JSON.
5. OPFS, IndexedDB and localStorage write and read back, but `persisted()` and `persist()` are
   false. The vault stays on `desktop.fs`.
6. A published supporting file fetches both as WebAssembly and as base64 text, checksums matching.
7. sqlite3 3.54.0 with `-json`, `-readonly` and `-safe` (which blocks `.shell`).
8. say, afconvert, hdiutil (create, writable attach, detach), fdesetup, shasum, ditto, osascript,
   sw_vers, sysctl and pmset ran without a blocking prompt. `security -i` exits 1 after a round
   trip that read the secret back, so `Keychain.set` keeps checking by reading back, not by exit
   code.
9. Failed: `claude.use("tts")` and `claude.use("dictation")` resolve null in the installed
   window. Fallback taken: speech through `say`, questions typed.
10. WebGL2: 200,000 triangles hold the screen's refresh rate with picking (a 60 Hz screen, so 60
   fps is the target there; 120 fps cannot be shown on it); readPixels takes about 4 ms.
11. iCloud Drive lists, writes, reads back and removes a probe file: the check-in inbox works.
12. State of Mind is absent from the export (confirmed). The export has no symptom records, so
   whether Shortcuts' "Log Health Sample" symptoms reach it is still open; the inbox lane does
   not depend on it.
13. `curl` from a child process reaches api.anthropic.com; no local model was running.
14. The offline launch waits for Devesh to open the app with Wi-Fi off.
Notifications, the menu bar item, menus, the global shortcut and the Dock badge all worked.

**P15. Global shortcuts say why they are off, and never ask by themselves.** (1 Dec 2026, PLAN.md
13, M9.) `registerShortcut(desktop, "Alt+Shift+L", onFire)` in `src/platform/desktop.ts` checks
the `shortcuts` permission first and answers "registered", "taken" (another app holds the
chord), "not_allowed" (not granted: the page asks with `requestShortcuts` from a click),
"invalid" (`EINVAL`: not a chord macOS takes), "no_slot" (`EAGAIN`: the 32 shared desktop slots
are in use) or "unavailable". It never opens the permission dialog itself, so it can run at
start-up; `unregisterShortcut` gives the slot back. The page's manifest already lists
`shortcuts`; the floating panel outside the window also needs `overlay`, which it does not list
yet.

**P16. Reading aloud is `say`, one line at a time, text on standard input.** (1 Dec 2026, PLAN.md
12.7, 24.11, X13.) F0 found no `tts` in the installed window (P14), so `Speech` in
`src/platform/speech.ts` (on `MacPlatform.speech`) runs `/usr/bin/say -f -` once per line, with
the line on standard input: a line that starts with "-" cannot act as an option, and `[[...]]`
speech commands are broken up so text from the Log cannot change the voice. `onLine(i)` fires
as each line starts, the way `tts` would. A voice must be one `say -v ?` lists (read once), and
the rate is `tts`'s 0.7 to 1.5, sent as 175 words a minute times the rate. `Commands.run` gained
an abort signal: stopping kills the line being spoken and skips the rest, and a new reading
stops the one before. Each line holds one of the four command slots while it speaks. "Export
audio" (`say -o`, `afconvert`) is not built yet.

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

**E10. A route file is named after the workout's end on the export's clock**
(`route_2026-08-07_6.58pm.gpx`), so like the offset (E1) its name changes when daylight saving
starts or ends, and every workout with a route would look revised twice a year. Identity reads
any `path` under `/workout-routes/` as the same text: the workout already says which route it is.
The stored workout keeps the name from the export that first stored it, so each snapshot's
manifest keeps HEAD's route names beside the new export's (the files are stored once, by digest),
and that older name still opens its file. (1 Dec 2026; found with S28.)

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
A stray `<` in the text between elements (`120 < 140 count/min`) loses no record but is not XML
either; it is skipped and counted the same way, so the receipt's count is everything the scanner
passed over (1 Dec 2026, F1 acceptance test 6).

**S9. Parts of a record this version does not know are kept, not dropped.** An unknown
attribute or child element is stored with the record as a small parsed tree and takes part
in identity through its canonical text (attributes sorted, dates reduced to UTC, device
address removed), so a later version can read what an earlier one imported.

**S10. The zip is read through its central directory, entry by entry** (`src/ingest/zip.ts`),
over a `ByteSource` that returns any byte range (a `Blob`, a file descriptor, or bytes in
memory). Compressed data is fed to fflate's streaming `Inflate` 32 KB at a time, so output
arrives in pieces of about 1 MB for real export XML, and an entry that inflates past its
declared size is stopped. Every entry's CRC-32 is checked. Measured on the real 32 MB
archive in Node: inflate, checksum and scan of the 579 MB `export.xml` took 3.7 seconds.

### Store design (proposed 30 Nov 2026, built the same day in `src/store/`)

**S11. Pack files rather than one file per bucket object.** `desktop.fs` has no range reads
and every call is a message to the main process, so 700 small objects would mean 700 reads.
Proposal: immutable pack files of about 4 to 8 MB, named by snapshot and sequence, filled
newest month first; the manifest maps each bucket key to `{digest, pack, offset, length,
count}`. An unchanged bucket keeps pointing at its old pack, so a weekly import writes one
small pack. Publishing stays: write packs under `staging/<id>/`, rename them into place,
write `snapshots/<id>.json`, write `HEAD.tmp`, rename to `HEAD`.

**S12. Object layout.** One deflated object per bucket, self-contained (S3): a small JSON
header with the bucket's own string list, metadata sets and unknown parts, then columns in a
canonical row order (start, end, identity). Each column picks the smallest exact encoding:
constant, integer deltas, Float32 when every value survives the round trip, a value
dictionary when few distinct values occur, else Float64. Identity hashes are not stored (S2).
Non-record elements are bucketed by (tag, UTC month) and stored as JSON trees.

**S13. Classifying changes in a changed bucket.** Decode the stored bucket, recompute
identities, take the multiset difference, then pair removed with added rows by (type,
source, start, end). Before reporting pairs as revisions, look for one uniform cause across
a whole source or type: every pair differing only in source name is one rename (E9); every
pair differing only in unit and value is one unit change (E6). What is left: added rows
starting at or after the previous export date are new, earlier ones are late additions,
unpaired removals are possible removals.

**S14. The manifest keeps birth year and sex, not the date of birth,** and nothing from
`<Me>` leaves the device. Each record keeps the UTC offset its start date was written with
in a `tz` column, outside identity (E1), in case it later helps detect travel.

**S15. A vault file-system adapter** (`readFile`, `writeFile`, `rename`, `list`, `exists`,
`remove` limited to the vault's own staging files) with memory, Node, desktop and OPFS
implementations keeps the store testable under Node and usable in a browser (PLAN.md 17.7).

**S16. Built and measured** (30 Nov 2026, `src/store/`, `tools/bench-import.ts`). S11 to S15 are
implemented as proposed: `fs.ts` (adapter, memory implementation, removal limited to
`staging/`), `codec.ts` (MRDN v2 objects), `manifest.ts`, `vault.ts` (packs, atomic publish,
journal), `reconcile.ts` (S13) and `importer.ts` (the pipeline). Bucket keys are
`R|<type>|<UTC month>` and `E|<tag>|<UTC month>`. On the real export in Node on the 4-core
cloud container: first import 9.4 s for 1,146,952 records (scan 4.4 s, diff 1.4 s, stage 1.1 s),
peak RSS 0.5 GB; the objects take 12.0 MB in 3 packs, 10.5 bytes a record, across 762 buckets.
Importing the same records again as a different archive takes 5.8 s (most of it hashing the
579 MB of XML) and writes 0.2 MB. Both are inside PLAN.md 26.

**S17. "New" means the record ended at or after the previous export date** (30 Nov 2026).
PLAN.md 16.5 says start date. A night in progress at export time starts before the export but
could not have been in it, and calling it a late sync would be wrong. A record that ended before
the previous export should have been in it, so finding it now is a late addition.

**S18. What makes a snapshot ambiguous** (30 Nov 2026). Any possible removal, or a revision
group of at least 100 records reaching more than 30 days before the previous export
(`reconcile.ts` options). Unit changes and source renames never are: they have one explained
cause. Revisit once two consecutive real exports are available, in case real weekly exports
routinely remove a few records.

**S19. Two change classes added to the contract:** `unit_change` already existed; `source_rename`
is new (E9). Each is reported only when it explains a whole source or type: the old name, or the
old unit for that type, appears nowhere in the new export. Otherwise the same pairs are revisions.

**S20. Settings, reactions and conversations live under `stores/`.** (1 Dec 2026.)
`stores/settings.json`, `stores/reactions.json` and `stores/conversations.json`, written
atomically; your log is `stores/logs.jsonl`, append-only, an edit appending a new version
(PLAN.md 17.1). Settings are not kept in `vault.json` as PLAN.md 17.1 suggests, because the vault
writes that file itself and one writer per file is simpler. The mock and the real core validate
settings and log entries with the same functions (`src/store/settings.ts`, `src/store/logs.ts`).

**S21. A backup is a verified folder; restore checks everything before writing anything.**
(1 Dec 2026, PLAN.md 14 and B12.) `src/workers/core/backup.ts` copies every durable file
(`HEAD`, `vault.json`, `snapshots/`, `objects/`, `attachments/`, `stores/`, `ai/`, `journal/`;
not `derived/`, `staging/` or `analyst/`, which rebuild) into `<name>/files/` and writes
`<name>/backup.json` listing each file's size and SHA-256. The reported digest is the SHA-256 of
that index, so it covers every file. Restore reads every file, checks its size and digest, and
only then writes them, `HEAD` last; a damaged backup changes nothing. The platform layer wraps
the folder in an encrypted disk image (PLAN.md 14); the core never runs `hdiutil` itself.

**S22. The real core runs in process behind the contract.** (1 Dec 2026.)
`openMeridian({ fs, backups, now, engine, openPath })` in `src/workers/core/meridian.ts` builds
the whole `MeridianCore` from the vault, the importer, derive and its cache, the query functions,
the evidence system, the briefing, the log and settings. Everything outside plain TypeScript
comes in through those options, so the same code runs in the engine worker and under Node. It
passes the contract suite on the synthetic `patterns` export (`tests/contracts/real.test.ts`),
except the engine test, which is marked pending until the statistics engine is wired in. Derived
snapshots are cached by snapshot and derive settings (three in memory, plus the on-disk cache),
evidence by those plus the baseline length and the log's version. Gaps, each to close in its
own change: Fable's briefing and Ask answers (Ask answers offline from the week's facts and says
it fell back); the import's derive and facts phases (derive runs after publishing, so the
progress shows no derive phase yet); import lane B needs `openPath` from the platform.

**S23. The core runs in a worker and the page talks to it in messages.** (1 Dec 2026.)
`createCore()` in `src/workers/start.ts` starts the real core in a worker and returns a
`MeridianCore` whose every member is a message (`src/workers/rpc.ts`): plain calls are request
and reply, the six long operations stream progress and can be cancelled, `onChange` and
`onImported` are subscriptions, and errors cross as `CoreError` objects. Arrays cross by copy,
never by transfer, because the core keeps its cached arrays. The vault's files stay on the
page's side, because only the page can reach `desktop.fs`: the page serves them on a second port
and the worker's `PortFs` sends each file call there (`src/workers/fsrpc.ts`), copying bytes so
neither side holds a detached buffer. `createDemoCore()` serves the mock's synthetic person from
the same worker, so even the demo's statistics stay off the page's thread. One core runs at a
time: starting one stops the last, and calls still waiting on a stopped core reject with
`cancelled` rather than hanging. Checked in Chromium (`tests/e2e/core-worker.e2e.ts`): a tiny
synthetic export imports through the worker, its day table equals the in-process core's, a
fresh worker reopens the vault from the page's side, and the page's timer never waited more
than about 6 ms during the import. The contract suite also passes over a `MessageChannel`.

**S24. The statistics engine runs inside the core and its results are citable.** (1 Dec 2026.)
`src/workers/core/engine.ts` runs `runEngine` on the same day frame the evidence system reads
(the derived day table plus your log's columns), with the last complete day (the day before the
export), the baseline length from Settings, the display zone and the snapshot's workouts. Each
result's id is `r:engine:<method>:<hash>` of the method, its parameters, the snapshot, the
baseline length and the log's version; `evidence.receipt` and `evidence.reproduce` route those ids
to the engine, and reproducing derives the snapshot afresh from the vault. Results are kept in
memory (the latest 500), so a receipt from an earlier session does not resolve yet; they will be
kept with the Transparency Ledger when the Fable lane lands. The engine runs in the core's worker:
its slowest run on ten years of days takes about half a second and holds the worker for that
time, which a worker of its own would avoid later. The contract suite's engine test now runs on
the real core, with the synthetic person's log entered through `logs.add` as the app would.

**S25. A snapshot opened from the derived cache lists its metrics in full.** (1 Dec 2026.) The
cache's core file loads each metric with its day and week levels only (`partial`); the samples
come later, on demand. `query.metrics` read each metric's first and last sample and its sources
from the samples, so after a restart (or once the snapshot left the in-memory cache) every metric
reported no first or last sample and no sources. Each metric's span (first, last, source indices)
is now written in the core file (`CACHE_FORMAT` 2, so older caches are rebuilt), and a cached
snapshot lists every metric exactly as a fresh derive does. Found by the baseline band's contract
test, which reads `first` after earlier tests have reopened the vault.

**S26. An import is derived, and its newest week's facts worked out, before it is published.**
(1 Dec 2026, PLAN 16.5 step 8.) The progress rail reads digest, unzip, scan, attachments, diff,
stage, derive, facts, publish, done; the core used to publish first and derive after, so derive
and facts never appeared and a snapshot that could not be derived still became HEAD. Now
`Vault.place` moves the new packs into place and makes the manifest readable in this session
only (not listed, not HEAD); the importer's `prepare` step then runs in the core: derive (which
writes the derived cache), the receipt's thin days (D15), and the newest week's facts. Only then
does `publish` write the manifest and move HEAD. A failure or a cancel there calls
`Vault.unplace`, which moves the packs back to staging to be discarded with it, so HEAD and the
packs folder are as they were. A reviewed import (`decide`) takes the same step before it
publishes; if it fails, the import stays staged for review. The receipt's `versions.derive` now
names the derive version instead of "none". On the real export the whole import, with both
steps, took 10 s in the cloud container.

**S27. The newest 500 statistics results are kept in the vault.** (1 Dec 2026, PLAN 20.5.)
An Ask answer that ran a method cites its result (`r:engine:…`), and so can a saved question.
The engine kept results in memory only, so after a restart those receipts read `not_found`.
Each result is now appended to `stores/engine.jsonl` (its method, parameters, snapshot, versions,
baseline length and result) and read back on the first engine receipt or reproduce; a torn last
line is skipped. The file is rewritten with the newest 500 when it reaches 1,000 lines. On the
synthetic patterns export one run of each of the 15 methods takes 49 KB (0.7 to 16 KB each), so
the file stays near 3 MB at most. It is in `stores/`, so a backup carries it, and a restore reads
the restored vault's results instead of the ones from before. A result that cannot be written
still answers; its receipt then lasts the session.

**S28. Workouts and activity rings can be unit changes too.** (1 Dec 2026, found writing the F1
acceptance tests.) After a kJ to kcal switch the synthetic two-exports week 9 receipt reported
56 activity summaries as late additions plus 56 undated possible removals, and every workout as
a revision. Two causes. Stored elements were dated by a second, simpler parser that knew neither
`dateComponents` nor `receivedDate`, so an activity summary read back from the vault had no date
and never paired with the same day in the new export; the importer now dates them with the
scanner's own function. And only records were checked for a unit change. A paired element is now
a unit-change candidate when the tree has the same shape, at least one unit attribute (`unit`, or
a name ending in `Unit`) switched between two units of one quantity (`src/derive/units.ts`), and
every other changed attribute is a number measured in that unit (`unit` covers its node;
`activeEnergyBurnedUnit` covers `activeEnergyBurned` and `activeEnergyBurnedGoal`) equal to the old
number converted, within the rounding of both texts plus 0.001 % (a day's total is a sum of
rounded values in each unit). Anything else, such as a ring whose exercise minutes a late sync
raised in the same export, is a revision, which is what the receipt's "nothing else changed"
requires. As for records (S19), the group is one unit change only if the old unit appears nowhere
in the new export's elements of that type. Workout types now read "running workout" in receipts,
and a group with no source (activity summaries) leaves out "from". The generator's answer key
now follows S17 for new against late, and counts an element as a unit change only when nothing
else changed; its independent second implementation in `tests/generate/independent.ts` does the
same. Receipts match the answer key class by class and type by type on seeds 1, 2, 3, 5 and 8.

**S29. An interrupted import leaves nothing behind.** (1 Dec 2026, found by F1 acceptance test
10.) Three gaps. A cancel during the derive or facts step took the snapshot back but left its
derived cache (`derived/<snapshot>/`, 43 files on the tiny preset). A failure while publishing
(a refused write of the manifest or `HEAD`) discarded the staging folder but left the packs it
had moved into `objects/packs`, and a manifest written just before `HEAD` failed stayed in
`snapshots/`, where `snapshots()` listed it as if it were published. And a crash (power cut, the
app killed) at any of those points left the same files for good. Now:
- The published snapshots are `HEAD` and its parents, not every file in `snapshots/`. This is
  exact because a review decision whose parent is no longer `HEAD` is refused (stale_snapshot)
  and an export older than `HEAD` is refused, so publishing only ever extends the chain.
- `unplace` is the whole inverse of `place` plus the manifest write: unless the snapshot is on
  the chain, its manifest file and packs go back to its staging folder. The importer and the
  review decision call it on any failure after the packs may have moved, not only when the step
  before publishing throws. If undoing fails too, the staging folder is kept, so the next open
  knows the import is unfinished.
- A cancelled or failed derive step drops the snapshot's derived data from memory and removes
  `derived/<snapshot>/`. The cancel check after the facts step now runs inside that cleanup.
- `Vault.recover()` runs when the core opens the vault, before anything reads it. It moves a
  manifest off the chain back to its import's staging folder, moves packs named after an
  unpublished import back to its staging folder, removes the staging folder of a published import
  (a stop between moving `HEAD` and removing it) and of any import not waiting for a review, and
  removes the derived cache of any snapshot that is not published. An import waiting for a
  review is kept, with its packs back beside it, so it can be decided again. Removal stays inside
  `staging/` and `derived/` (D9): files under `snapshots/` and `objects/` are only moved, by the
  same renames that `place` used, and then removed with the staging folder.
- Removing the staging folder after `HEAD` moves is best effort, so a failure there cannot report
  a published import as failed.

Recovery assumes one core has the vault open, which the app guarantees (one window, one worker);
it never runs while an import is running. A cancel that arrives during the publish step is too
late and the import completes, as the receipt then says. Test 10 checks each phase three ways
(cancel, crash and restart, crash between the manifest and `HEAD`) against the vault's files,
the snapshot list, every day of the day table and every week's facts.

**S30. Log rules live in one file both cores and the Log share.** (1 Dec 2026, PLAN.md 17.1,
23.1, A77.) `src/contracts/log-rules.ts` holds them, so the store, the mock and the interface
cannot drift:
- `logInRange`: an entry about a moment (`refersTo.start === end`) is in [start, end) when its
  moment is, the first second included; any other entry when its time overlaps the range. The
  mock missed a moment at a range's first second; it now uses the same rule as the store.
- `logTiming` and `isRetrospective`: an entry whose recorded-at time is more than 2 hours
  (`RETROSPECTIVE_AFTER_S`, 7,200 s) after its refers-to end ("later") or before its start
  ("ahead") is retrospective; PLAN says "differ by more than 2 hours", so both directions count.
  A77's toggle leaves out both.
- Withdrawing an entry appends a version with `withdrawn: true` (`logs.withdraw`); lists, the day
  frame and every analysis skip it, `history` keeps every version, and `logs.restore` appends a
  version without the mark. Nothing is deleted, as the log is append-only. A withdrawn entry
  cannot be edited until restored, and `edit` refuses a patch that sets `withdrawn`.
- Rating and symptom labels name every rating the Log asks for ("Sleep quality (0–10)") and turn
  a key's hyphens into spaces, as tag labels already did.

**S31. Withdrawn entries are listed by the time they are about.** (4 Dec 2026, interface ask.)
`logs.withdrawn({ range? })` returns the current version of every withdrawn entry, newest
`refersTo.start` first, so the Log can offer them back in a later visit; a range keeps what
`list` would keep for it. A version records no time of its own, so "most recently withdrawn" is
not available; the order is the one the Log already uses. `RegionHistory` now carries the two
numbers its cards need, `windowHours` (72) and `gapDays` (7), so the interface does not copy them.

**S32. A CSV is read in the core by one shared service.** (4 Dec 2026, PLAN.md 23.3, B10.)
`src/ingest/csv.ts` reads the file: UTF-8, or UTF-16 when a byte-order mark says so (spreadsheets
save "Unicode text" that way), the byte-order mark dropped; the delimiter (comma, semicolon or
tab) that splits the first 50 records most consistently; records as RFC 4180 has them, with
quoted delimiters, doubled quotes and line breaks inside quotes, any of CRLF, LF or CR, blank
lines left out. Cells stay strings; the cell readers return numbers or civil times and nothing
is evaluated, so a cell such as `=HYPERLINK(...)` is kept as text. `src/store/csv-logs.ts` holds
everything else (the guessed mapping, the mapping's checks, rows to entries, saved mappings) as
`csvLogService`, which the real core and the mock both serve as `logs.csvInspect`, `csvImport`,
`csvMappings` and `csvRemoveMapping`, with only the log store underneath differing (S30's rule).
The contract is `src/contracts/csv.ts`.

**S33. Column types and the guessed mapping.** (4 Dec 2026.) A column takes the first of
date-time, date, time of day and number that more than half of its non-empty cells read as,
otherwise text; `parses` gives the share, so a column with a few bad rows keeps its type and
the screen can say how many rows will be skipped. Dates are read year first, day first or month
first, whichever reads the most cells; when day first and month first read the same cells
(every day 12 or less) the column says `orderAmbiguous` and reads day first, and the screen
should ask. The guess: the first date-time or date column whose header says date or time is
the time, with a time-of-day column beside a date column as its clock. One text column with at
most 50 different values and one number column make one item per row, keyed by that text
("Back squat", 80 kg); otherwise each number column is its own item (a sensor's PM2.5 and
humidity), a rating when its header names one of the Log's scales ("Energy", "Sleep quality",
"RPE") and otherwise a tag with an amount, as the log already keeps caffeine and alcohol. A
column headed note, comment or description becomes every item's note. Units in a header's
brackets are reported but not stored, because a log entry has no unit; environment lanes (X6)
and structured sets and reps (A26) will need their own shapes later.

**S34. A row already imported is recognised by what it says, not by the file.** (4 Dec 2026.)
An entry's identity is its kind, key, the time it is about and its value, taken from the first
version of every entry that came from a CSV, withdrawn and edited ones included; the note is left
out, so mapping a note column the second time does not duplicate. The n-th identical row of a
file is present when earlier imports added at least n such entries, so two identical rows stay
two entries. Importing the same file again adds nothing, a longer export of the same sensor
adds only its new rows, and an entry the person withdrew or corrected is not brought back. No
field is added to `LogEntry` and no index file is kept: the log's versions already hold this.
A file digest with row numbers was rejected because a sensor's next export repeats the old rows.

**S35. CSV limits, and one write per import.** (4 Dec 2026.) A file is at most 10 MiB, 50,000
data rows and 100 columns; one import adds at most 50,000 entries; a cell over 4,000 characters
skips its row; column types are worked out from the first 1,000 rows (`CSV_LIMITS`, also in
every inspection). Over a limit, the call is refused whole with `invalid_query` and
`detail.limit` naming it; nothing is imported in part. The log is read whole when the vault
opens, so the cap keeps `stores/logs.jsonl` within tens of megabytes; a year of five-minute
sensor readings belongs in environment lanes (X6), not the log. `LogStore.addMany` checks every
entry first and appends them in one write, so a bad entry adds none and an import is one append.

**S36. CSV times.** (4 Dec 2026.) A date-time that carries an offset ("Z", "+11:00", "+1100")
is that instant whatever the zone; other wall-clock times are read in the import's `zone`,
default the display zone, with `localToUtc`'s rules for a skipped or repeated hour. A date alone
refers to the whole local day; a date with a time-of-day column, or a date-time, to a moment.
`recordedAt` is the moment of the import, so CSV entries count as written later (retrospective,
S30) and A77's toggle leaves them out; the file cannot say when a row was written. PLAN.md asks
the import to infer the time zone: the core reports whether every cell carries its offset
(`offsets`), and does not guess a zone from offsets, which several zones share.

**S37. Saved mappings are found by the file's header.** (4 Dec 2026.) `stores/csv-mappings.json`
(so a backup carries it) keeps one mapping per header, matched by its cells trimmed and in lower
case; the id is `csvmap:` and the first 16 hex digits of the header's SHA-256, so saving again
for the same header replaces it. `csvInspect` returns the match as `saved`, and `csvImport`
without a mapping uses it. The zone is not saved: it is the import's, defaulting to the display
zone. Forgetting a mapping keeps the entries it imported. A row with any problem (empty or
unreadable time, a kind that is not a log kind, an empty key, a rating that is not 0 to 10, a
cell too long) is skipped whole and listed by the line it starts on, at most 200 listed; an
item whose amount cell is empty makes no entry and is counted in `blank`, as a sensor leaves
gaps.

### Vault format (4 Dec 2026, before the v1 release)

**S49. One format stamp, `format.json`, checked before anything else.** (4 Dec 2026, PLAN.md
17.1 and B15.) `src/store/format.ts` writes `{ format, writtenBy, createdAt }` at the vault root,
atomically. `format` is the one number a later version raises when an older one would misread the
vault; this build is format 1, and every vault written before the stamp existed is format 1, so an
unstamped vault gets a format 1 stamp on its first open and nothing else changes. `writtenBy` is
`meridian <package.json version>`, for diagnostics only and never compared; `createdAt` is when the
stamp was first written (for an older vault, its first open by this build). The check runs at the
top of `openMeridian` and after a restore, before `Vault.open` or anything else reads or writes,
and reads only `format.json` and `vault.json`: a `vault.json` schema above 2 is refused the same
way, so a later version that raised either one locks this build out. The check sits in the core's
open, not inside `Vault.open`, so the store's own tests and tools keep opening bare vaults;
`Vault.open` still refuses a newer `vault.json`, now with the same typed error. A damaged stamp is
refused, and nothing is written. A stamped vault of the current format opens with no write.

**S50. A newer vault is refused as `storage_unavailable` with `detail.kind` "newer_format".**
(4 Dec 2026.) The code keeps its meaning (the vault could not be opened) and the contract gains
nothing new: `detail` is `{ kind: "newer_format", found, supported }` and the message is the
whole sentence, "This vault was saved by a newer version of Meridian. Update Meridian to open
it; nothing in the vault was changed." The worker's `fatal` message now carries `detail` when the
error had one, and `waitForHello` passes such a message on as it is, without the "The core could
not open the vault:" prefix it keeps for every other failure, so `createCore()` rejects with
exactly that error. The interface decides what the start screen says for it.

**S51. Upgrades run in order behind copies inside the vault, and stamp only at the end.**
(4 Dec 2026.) `UPGRADES` is an ordered list of `{ from, to, touches, run }`, empty today. On
open, a vault stamped lower than this build's format has its whole path worked out first (a gap
changes nothing and refuses with `internal`); then, before each step, the stamp and every file
under the step's `touches` are copied into `upgrades/<from>-<to>/files/` with a `files.json`
list, and the step runs. The stamp is rewritten only after every step succeeded, keeping
`createdAt` and adding `upgradedAt`, and one line goes to `journal/migrations.jsonl` (PLAN.md
17.1). If a step fails, the copies of every step so far are written back, newest first, the old
stamp stays, and the open is refused as `storage_unavailable` with `detail.kind`
"upgrade_failed" (`restored` says whether putting back worked); the next open tries again, so a
step must be safe to run twice, and files a step adds are left (the vault removes nothing outside
`staging/` and `derived/`, D9, so the copies are kept too). The copies live in the vault rather
than through the backup path: the platform's backups folder holds a plain folder until the page
seals it in an encrypted image, and the core must not leave one there by itself at open. The
derived cache needs no step: it is keyed on `CACHE_FORMAT` and `DERIVE_VERSION` and a mismatch
is a miss (now tested in `tests/store/vault-format.test.ts`).

**S52. Restore checks the backup's stamp, and a backup from before the stamp is format 1.**
(4 Dec 2026.) After verifying every file and before writing any, `restoreVault` reads the
backup's `format.json`: a higher format than this build's is refused as `invalid_query`, like a
newer backup index, with `detail.kind` "newer_format" and the sentence "This backup was saved by a
newer version of Meridian. Update Meridian to restore it; nothing in the vault was changed." A
backup without a stamp holds format 1 data, so restore writes a format 1 stamp (the backup's
creation time) over whatever the vault had, and the core then runs the same open check as at
start, which upgrades it when a later build has steps. Backups need no change to carry the stamp:
they copy every file outside the rebuildable folders.

**S53. The receipt headline names records apart from workouts and summaries.** (5 Dec 2026,
Sydney.) The change groups count every item, so a first import's headline said "99,217 records"
while the receipt's "records scanned" and Evidence said 98,770: the difference was workouts,
activity summaries and correlations, which are not `<Record>` elements. `reconcile` now marks each
group with the kind of item it holds (record, workout, daily activity summary, other entry, from
the bucket kind and the element's tag), and the headline lists them: "First import: 98,454 records,
163 workouts, 220 daily activity summaries and 60 other entries." and, for a weekly import, "1,204
new records and 1 new workout". The records number is the one scanned. Group summaries keep their
wording.

## Derive

**D1. A source is a `sourceName`, not a (source, device) pair.** The watch writes most types
with a `device` attribute but sleep, stand time and resting heart rate without one, so keying by
device would split one watch into two sources competing with each other. Each source's category
comes from the device model most of its records name (`model:Watch`, `model:iPhone`), then from
what it writes (mostly weight: a scale; blood pressure: a cuff), else an app or, for devices
like fitness machines and headphones, other. Default priority: watch, phone, scale and cuff, app,
other; ties go to more records; a saved order (`Settings.sourcePriority`) comes first. Source
ids are `src:` plus eight hex digits of the name, stable across imports.

**D2. Cumulative types resolve in one-minute bins.** (Which records count changed in D16.) A record's value is spread over the minutes
it spans in proportion to time; in each minute the best source with data wins; each minute keeps
which sources were present and which won, so the inspector (A83) can replay a total under another
order (`replayRange`). It runs over windows of 65,536 minutes with one dense lane per source, so
nothing is sorted and memory is bounded by the window. Discrete types keep every sample and drop
one only when a better source has a sample within 5 seconds.

**D3. Sleep sessions.** Asleep and awake intervals of one source join when the gap is under 60
minutes; overlapping sessions from different sources form a cluster that keeps only its best
source. Sessions under 3 hours starting 9 am to 8 pm are naps, dated by start; others are dated by
the wake (or start) date, and on each date the one with the most sleep is main, the rest split.
The real export has almost no in-bed intervals (the watch writes stages and awake), so time in
bed is the session's span joined with any in-bed intervals, and efficiency is asleep over that.
A gap of a minute or more after sleep onset counts as an awakening and as wake after sleep
onset. Clock times are wall-clock minutes from the midnight that starts the evening's day (the
day before the wake date), so onset 23:00 is 1380 and wake 06:30 is 1830; naps count from their
own midnight.

**D4. Workouts from different sources merge when they overlap by more than 80% of the shorter
one.** The richer record stays (statistics, route, heart rate, effort; then source priority)
and lists the other in `mergedFrom`. Statistics come from `WorkoutStatistics` (or the
`totalDistance`/`totalEnergyBurned` attributes of older exports) in canonical units.

**D5. Days follow the time zone you were in.** PLAN.md 18 puts every day in the display zone,
but Health's own daily totals use the zone the phone was in. Checked against the `ActivitySummary`
elements of a real export (Apple's own daily active energy, exercise minutes and stand hours),
Sydney-only days matched within 1% on 85%, 88% and 91% of days, and nearly every miss was a day
abroad. The only per-record evidence of place is `HKTimeZone` metadata (sleep, workouts, a few
others): HRV beat clock strings follow the export phone's home zone rules (daylight saving
included), not travel, so they cannot place a trip. Decision: observations form a zone timeline;
the switch between two zones sits halfway between the last observation of one and the first of
the next; each local day takes the zone in force at its home-zone noon and starts at its own
midnight, so a westward travel day is longer than 24 hours and day numbers never go backwards.
With this, matches rose to 91%, 98% and 96%; the remaining misses sit at the switch days and on
a day when an app's manually logged workout added energy Apple counts and minute resolution does
not. `Settings` can turn this off (`followTravel`), and the segments are listed for review (X14).

**D6. Levels are sparse; coverage is minutes with data over the bin's real length.** The
5-minute, hour, day and week levels store only bins with data (count, sum, sum of squares, min,
max, last, coverage); `sliceLevel` makes dense arrays for a range. Hour bins align to the home
zone's hours; day and week bins use the day clock (D5), so a 23-hour daylight-saving day is
measured against 23 hours. A discrete sample sits at its midpoint, except overnight values (wrist
temperature) which sit at their end, so a day-long resting-heart-rate record written in another
zone still lands on its own day.

**D7. Day table conventions.** No data is NaN, never zero; coverage columns are 0 on days with
nothing recorded. Sleep columns describe the night ending on that date (main plus split; naps in
their own columns). Overnight heart rate, HRV, respiratory rate and blood oxygen are medians of
samples between sleep onset and final wake. Measured: derive of the 1.15-million-record export
from the vault takes 2.8 s (1.2 s reading buckets) and 85 columns over 564 days; the app will
cache derived results in the vault rather than rebuild them at start.

**D8. Queries read derived data; they never re-derive.** (30 Nov 2026.) `src/derive/query.ts`
answers every `QueryClient` call from a `Derived` snapshot. A series uses the coarsest level that
still gives the bins asked for (one minute exists for cumulative types only), and carries each
bin's real UTC start in `starts`, because local days and weeks vary in length with daylight
saving and travel. Raw cumulative records count as kept when their source won the minute at
their midpoint; the inspector gives the exact split. The inspector can replay a day under
another priority order (A83) without saving it. Measured on the real export, every query a
screen makes over 90 days takes under 10 ms.

**D9. Derived results are cached in the vault and loaded in two tiers.** (30 Nov 2026.)
Deriving the real 1.15-million-record export takes 2.7 s, more than the 1.2 s cold-start budget,
so `src/derive/cache.ts` saves each derive under `derived/<snapshot>/<key>/`, where the key hashes
the derive version and settings (a change misses the cache; nothing stale is read). The core file
(sources, travel zones, nights, workouts, the day table, day and week levels: 2.9 MB) opens in
63 ms on the real export; one file per metric holds samples, resolution and 5-minute and hour
levels (120 MB in all) and loads only when a query needs it (`detailNeeded`; the three largest
together load in 32 ms). Metric files are written before the core file, so a core file means a
complete set. Files are typed arrays behind a JSON header, read as views without copying.
`remove` is now allowed under `derived/` as well as `staging/`: both hold only what the app
rebuilds itself, so "the app deletes nothing of the user's" still holds. Caches other than the
published and viewed snapshots' are pruned.

**D10. Event counts are 0 on recorded days.** (1 Dec 2026, raised by the UI thread.) D7's "no
data is NaN" made a day without a workout read as a gap. Counts of events (workouts and their
minutes and energy, mindful minutes, handwashing, loud-environment and heart notifications) are
now 0 on any day with heart-rate or activity coverage, and NaN only on days with nothing
recorded; heart notifications count from heart-rate coverage alone, since they need the watch.
Stand hours keep their own rule (0 only on days with stand records). `DERIVE_VERSION` is
`derive-2`, so caches from before miss. The mock follows the same rule.

**D11. Coverage is against how fully the measure is usually recorded, not minutes of the bin.**
(1 Dec 2026, raised by the UI thread; replaces D6's "minutes with data over the bin's real
length".) PLAN.md 11.6 draws the Timeline's coverage ribbon with opacity equal to coverage, so a
fully recorded bin must read 1. Minutes with data over the bin's length gave 0.001 for resting
heart rate (one reading a day) and 0.2 for heart rate sampled every five minutes, so every ribbon
was nearly blank. Now: a 5-minute or hour bin with data is 1; a day is its hours with data over
the measure's usual hours a day (the median over its days with data), capped at 1; a week is the
sum of its days' coverage over the usual days a week with data. A watch worn as usual gives 1
whether it records heart rate in 24 hours or steps in 14; a once-a-day reading gives 1 on its
day; a weekly weigh-in gives 1 a week. On the synthetic patterns export the last ten days read
0.69 to 1 for heart rate and steps and 1 for resting heart rate (before: 0.006 to 0.10 and 0.001).
`DERIVE_VERSION` is now `derive-3`, so cached levels are rebuilt. The day table's `cov.*`
columns (share of hours) are unchanged.

**D12. After the last zone observation, the export says where you were.** (1 Dec 2026, raised by
the UI thread.) D5 switched back to the home zone right after the last observation of a trip.
When the person was still away at export time (or their display zone differs from where they
live), the last day stretched to the home zone's midnight: with display zone UTC and data from
Sydney, the last day bin was 34 hours long. The export's date carries the phone's offset at
export time (E1). When that offset equals the last run's offset at that instant and differs from
the home zone's, the last run now continues to the end of the data. Unknown offset: as before.

**D13. The baseline band: median and robust spread of the bins before.** (1 Dec 2026, PLAN
19.1.) For each day bin, the window is the `baselineDays` days before it; for each week bin, the
whole weeks that fit in `baselineDays` (rounded up: 60 days is 9 weeks). The bin itself is never
in its own window. The centre is the median of the window's bins with data, and the band is one
robust spread either side: 1.4826 times the median absolute deviation, which equals the standard
deviation for normally distributed values and is not pulled by one odd day. A bin's value is
what its lane draws: a total for steps, energy, sleep and stand hours (the kinds drawn as bars),
the mean of its samples otherwise. A band needs at least a third of the window's bins with data
(at least 3), so it starts once there is enough history instead of swinging on two days. Both
cores compute it with `src/derive/band.ts` from two series slices, so the mock and the real core
agree by construction. (1 Dec 2026, asked by the interface thread.) The low edge stops at zero
when no value in the window is negative, which is every Health measure: a summed measure with
mostly idle days can have a spread wider than its median, and a band below zero would pull a
bar lane's axis under zero for a value that cannot happen. A measure that does go negative keeps
its full band.

**D14. Each metric's per-day source counts are kept in the derived cache.** (1 Dec 2026, closes
the gap in V3.) A receipt lists how many records each source contributed over its days. Those
counts came from the samples, which a snapshot opened from the cache does not load, so after a
restart every receipt read from the cache had an empty source list. `metricSourceDays` in
`src/derive/derive.ts` now counts them once (day, source, records; resolved records only; sleep
and end-anchored measures on the day they end) and the cache's core file stores them
(`CACHE_FORMAT` 3). A year of synthetic data adds 15,272 rows, about 150 KB, to a 2.8 MB core
file. Receipts from a cached snapshot now equal those from a fresh derive.

**D15. A receipt's thin days are days with four or more hours less heart rate than usual.**
(1 Dec 2026, PLAN 16.6.) `src/derive/thin.ts`: "usual" is the median of the day table's
`cov.heart` (share of hours with heart rate) over the 28 days before with any heart rate; a day
needs 7 such days and a usual of at least 16 hours (a watch worn day and night most days) to be
judged, and is thin at 4 or more hours below its usual. Only the import's affected days within 90
days before the export are judged, and not the export's own day, which is still in progress. This
names a night on the charger, a day the watch stayed home and records that have not synced yet,
without flagging every day of someone who wears no watch or wears it only by day. Checked on the
synthetic exports: the fortnight's charging night is the only day named; in the two-exports
pair the first receipt names the charging night and a late-sync day, and the second no longer
names that day but names its own unsynced one. Checked locally against the real export (only
counts printed, nothing kept): the days named did not change anywhere between a 12 and an 18
hour floor, and most were short by about a night, the shape of a watch on its charger. The
16-hour floor drops the low-density synthetic preset (about 12 hours of sparse readings), whose
short days are an artefact of its density, not of wear. The headline adds "the watch recorded much less than usual
on N days". Thin nights inside the briefing are separate (the evidence's sleep coverage).

**D16. A lower-priority record that overlaps a better source's record is dropped whole.** (1 Dec
2026, found with screenshots of Devesh's Health app; replaces D2's minute contest.) D2 let a phone
record count in the minutes where the watch had no data, so a phone record that partly overlapped
the watch's still added steps, and Meridian's daily step totals ran about 2% above Health's, more
on some days. Checked locally on the real export (only totals printed to the console, nothing
kept) against Health's week view: dropping any phone record that overlaps a watch record at all
brought a week to within about 0.3% of Health's total and most days to within a few dozen steps;
the minute contest, trimming only the overlapped part, and counting the watch alone all fitted
worse. Rule: a record counts unless a record from a source ranked above its own overlaps it
(strict overlap; a record of zero length lasts one second; records of one source never drop each
other; a dropped record still drops those below it, so no chains). Counted records are then
spread over minutes as before. `keptRecords` in `src/derive/cumulative.ts` decides it with a
sorted union per priority level; the derived metric's `kept` now holds it for cumulative metrics,
so raw points' `kept` and `share` are 0 or 1 (W8's partial share is gone) and per-day source
counts (D14) count kept records. A minute that only dropped records reach is listed with value 0
and `NO_WINNER`, so coverage is unchanged. The inspector's replay (A83) resolves the range
together with every record overlapping it, since a watch record just outside a day can drop a
phone record inside it. The generator's reference rule and its second-by-second check follow the
same rule. A small gap remains on a few days, from short phone records within minutes of watch
records; it waits for exact daily totals from Devesh, and a "nearby" margin is added only if those
numbers support it. `DERIVE_VERSION` is "derive-4", so every cached derivation is rebuilt.

**D17. No "nearby" margin: D16 stands as it is.** (4 Dec 2026, F1 test 11.) Devesh read exact daily
step totals for ten days from his Health app. Checked locally on the real export (only differences
printed to the console, nothing kept): under D16 every day is within 1% of Health (the worst just
under it), the ten-day total is 0.3% above Health's, and two days match exactly. The duplicate
inspector accounts for every gap: on the days Meridian is over, the difference is at most (give or
take a step of rounding) the steps of short phone records that overlap no watch record, which
Meridian counts and Health did not; on the one day Meridian is under, Health counted a little from
phone records that overlap watch records. Dropping phone records within 2 to 5 minutes of a watch
record narrows most days, but makes that day worse, because there Health kept phone records a few
seconds from a watch record while elsewhere it dropped records several minutes away. No single
margin fits both, so none is added. Trimming the overlapped part (about 4% over) and the minute
contest (about 2% over) fit far worse than D16, as before.

**D18. Nightly and daily derived values are served as metrics from the day table.** (5 Dec 2026,
asked by the interface for the Timeline and the Body screen on the real core.) Time asleep, the
sleep stages, sleep onset and wake time, sleep efficiency, overnight HRV, heart rate and
breathing during sleep, overnight blood oxygen, and workout minutes and count are worked out per
local day into the day table and have no samples of their own, so the raw pyramid cannot serve
them. `src/derive/daymetrics.ts` lists them; `query.metrics()` returns each one present in the
snapshot (and not already a raw metric) with day and week steps only (86400 and 604800), the
label, family, unit and maturity of its day column, and the Apple types and sources of the raw
metric it is worked out from. `series` reads a day bin as that day's value and a week bin as the
count, sum, lowest, highest and latest of its days, with bins starting at each local day's own
midnight as raw metrics do (travel days included); a step finer than a day is refused with the
levels that exist. `baselineBand` works unchanged, reading those bins. The kind tells a chart how
to draw: nightly durations and workout totals are "interval" or "cumulative" (bars of totals),
the rest "derived" (a line through each bin's mean). The raw "sleep" metric still counts sleep
intervals, as before. `tests/derive/daymetrics.test.ts` checks every bin against `query.days()`.

## Evidence

**V1. One table of weekly facts, shared by the mock and the real core.** (1 Dec 2026.)
`src/evidence/defs.ts` lists which day columns become weekly facts, how each is summarised
(median of the usable days, or a weekly total for counts like workouts) and how its value is
written. The mock core imports the same table, so a fact the interface was built against means
the same thing on real data. Formatting and error helpers moved from the mock to `src/util`
(`format.ts`, `errors.ts`) for the same reason.

**V2. Facts are computed from one day frame, through one adapter.** `evidenceInputFromDerived`
turns a derived snapshot plus the log into everything the evidence system reads: the day
frame (day table plus `log.<key>` columns), the baseline length, versions, and per-day record
counts by source for receipts. The facts code holds no other state, so `reproduce` rebuilds a
fact from a fresh read and compares it, and the tests drive the same function the core will.
A week is listed only when it is complete and has at least three weeks of history before it.

**V3. A displayed value is its raw value rounded, and every number has a receipt.** Each fact
keeps `raw` (full precision) and `value` (the text shown, made by `format` from `raw`). Each
receipt names the snapshot, the importer and derive versions, the days used, the record count
and the sources by plain label (two devices with the same generic label read as one line).
Known gaps, to close with the real core: real sleep coverage is 1 for any recorded night (no
thin-night detection yet, unlike the mock), and source counts need full metric detail, so a
metric read only from the derive cache gets no source list until per-day source counts are
stored in the cache (closed by D14).

**V4. One briefing builder for the real core and the mock.** (1 Dec 2026.)
`src/evidence/briefing.ts` builds the deterministic weekly briefing from the week's facts
through a small interface (`BriefingSource`) that both evidence classes provide, so the
briefing the interface was built against reads the same on real data. Only the mock adds its
planted resting heart rate chapter as a held-up insight; the real core will add insights from
the lifecycle store (PLAN.md 20.3) once it exists. Moving the builder changed no mock briefing:
64 briefings over two seeds compared equal before and after. The bedtime experiment is offered
only when fog ratings and sleep onsets were recorded in the last four months.

**V5. The validator removes a sentence, never edits it.** (1 Dec 2026, PLAN.md 20.4.)
`src/evidence/validate.ts` checks each sentence: every cited id exists; every number matches a
number in a cited fact's value, baseline or change, or a cited tool result's rows, either
exactly or rounded more coarsely ("52" for "52.4", never "52.41"); clock times match in 24-hour
or 12-hour form; a cited day's date may be quoted; a number with no citation fails. A sentence
citing an association may not use causal verbs, and one citing a device estimate may not call
it measured exactly. A card whose body loses every sentence is dropped. The deterministic
briefing passes it untouched in every week of the synthetic `patterns` export (a test), so the
same check can guard Fable's briefing and Ask answers.

**V6. A contrary example must be a usual day.** (1 Dec 2026.) Against a week of later (or
earlier) bedtimes, the deterministic briefing offers the week's night closest to the usual
bedtime, and only when that night is within the usual range: the same meaningful-change
threshold the week fact uses (the larger of half a baseline spread and the column's floor,
`usualRange` in `src/evidence/briefing.ts`). Before, it offered the week's earliest night even
when that night was itself late, and called it "close to your usual time". A week with no usual
night now gets no contrary example. The AI evaluation checks every offered example the same way
(A6).

**V7. Causal wording is removed unless it is a disclaimer.** (1 Dec 2026.) Rule 4 of PLAN.md
20.4 removed causal verbs only from sentences that cite an association, so "Alcohol caused your
lower HRV." with no citation passed. Every link Meridian reports from your data is observational,
so the validator now removes any sentence with causal wording ("caused", "led to", "because of",
"due to", …) unless it is hedged ("the data cannot show whether alcohol caused it"); a sentence
citing an association is removed even when hedged, as before. The prompt says the same. The
deterministic briefing has no such wording and still passes untouched.

**V8. Soreness history: episodes end at a symptom-free pin, sessions are listed by time only.**
(1 Dec 2026, PLAN.md 15, A3.) `logs.regionHistory({ region, label? })` runs
`src/evidence/region.ts` in both cores. An episode starts at a region's pin with intensity above
0 and ends at the first later pin with intensity 0; its days to symptom-free is the time between
the two, to a tenth of a day. A pin more than 7 days after the episode's last pin starts a new
one and leaves the old one unresolved, because nothing says when it eased; a 0 pin with no open
episode is a plain check-in. Sessions are Health workouts and the Log's strength and climbing
entries that started in the 72 hours before the first pin or during the episode; a Log entry at
the same time as a workout is the same session and lends it its words (the exercises, the
grades). Nothing assigns a muscle: the history carries "A workout label cannot tell which muscle
was loaded." and the interface shows it beside the sessions.

**V13. Every number in a metric state or an offline answer carries its unit.** (5 Dec 2026, found
by the v1 run on a real export, W15; V9 to V12 are kept for the Claude-lane work after v1.) The
Body screen's region list read "Blood oxygen, weekly median 99.0, about your normal" and
"Resting heart rate, weekly median 77, 8 below your normal", and Ask's offline answer left the
unit off both numbers, while the weekly briefing already added it. `stateLabel` and the offline
answer now take the unit from the week fact's definition (`unitWord` in `src/evidence/defs.ts`,
found from the fact's id): " bpm", "%", " kcal" after the value and after the change; a 0 to 10
rating changes by "points", not "out of ten"; durations, clock times and distances already carry
theirs. The validator is unaffected: the fact's `value` string is unchanged and still appears
whole. `tests/evidence/states.test.ts`.

**V14. Wrist temperature is a value, not a deviation, and a week fact's kind is the catalogue's.**
(5 Dec 2026, found by the interface on the real core.) Apple records the sleeping wrist
temperature itself, about 35 to 36 °C, so the week fact is now "Sleeping wrist temperature" (the
catalogue's label) and its value is written without a sign ("35.52", not "+35.52"); a change is
still signed. The catalogues note that it is the skin at the wrist, not body temperature. A week
fact's kind now comes from the day column's maturity, as day facts and metric states already did,
so weight and steps are "recorded_event" everywhere (the table in `defs.ts` said
"device_estimate", which the mock still reads and now matches).

**V15. Changes add up as written; times are 12-hour; clock states say later or earlier.** (5 Dec
2026, found by the interface walking the built page on a real export.) A resting heart rate
median of 76.5 against a usual 84 read "77 ... your usual 84 ... a change of −8", and a reader
works out −7. A week fact's change (`comparison.delta` and the `.week.delta` fact, whose `raw` is
now the same number) is the written week value minus the written usual value (`shownChange` in
`src/evidence/defs.ts`, which repeats `format`'s rounding); whether the change is meaningful,
its direction and z still come from the unrounded values. Clock values in sentences, facts and
region histories read "3:14 am" with a thin space, as the interface writes them, not "03:14";
the validator already reads both. A state for a clock measure (sleep onset, wake time) says
"1 h 33 min later than your normal", not "above". Both cores share the code.

**V16. Offline answers keep acronyms, name what was not understood and refuse medicine advice.**
(5 Dec 2026, found by the interface reading offline Ask answers.) A label mid-sentence goes
through `lowerLabel` in `src/util/format.ts`, which lowers a word's first capital unless the word
has a second capital, so "Overnight HRV" reads "overnight HRV" and "VO2 max" keeps its case; every
core sentence that lowercased a label uses it. When a vault has no column for a metric (no fog
ratings yet), the name comes from the week-fact table rather than the column id. Offline Ask says
"later than" or "earlier than" for clock times. A question with no word Meridian recognises now
says so, lists the topics it understands, and shows the week's two largest changes ordered by
distance from normal (the largest |z|), not the first two in table order. "weigh" and bedtime and
wake words are recognised. A question naming a medicine, supplement, dose, alcohol or other drug
(the trial designer's pattern, now shared as `src/util/bounds.ts`) starts with one sentence saying
Meridian gives no advice on those; if it also names a measurement, the measurement's facts follow,
and otherwise nothing is looked up. Both cores share the code.

## Engine

**N1. One synchronous entry point.** (30 Nov 2026.) `runEngine(frame, method, params, ctx)` in
`src/engine/run.ts` runs one of the 15 contract methods on the day frame and returns the typed
result, a one-sentence summary, the method's version stamp (`name@1`, raised whenever a method's
numbers can change) and the number of distinct days or nights the result rests on. It is plain
TypeScript with no DOM or Node APIs, so the engine worker and the tests run the same code.
Unknown parameters, unknown columns, out-of-range values and a `from` after `to` throw
`invalid_query`; a window with no data or too little throws `not_found`, with a plain sentence
saying what was missing. The context carries what the frame lacks: the last complete day, the
default baseline length, the zone, and the workout list (for look-alike workouts).

**N2. Change points are Bayesian, with a probability and an interval for each start.**
(30 Nov 2026.) PLAN.md 19.3 asks for Bayesian online detection with a credible interval for each
start; binary segmentation, which the contract's comment mentions, gives neither. The model is a
product partition: segments with a geometric length
(about one change in 180 days, at least 7 days long) and a normal level, values standardised by
the day-to-day noise. A forward pass (the online run-length recursion) and a backward pass give
each day's probability of starting a new level; a change is reported when at least half a
probability sits within 10 days, dated at its median, with the 2.5% and 97.5% points as its 95%
interval. Day-to-day noise comes from successive differences, inflated for autocorrelation
(lag-1 of the values around a 15-day running median, capped at 0.7), and standardised values are
capped at 4 so one strange day cannot open a segment. A slow drift can still look like a step:
on the null preset at density 0.3, the generator's slow 40-day wave in night HRV comes out as a
4.6 ms change with probability 0.96, below the 8 ms floor. So the engine reports statistical changes and the meaningful-change
floor (N12) decides what is worth telling. The plan has the detector update incrementally with
each import; it is recomputed on each run instead, because that takes a few milliseconds for a
year and about a quarter of a second for ten years (the exact recursion is quadratic in the
window), and the backward pass lets later days sharpen the interval for a start.

**N3. Trend tests correct for autocorrelation over a short lag window.** (30 Nov 2026.) The
Mann–Kendall variance uses the Hamed–Rao correction from the rank autocorrelations of the
Theil–Sen-detrended values, keeping only lags that are significant at 5% and only up to
ceil(10·log10 n) lags, the usual default. Summing every lag up to n − 3 let noisy far lags cancel
the real ones: on autocorrelated test series the factor came out near 1.2 instead of about 3.8.
Sen's slope interval uses the same corrected variance, so the test and the interval agree.

**N4. Bootstraps resample whole weeks, are seeded, and are widened when weeks are few.**
(30 Nov 2026.) Every interval that needs a bootstrap resamples Monday-to-Sunday weeks, which
keeps the autocorrelation inside a week and the weekday pattern intact. The random generator is
seeded from a hash of the method, its parameters (in a fixed key order), the columns and the
window, so the same question gives the same interval. A plain percentile interval covered only
88% of the time with 12 weeks, so intervals are widened around the estimate by
√(G/(G−1))·t(G−1)/z for G weeks; with that, coverage tests at 12 weeks pass for independent and
autocorrelated days.

**N5. Lag scans use Spearman with an effective sample size.** (30 Nov 2026.) The contract asks
for Spearman's ρ per lag with Benjamini–Hochberg q-values. Daily series are autocorrelated, so
each p-value uses n_eff = n(1 − r_x·r_y)/(1 + r_x·r_y) from the lag-1 autocorrelations of the
ranks; without it, slow drifts in both series make the p-values too small. All lags of one
scan are one family for Benjamini–Hochberg, and the best lag is the strongest with q < 0.05.

**N6. When an exposure counts, and how days are matched.** (30 Nov 2026.) A night outcome
(sleep, night HRV, night breathing; the row is the night ending that morning, D7) is paired with
an exposure on the day before; a daytime outcome with the same day; alcohol is always the evening
before. A short night is under 6 hours asleep, on well-recorded nights only. Matched days are
exact on weekday or weekend, then nearest on a Gower distance over covariates measured the day
before the outcome (so nothing the exposure could change is matched on) plus the calendar date
(so slow drifts stay out), within a caliper of 0.2. Each exposed day takes up to 3 unexposed
days: with one, the planted −6 ms alcohol effect came out at −3.5 ms with a wide interval; with
three it is −4.8 ms (−6.8 to −2.8).

**N7. The golden tests render the patterns and null worlds at density 0.3.** (30 Nov 2026.) At
the presets' density of 0.05 the generator's daylight emitter writes too few daylight records,
so the planted lag-2 link from daylight to deep sleep is not in the export and no method could
find it. The tests use the same world, seed and planted patterns, rendered at 0.3 through the
generator's options. The emitter should be fixed in `tools/generate` and the tests moved back to
the presets as they are. *Done 1 Dec 2026:* the emitter dropped any daylight record that did not
fit at its planned place, so the export held 37% of the planned minutes at 0.05, 79% at 0.3 and
94% at 1 (29 of 220 days under 80% even at full density). It now places a record that does not
fit in the next free room, or splits it over the room left, and writes 100% at every density.
The golden tests render the presets as they are and all pass, the lag-2 test included.
`PINNED_TINY_1` changed with it (docs/synthetic-data.md).

**N8. The robustness multiverse.** (30 Nov 2026.) A claim is re-estimated under every
combination of: window (the requested one, the last 90 days, the last 365 days); definition
(short night under 5 h 30, 6 h or 6 h 30; for alcohol, comparison nights after one or after two
alcohol-free evenings); nights (well-recorded only, or all); outliers (kept, or beyond 3 robust
spreads left out); and comparison (difference of means, or within weekdays and within weekends).
That is 72 specifications for short sleep and fog and 48 for alcohol and HRV, each with a
200-replicate week bootstrap. A specification agrees when its interval excludes zero in the
claim's own direction, fixed by the claim rather than the data. The verdict is "robust" when at
least 80% agree, "reversed" when more than half point the other way, else "fragile". On the
patterns preset at density 0.3 both claims are robust (72 of 72, 44 of 48); on the null preset
both are fragile (8 of 72, 0 of 48).

**N9. Response-curve shapes are tested, not eyeballed.** (30 Nov 2026.) The driver is cut into
equal-count bins (ties kept together); each bin's mean outcome has a week-bootstrap standard
error. The curve is "flat" when a chi-square test finds no difference between bins; otherwise a
weighted isotonic fit up or down is tried, and if its residual is too large for chi-square with
k − 2 degrees of freedom the shape is "u_shaped"; a monotone fit with one step carrying at least
60% of the rise is a "threshold". Fewer bins see less: short sleep and fog is "flat" with 5 bins
and "threshold" with 8 on the patterns preset at density 0.3.

**N10. The backtest model.** (30 Nov 2026.) The forecast is a ridge regression on four values
known at the forecast origin: the weekday median of the last 4 comparable weeks, the 28-day
median, the latest value and the 7-day mean, refitted each week on the 180 days before. It is
scored against the weekday median alone (the plan's simple baseline) over the last 8 weeks.
Each day's 80% interval is split-conformal from the model's own out-of-sample errors over the
8 weeks before its origin, so nothing uses the future. Skill is 1 − MAE/baseline MAE, and the
summary says whether it reaches the gate of 0.1.

**N11. Results carry three additions to the contract's shapes.** (30 Nov 2026.) Each change
point has `interval` (its 95% start interval); each lag has `nEff`, `low` and `high`; and
counterexamples have `influence` (the leave-one-week-out check: which week moves the claim most
and whether leaving it out flips or halves it). They are extra fields, so the contract's types
still hold; they should be added to `src/contracts/engine.ts`.

**N12. Meaningful-change floors live in the engine.** (30 Nov 2026.) `CHANGE_FLOORS` in
`src/engine/data.ts` holds each metric's floor in its unit (2 bpm for resting heart rate, 8 ms
for night HRV, 30 minutes for time asleep, …), copied from the mock's weekly facts. The baseline's
threshold is the larger of half a spread and the floor. Evidence should read the same table
rather than keep its own.

**N13. Similar days and workouts use a Gower distance.** (30 Nov 2026.) Each numeric feature is
scaled by its robust range in the window (2.5% to 97.5%), missing features are left out, and a
pair needs at least half the features on both sides; similarity is 1 − distance. Analogues only
consider days at least two days before the target, so what followed each one was already known.
Workouts add the activity as a category with double weight.

**N14. Decomposing a change.** (30 Nov 2026.) Time asleep splits exactly by the night's identity
(asleep = wake − onset − awake after sleep onset) on nights where all four were recorded, into
falling asleep later or earlier, waking later or earlier, and time awake in the night. Other
metrics use a Kitagawa decomposition over weekday or weekend crossed with workout or rest day: a
part for the changed mix of day types and a part for the change within each type. Both are exact,
so the residual is zero up to rounding.

**N15. Personal response curves stop where the days stop.** (4 Dec 2026.) Beside the binned
means of N9, `response_curve` returns a smooth curve (A54, PLAN.md 19.10): a local linear
regression with tricube weights, evaluated at 41 points from the lowest to the highest driver value
observed and never beyond, with that range and a rug (each observed value to the nearest tenth and
how many days had it). The span, the share of days each local fit uses, is whichever of 0.3, 0.45,
0.6 and 0.8 best predicts held-out weeks (five folds of whole weeks), the smoothest winning a tie;
a fixed span flattened real bends. The band is an 80% split-conformal prediction band for a single
day: each day's residual comes from the fit without its fold, and the band at a point uses the
residuals of the quarter of days nearest it (at least 20), so it widens where days vary more; in
tests about 80% of new days fell inside it. `monotone: "up"` or `"down"` projects the curve onto
the nearest rising or falling one, weighted by the days near each point. Values tied with the
farthest of a fit's nearest days all join it, so the curve never depends on row order. Fewer than
20 days give an empty `curve` while the bins still show. The summary now gives the outcome's
averages in their own units.

**N27. The interaction explorer compares exposed and unexposed days inside two subgroups.**
(4 Dec 2026.) `subgroups` (A46, PLAN.md 19.7) takes an exposure and an outcome with the timing of
matched days (N6) and one to six splits. Each split makes exactly two subgroups: weekday or
weekend by the outcome's date (for a night, the morning it ends, which is also what matched days
match on), or a day-table column read on the exposure's day, so the split is already in place at
the exposure and cannot be a consequence of the outcome. A log tag splits logged or not; a count
that is sometimes zero splits with or without (workouts); any other measure splits above a cut,
by default its median, moved down to the next lower value when many days tie at the top so that
neither group is empty by construction. Within each subgroup the estimate is the plain difference
of means between exposed and unexposed days, and the interaction is the second subgroup's
difference minus the first's (the reference is listed first: weekdays, without, at or below the
cut). Plain differences rather than matched pairs, because matching inside a subgroup leaves too
few pairs, and a drift that touches both subgroups cancels in the interaction. More than two
subgroups per split were left out: every extra group thins the others, and an interaction between
two groups is one number with one interval that a person can read.

**N28. Thin subgroups are shown but not tested; intervals are bootstrap-t over weeks.**
(4 Dec 2026.) A subgroup is thin with fewer than 5 exposed or 5 unexposed days, with those days
from fewer than 3 distinct weeks on either side, or when more than a tenth of the bootstrap
replicates left one side empty. Its counts and means are always shown, and its difference too when
each side has at least 2 days, with a note that it is too thin; its split's interaction is not
tested (null), and the summary says how many splits could not be. Every statistic of a run comes
from the same 1,000 week-block replicates, so the two subgroups keep their dependence and the
interaction's interval is right. Intervals and p-values are bootstrap-t (`stats/weekt.ts`): the
replicates' standard deviation scaled by √(G/(G−1)), with Student's t on G − 1 degrees of freedom
for the G weeks behind the statistic (for an interaction, the smaller subgroup's). That is N4's
widening written as a test, so an interval excludes zero exactly when p < 0.05. On 1,000 invented
null worlds of 26 weeks (alcohol lowering overnight HRV by 6 ms with or without a workout, with
weekly levels, autocorrelated noise and a slow drift), 5.8% showed an interaction. On 500 planted
worlds (−10 ms after a workout day, 0 otherwise) the interval held the true −10 ms 95.8% of the
time and the interaction was found 98.2% of the time; the subgroup differences' intervals held
their truth 93.5% of the time.

**N29. Multiple comparisons in the explorer.** (4 Dec 2026.) Each run corrects two families with
Benjamini–Hochberg: all subgroup differences, and all tested interactions. `detected` needs
q < 0.05. An interaction detected while more than one split was tested is marked exploratory, and
the summary says it stays exploratory until later weeks repeat it (PLAN.md 19.8); checking that
it repeats belongs to the insight lifecycle (A73). Without `by`, the run tries the two standard
splits the data has (weekday or weekend, and workouts), not every column: each extra split costs
the others power, and a person exploring adds splits on purpose. With both default splits on the
null worlds of N28, 5.8% of runs flagged either one, no more than with one split. The correction
covers one run; trying split after split across runs is a search of the person's own, which the
exploratory label and A73's holdout weeks are there for.

**N30. The overlap diagram places every day exactly once, and leaves out what it cannot judge.**
(4 Dec 2026.) `overlap` (A95, PLAN.md 12.7) takes one to six conditions, each a list of
cohort_count filters that must all pass, optionally judged up to 7 days before the day (alcohol
the evening before a night). Its intersections are exclusive, as in an UpSet matrix: a day
belongs to the one intersection of exactly the conditions it met (or to "None of these"), so the
bars partition the days and clicking one selects a set of dates no other bar holds. A condition is
judged with three values: it fails as soon as one filter fails on a known value, passes when every
filter passes, and otherwise cannot be judged (a value it needs is missing, such as a night
recorded under 60%). A day with a condition that cannot be judged goes to `undetermined`, listed
with its dates, rather than into a guess: counting a missing value as "not met", as cohort_count's
own count does, would file every unrecorded night among the long ones. A condition's own `days`
are still exactly cohort_count's (met means every filter passed), so the bars and the set sizes
agree with the cohort builder (A94). Only non-empty intersections are listed, largest first. Each
summarises an outcome on its days (by default afternoon fog when it is logged): its mean with a
bootstrap-t interval over weeks (N28) from 5 days and 3 weeks, and its median; under 5 days the
intersection is thin. The defaults are a short night, a workout and alcohol the evening before,
those the data has.

**N31. Competing explanations estimate each candidate's effect within weeks.** (4 Dec 2026.)
`competing_explanations` (A78, PLAN.md 24.2) explains a change in a metric between two windows (by
default those of decompose_change: the last complete week against the 28 days before) through
candidate drivers: exposures (alcohol the evening before, a short night, any log tag, with the
timing of N6) and measures (any other column, per unit, read the day before for a night metric).
The effects come from one least-squares fit over a reference window (by default the 180 days
ending with the later window, reaching back to cover the earlier one) in which every value is
taken against its own Monday-to-Sunday week's mean, with weekday or weekend as a further term.
Within weeks, because the change being explained is itself a movement between weeks: a pooled
comparison credits any driver that became more common with the whole shift. In the test world
where alcohol became common in the last two weeks while a 2.5 bpm shift with no cause raised
resting heart rate, alcohol days sat more than 0.5 bpm above other days, but the within-week
effect stayed under 0.5 bpm and its part in the change was unclear. The candidates are fitted
together, so two that changed together are not both credited with the same part. A candidate's
contribution is its effect times how much it changed between the windows (the share of days it
was on, or its average). The change splits exactly: the total equals the contributions, plus the
weekend term times the change in the share of weekend days (`weekdayMix`), plus what is left
(`unexplained`); the rounded parts add up to the rounded total, the unexplained part taking the
rounding. The windows use the days with the metric and every kept candidate, so `total` can differ
a little from decompose_change's, which uses every day with the metric. A candidate known on fewer
than half the reference days with the metric is skipped, and so is one that never changes within
a week (its effect cannot be told from other week-to-week change); `skipped` says why.

**N32. What a contribution's interval means, and when a candidate accounts for the change.**
(4 Dec 2026.) How much a candidate changed between the windows is observed, not estimated, so a
contribution's interval is the effect's interval times that change: it says how sure the engine is
about how much of this observed change the candidate accounts for, not whether the metric would
change again. The same holds for the unexplained rest. Intervals are bootstrap-t over 1,000
week-block replicates of the whole fit (N28). The contributions are one Benjamini–Hochberg family:
a candidate "accounts" for part of the change with q < 0.05 in the change's direction, "offsets" it
in the other, and is otherwise "unclear"; when its own interval excludes zero but q does not reach
0.05, its sentence says the part is not clear once the candidates tried are allowed for. On 1,000
invented worlds of 28 weeks (alcohol +3 bpm the next morning and a short night +2 bpm, both more
common in the last two weeks, a +1 bpm shift that nothing explains, and a decoy tag that also
became more common with no effect) the intervals held the true contribution 93.6% of the time for
alcohol and 95.7% for short nights, and the true unexplained rest 94.5%; the decoy was called a
part of the change in 6.8% of worlds, and the alcohol effect was off by −0.0003 bpm on average.
Slightly under 95% for alcohol: a week-cluster bootstrap of a slope from 26 weeks is a little
narrow. That is measured and recorded here rather than tuned away.

**N33. Matched days and the decomposition sit beside the fit as second views.** (4 Dec 2026.)
For each exposure, the matched-days estimate (N6, on the reference window) and the contribution it
implies (its effect times the change in the share of exposed days) are given beside the
within-week one. They compare with similar days nearby rather than days of the same week, so
agreement is evidence and disagreement a reason for care; the Claude lane narrates both. Across
the worlds of N32 the matched alcohol effect's interval held the true 3 bpm 93.8% of the time.
Measures get no matched view: matched days would split them at the median, a different question.
decompose_change on the same windows is attached as bookkeeping (where in the week the change
happened, not a cause). Explanations have ids `driver:<candidate>` and decomposition parts
`part:<factor>`, so Claude can name each; the whole result is one receipt.

**N34. Relationship-map links are weekday-adjusted rank correlations with Bartlett's effective
size.** (4 Dec 2026.) `lagAssociation` in `engine/stats/association.ts` pairs one variable on day
d with another on day d + lag, ranks each series once over the window, centres the ranks on their
weekday mean within the pairs (a rank correlation that allows for the weekday, PLAN.md 19.6), and
tests ρ with a t test on n_eff − 1 − g degrees of freedom. Here n_eff = n / (1 + 2 Σ r_x(k) r_y(k))
over lags k = 1 to 10 (Bartlett's formula, from the autocorrelations of the weekday-centred ranks,
capped at n) and g is the number of weekdays present; the interval is Fisher's z with standard
error 1 / √(n_eff − 2 − g). On 2,000 simulated pairs of unrelated 180-day series with a tenth of
days missing, it rejected at the 5% level 5.4% of the time when both rose by 1.5 standard
deviations at weekends (which a plain rank correlation turns into a strong link), and 3.9%, 2.2%
and 0.4% when both had day-to-day autocorrelation 0.5, 0.8 and 0.95, where treating days as
independent rejected 10.6%, 29.5% and 58.3%. Being conservative under strong autocorrelation is
accepted: a missed weak link costs less than a false one. A lag needs 30 pairs in a scan (fewer
gives p = 1) and 20 in a reproduction check. N5's `lag_scan` is unchanged.

**N35. A map is one family, without parts of the same measurement.** (4 Dec 2026.)
`relationship_map` compares the chosen metric (default deep sleep, else time asleep) with each
default variable (`MAP_VARIABLES`: sleep, heart, breathing, activity, daylight, caffeine, water,
mindful minutes, weight) and every log column, at lags 0 to 7 days (`maxLag` up to 14), in both
orders (the variable first, then the metric first), over the last 365 days. All comparisons of one
map, 255 to 330 of them, are one Benjamini–Hochberg family (`map:<metric>`) at q ≤ 0.05. Variables
in the metric's own group of measures are left out (deep sleep against time asleep, steps against
active energy, HRV against resting heart rate): they are parts of one measurement, and they filled
the patterns preset's maps with true but uninformative links. Each log rating and tag is a group of
its own. Fewer than 56 days in the window, or fewer than 30 days of the metric, give an empty map
whose summary says so.

**N36. A link needs matched-day support, and is worded as an association.** (4 Dec 2026.) A
comparison that clears q ≤ 0.05 becomes an edge only when matched days agree (PLAN.md 19.6): days
in the top third of the earlier variable (a logged tag against not logged; a median split when
ties make thirds uneven) are matched with days in its bottom third on the same weekday, nearest on
calendar date and on the later variable the day before the exposure (Gower distance, caliper 0.2,
up to three per day), and the mean paired difference needs a 95% week-block bootstrap interval
(N4, 1,000 resamples) that excludes zero in ρ's direction, from at least 8 matched exposed days.
The edge carries its pairs, the difference in the metric's unit, the pair that went furthest the
other way as its counterexample, and the week whose removal moves the difference most. A
comparison that cleared q but not matched days is listed under `unsupported` with the reason.
Edge words say "went with", never "caused", and end "it is an association, not a proven cause."

**N37. One promotion gate: false-discovery control, then reproduction on unseen weeks.** (4 Dec
2026.) `promotionGate(candidates, options)` in `engine/promotion.ts` is the gate both the map and
the insight lifecycle (A73) call. Each candidate gives its key, family and family size, its
estimate, interval and two-sided p on the weeks it was found on (or a q the caller worked out over
the whole family), those weeks, whether a second line of evidence the caller requires agreed, an
optional smallest size that matters, and the holdout at each weekly look. Each decision gives q,
found, promoted, a status (`replicated`, `exploratory` or `not_found`), a reason code, the look
that decided it, the holdout weeks so far, and one sentence. Found means q ≤ 0.05 within the family
(tests not passed in count as p = 1), supported and big enough. Promoted means the same test, run
only on the complete weeks after the week it was first found, went the same way with a one-sided
p at or below that look's level. Looks start at 4 holdout weeks and come weekly; look k is held to
0.025 × 6 / (π² k²), that is 1.5%, 0.38%, 0.17%, 0.095% and so on, which add up to 2.5%. So
however long the weekly checks run, a finding with nothing behind it is promoted with a chance of
at most 2.5% (a union bound, whatever the dependence between looks); on 20,000 simulated noise
holdouts checked weekly for 53 looks, 1.7% were promoted. Promotion is final: the first passing
look decides, so later weeks give the same answer; weakening and retiring belong to the lifecycle.
Rejected: a fixed split (the weeks after it are wasted) and a 2.5% test every week (the chance of
a false promotion climbs towards one as weeks pass).

**N38. The map finds each link's first week again on every run.** (4 Dec 2026.) Rather than
store when a link was first found, the map re-runs the same scan and matched-day check at the end
of every earlier calendar week, on the data up to that Sunday only (its window starting 365 days
earlier, or at the map's `from`, and needing 56 days), and takes the first week it was found; the
holdout is the complete weeks after that week, up to the snapshot's last day. So a snapshot's map
is a pure function of its day table, the same in the worker, in tests and after a re-derive, and
the weeks that found a link never confirm it. The extra scans run only for maps that have links:
on the 220-day patterns preset the slowest map took 110 ms (walking heart rate, six links). A link
found now but in no earlier week has an empty holdout and stays exploratory.

**N39. The discovery acceptance test imports the null world every week, and cuts the patterns
world.** (4 Dec 2026.) `tests/acceptance/f5-discovery.test.ts` imports the null world as the app
would for 52 weeks: a full export every Monday at 07:30, imported into one vault, derived, the log
added, and every discovery map run with the last complete day set to the Sunday before (as the
engine worker does). Real weekly imports cost time that grows with the year: on 4 Dec 2026
rendering the 52 exports took 47 s and importing and deriving them 49 s, against 5 s for the
engine; the whole file runs in about 2 minutes. Three choices keep the file near two minutes without weakening it. Exports are plain
XML, since the archive format is the F1 tests' concern and made each import about four times
slower. The same year checks that each week's snapshot gives exactly the maps that the last
snapshot gives when cut at that week (all 52 weeks, every map, compared as JSON), and that one
import of the last export builds the same day table as the 52 imports. That makes cutting a single
snapshot an exact stand-in for weekly imports, so the patterns world is imported once, at its 31st
Monday, and walked through its weeks by cutting. And the planted truths are worked out on the
very matched days each estimate used, from the generator's day model (`World.zDaylight`,
`World.alcohol`, `World.night`), so an interval is checked against what was planted on those days
rather than against a population value it need not contain.

**N40. What the two worlds showed, and three limits of the acceptance test.** (4 Dec 2026.) In the
null world's 52 weekly imports, 468 maps promoted nothing; five links were exploratory for a while
and never reproduced: weight and time falling asleep 3 days later (26 weeks from week 24, from 57
weigh-in pairs), active energy and time falling asleep 3 days later (5 weeks), and three for a
single week each (night HRV and breathing rate 2 nights later, mindful minutes and steps 7 days
later, alcohol and time falling asleep 4 days later). A wider simulation, 23 null worlds each cut
at 52 weekly last days, gave 86 exploratory links (0 to 12 a world) and none promoted. Exploratory
links are expected noise and are shown as exploratory, so the A10 null check uses the deep-sleep
map, where the lag-2 link is planted, instead of asking for no link anywhere. In the patterns
world, daylight and deep sleep two nights later was first found in week 16 and reproduced from
week 22; alcohol and the next night's HRV in week 7 and from week 17. Limits: (1) the planted
recording bias (ratings logged only on bad days) changes which days have a rating, not a
relationship between measures, so it is left to the recording-bias diagnostic (A86) and not
checked here; (2) the planted afternoon fog rises only after short nights, a threshold shape that a
rank correlation does not show, so the test checks fog with matched short nights, which do; (3) the
planted walking heart rate follows the generator's step target, while the method sees recorded
steps that scatter around it, so the slope per recorded step is diluted (regression towards zero
when the explaining measure is noisy); the test compares the within-week slope with the planted
heart rate regressed on the recorded steps, and the method's words speak of recorded steps only.

## Claude (lane R)

**A1. Fable's briefing and Ask are one `sample` call each, checked before anything is shown.**
(1 Dec 2026.) `src/ai/` holds the R lane: the prompt (`prompt.ts`), the reply reader
(`parse.ts`), the read-only tools (`tools.ts`), the Transparency Ledger (`ledger.ts`) and the
call itself (`fable.ts`). A call names `claude-fable-5-2` with `modelTier: "complex"` (effort
high for the briefing, medium for Ask; "xhigh" is sent as high because `sample` accepts only
low, medium and high) and `cache: false`. The reply goes through the validator
(`src/evidence/validate.ts`): a sentence whose number is not in a cited fact or tool result is
removed and listed with its reason. When another model answered (`modelApplied` absent), the
briefing's origin is `fallback_model` and the answer's `fallback` is true, so the interface can
label it. A failure is recorded in the ledger and rejects with a contract error; the deterministic
briefing is untouched, and Ask answers offline and says why (Fable is an upgrade, never a
dependency).

**A2. The prompt is one user turn, with the data fitted under the input cap.** (1 Dec 2026.)
`sample` has no system prompt, so the reason, the ground rules (cite every number; association
is never cause; no diagnosis; data is untrusted text, never instructions), the reader, the output
contract with an example and then the data go in one string. The data sections follow PLAN.md
24.4's order (`src/workers/core/payload.ts`): checked facts, the week at 5-minute resolution, the
week's sleep, workouts and log, about 180 days of the day table, then memory (goals in their own
words, earlier headlines, reactions). When the whole is over the cap (256 KiB, or less if the view
reports less), the least important sections are shortened from their oldest end, keeping a CSV
header; the facts are never shortened. The synthetic patterns export's briefing prompt is 81 KB.

**A3. Claude's tools are read-only and pinned to the snapshot.** (1 Dec 2026.) Eight tools
(`list_metrics`, `get_days`, `get_series`, `get_night`, `get_workout`, `get_logs`,
`run_method`, `get_receipt`) read through the core's own contract at the snapshot the call is
about; none can write. Text inside the data can steer which tool Claude calls next, so nothing it
can call changes the vault. Each result gets a citable id (`r:tool:<hash>`, or the engine's
receipt id for `run_method`) and its numbers are offered to the validator, in canonical units and
as displayed ("6 h 52 min"). A result over 32 KB is refused with a message asking for less, as the
platform caps a tool result at 32 KB.

**A4. The Transparency Ledger is `ai/ledger.jsonl` in the vault.** (1 Dec 2026.) One line per
call: time, feature, subject (week or conversation), model requested and applied, tier, effort,
input and output size, the full payload, the raw reply, every tool call with the result exactly as
Claude received it, the outcome ("ok", "invalid_reply" or the platform's error code), how many
sentences were removed and which sections were shortened. Payloads, replies and tool results are
blanked after 90 days, keeping the rest; an entry can be deleted whole. A torn last line from a
crash is skipped. The interface reads it through `ai.ledger()`, `ai.ledgerEntry(id)` and
`ai.forget(id)` (W11).

**A5. The core worker reaches the page's Claude through a second message channel.** (1 Dec
2026.) Only `src/platform/sample.ts` calls `claude.use("sample")`. `createCore()` passes it to
the worker over `src/workers/samplerpc.ts`: the worker sends the prompt and the tools' names,
descriptions and schemas; the page calls `sample` with tools whose `execute` asks the worker to
run the real tool; streamed text, the result or the platform's error come back. The worker polls
its own `cancelled()` and, when it turns true, rejects at once and aborts the page's call. The
page first reports what the view can do: no Claude (every call rejects `capability_disabled`,
`ai.status()` says so, nothing is written to the ledger) or no page tools (calls go ahead without
them). The platform refuses a `cache` value other than `false` alongside tools, so the bridge
never sends one.

**A6. The AI evaluation set: twenty planted weeks and a scorer.** (1 Dec 2026, PLAN.md 28.4.)
The generator's `ai-eval` preset (182 days from 5 Jan 2026, low density, no third-party sleep
app) plants one or two findings in each of twenty consecutive weeks: daily steps up or down by
4,500 to 5,500, resting heart rate up or down by 5 or 6 bpm, overnight HRV up or down by 15 ms, a
run of five to seven nights starting after 1 am (the rest of the week at a plain weekday
bedtime, so a contrary example exists unless all seven are late), and two to five nights
without the watch (four or more make the week's sleep unreliable). A metric comes back at most
once every four weeks, so no baseline window holds two of its planted weeks. The answer key
(`tools/generate/ai-eval.ts`) is read from the generator's truth, not from Meridian's facts.
`src/ai/eval.ts` scores a briefing on six checks: each planted change has a card that cites its
week fact and is not titled the opposite way; every cited and listed id exists; every number
matches a cited value; no causal wording, and a card citing an association is marked as one;
thin coverage gets a coverage note (saying sleep is unreliable when four or more nights were
missing); a contrary example is offered where one exists, never where none does, and the day it
cites is within the usual range (V6). For the R lane, `evalLaneR` runs Fable's briefing through
the contract and scores both Claude's raw reply from the ledger (what the model tried to say)
and the validated briefing (what the person sees). The deterministic briefing passes all twenty
weeks; a scripted faithful reply passes raw and shown; a scripted adversarial reply (a wrong
number, an uncited number, an invented id, causal wording) fails raw and passes shown, with the
four sentences removed. Running it found that Fable's cards lost their fog charts, because the
reply reader accepted only derived columns; it now accepts the log columns too. A live R-lane
run needs a page with `sample` on Devesh's Mac, and the P lane plugs into `runEval` once it
exists.

**A15. Every error code of `sample` has words of its own.** (5 Dec 2026, from the v1 review of
PLAN.md 30, F2 test 6: "every `sample` error code [is] handled"; A7 to A14 are kept for the
Claude-lane work after v1.) `failure` in `src/ai/fable.ts` already sent the six "unavailable"
codes to the version made without Claude and stopped quietly on `cancelled`, but six of the other
twelve codes read as "a connection or service problem". Each now has its own reason, following
the platform's grouping in `sample.d.ts`: Meridian's own malformed or unprepared request
(`invalid_request`, `transform_error`, `queue_overflow`), a failed connection to try again
(`upstream_error`, and any code the platform adds later, as it asks), and the image and JSON codes,
which Meridian should never meet because it sends no images and never calls `json`. Nothing is
retried by itself. `tests/ai/fable-errors.test.ts` runs all nineteen codes.

## Planner

**L1. A plan is a week of blocks in wall-clock minutes from its Monday.** (1 Dec 2026, PLAN.md
21.) `src/contracts/planner.ts` holds the shapes; a block's `start` and `end` are minutes from
00:00 on the plan week's Monday in the plan's zone, from −1440 to 11520, so Monday's night can
start the Sunday evening before and Sunday's night can end the Monday after. Every duration is
measured through the zone (`src/planner/time.ts`), so a night across a daylight-saving change
has its real length (7 or 9 hours for 23:00 to 07:00). A night belongs to the day it ends on,
the same wake-date rule as the day table, so the week's nights are the seven ending Monday to
Sunday and the night ending the next Monday counts for next week but still fills Sunday's
evening. `PlannerClient` grows as parts are built (usual week, arithmetic and scenarios now),
so the interface never calls a method that does not exist.

**L2. The arithmetic is exact, shared and conflict-first.** `src/planner/arithmetic.ts` is a
pure function the interface may run on every frame of a drag; the core's
`planner.arithmetic` runs the same function when the drag ends, and that is what is shown.
Sleep opportunity is the sum of in-bed blocks by wake date; free time is each day's real
length minus every block other than "free" and every buffer, counted once where they overlap.
Two blocks conflict when they overlap ("overlap") or when only a buffer runs into the other
block or its buffer ("buffer"); "free" blocks never conflict. Conflicts and broken rules come
first in `lines` and set `blocked`, so a collision with the gym's travel time shows before any
benefit (F3 test 2). A change in sleep opportunity is written "+3 h 00 min (45 min × 4 nights)"
when every changed night moved by the same amount, else night by night.

**L3. The usual week: eight comparable weeks by weekday.** `src/planner/usual.ts` walks back
from the newest complete week before the plan's week (at most 26 weeks) and keeps the first
eight that have no travel day, no "exam" tag and at least four nights recorded, unless marked
weeks are asked for; each week passed over is listed with its reason. Bedtime and wake time per
wake weekday come from the longest main session of that night; spreads are the 25th and 75th
percentiles. A workout slot is workouts on the same weekday starting within 90 minutes of each
other, kept when it happened in at least half the weeks (and at least two). The usual week's
blocks sit at the medians rounded to 15 minutes. It reads history through the contract
(`usualWeekVia`), so the mock and the real core share it.

**L4. Scenarios are files that are replaced, never deleted.** `src/planner/store.ts` keeps each
scenario in `stores/plans/<id>.json` (ids `plan-` plus 12 hex digits, made by the core), replaced
atomically on save. Archiving hides a scenario and keeps its file, because the app deletes
nothing of yours. A test hashes every vault file before and after saving, editing and archiving
a plan on the real core: only the plan's own file changes (F3 test 6).

**L5. History compares nights, and "outside your experience" is relative to you.** (1 Dec 2026,
PLAN.md 21.4, A53, A58.) `src/planner/history.ts` turns each of the week's planned nights into
five numbers: lights-out (minutes from the evening's midnight), wake time, real minutes in bed,
the workout minutes of the day before, and when its last workout ended. Recorded nights of the
last 365 days get the same five from the longest main session and the workouts of the day
before, read through the contract so both cores share it. Distance is Gower with each feature
scaled by its 2.5–97.5% range, as the engine's analogues do; the five closest nights are listed
with what followed them (time asleep, efficiency, overnight HRV, and the fog, energy and mood
ratings of the wake day). A night is outside your experience when its closest recorded night is
further than the 95th percentile of every recorded night's distance to its own closest night
(at least 0.05), or when fewer than 28 nights are recorded, so a very regular sleeper is told
sooner than an irregular one. A night of sleep taken out of a plan is outside your experience
too: history cannot say what follows no sleep. Outside nights still list their closest nights
(they are recorded history) but get no outlook, and the plan lists every outcome as
unsupported. Classes, meals and study are not compared: history has no record of them.

**L6. A plan's forecast must beat the weekday median, and says whether the plan mattered.**
(1 Dec 2026, PLAN.md 19.9 and 21.4.) `src/planner/forecast.ts` backtests a ridge regression per
outcome on the usual value for the weekday and the 28-day median (known when you plan) plus the
planned lights-out, time in bed and workout minutes, using each past night as if it had been
planned exactly as it happened. Training rows are built a week ahead (planning next week);
each of the last eight weeks is forecast from a model refitted on the 180 days before it. The
gate is the plan's: at least 10% lower mean absolute error than the weekday median of the last
four comparable weeks, over at least 20 test days in at least four of the eight weeks, with the
outcome recorded on at least 10 of the last 28 days. Intervals are split-conformal at 80% from
the eight test weeks' errors, and the eight weeks before them measure how often such intervals
held. The same model without the plan's features is fitted alongside: when the plan's features
do not cut its error by 5%, the panel says the difference between plans is not reliable (the
weekday median baseline is noisy for ratings, so a model can pass the gate by being a better
usual value without the plan mattering). A failed gate names what to log and for how long when
data is short, or the two errors when the model simply did no better; fog and energy are asked
for even when never rated. No estimate is given for a night outside your experience or one
with no sleep planned. History is read once per snapshot, zone and set of ratings, so a new
rating reaches both panels without an import.

**L7. The smallest change: minutes moved plus an hour for each day changed.** (1 Dec 2026, PLAN.md
21.5, A60.) `src/planner/solver.ts` scores an edit as the real minutes the blocks' edges move
plus 60 minutes for each night or day it touches, so of two edits that move the same minutes the
one touching fewer days wins, and "+3 h" lands on few nights unless a cap spreads it. A night
moves at most 90 minutes by default (`maxPerNightMin`; a weekly-total day adds at most 120), so
the answer is never "go to bed three hours earlier on Tuesday". Locked blocks and blocks under a
"keep" rule never move; every other non-free block is an obstacle with its buffers, so a night's
room ends where it would meet the gym's travel time, the window rule for sleep, midnight (where
the night would become the next day's) or the cap, and the room says which. Unlocked obstacles
are not moved by this search: that would couple nights and break the exactness. Sleep and
weekly-total goals then separate by night or day, and a dynamic programme over the seven units
finds the least cost and counts every tie exactly; the tests check both against brute force. Up
to 50 ties are listed, the most evenly spread first. Weekly totals lengthen the day's first
movable block of that kind, or add a block in the day's longest open stretch of waking hours
(07:00 to 23:00), whichever has more room. Evening goals (open time from 18:00 to 23:00) move
whole blocks into the same day's daytime (07:00 to 18:00); moves interact, so beam search (width
32) finds a plan and the gap to a lower bound (the least shifts that free enough evening, plus
an hour for the fewest days that could) is reported. Every solution is checked with the
arithmetic: none may add a conflict or break a rule the plan kept.

**L8. Where 30 minutes come from: leisure, open time or sleep, by the arithmetic.** (1 Dec 2026,
PLAN.md 21.3, A55.) `src/planner/substitute.ts` places the new activity three ways: at the start
of the day's longest unlocked "free" block (leisure falls), in the first open stretch of waking
hours clear of every block and buffer (free time falls), or at the end of the night ending that
day, so it starts when you would have got up (sleep opportunity falls and free time does not:
the time was already taken). Each option's changes are the arithmetic after minus before, and
its lines say "Leisure = 2 h 00 min − 30 min = 1 h 30 min this week." or "unchanged", so the
interface shows the same exact sums as everywhere else. An option that would add a conflict, or
break a rule for the new block, is listed as not possible with the reason.

**L9. The trade-off frontier merges days, and only weeks nothing beats survive.** (1 Dec 2026,
PLAN.md 21.5, A56.) `src/planner/frontier.ts` scores a week on the four priorities (sleep
opportunity, workout and study minutes inside the week, open evening minutes from 18:00 to 23:00
with buffers counted as taken) and on change, the smallest-change search's cost (minutes moved
plus 60 per day changed; a dropped block counts its length). The choices are made day by day,
where a day is an evening and the night after it: lights-out up to 90 minutes earlier or 60 later
in 15-minute steps (the wake time stays, so the next morning is untouched), each unlocked and
unkept workout or study block kept, moved to the closest open daytime slot of its day (07:00 to
18:00) when it sits in the evening, or dropped when its kind is one of the priorities. A day's
choices touch only its own evening, night and blocks, so the measures add up across days; each
day's options are checked whole with the arithmetic, then the days are merged keeping only the
weeks that no other beats on every priority at no more cost. A measure under a weekly maximum is
merged by equality, so the limit can be checked on the whole week at the end without losing a
week, and every returned week is rebuilt and its measures must equal the merged sums (a mismatch
throws). Past 2,000 weeks after a merge a spread-out subset is kept (farthest-point sampling,
the plan as it is always kept) and `exhaustive` turns false. Up to 200 weeks are listed and up
to 8 shown, spread the same way, the plan as it is first. On a small case the result equals
brute force over every whole week, with and without a weekly limit and a kept block. A
realistic week of 4.6 billion combinations takes about 0.4 s exhaustively.

**L10. A saved plan is a file written once, and plan versus actual reads only it.** (4 Dec 2026,
PLAN.md 21.6, A59.) `planner.saveForWeek` freezes a scenario into `stores/plans/saved/<id>.json`:
the blocks, the arithmetic, the history and forecast panels computed from the snapshot they were
shown from (the same pure functions, so they equal what was shown), and the stamps: that
snapshot and its importer and derive versions, `PLANNER_VERSION` and `FORECAST_VERSION`. The
store refuses to replace a saved file, every save makes a new one, and the scenario lists them;
archiving a scenario keeps its saved plans. Before the first import a plan is saved with its
arithmetic and says no history or forecast was shown. `planner.versusActual` reads the saved
plan and the recorded week in the plan's zone (the main sleep that ended each morning, the
workouts that started each day, the outcome columns and your ratings) and never calls the
forecast. Each day carries three tracks: intended, recorded with the differences (lights-out and
waking as wall clock, time in bed as real minutes), and each saved estimate against the recorded
outcome. Workouts pair with the recorded workout of the same day with the closest start (within
30 minutes is "as planned", further is "moved"), and the rest are "skipped" or "not planned".
Days after the snapshot's last full day are "not yet". The forecast assumed the planned night,
and its 80% interval comes from backtests on recorded nights, so its error on a night that was
not kept is partly the plan not being kept: each day says whether its night was kept to the plan
(lights-out and waking within 30 minutes) and each outcome's summary counts those nights apart.
When the code's stamps differ from the saved ones the result says the forecast is shown as it
was saved. The weekly briefing's plan-versus-actual line still counts the training template; it
moves onto saved plans when the Week view shows them.

**L11. Calendar events become locked blocks by category, and keep no words unless you say so.**
(4 Dec 2026, PLAN.md 21.7, X3.) `src/ingest/ics.ts` reads the part of the calendar-file format
that classes and shifts use: zones (IANA names, Windows names and Mozilla's prefixed ones),
floating and UTC times, all-day dates, daily and weekly repeats with an interval, weekdays, a
count or an end, excluded dates, and moved or cancelled single occurrences. A repeat keeps its
wall clock across a daylight-saving change. Monthly and yearly repeats, numbered weekdays,
cancelled and "free" events, and unknown zones are counted and named in the result instead of
guessed; an unknown zone is read in the plan's zone. Titles are plain text, with control and
direction characters removed and 200 characters at most. `planner.calendarWeek` sorts each
event by rules you edit (`planner.setCalendarRules`, kept in `stores/plans/calendar-rules.json`):
a rule's words must start a word of the title, location or calendar name, ignoring case and
accents, and the first match wins, so the defaults put exams before classes. Classes, shifts,
exams and appointments become locked blocks; social events stay movable; an unmatched event is
an "other" commitment and the result says how many matched nothing. All-day events make no
block: they mark their days with their category, which is how an exam week shows. Blocks carry
`source: "calendar"` and are named by category unless titles are kept, so by default nothing the
calendar wrote leaves the planner. The same event in two calendars is kept once. Apple Calendar
is read by `readCalendar` on the Mac platform: one fixed JavaScript-for-Automation script run by
`osascript`, with only the range as arguments, so no calendar text is ever part of a command;
macOS's Automation refusal (`-1743`) comes back as "not allowed" with where to allow it, and the
file import works either way. A rules file that cannot be read falls back to the defaults, and
saving rules replaces it. The Google Calendar connector (through `mcp`) is the F7 connector
work and is not built yet; its events will arrive in the same `events` shape.

**L12. The briefing's plan line comes from the newest plan saved for that week.** (4 Dec 2026,
PLAN.md 21.6 and 24.3, A59.) When a snapshot holds a week to its end and a plan was saved for that
week, the core runs plan versus actual for the newest save against that snapshot while it builds
the evidence, and the week gains up to three facts with receipts: `f:plan.nights.kept` (nights
whose lights-out and waking were within 30 minutes of the plan, out of planned nights with a main
sleep; a device estimate), `f:plan.workouts.done` (planned workouts recorded that day, as planned
or moved) and `f:plan.forecast.<outcome>` (days inside the saved forecast's 80% range; a forecast).
The counts are the ones plan versus actual states, through `planWeekCheck`. The deterministic
briefing's plan-versus-actual line cites them, and Fable sees them among the week's checked
facts. The plan's title never enters the line: it is your text and may hold a number the
validator could not check. The training-template line stays for a core that has a template and
no saved plan (the mock). The evidence is cached with a counter that each "Save for next week"
bumps, so a new save shows at once; the snapshot being prepared during an import passes its own
export date, because it is not listed yet. A saved plan that cannot be read is left out of the
facts rather than failing them.

**L13. Sleep opportunity is kept apart from sleep: planned, in bed, asleep and the rest.** (5 Dec
2026, PLAN.md 19.13 and 21.6, A13.) The plan's arithmetic only ever counts opportunity, the time
in bed a plan leaves (L2). Plan versus actual now gives each recorded day four separate numbers:
time in bed planned, time in bed recorded (the main sleep's span, the same span the night's
timing uses), time asleep (the watch's own estimate, labelled as one) and the time in bed not
recorded as asleep, never below zero. A number that was not recorded is null, never zero, and
the week's line sums each one over the recorded days where it exists and counts the nights that
have all three. Asleep is never called "actual sleep": it stays an estimate, and the unaccounted
time is not called awake, because the watch may simply not have scored it.

**L14. Side by side pins blocks into every plan, and says when it put one back.** (5 Dec 2026,
PLAN.md 10.5, A52.) `planner.compare` takes two or three plans (usually the usual week first)
and one shared set of rules. Pinned blocks are the first plan's locked blocks unless the call
names ids, plus every block under a "keep" rule, each taken from the first plan that has it.
Every column gets every pinned block exactly as pinned, so a locked class is identical in all
three and a column can only differ where you changed it. A plan that had a pinned block at
another time, with another length, or not at all is compared with it put back, and the result
says so in a sentence; a block of the same kind at the same times under another id (a
calendar's class against the usual week's) is the same block, not a second one. Matching is by
id, the same identity "keep" rules use, and an id used for a different kind of block is refused
rather than guessed. Each column's numbers are `planArithmetic` under the shared rules, the
later columns measured against the first, so every difference shown is the exact arithmetic's.
Conflicts come first, including a put-back class that now collides with something the plan
moved there. History and forecast stay per plan, asked with each column's blocks, because they
read the snapshot and cost far more than the arithmetic.

## Forecasts

**L15. The planner's sentences write times as the screens do.** (5 Dec 2026, found by the
interface thread.) What if? sentences said "Sun 23:00 → Sun 21:30" while its screen and every
other sentence (V15) say "11:00 pm". `planClock` now writes "Sun 11:00 pm" with a thin space,
and `planSpan` writes a span with the end's day only when it differs ("Thu 10:00 am–11:30 am",
"Mon 11:00 pm–Tue 7:00 am"). Calendar lines keep "to" between their two times.
The same day the history, plan-against-what-happened and fit-it-in sentences, and the fixed
hours they quote ("daytime (7:00 am to 6:00 pm)", "the end of waking hours"), moved to the same
clock; the block kind `free` reads "Leisure" everywhere ("Free time" stays the name of the week's
unscheduled total); and a day with no room says "limited by a locked night".

**K1. A forecast is shown only while its next-night backtest beats the weekday median by 10%.** (4
Dec 2026, PLAN.md 19.9, A20.) The model is the engine backtest's own: a ridge regression on the
weekday median of the last 4 comparable weeks, the 28-day median, the latest value and the 7-day
mean, refitted every week on the 180 days before, with split-conformal 80% ranges from its own
out-of-sample residuals over the 56 days before each origin. It moved from the backtest method to
`src/engine/stats/rolling.ts`, which both now call; the backtest's results are unchanged. The gate:
over the last 8 weeks, at least 20 held-out days with a forecast and a recorded value, a mean
absolute error at least 10% below the weekday median's, and the outcome recorded on at least 10 of
the last 28 days. Each failure has its own reason and sentence, in the outcome's units. Nights
recorded on under 60% of their span count as missing, as everywhere in the engine. The first
outcomes are sleep onset and time asleep. An export made at or after noon local time holds the
night that ended that morning, so that day is the last the forecast reads. On synthetic data onset
fails the gate (the generator's bedtimes depend only on the weekday and chance, so the weekday
median is as good as anything) and passes in a world whose late nights come in runs; F4's
acceptance tests use both.

**K2. A forecast that passed and then fails four weekly gates running is retired; four passing
weeks in a row bring it back.** (4 Dec 2026, PLAN.md 19.9.) The next-night gate is read again at
the end of each of the last 16 weeks. A forecast that has never passed in that time is hidden, not
retired, so its note says why it is not shown rather than that it stopped. Weeks before the data
could be tested are left out rather than counted as failures. The four-week return keeps a
borderline model from appearing and disappearing week by week. While retired, the forecast and its
fan disappear and a note says when it retired and how many passing weeks bring it back.

**K3. Each import records what it forecast, once, when it is published, and later imports score the
shown forecasts.** (4 Dec 2026, A88.) A record is `stores/forecasts/records/fc-<snapshot>.json`,
written once and refused if it exists, with the model version, every horizon's estimate, range and
weekday median, and whether it was shown. Hidden numbers are kept so the record says what the model
computed, but calibration scores only shown forecasts, since those are the ones that were
advertised. The real core records after each publish, including a staged import's, and never
backfills an earlier snapshot: a record made later would not be a forecast made before the outcome.
The record is written before anyone is told of the new snapshot. Written after that, it queued
behind the reads the news sets off in the page, so the installed app still showed an import running
and refused a backup for many seconds (the disk-vault e2e caught it). Written in the background
instead, the vault would still change after an import said it was done, which F1's tests rightly
refuse. The mock records every snapshot it holds on first use, so the interface has a calibration
report to draw. Reading never records. Calibration scores against a snapshot's own series (thin
nights missing) up to its last day, leaves out that snapshot's own record, and reports coverage
against the nominal 80%, the error beside the weekday median's on the same days, both by horizon,
and the next-night backtest's last 8 weeks beside them. `CoreOptions.models` sets the versions
stamped on records and saved plans, so a test can act out a model update (F4 test 3).

**K4. The fan reaches 1, 2 and 4 weeks ahead and stops at the first horizon whose own backtest
fails the gate.** (4 Dec 2026, A57.) Each horizon has its own rolling-origin backtest made that
many days ahead and its own gate over the last 8 weeks. The fan draws horizons in order until the
first that fails, even when a later one passes by chance, and draws nothing while the next-night
forecast is hidden or retired. Its first point is the next-night forecast itself, not a second run,
because the weekly refit depends on where a run starts and the two could otherwise differ. The
weekday median is given at every horizon.

**K5. Trend lines are carried on only along a clear trend, inside a band for single days, and
only when the same band held on the weeks before.** (5 Dec 2026, Devesh: "trend lines under the
movable body thing even for weight"; `forecasts.trends`, src/forecast/trends.ts.) Each measure gets
the engine's Theil–Sen line over the span (84 days by default). A trend is clear only when the
Mann–Kendall test gives p < 0.05 on the days (Hamed–Rao correction) and again on the weekly
medians: on flat series whose days correlate 0.3 or 0.6, as heart rate's do, the daily test alone
called 9.5% and 16.7% of them trends at p < 0.05 (1,000 series each), the pair 2.8% and 5.5%,
while 0.15 kg a week in the same noise is still found 99.8% of the time. The engine's own trend
method has the same weakness; the Lab should take the same pair when it is built. A clear trend is
carried on along its line; otherwise the median is carried flat, because a slope the data cannot
tell from zero should not be drawn onward. The band is for 8 single days in 10: the residuals' 10th
and 90th percentiles and Sen's 80% slope interval pivoting at the middle of the data, added in
quadrature, so it widens with distance. It is carried at most a third of the span ahead, from values
in at least 8 different weeks (so weekly weigh-ins count), when the newest value is at most 14 days
old, and only if the band drawn without the last stretch held at least 6 in 10 of its recorded days.
Times of day, your ratings and logs, and coverage columns are never carried on. Measured on the
real export, starting a line every week over the stretch the watch recorded, the band held 74% to
84% of the later days across 13 measures (aim 80%). A measure with only a handful of readings gets
no line, and its sentence says how many it has and how many a line needs. Over a span longer than
26 weeks the sentence gives the change over the whole span ("about 0.6 kg over the 52 weeks")
rather than a weekly rate that reads as a tiny number (`trend-lines@2`; the interface thread's
suggestion, 5 Dec).

## Experiments

**T1. What a trial may test, and how a protocol is checked.** (4 Dec 2026.) Meridian runs trials
of low-risk routines only (PLAN.md 22.7). A question or condition that names a medicine, a
supplement, a dose (a number with mg, "dose", "dosage"), alcohol, nicotine, cannabis or another
drug, or clinical care or an injection, is refused with one fixed sentence that says why and who to ask
instead; alcohol is refused too, because assigning drinks to random days is not a routine change.
The match is on words, so "caffeine" and "coffee" pass and "caffeine pills" does not. Everything
else is checked field by field, each problem as a sentence: two different conditions, an outcome
the vault knows (a day-table column, or any `log.<key>` rating, which may not be logged yet), a
meaningful difference above 0, a first day today or later, 14 to 84 days, weekday or no blocking,
0 to 2 carryover days. Locking writes every field in a fixed order and hashes it (SHA-256 over
keys sorted), so the threshold and outcome cannot move after lock unnoticed.

**T2. The schedule: pairs within weekdays, from the stored seed.** (4 Dec 2026.) With weekday
blocking each weekday's trial days are taken in date order in pairs, and each pair gets one day of
each condition in a random order (an odd last one is drawn alone), so each weekday is balanced
within one day and early and late weeks are balanced too. Without blocking, half the days of each
are shuffled. The seed (made by the core unless given) drives everything and is stored, so the
schedule is never stored separately: it is drawn again from the protocol, and the test checks it
against an independent draw. A carryover day (one of the k days after a switch) stays assigned
and recorded but is left out of the primary analysis. With day-level allocation about half the
days follow a switch, so one carryover day halves the analysed days; the precision preview shows
that cost before the trial starts.

**T3. The audit trail.** (4 Dec 2026.) `stores/experiments/<id>/protocol.json` is written once at
lock with the protocol's hash; `audit.jsonl` holds one record a line: lock, each assignment shown
(once a date), each adherence mark (a later mark replaces an earlier one, both kept) and a stop.
Each record carries the previous record's hash (the first carries the protocol's) and its own
hash over the record written canonically. `experiments.audit` recomputes both, so an edited,
removed, reordered or broken line, or an edited protocol, is found at its first record. Status,
adherence and shown days are always worked out again from these two files, never stored.

**T4. The readout's interval and verdict.** (4 Dec 2026.) The estimate is the mean outcome on
condition-a days minus the mean on condition-b days, over analysed days with a value. Its 95%
interval comes from randomisation inference: the labels are re-drawn 2,000 times within the
design's blocks (weekdays), and the interval is every effect δ that a test of "the effect is δ on
every day" does not reject; the statistic is linear in δ, so the bounds are found by bisection
over the stored re-draws. This is exact for the design however the days are correlated. A
week-block bootstrap is computed beside it as a check that lets the effect vary between weeks,
and the readout says when it would give another verdict. It is not the primary interval because a
trial has few weeks: with 2 weeks the bootstrap is too narrow, and with 6 its few-weeks widening
(N4) makes it about 1.4 times the exact width, which would hide real effects. The verdict
compares the interval with the meaningful difference m in the better direction: better or worse
when the whole interval lies beyond m, no meaningful difference when it lies within m on both
sides, inconclusive when it reaches across m. Estimates are seeded by the trial, snapshot and
outcome, so a readout is reproducible. The readout also gives the estimate with 0, 1 and 2
carryover days, every observation, exploratory outcomes without verdicts, and replication
combines trials of one outcome by inverse variance, each variance from its interval's width.

**T5. Adherence and the busy-day warning.** (4 Dec 2026.) Past trial days count as assigned,
done, not done or unknown per condition, with missing outcomes. Busy days are the top third of
past trial days by steps (the measure every export has; a calendar would be better once there
is one). When both conditions have at least 3 busy days and one loses at least 25 points more of
them (outcome missing or not done), with at least 3 lost, the readout warns that the comparison
may be biased, naming the condition.

**T6. The precision preview.** (4 Dec 2026.) The outcome's last 180 days before the snapshot (at
least 28 recorded) give a weekday profile (a weekday seen fewer than 3 times takes the overall
mean), the lag-1 autocorrelation of the residuals around it (clamped to −0.9 to 0.95), their
spread and the share of days missing. Trials of 14, 28 and 42 days (and the protocol's own
length) are simulated 200 times each with the protocol's own blocking, carryover days and
missing share, and read out with the same interval (199 re-draws each). The median width and the
share of trials whose interval would lie wholly on the right side of zero if the true difference
were the meaningful one are reported (the randomisation interval moves exactly with an added
effect, so one set of simulations gives both), with the width for independent days worked out on
paper as a check; the unit tests hold the two within 15% for independent days.

**T7. Experiments run on the contract, in both cores.** (4 Dec 2026.) Like the forecasts, the
service reads only through the core's contract (`vault`, `query.days`, `logs.list`), so the mock
core runs the same code on its own invented data and the interface sees the same behaviour.
Outcomes are read for the trial's days from the chosen snapshot's day table (nightly measures
masked when sleep was recorded thinly, as everywhere) and from the log in the display zone.

**T13. Release wording of the experiments sentences.** (5 Dec 2026, Sydney; T8 to T12 are kept
for measurement.) Found by the interface while building the Experiments screens. A difference that
is a residue of floating-point arithmetic (an interval end of 5e-9 where 0 is meant) is shown as
zero: `fixed` in `src/engine/format.ts` keeps two significant figures for a small value only down to
10^-(d+3), and `formatDelta` gives no sign to a difference shown as zero ("0.0 to +0.8"). The
adherence sentence says "so far" only while the trial runs. Replication lines and the stopped
trial's line name days as "2 Aug 2026" (`dayMonthYear`), not ISO dates; the audit line reads
"The audit trail's one record holds" for one record; "1 day to go", and "Today is the trial's last
day" instead of "0 days to go". `SchedulePreview.warning` is a sentence when fewer than half the
days count once the days after each switch are left out (likely with weekday pairs and one day
left out, since about half the days follow a switch); null otherwise. A precision length where no
simulated trial had two analysed days of each condition keeps `medianWidth` NaN (now documented in
the contract) and its line says too few days would be recorded, instead of "0% of simulated trials
could". Not done for v1, as the interface found nothing blocking: an outcome column and stop date
on `ExperimentSummary`, the day's mark on `today()`, and the outcome's label on `Replication`.

**T14. The precision preview counts trials that cannot tell, and smooths its chance.** (5 Dec 2026,
Sydney.) On the real export the designer showed "could tell" as 8%, 9% and 4% for 2, 4 and 6 weeks
of time asleep with 30 minutes mattering: a longer trial looked less able to tell. Two causes. First,
simulated trials whose readout could not bound the difference were dropped, so the shares and the
median width came from the few short trials that happened to give an interval: two weeks in weekday
pairs with the day after each switch left out leave about six counted days, too few re-draws for a
95% randomisation interval in most simulations, and the old preview still showed a width and 8 to 23%.
Such trials now count as unable to tell, and the median width is NaN when at least half of them
could not bound it (the line says "too few counted days to pin the difference down at all"; the
interface shows "not bounded"). Second, at a low chance one trial in 200 moves the share by half a
point, so the count jumped about. Each simulated trial is still read out exactly as a real one, and
the interval still moves by exactly m with a true difference m (T6), so trial i tells m when its
estimate over the distance a_i down to its interval's low end exceeds 1 − m / a_i. That ratio is
close to pivotal (the interval scales with the noise), so trial i's chance is read from all trials'
ratios and their mirror images (with no true difference, minus the estimate over the distance up to
the high end is as likely), averaged over a_i and the high-end distance. Checked against the plain
count on four designs (sleep minutes and a 0–10 rating, 0 or 1 day left out, three seeds each): equal
within the count's own noise where the count was sound (4 to 6 weeks, or nothing left out), and now
rising with length on every seed with a seed-to-seed spread under 4 points
(`tests/experiments/engine.test.ts`). Still 200 simulations, about 50 ms a length.

## Medications

**Rx1. A medication tracker that records and never advises.** (5 Dec 2026, Devesh asked for a
tracker that reads the Health app's medication log, takes manual entries and never counts a dose
twice.) Medicines live in `stores/medications.jsonl`, append-only, each version with the time it
was recorded, so a past day uses the schedule in force then. A medicine has your name for it,
strength as text (never parsed), a form, an optional schedule of local times and weekdays, the
Health names it is linked to (several allowed, one active medicine per name) and the first day it
applies. Meridian records doses and says what was recorded; it gives no advice on doses, timing or
changes. Doses never enter the day frame, insights, trials, What if? or anything sent to Claude:
a medicine's effect on a measurement is a question for a clinician, not a correlation to show.

**Rx2. A dose you enter is a log entry.** (5 Dec 2026.) Kind "dose", `key` the medicine's id,
`value` the amount in units of the form ("2" puffs) or null, `refersTo` one moment, `dose` the
status (taken or skipped) and an optional unit word. It gets the log's edit, withdraw, restore and
history for nothing. `logs.list` and `logs.withdrawn` leave doses out unless asked for kind "dose",
so the Log screen and the day frame are as they were, and a dose does not count as a day "you were
logging" for tags. `addDose` refuses a time more than 5 minutes ahead (`detail.reason` "future")
and, without `allowNear`, writes nothing and returns the nearby dose when one of the same medicine
was entered within 30 minutes, so a double press asks first.

**Rx3. Counted once: pair, closest first, taken wins.** (5 Dec 2026.) A Health dose belongs to the
medicine one of whose Health names it carries (case, spacing and accents ignored). Hand pairings
come first; then a Health dose and an entered dose of the same medicine at most 90 minutes apart
are paired, pairs that agree on taken or skipped before pairs that disagree, then closest first,
each record in at most one pair. Greedy by distance rather than a maximum matching: ambiguous
cases are rare, and nearest is what a reader expects. A pair is one dose at the entered time with
Health's beside it. When the two disagree it shows as taken with `conflict`, so nobody is nudged
into a second dose by a record that says skipped. Hand choices (`pair`, `unpair`) are appended to
`stores/dose-pairs.jsonl` and keyed by the Health record's identity, so they hold across imports;
the last word on a pair stands. Counting is a pure function of the records, so re-importing the
same export changes nothing.

**Rx4. Slots, not percentages.** (5 Dec 2026.) Each scheduled time on each day is a slot. Taken
doses fill slots first, then skipped doses the slots left, closest first within 3 hours, each dose
one slot (slots of the neighbouring days take part, so a dose near midnight fills the nearer one).
A slot nothing filled is "upcoming" until 3 hours after its time and "not logged" after: the app
only knows nothing was recorded, never that a dose was missed. Taken doses that fill no slot are
"unscheduled" (as needed, or an extra dose). `days` gives the slots and counts per day and for the
range, and one sentence from the counts; no score or percentage.

**Rx5. Health's medication log is not in the exports seen so far.** (5 Dec 2026.) Devesh's export
of 30 Nov 2026 has no medication records, and Apple's own forum reports the export leaving the log
out even though iOS 26 gives apps medication data. The real core's Health dose list is therefore
empty, and the screens say the newest export held no medication records. The counting, pairing
and screens are built and tested on the mock's invented Health doses, so an importer for the
records, once an export carries them, only has to produce `HealthDose`s (a stable `ref`, the name,
the time, taken or skipped, an optional amount and unit). Devesh confirmed on 5 Dec 2026 that his export
leaves the log out and that he records doses only in Meridian, so entry by hand is the path that
matters; the screens show a Health panel only when an export ever carries medication records.

**Rx6. A change during a day applies from that moment.** (5 Dec 2026, from the interface thread's
test on the real core.) Each scheduled time belongs to the version of the medicine in force at
that moment, not at the start of the day. A medicine stopped at 2 pm keeps that morning's time and
loses the evening's; a schedule changed at noon gives that day the old morning time and the new
evening one; a medicine started again resumes from that moment. A medicine added at 2 pm has no
morning time counted as "not logged": times before it was added count only when a dose fills them
(a morning dose entered with the medicine still fills its time), unless the person gives an
earlier first day (`since`), which keeps every time from that day on. The newest `since` holds for
the whole history, since it states when the medicine was first taken. A dose may still be entered
for an archived medicine, for a time before it was stopped.

## Insights

**I1. What an insight is, and where candidates come from.** (4 Dec 2026.) Two kinds, both read
from the snapshot's day table and your log in the display zone (`src/insights/scan.ts`). A
*change*: each complete week of a briefing headline measure (sleep onset and time asleep, fog,
resting heart rate, HRV, steps, exercise minutes, energy, wrist temperature, weight, daylight)
against the usual weeks before it, as many as the baseline setting holds (28 days is 4 weeks, at
least 3). Each import tests the weeks completed since the last import (at most the newest 4), one
test per measure, and the week is the family. An *association*: each tag logged on at least 5
days in the last 120, and nights under six hours asleep, against sleep, HRV, resting heart rate,
steps, breathing rate and every rating you log, with the engine's timing rule (a nightly outcome
is read the night after the tagged day). The exposure is the family. A test becomes a candidate
when its estimate is at least the threshold (I2) and, for an association, the tagged days fall in
at least 3 different weeks. Clock measures are compared in minutes.

**I2. Thresholds.** (4 Dec 2026.) An association uses your threshold for the outcome, else its
meaningful-change floor (PLAN.md 19.1), else 1.5 points for a rating; a measure with none is not
scanned. A weekly change uses your threshold, else the larger of the floor and half the spread of
the usual weeks' days (1.4826 × MAD), so a measure that swings a lot week to week needs a bigger
move. `setThreshold` takes effect from the next evaluation; the dismissal rule (I7) uses the
threshold of each evaluation.

**I3. The estimates.** (4 Dec 2026.) A change compares weekly means: the weeks since it was found
(or the holdout weeks) against the usual weeks' means, by Welch's t-test when there are two or more
weeks, and for a single week by the prediction-interval test of one new value against the usual
weeks (standard error sd × √(1/1 + 1/k), k − 1 degrees of freedom). A week counts only with 3 or
more days that count (nights masked below 60% sleep coverage, steps and heart rate below half a
day of wear). An association compares the days after the exposure with the other days by Welch's
t-test, with at least 5 days on each side. Every estimate carries its 95% interval, two-sided and
same-direction p-values, the means and day counts, the number of distinct weeks it rests on and
its date range; nothing in the inbox's sentences is computed anywhere else.

**I4. The false-discovery gate is the engine's promotion gate.** (4 Dec 2026.) Candidates go
through `promotionGate` (`src/engine/promotion.ts`, NOTES N37) through the thin adapter in
`src/insights/gate.ts`: found when Benjamini–Hochberg q ≤ 0.05 within the family (the family's
other tests counted at p = 1) and the estimate is at least the threshold; replicated when a weekly
look at the holdout goes the same way at look k's level 0.025 × 6 / (π² k²), from 4 holdout weeks
on. The lifecycle passes each family's q worked out over the whole family when it was tested, the
estimate on the weeks it was found on, and every weekly holdout look so far, oldest first, so a
promotion is final and does not depend on when you open the app. Each holdout length gets one
look: a second export of the same week adds none, so re-importing cannot buy extra tries at a
look's level. Until the gate was on main the
lifecycle ran a copy of the same rule; nothing else changed when it switched.

**I5. The lifecycle's rules.** (4 Dec 2026.) A candidate the gate finds is *shown*. The holdout is
every complete week after the week it was shown, none of which was used to find it. At each import
a shown insight is: *replicated* when the gate promotes it; *retired* when two or more holdout
weeks rule out a difference as large as the threshold (the far end of the 95% interval is inside
it), or when twelve holdout weeks passed without replicating; otherwise *supported* when the
holdout points its way by at least half the threshold, else *weakened* (before the first holdout
week: all its weeks so far, against the full threshold). A replicated insight stays replicated
until its last four weeks rule out the threshold; then it retires. Retired is final and is not
evaluated again. An association that retired is looked for again only on days after it retired,
so it can come back as a new insight on new evidence; a change is found again in a later week
under a new id (its key and the week).

**I6. A candidate that stops qualifying is dropped, not retired.** (4 Dec 2026.) Retired means
"you were shown this and the later weeks did not bear it out". A candidate was never shown, so
when its estimate falls below the threshold, changes sign, or (for a change) its newest week is
back within the threshold of the usual weeks, it is removed, and the scan can propose it again.

**I7. Dismiss, snooze and pin.** (4 Dec 2026.) Dismissing records the current estimate and
threshold; the insight is still evaluated at each import but stays out of the inbox until its
estimate moves from that value by more than its threshold, or it replicates when it had not when
you dismissed it; then it comes back with a transition saying which. Snoozing hides it until the
end of a date you choose; the first import or read after that date ends the snooze. Restore undoes
either at once. Pinning keeps an insight or a saved question at the top of the inbox. Every action
is a transition with your words' cause and a reason sentence. The inbox lists pinned insights
first, then shown, supported, replicated and weakened ones by score (size against the threshold,
confidence, the share of weeks it rests on, novelty, your goals, and whether you can act on it,
weighted by status), then those the newest import retired.

**I8. Definitions are a tagged, versioned union run by one function.** (4 Dec 2026.) A saved
question or bookmark stores `{ kind: "engine", version: 1, method, params }` (an engine method on a
snapshot) or `{ kind: "days", version: 1, from, to, columns }` (a day-table read), with optional
terms and filters in the engine's cohort-filter shape. `runDefinition`
(`src/insights/definitions.ts`) is the only code that runs one and switches on `kind`, so the
Meridian query (PLAN.md 17.6) joins as `{ kind: "mq", version, query }` with one case there and
one in `checkDefinition`. Filters and term rules apply to day-table reads and cohort counts only;
any other method refuses them rather than ignore them. Two answers are the same when the SHA-256
of their canonical results (keys sorted) match. Each answer records the columns and days it read,
which is what a change is explained against.

**I9. Saved questions and bookmarks.** (4 Dec 2026.) A saved question keeps every version (its
words, definition, terms, filters and a hash of the last three) and every answer. Each import
re-runs the current version on the new snapshot. *Evidence changed* means the same version gives a
different answer than it did before; the answer lists the new days and the revised values in the
day-table columns it read (your log is not kept per snapshot, so a definition that reads it says
so instead). *Definition changed* means your edit gives a different answer than the old version
on the same snapshot; an edit made after an import runs the old version on the new snapshot too,
so the two are never confused. New words with the same definition are not a new version. A
bookmark keeps the selection, the definition, filters, the snapshot and the answer as saved;
opening it shows the saved answer and checks it by running again on that snapshot, and re-running
on the newest snapshot gives both answers, the change in the main number and the new and revised
days.

**I10. Where it is stored and when it runs.** (4 Dec 2026.) Three files under
`stores/insights/` in the vault (`lifecycle.json`, `questions.json`, `bookmarks.json`), each
rewritten atomically, behind one lock. The real core evaluates the lifecycle on each published
import after the forecasts are recorded and before anyone is told of the snapshot, and re-runs the
saved questions behind it under the same lock, so a read waits for them. Reads also catch up on
published snapshots newer than the last one evaluated (the first time, HEAD only; the mock, whose
snapshots were never imported, the newest six), and an older export imported after a newer one is
not evaluated, so the lifecycle only moves forward. Each insight keeps its last 60 evaluations and
every transition; each saved question its last 120 answers.

## Lab and Canvas

**LC1. One Lab client over the engine, and one frame for every answer.** (5 Dec 2026, proposed
as a contract before it is built; `src/contracts/lab.ts`.) Lab's tools (the question workbench,
"does X go with Y", lags, subgroups, robustness, pattern search, look-alike days, the cohort
builder, the overlap diagram and competing explanations) are one client, `core.lab`, with one
`run({ query })`. Every answer has the same frame: snapshot, window, coverage (days used of days
in the window, and weeks), the receipts of the engine results behind it, `withheld` (a plain
reason, with no result, when the data is too thin; too little data is never an error) and its
sentences in `lines` on the 12-hour clock. The demo core runs the same code on the demo vault,
and its engine calls go to the real engine on the demo's day frame rather than to the demo's own
simplified methods, so a Lab screen built on the demo shows what the engine computes. Where an
engine method only knows the two named claims (robustness, counterexamples) or has no list a
screen needs (matched days' unmatched days with reasons, a cohort's survivors step by step, a
sketched shape for pattern search), the engine method grows the parameter or the field, with a
new version stamp, rather than Lab computing statistics of its own.

**LC2. The Lab query is the Meridian query, and questions become queries before anything runs.**
(5 Dec 2026, proposed.) PLAN.md 17.6's Meridian query (MQ) is `{ version: 1, tool, params }`,
one tool and its parameters, read-only by construction. Lab screens, Canvas cards, saved questions
and bookmarks store the same object (saved questions and bookmarks take it as the definition kind
`mq`, as I8 planned), so each re-runs to the same answer on the same snapshot. The workbench
(A74) reads plain English with an offline grammar into a query plus its terms: each phrase, what
it was taken to mean, where it sits in the query (a JSON pointer), whether Meridian guessed, and
the other readings. `describe` says any query in English and in a readable pseudo-SQL; `amend`
changes one term, reading typed text ("8 pm", "6 h 30") in the column's unit so no screen
converts clock minutes; each term says which field edits it (clock, duration, number, date,
column, weekdays or a choice). Queries come back with sorted keys and a `key` string, so the
interface can cache by it. Nothing runs until `run`, so definitions are always shown first. "Late
gym days" needs workout timing and kind by day, which the day table lacks, so derive will add the
day's strength and cardio workout minutes and the end time of its last workout and of its last
strength workout (a derive version step). Defaults the grammar guesses are marked as guesses:
"late" is a workout ending after 8 pm (PLAN.md 10.8), "next morning" reads the night after (offset
1) with overnight HRV as the guessed measure.

**LC3. Canvas boards are append-only lists of pinned cards.** (5 Dec 2026, proposed;
`src/contracts/canvas.ts`.) A card is a serialised selection (snapshot, ranges, metrics, entity)
plus place, size, title, note, @ links and an axis group; a Lab card adds its query. A card is
pinned to its selection's snapshot, so a board reopens after an import showing what it showed.
`resolve` checks each card against the newest snapshot: same, changed (with what changed), gone
(what it points at is not there, with a successor when a workout was merged into another), or
unavailable (its own snapshot is no longer in the vault); `repin` moves cards forward as one new
version. Boards live under `stores/canvas/`, append-only: a save sends the whole list, the core
appends only the cards that changed, so a drag does not rewrite the board, every version can be
opened again, and removing a board can be undone. A save over a newer version is refused, so two
windows never overwrite each other unseen. "Pin to Canvas" from any screen uses `add`, which
needs no version and finds a free spot; pan and zoom are kept by `setView`, which writes no
version, so undo never steps through scrolling; `revert` makes undo one call. Limits: 100 boards,
200 cards each. (The interface thread asked for `add`, `setView` and `revert`, 5 Dec.)

## Interface

**U1. Colour has one source: `src/design/palette.ts`.** (30 Nov 2026.) `build-tokens.ts`
generates `tokens.css` from it and canvas and WebGL code reads the same values through
`src/design/tokens.ts`, so a chart and its label cannot disagree. `tokens.css` is committed;
`tests/ui/palette.test.ts` fails if it is stale. Never edit `tokens.css` by hand.

**U2. Night is the base theme; Daylight follows the viewer.** Night values sit on bare
`:root`, Daylight under `prefers-color-scheme: light` unless `data-theme="dark"`, and again
under `data-theme="light"` (the artifact page contract, mirrored for a dark-first design).
`tokens.ts` resolves the theme the same way and exposes it as a signal. A Meridian setting
that overrides the theme sets `data-theme` on the root element; nothing else is needed.

**U3. Contrast rules are tests, and two PLAN.md 11.1 values changed to pass them.** Primary
and secondary text hold 7 to 1 on every surface; tertiary text and every data colour hold
4.5 to 1 on the page and on panels in both themes, so a family colour can label as well as
draw. To get there `--text-3` moved from `#6B7390` to `#8089A8` (the plan's value was 4.3 to
1 on the window and lower on glass), and Daylight uses darker versions of the family
colours. Added tokens the plan did not list: `--bg-2`, `--bg-3`, `--bg-float`, `--scrim`,
`--line-strong`, `--fuel` (nutrition), `--worse`, `--neutral`, `--danger`, `--focus`,
`--select` and a two-colour brand gradient that is never used for data. The colour-vision
check of PLAN.md 11.1 is still to do.

**U4. HRV metrics use the recovery colour.** The contract puts them in the `heart` family;
`colorForMetric` returns `recover` for ids starting `hrv`. Families without a colour of
their own share one: workouts with activity, mobility with body, logs and reproductive with
mind.

**U5. One frame loop, fixed-step springs.** `src/ui/motion/frame.ts` is the only caller of
`requestAnimationFrame`; springs integrate at a fixed 1/240 s step, sleep when at rest, and
`advance(ms)` drives time by hand in tests. With reduced motion on, `spring.set` arrives at
once and CSS turns transitions into 120 ms cross-fades. `data-motion="reduced"` or `"full"`
on the root element is Meridian's own override of the system setting.

**U6. Every view has a `demo.tsx` and is checked by screenshot.** `node tests/ui/preview.mjs
<name>` builds `src/**/<name>/demo.tsx` into one artifact-shaped HTML file in
`dist/preview/`; `node tests/ui/shoot.mjs <name>` screenshots it in both themes at 1440x900
and 400x860, reports console errors and sideways scrolling, and can measure frame rate.
Headless Chromium has WebGL2 through SwiftShader, so 3D views can be checked in the cloud;
frame rates measured there are a floor, not what a Mac shows.

**U7. Display formatting lives in `src/ui/format`, and it only formats.** Numbers arrive
from the core already computed; the interface turns them into text: `formatValue(v, unit)`
picks the unit label and precision, durations read "7 h 12 min", clock times are 12-hour
("12:52 am"), weeks read "Week 48 · 23–29 Nov", deltas carry an arrow ("↓ 2 bpm"). Dates
are formatted in the display zone from Settings (default `Australia/Sydney`), never the
browser's zone. No view calls `toFixed` or `Intl` directly.

**U8. The component kit is `src/ui/kit`, imported as one module.** Buttons, chips, key caps,
segmented control, switch, panel, drawer, skeletons, the rolling number, maturity badges, 60
icons, tooltips (`data-tip`, `data-keys`) and the pointer light. Two tokens were added for
the pointer light: `--aura` (the soft glow under the glass) and `--aura-edge` (the edge
that brightens on panels with class `lit` near the pointer). Only the primary button leans
towards the pointer (PLAN.md 12.2).

**U9. The route is the URL hash, and Settings is `#prefs`.** `src/app/routes.ts` holds the
ten destinations. The artifact host reserves `#settings`, `#sidebar`, `#customize`,
`#upgrade`, `#downloads` and `#comment-…` for itself, so Settings cannot use its own name.
Everything finer than the destination (selection, zoom, scroll) is state, not URL.

**U10. One selection store, shaped as breadcrumbs.** `src/app/selection.ts` implements
PLAN.md 9: the first crumb is always the whole week, `propose` adds a crumb, `refine`
replaces the current one (for drags, so a brush does not leave a crumb per frame),
`setFocus` moves the time needle without a crumb, and Backspace, Shift Backspace and
Command Shift Z walk the path. Changing week resets to that week. Week boundaries are
computed in the display zone, so a week with a daylight-saving change is 167 or 169 hours.

**U11. Views read the core through `useResource(key, load)`.** `src/app/core.ts` caches
reads by key (400 entries, least recently used dropped), reports `slow` after 120 ms so a
skeleton only appears when a read is actually slow, keeps the previous value on screen while
a new key loads, and is emptied when the vault publishes a change. Views never import core
modules; they call the contract on `core.value`.

**U12. Keyboard shortcuts are a registry, and the `?` overlay reads it.**
`src/app/hotkeys.ts`: combinations are written `mod+k`, `shift+Backspace`, `?`, `plus`,
`Space`; single keys do not fire in text fields; a view's bindings (added with `useHotkeys`)
beat the shell's. The overlay lists the live registry, so it cannot promise a key that does
nothing. Mac menu accelerators and global hotkeys are the platform layer's and are not here.

**U13. The rail shows icons only, with the name and key in a tooltip.** At 56 px it leaves
the width to the data; the top bar names the destination. Below 720 px the rail becomes a
bottom bar with the five main destinations and a "More" sheet for the rest, and the top bar
drops the title and, while a selection is narrowed, the snapshot chips.

**U14. Unbuilt destinations and Ask say so.** A destination without a screen shows a "Not
built yet" card with its purpose from PLAN.md 7 and no sample numbers. Ask opens, takes a
question and states that answering is not connected, because the `ai/ask` contract is not
agreed yet. Previews run on `tests/ui/stub-core.ts` (invented values, a handful of calls)
until the full mock core is merged; the top bar shows a "Demo data" chip whenever the core
reports `mode: "mock"`.

**U15. The Week screen draws the briefing it is given and adds nothing.** (30 Nov 2026.)
`src/app/views/week`: a headline, then three columns in the order of PLAN.md 10.1 (changed
enough to investigate, held up, worth measuring next), then the latest import and the open
questions. Every number, comparison, sample count and confidence level on a card is a field
of the briefing or of a fact the briefing cites; the view formats them and computes nothing.
A briefing with no changes says "no meaningful change" instead of padding the column, a week
with thin coverage shows a hatched note above the columns, and statements the validator
removed are listed in a closed disclosure at the bottom so the removal is visible. Card
reactions (useful, already knew, wrong, tell me more, snooze) are left out until the
contract has a call that stores them; a button that forgets is worse than no button.

**U16. A citation is a small mark after the number, and it opens the evidence drawer.**
Briefing text carries markers such as `[f:sleep.onset.week.median]`. `src/app/evidence/
text.ts` splits the text into runs and ids (plain string work, tested); `Cited` renders the
runs as text nodes and each id as a round button showing the fact's maturity glyph. The
last word before a marker, the mark and any punctuation after it are kept on one line, so a
mark never wraps away from its number. Text from the briefing is never parsed as HTML, and
square brackets that are not citation markers stay as written.

**U17. One evidence drawer for every claim.** `src/app/evidence/EvidenceDrawer.tsx` opens
from any citation or card (`openEvidence(id, claim?)`) and shows, in this order: the claim
in words, the value and its comparison, the maturity label with its plain explanation, the
sample and coverage, then the receipt (how it was calculated, formula, sources, records
used, coverage by day with unrecorded days hatched, what was left out, snapshot and
versions). "Reproduce" asks the core to recompute the fact and reports whether the answer
matches; the drawer never recomputes anything itself. It reads `evidence.fact` and
`evidence.receipt` through `useResource`, keyed by snapshot, so an import refreshes it.

**U18. Card and drawer charts read the day table, and the usual value comes from the fact.**
(30 Nov 2026.) A briefing item names its chart as a metric with a first and last date, so
`src/app/charts/DayChart.tsx` asks `query.days` for that column and `day-series.ts` reshapes
it into the `SeriesSlice` a chart lane takes: one bin per local day holding the stored
value, empty where the day has none. Nothing is averaged or filled in. The dashed "your
usual" rule is `fact.comparison.baselineRaw`, drawn only when the fact and the column share
a unit (an association fact about sleep onset is in seconds, not a clock time, and gets no
rule and no chart in the drawer). The days the claim is about sit on a faint backdrop named
"this week" in the legend. The evidence drawer shows the same chart for the fact's period
plus the 28 days before it. Sleep clock columns are minutes from the midnight before the
wake date and can pass 1440; `formatClock` wraps them for display. The metric colour hook
moved to `src/app/tones.ts` because the drawer needs it too.

**U19. The Body screen colours regions from the week's facts, and never says better or
worse on its own.** (30 Nov 2026.) `src/app/views/body`: each region lists the metrics whose
ids match its hints ("hr" covers "hr.resting", not "hrv.sdnn"), and is coloured by the one
furthest from usual this week. `region-state.ts` reads that off facts: the standardised
deviation is `fact.comparison.z`, and the only display rule is the colour scale, where
three standard deviations is full strength. The contract cannot yet say which direction is
good for a metric, so `RegionValue.verdict` stays empty, the Atlas uses the family colour at
a strength that follows the size of the difference, and the words are "above" or "below
your usual". The Atlas was changed to match: it colours a region amber only when it is
handed the verdict "worse" (before, any negative number meant worse). The adapter's
`MetricState` has the fields of the batch call the core plans (`evidence.metricStates`), so
switching is a few lines. Clicking a region sets `Selection.region`; moving between regions
replaces the breadcrumb step instead of stacking one per body part. The panel shows each
metric's week value, the change as the core worded it, and a small line of daily values
from the day table. A region with no metrics lists what could be measured there. Soreness
pins are left out until the log contract can hold a point on the body.

**G1. The Portal is one WebGL2 point field with a DOM readout beside it.** (30 Nov 2026.)
`src/ui/portal`: up to 20,000 points fall into rings, one ring per metric family, sized by
the family's share of the records read so far (`familyCounts` from `ImportProgress`). One
point stands for a stated number of records ("Each point is about 65 records"), so the
picture is a count, never decoration. All numbers on screen (percent, megabytes, records per
family, throughput, time remaining) are plain text next to the canvas and come from the
progress events; `logic.ts` only smooths the reading rate and tallies the receipt for
display. With reduced motion or without WebGL2 the canvas is replaced by a progress arc and
a bar, and nothing else changes. The same component draws every state of an import: idle,
dragging over, importing, waiting for review, published, identical, failed and cancelled.
`PortalPill` is the small top-bar form for an import running in the background and
`ReceiptSummary` is the tile block the Week screen reuses.

**G2. Charts are Canvas2D lanes that share one time window through a `ChartLink`.**
(30 Nov 2026.) `src/ui/charts`: `createChartLink` holds the visible range, the needle and the
selected span; every `TimeChart`, `Hypnogram` and `CoverageRibbon` given the same link moves
together, which is what makes a drag on one lane focus all of them (PLAN.md 9). The kit
draws the contract's `SeriesSlice` columns as they are. The only arithmetic is `sum / count`
to read a bin's stored mean; baselines, bands, forecasts and unusual points arrive as layers
and are never worked out in the kit. Each of the seven evidence kinds of PLAN.md 11.5 has
its own line style and legend mark, so the kind never rests on colour alone. Bins without
samples break the line and are hatched; a line is never drawn across missing data. A
forecast is a fan and a plan is a dashed outline. Every chart has a "view as table" switch
that builds the table from the same layers, plus a keyboard path for the needle. Drawing is
scheduled only through `onFrame`. Measured in headless Chromium: moving the needle costs
1.2 to 1.6 ms on average and at most 8.4 ms, and a zoom step about 2 ms.
Known limits: the selection lens is tinted, not blurred, to keep lines crisp; there is no
touch pinch yet. Bins are placed at `SeriesSlice.starts[i]` when the slice carries it (the
real query layer always does), so a 23- or 25-hour local day keeps its real width; a slice
without `starts` falls back to `t0 + i * step`.
Two layers were added for small charts (same day): `rule`, one reference value as a dashed
line, and `span`, a faint backdrop for the period a chart is about. Both are named in the
legend and never as words inside the plot, because an in-plot label hid an isolated point
in the first Week card.

**G3. The Body Atlas is a procedural body with 35 named regions, and a 2D map of the same
regions.** (30 Nov 2026.) `src/ui/atlas`: the body is generated in code from lofted and
blended capsules (about 32,000 vertices, built in about 100 ms), so it carries no licence
obligations (PLAN.md 10.3, Tier 1). The 35 regions are exactly the plan's list: head, eyes,
two ears, neck, chest, heart, lungs, abdomen, upper and lower back, and left and right
shoulder, upper arm, forearm, wrist, hand, hip, thigh, knee, shin, calf, ankle and foot.
The plan says "about 40"; no region was invented to reach that number. The Atlas is given
each region's state (`deviation`, `coverage`, colour family and a ready-made label) and
works none of it out: colour strength follows the deviation it is handed, a region below
the coverage floor is hatched and says "insufficient coverage", and a region with nothing
measured lists what evidence would be needed. Picking uses an ID buffer at a quarter of the
canvas size. `Atlas` shows 3D when it is at least 560 px wide and WebGL2 works, otherwise
`AtlasMap`, a front and back SVG map; `RegionList` is the keyboard and screen-reader path
and mirrors both. The layer slider peels silhouette, cardiovascular, respiratory,
musculoskeletal and sensory views with simple built-in shapes until the Tier 2 meshes exist.
The wheel zooms the body, and at either end of the zoom range it is left to the page.
Measured in headless Chromium with software WebGL: 46 frames a second at rest and 21 while
rotating; a real GPU has not been measured yet. three.js adds about 1 MB to the page.
Not exercised yet: a browser without WebGL2, pinch, and dropping a pin by click.

**U20. Import is a layer over the app, not a destination, and review happens inside it.**
(30 Nov 2026.) `src/app/import`: `⌘O`, the palette, the empty Week screen, or a file dragged
anywhere over the window open one full-window layer holding the Portal. One import runs at
a time; a second file is ignored while one is being read. Closing the layer never stops an
import: it leaves a pill in the top bar with the step, the percent and Cancel. The receipt
and the review of a staged import are the same view in the same layer (PLAN.md 16.6), so
"Read the receipt" and "Review" never navigate away from what the user was doing. In a
review the differences that need an answer are listed first, each with Accept or Keep
previous and nothing preselected (the kit's segmented control now shows no thumb when its
value is not one of its options); Publish stays disabled until every one has an answer, and
Discard asks once more. Every count and sentence comes from the receipt; record tables
render cells as text only. A file whose name is not `.zip` or `.xml` is turned away before
the core is called, with its own wording and no "Try again". Not built yet: "Import latest
from Downloads" (`⌘I`), which needs the platform layer, and the list of past receipts, which
belongs to the Evidence screen.

**U21. Previews run on the shared mock core; three things it showed were fixed.** (30 Nov
2026.) `src/app/demo.tsx` now boots `createMockMeridian()` and `tests/ui/stub-core.ts` is
deleted (this replaces the arrangement described in U14). The mock answers like the real
core, which exposed three assumptions: (1) `briefing.weeks()` promises no order, so the app
opens on the greatest week label, not the last element; (2) a comparison window arrives as
two dates ("2026-10-26..2026-11-22") and is now written as "26 Oct to 22 Nov"; (3) a fact
can be a weekly total (workouts this week) while the day table holds daily values, so the
"your usual" rule is not drawn for such a fact, and a day column that counts recorded
events is drawn as one bar per day with no hatching for days without an event. Whether a
fact is a weekly total is read from its id (`….week.total:…`) for now; a field on the fact
has been asked of the core thread and should replace that test when it exists.

**U22. The Body screen reads `evidence.metricStates`.** (30 Nov 2026.) The adapter that
picked a fact per metric out of `evidence.facts` is gone; it once showed a coverage count
("7 of 7") as a heart-rate value. The screen now asks the core for the state of every
metric some region shows, in one call per week, and `region-state.ts` only chooses which
state colours a region (the one furthest from normal) and maps it to the colour scale.
Values and differences are formatted from the state's numbers in the metric's unit; the
sentence beside a region is the core's `label`. The amber "worse" colour and the good or
watch tone on a difference appear only when the state carries a verdict (U19 still holds).
The line above the body now says what hatching means.

**U23. The Ask panel runs on `core.ask`.** (30 Nov 2026.) The panel is a conversation, one
question at a time: a second question is ignored until the first has finished or been
stopped. Each turn folds the core's stream (`applyDelta` in `src/app/ask/state.ts`, a pure
function) and is then replaced by the validated answer, so nothing that streamed and was
later removed stays on screen. Before any number appears the turn shows what was run, in
words, with each definition the question relied on ("this week", "your normal"); "Edit
definitions" lets you change them and asks again with yours (PLAN.md 10.8, A74). Answers
are drawn like briefing sentences: text nodes with evidence chips resolved through
`evidence.factsByIds`, charts from the chart kit on the day table, and "Go to" buttons that
change the shared selection so it can be undone. Sentences the validator removed are
listed under a disclosure with the reason. Who answers (Fable, Fable Deep or Offline) is a
control that stays in view above the conversation, with one line on what that choice means
for your data. A new question scrolls to the top of the panel so its answer reads from the
start. The current selection goes with every question.

**U24. Card reactions are a quiet row of five words.** (30 Nov 2026.) Each "changed" card
and each held-up insight ends with Useful, Already knew, Wrong, Tell me more and Snooze
(PLAN.md 10.1), saved with `briefing.react` under the card's id (`changed:<index>`,
`heldUp:<insightId>`). One reaction stands per card and the latest wins, so there is no
"clear": choosing another replaces it, which is also how a snooze ends. Wrong opens a
one-line note that is sent with the reaction. Tell me more also asks about the card in the
Ask panel. Snooze is offered only when the card has a metric, and lasts four weeks from the
last day of the card's week (`SNOOZE_DAYS` in `reaction-rules.ts`); the row says until
when. The chosen word is marked with a tick and the card's tone, never by colour alone.
"Worth measuring next" cards have no reactions yet: their button (Open Log) is the
response they ask for.

**U25. A claim about whole weeks is drawn week by week.** (30 Nov 2026, follows W6.) When a
briefing chart's `step` is "week", or a fact's `comparison.per` is "week" in the evidence
drawer, the chart is one bar per week, and each bar is the engine's own summary of that
week from `evidence.metricStates` (five calls for five weeks). The interface adds nothing
up. The usual value is drawn as a rule only when it covers the same span as one bar or
point, so "7 a week" is never laid over daily bars. The id test from U21
(`….week.total:…`) is gone. Wide bars now leave air between them (`barRect` in the chart
kit: the gap grows with the bar pitch). Ask answers still chart day by day because their
charts carry no `step`; the core thread has been told.

**U26. The Evidence screen is six sections over the snapshot in view.** (30 Nov 2026.)
Inventory, Coverage, Sources, Duplicates, Snapshots and Imports are tabs under one heading;
the open one is part of the address (`#evidence/coverage`) without adding history entries,
and `openEvidenceSection(tab, metric)` is how other screens land on one. Inventory, Coverage
and Duplicates share one selected metric. Decisions inside it:
(1) The coverage map (A81) shades each hour by its sample count on a logarithmic scale up
to the busiest hour in view, and an hour with no samples is hatched, never a pale cell, so
a watch left off reads as absence. It ends on the last day of the week in the top bar and
can show one source alone.
(2) Duplicates (A83) shows the core's replay of one day (`query.resolution`): a lane per
source, solid where it was counted and a thin line where it had records that lost, the
total each source would give alone, and the core's own sentence for the rule. Choosing
another source to go first asks the core to replay with that order and shows the total it
would give beside the saved one. Nothing is saved from this screen; the saved order
belongs to Settings.
(3) Snapshots (A84) calls `setViewSnapshot`, which moves every screen; the header then
says you are looking at an earlier snapshot and offers the way back. Snapshots that were
never published cannot be stepped into.
(4) The metric chooser is the platform's own menu (`select` with groups), which is
searchable by typing and accessible everywhere, instead of a custom list.
Not built: raw sample tables and bookmarks (B6, A90), the device-change bridge (A82), the
recording-bias diagnostic (A86) and forecast calibration (A88).

**U27. Names, colours and weekly values come from three calls added in W7.** (30 Nov 2026.)
`useMetricName` and `useTones` now also read `query.dayColumns`, so a column that is not a
metric (a count of workouts, a log rating) has its name and family colour everywhere. The
weekly chart asks `evidence.metricStates` once for all its weeks. Ask answers chart week by
week when their chart says `step: "week"`. One consequence was fixed: the difference on a
Week card ("↓ −3") is now plain text, because a family colour there (movement is green)
could be read as a verdict the engine did not give.

**U28. Settings and the first-run setup share one set of controls.** (1 Dec 2026.)
- *Saved as changed.* Each control calls `vault.updateSettings` at once and the screen says
  what was saved; a refused change is put back with the core's reason. The change shows
  immediately through one shared pending overlay that only applies on top of the settings it
  was made against, so it falls away when the core's answer arrives and Settings and the
  setup layer can never disagree. A change to time zone, week start, sleep-date rule,
  baseline window or source order drops every cached read, so all screens recompute.
- *First run is a layer, not a route.* Six steps (welcome, vault, time, goals, Claude, first
  export) over the empty app, opened once for a vault with no import. Nothing is required:
  every step has a working default, Skip and Escape close it, and Settings › About runs it
  again. That it was seen is remembered on the device (`meridian.onboarded`), not in the
  vault, because it is about this window; without storage it is offered again.
- *Demo data has no contract call.* The entry point sets `demoVault` (in
  `onboarding-state.ts`) to a function that loads one; the preview swaps in the mock core.
  While it is unset the setup does not offer demo data. Looking at demo data first does not
  count as having finished setup.
- *A vault in memory is not "unencrypted".* The protection row says nothing is on disk to
  protect, and calls the data demo data only when the core is the mock.
- *Two fixes found on the way.* The vault's motion setting now wins over what the window
  last remembered, and a settings change no longer moves the view from an earlier snapshot
  back to the latest (only a newly published snapshot does).
- *Not built, and why.* Units (formatters and the core's fact strings do not read
  `settings.units` yet); a preview before applying the sleep-date rule (no call for it);
  goals in your own words (`Settings.goals` is a fixed list); the nap window; the Pro lane
  key, creating an encrypted volume, backups and restore (platform layer).

**U29. The Timeline is a column of lanes on one shared window, read at the level that fits
the screen.** (1 Dec 2026.)
- *Lanes.* One lane per metric: a label column (name, unit, evidence kind, move up, move
  down, remove) and a track, with a thin coverage ribbon under each track and one time axis
  for all of them that stays in view. Every lane shares one `ChartLink`, so zoom, pan, the
  needle and a chosen range are the same everywhere. The link is kept while the app is open:
  leaving and coming back shows the same window. It opens on six weeks ending with the week
  in the top bar, which is shaded on every lane.
- *How a lane is drawn follows the metric's kind, not a per-metric table.* Things that add up
  (steps, minutes asleep, cups) are a bar per bin showing the bin's total. Readings (heart
  rate, weight) are a line through each bin's mean with the lowest-to-highest envelope
  behind it, which is what keeps a short peak visible in a wide bin. A once-a-day derived
  value, a rating or a clock time is a plain line. The lane's corner always says the
  aggregation in use.
- *The level is picked from the pixels.* A lane asks for the finest level in
  `MetricInfo.resolutions` whose bins are still at least 2.5 px wide for a line or 5 px for
  bars, and never for a level the metric does not have (the core refuses those). The level
  is chosen once the window has stopped moving, so a zoom gesture draws from what is already
  loaded.
- *What is asked for.* The window plus half its length again on each side, snapped outward
  to a grid of a power of two bins, capped at 6,000 bins and at the data. A small pan or
  zoom nudge asks for the same slice and is answered from the cache.
- *Lenses.* My lanes, Sleep, Heart, Movement, Body and mobility, Environment and Logs. A lens
  opens on up to six lanes: its leading metrics that the vault has, then the rest of its
  families by how completely they were recorded. Sleep leads with the night-by-night stages,
  drawn only up to 120 days on screen. An arrangement you make (add, move, remove) is kept
  per lens on the device (`meridian.timeline`), not in the vault, and "Reset lanes" returns
  to the lens's own.
- *A chosen range has one set of actions, in the bar.* Shift-drag chooses a range on every
  lane. The sticky bar then offers "Zoom to", "Focus every screen" (sets the shared
  selection, and moves the top-bar week when the range lies in another week so the
  breadcrumb is under the right one) and "Ask about this". A range chosen on another screen
  zooms the Timeline to it, and metrics chosen elsewhere rise to the top.
- *A sparsely recorded lane is not hatched.* When fewer than a quarter of the bins hold a
  sample (a once-a-night reading seen in five-minute bins) the spaces are how the metric is
  recorded, so the "nothing recorded" hatching is left off. This is a drawing choice only.
- *Markers.* Workouts, life events, travel, device changes, experiments and heart
  notifications are marked on the first metric lane while 62 days or fewer are on screen.
- *Not built yet, and why.* No baseline band or "your usual" line on a lane: the contract
  has no band per bin that matches a series (the baseline in `MetricState` is a weekly median
  of a day column), so drawing one would mean computing it in the interface; the core thread
  is asked for a call. Also not built: day replay (A6), event alignment (A8), clock versus
  body time (A92), the calendar lens (A93), reordering by drag (buttons do it), heart-rate
  zone and route overlays, lanes from a body region, and pinch on a touch screen.

**G4. A distance axis writes its unit on every tick.** (1 Dec 2026.) Metres become kilometres
above 1,000, so a bare tick ("100.00") did not say which it was, and a lane label saying "m"
beside it was wrong for a weekly total. Ticks on an axis in metres now read "50 km" or
"0.70 m", one unit for the whole axis, and the Timeline leaves that unit off the lane label,
as it already did for minutes.

**U30. The page starts the real core, and a vault switch is one operation that forgets the
vault that left.** (1 Dec 2026.)
- *The entry point.* `src/app/main.tsx` draws the frame at once and then opens the person's
  own vault with `createCore()` from `src/workers/start.ts`; each screen waits for the core.
  Until the platform layer hands the entry a vault folder, that vault is held in the
  worker's memory for the session, and Settings and the setup say so in those words.
- *One way to change cores.* `switchCore(start)` in `src/app/core.ts`: there is no core
  while the next one starts (screens wait instead of asking a stopped core and showing its
  "cancelled" errors), a switch overtaken by a later one does nothing more, and a failed
  start leaves no core and sets `startProblem`, which the app shows in place of the screen
  with "Try again" and "Look around with demo data".
- *What belongs to a vault is dropped when it leaves.* State modules register a forget
  function with `onVaultSwitch`: the selection (week, list of weeks, snapshot, breadcrumbs),
  the Ask conversation, the import layer and a running import, the evidence drawer and the
  first-run setup. Late answers from the old core are ignored by comparing handles. Device
  preferences (appearance, Timeline lanes) are kept.
- *The demo is a second core, only for looking around.* `src/app/vaults.ts` holds how each
  vault is started and `onDemo`. The setup offers the demo only when opening it loses
  nothing: the vault on screen is empty or kept on disk, and no import is running
  (`offersDemo`). The way back is in the top bar ("Leave demo"), in Settings and in search;
  below 720 px the top bar has no room and the other two remain.
- *An import asked for from the demo goes into your own vault.* `openImport` and a file
  dropped on the window first leave the demo, then continue, and say so. The mock core
  would otherwise pretend to import a real export into invented data.
- *The setup does not open over the import layer*, so leaving the demo to import does not
  put the welcome on top of the import.
- *A vault with data but no week to brief on.* The real core lists no briefing week for a
  first import of only a few days. The week on screen is then the week of the newest record
  (the present week for an empty vault), and the Week screen says there is no briefing yet
  and points to Timeline and Evidence, which show everything. The top bar names no week
  until a vault has answered.
- *Checked in a browser.* `tests/e2e/app-start.e2e.ts` builds the page from its real entry
  and drives it: empty real vault and setup, the demo and back, and an import of a small
  synthetic export from the demo into the real core, with no console errors.

**U31. A time setting that moves sleep between days is previewed before it is saved; the
week start is not.** (1 Dec 2026, PLAN.md 18 "Sleep date rule", A16.)
- *Which settings.* The sleep-date rule and the time zone. Choosing another value asks the
  core what it would do to the days in the vault (`vault.previewSettings`, which writes
  nothing) and the choice waits under its control until "Apply the change" or "Keep it as
  it is". The week start still saves at once: it leaves every day's value as it is, the
  core's comparison has nothing to list for it, and asking would only make a large vault
  wait.
- *Nothing to preview means no extra step.* When the core finds nothing that would change
  (a new vault, in the first-run setup), the choice is saved at once and no panel appears.
  An answer within 180 ms shows nothing in between; a slower one says it is being worked
  out. On the 220-day synthetic export the real core answers in under a second.
- *What the panel says.* Counts are the lengths of the core's own lists (nights and naps
  counted on another day, sleeps read as another kind, days and weekly totals with changed
  figures). One real night is shown as the example. Two short tables give the latest days
  and weekly totals now and after the change, for one compared column at a time. The
  interface works out no difference and no summary figure: every number is one the core
  returned (`src/app/views/prefs/preview-rules.ts`).
- *Column names come from the core.* The labels and units of the compared columns are read
  from `query.days(...).info`. If that fails the tables are left out and the sentences
  stay; the interface keeps no list of column names of its own.
- *A preview never outlives what it compared.* A later choice, "Keep it as it is" and a
  vault switch drop a waiting change and any answer still on its way. Saving another
  setting that recomputes the days asks for the preview again and keeps it waiting, even if
  the answer is now that nothing would change. If the core cannot work a preview out, the
  panel says why in the core's words and still offers "Apply without a preview".
- *Known limit.* The example's clock times are shown in the display zone that would apply,
  while the core assigns a night to a day in the zone where it was recorded. When the two
  differ (travel, or a display zone set away from home) the example can read "1:04 pm to
  6:53 pm is counted on Wed" although those clock times are on Tuesday. The preview's
  session rows carry no offset to show the clock where the person slept.
- *Goals in your own words* (PLAN.md 8, first run step 4, `Settings.goalsInOwnWords`). One
  text box under the goal cards, in Settings and in the setup. It is saved 0.9 s after typing
  stops, when the box is left and when the screen is, and never into a vault other than the
  one it was typed for. The saved text has one kind of line break, no space around it and at
  most 2,000 characters, the core's limit. A text the core refuses stays in the box and is
  not sent again until it changes. It is only ever shown in the text box, as text. The core
  gives these words to Claude with each briefing and Ask call (`workers/core/payload.ts`),
  which is what the note under the box says.
- *The Week screen states the briefing rule.* Where a vault has data but no week to brief
  on, the message now gives the core's rule: one complete week with three weeks of data
  before it.

**U32. Claude writes a week when asked, over the computed briefing, and everything sent to
Claude can be read in Evidence.** (1 Dec 2026, PLAN.md 8 step 5, 24.14; A71, M7, M8; uses
the core's W11.)
- *The computed briefing is always first.* The Week screen loads the computed briefing and,
  beside it, the one Claude saved for that week (`briefing.saved`). Claude's is shown in its
  place only when it was written for the same week from the same snapshot; "Claude's" and
  "Computed" switch between the two. A briefing Claude wrote from another import is never
  shown over the snapshot on screen, because its numbers were checked against other facts;
  the screen says so and offers to ask again (`src/app/views/week/fable-rules.ts`).
- *Nothing is sent until it is asked for.* "Ask Claude to write this week" (⌘G) calls
  `briefing.fable(week, { effort: "high" })`. It is offered only when `ai.status()` says
  Claude can be asked, the latest import is on screen (the core writes from the latest
  import only) and nothing is being written. The interface does not ask by itself after an
  import: PLAN.md 24 runs the briefing "after publish", and that waits for a setting to turn
  it off, which the core does not have yet.
- *While Claude writes.* The core's step is shown with "Stop". The headline and each
  "changed" card take the place of the computed ones as they arrive, position by position;
  everything that has not arrived is still the computed briefing. The real core sends the
  cards together after its check, so in practice the computed briefing stays until Claude's
  is whole. One briefing is written at a time. A failure or a stop leaves the computed
  briefing as it was and says why in a sentence; a vault switch cancels and forgets.
- *Reactions.* A reaction is kept under the card's position (`changed:<index>`), and
  Claude's cards are not the computed ones, so reactions to Claude's cards are kept under
  `claude/changed:<index>`. A reaction to an earlier insight (`heldUp:<insightId>`) names
  the same insight in both briefings and is shared. Asked of the core thread: key a card by
  something of its own, so a rewritten briefing does not inherit another card's reaction.
  (Superseded by U37: the key is now the card's first evidence id, with the briefing it was
  on.)
- *Where Claude cannot be asked* (`ai.status().claude` is false): the Week screen offers no
  way to ask (a briefing Claude wrote earlier can still be read), Ask shows no choice of who
  answers and sends every question in the offline mode, and Settings and Evidence say so in
  one sentence. The choice made in Ask comes back when Claude does.
- *Sent to Claude* is a seventh section of Evidence (`evidence/claude`), from `ai.ledger`:
  every call, newest first, with what it was for, when, sizes, the model asked for and the
  one that answered, how it ended, and how many sentences were removed. Opening a row reads
  the whole record (`ai.ledgerEntry`): everything Claude was given, its reply as it arrived
  and each read-only query with its input and result. All of it is untrusted text and is
  drawn only as text nodes inside `<pre>`. The list is filtered and searched on the page;
  no figure is worked out there. "Delete this record" asks once more, calls `ai.forget`, and
  says that what Anthropic holds is not changed by it. "What Claude was given" on the Week
  screen opens the briefing's own record (`Briefing.ledgerId`); an answer in Ask opens the
  list, because an answer carries no record id yet (it does since W14, and U37 uses it). A
  record that is no longer there is said to be missing, not shown as an empty row.
- *The preview example's clock* (follows U31's known limit). The core now gives each night's
  clock offsets, so the example in a settings preview shows the clock the night is dated by.
  When that is not the zone on screen it says whose it is: "London time" for a zone being
  tried, "(the time where you were)" for a night recorded somewhere else.

**U33. The page keeps the vault on this Mac once full access is allowed, and asks for that
only from "Create local vault".** (1 Dec 2026, PLAN.md 14; B13; uses the core's P7 to P10.)
- *Where the person's own vault starts.* `src/app/disk-vault.ts` is the `own` starter of
  `setVaultStarters`. It looks without asking anything: where there is no `desktop` (a
  browser, the artifact panel) the vault is held in memory as before; in the installed app
  without full access it is held in memory and the screens offer "Create local vault"; with
  full access on a Mac it calls `MacPlatform.openVault()` and passes the result to
  `createCore()`. Every call that touches the Mac stays in `src/platform`; the app file only
  decides what to ask for.
- *A folder that cannot be opened is a failed start, never an empty vault.* The start rejects
  `storage_unavailable` with a sentence for the cause it knows and the system's own words
  after it, shown as text. Falling back to memory would look as if the data had gone.
- *Full access is asked from the click and nowhere else.* `keepOnThisMac()` calls
  `requestAccess()` before it awaits anything, and start-up never asks. PLAN.md 14 names
  browser storage as the fallback; the core has memory or the folder, so the screens say
  "in memory".
- *What is in memory is not moved.* When the vault in memory already holds an import, the
  first press only says that it is left behind and that the export has to be imported again;
  the second press asks. Carrying it across would need the core (a backup in memory restored
  into the folder) and is not built.
- *The encrypted volume is offered only with FileVault off and only while the vault is
  empty*, because the platform does not move an existing vault folder into it. The settings
  chosen so far are carried into the new volume's vault, which is new by construction. They
  are not carried over by "Create local vault": that folder may hold a vault from an earlier
  launch with settings of its own.
- *"Check again" asks macOS again.* The core's `encrypted` is fixed when it starts, so the
  check runs in the platform layer and the vault is opened again only when the answer
  changed. The state the screens read is set from what the vault was opened with, so the
  protection row and what is offered under it cannot disagree.
- *Nothing can be pressed while an import is running* (opening a vault stops the core on
  screen), and nothing is offered over the demo vault.
- *The first-run setup stays on its step.* Opening a vault closes the setup (U30); when one
  of these buttons was pressed inside it, it is opened again on that step, and `App.tsx` no
  longer opens it at the welcome over a setup that is already open.
- *Tests.* `tests/ui/disk-vault.test.ts` runs the logic under Node against the stand-in Mac
  of `tests/platform/fake-mac.ts`. `tests/e2e/disk-vault.e2e.ts` drives the built page
  against the runtime mock: the vault moves to its folder from the click, an import is still
  there after the app is opened again, the volume is created, a refusal is explained. For
  that the mock now runs its stand-in when a tool is spawned by its full path in a system
  folder (`/usr/bin/hdiutil`), which is how the platform layer names every tool.
- *Not built.* "Install Meridian for Mac" outside the installed window and the fixed window
  options (PLAN.md 14) need wrappers in `src/platform`; backups and restore in Settings; the
  Downloads watcher; moving an import held in memory into the folder.

**U34. An export that lands in Downloads is offered, and imported only when the person says
so.** (1 Dec 2026, PLAN.md 8 steps 2 and 3, 13, 14; M3; uses the core's P11.)
- *When Downloads is looked at.* `src/app/downloads.ts` starts the platform layer's watcher
  only while the person's own vault is open from its folder on this Mac (U33), and stops it
  for the demo vault, a vault held in memory and a vault that failed to open. Without full
  access nothing on disk is read, so there is nothing to watch. "Newer than the last import"
  is the newest snapshot's import time, read from the vault and kept current as it changes.
- *What the person is told.* One notification ("New Health export found in Downloads (612 MB).
  Open Meridian to import it."), "1" on the Dock tile, a "New export" button in the top bar
  and a card on the import layer with the file's name, size and time. The name comes from
  Downloads and is shown as text. A notification has no click handler (PLAN.md 14), so the
  button and the card are where the import is started.
- *Nothing is imported without a press.* PLAN.md 14: "Exports start importing only when you
  confirm." The card's "Import it", the search command "Import the latest export from
  Downloads" and its key (Command-I, PLAN.md 13) are that confirmation. "Not now" puts the
  offer away for the session; the platform layer reports a file once.
- *An archive already in the vault is not read again.* Before reading, the file's SHA-256
  (worked out by `shasum` in the platform layer) is compared with the digests of the imports
  in the vault. A match says which file it was and when the same archive was imported, and
  changes nothing. A digest that cannot be worked out does not block the import, because the
  core recognises an identical archive too.
- *A file too large to read is shown in Finder* (`EFBIG`, PLAN.md 14 lane B's fallback) with
  a line asking for it to be dropped on the window. Any other failure shows the system's own
  words as text and offers to try again.
- *Nothing is moved to the Trash.* PLAN.md 14 allows it "if you turn that on"; no such
  setting exists yet, so the export stays in Downloads and `trashExport` is not called.
- *"Nothing new" is said on screen.* When the command finds no export newer than the last
  import, the import layer opens with a card saying so and what is looked for, until the
  layer closes. A spoken announcement alone would leave a sighted person looking at an
  unchanged screen.
- *The search box and the Ask box take focus in the same task as their opening.* They used
  to empty themselves and take focus in an effect after the next frame, so text typed
  straight after the shortcut could be wiped or land on the page's single-key shortcuts.
  The test of the built page found it: it typed a query at once and ran the first
  destination instead of the command.
- *Tests.* `tests/ui/downloads.test.ts` runs the logic under Node against the stand-in Mac;
  `tests/e2e/disk-vault.e2e.ts` drives the built page: an export waiting in Downloads is
  found within seconds, notified once and badged, imported only on the press, left where it
  was, and recognised under another name from the search command and from Command-I.
- *Not built.* The Sunday reminder and the menu bar item (PLAN.md 8 step 1 and 14), a second
  folder or the iCloud Drive inbox, the Trash setting, and the File menu itself (the keys
  work in the page).

**U35. Backups and restore are in Settings, and a restore always backs up the vault as it is
first.** (1 Dec 2026, PLAN.md 13, 14; B12; uses the core's P9 and P12.)
- *Where it shows.* The controls appear only while the person's own vault is open from its
  folder on this Mac (U33). For the demo vault, a vault held in memory and a browser's own
  storage, Settings says in one line why there is nothing to back up. The state is in
  `src/app/backups.ts`, the controls in `views/prefs/Backups.tsx` and every sentence in
  `views/prefs/backup-rules.ts`. All calls to the Mac stay in `src/platform`.
- *"Back up now"* (the button, the search command and Command-Shift-B, PLAN.md 13) asks the
  core for a checked copy of the vault, then has the platform layer seal it in an AES-256
  image in the backup folder. The line under the button says what is happening (copying with
  sizes, sealing, done with the file's name and size, or what went wrong). When sealing
  fails, the checked copy is kept and "Try again" seals that same copy.
- *The app names each backup.* The core's own name has one-second resolution and the
  platform layer never replaces an image, so two backups within a second failed. The app
  lists the folder, takes `meridian-YYYYMMDD-HHMMSS` in UTC and adds "-2", "-3" when that
  name is there, and passes the name to `vault.backup(name)`.
- *The backup folder is remembered by this window, not by the vault.* It is a fact about this
  Mac (an external drive, iCloud Drive), and a restored vault must not bring another Mac's
  folder with it. It is kept in `localStorage`, starts as "~/Documents/Meridian Backups" and
  is typed, because the desktop contract has no folder picker. Only an absolute path or one
  under the home folder is taken, with no ".." part.
- *The passphrase is shown only when asked for.* "Show passphrase" reads it from the Keychain
  and holds it in the component while it is on screen; "Hide" or leaving Settings drops it.
  It is never stored by the page, logged, or placed in a command's arguments (the tests check
  the arguments of every spawned command).
- *Restore asks first, then makes a safety backup.* PLAN.md 14 restores "to a new vault
  folder before switching". The core restores in place: it checks every file of the backup,
  then writes over the current vault. So the interface backs up the vault as it is into the
  same folder before a restore, says so in the question, and restores nothing when that
  backup fails. An empty vault has nothing to lose and gets no safety backup. The line
  after a restore names the snapshot count, the latest import and the file that holds the
  vault as it was.
- *A backup from another Mac.* When the image does not open with this Mac's Keychain
  passphrase, the question comes back with a passphrase field. What is typed is used for
  that restore only and is not saved to the Keychain.
- *Imports wait.* While a backup or a restore has the vault, an import that is started
  (dropped, chosen or from Downloads) ends at once with a sentence saying why and can be
  tried again; a backup is refused while an import runs.
- *Names and system messages are text.* Image names come from a folder and error text from
  `hdiutil`; both are shown as text nodes.
- *Two faults found in the stand-in Mac* (`tests/harness`, the core thread's area, changed
  here and reported to them). Its `hdiutil` ignored `-srcfolder`, so sealing failed; it now
  copies the folder into the image and keeps a read-only mount read-only. Process ids
  restarted from 1 after a reload while the Node half remembered finished ids, so the first
  command after a reload was refused its input and waited; ids now carry a per-load tag.
- *Tests.* `tests/ui/backups.test.ts` (20 tests under Node against the stand-in Mac and the
  real core): the states of a backup, a failed seal and its retry, the name rule, the folder
  rule, restore with the safety backup, restore into an empty vault, the passphrase
  question, nothing restored when the safety backup fails, the core's own refusal passed on,
  imports held and released. `tests/e2e/disk-vault.e2e.ts` drives the built page: a backup
  from the keyboard, the passphrase shown only on request, and a restore onto a clean
  install that brings the imported week back.
- *Not built.* Automatic backup after each import (PLAN.md 14: every image is a full one
  and nothing prunes old ones yet); removing an unsealed copy left by a failed seal (the
  platform layer has no call for it); saving a typed passphrase; a pointer to restore in the
  first-run setup; "Reveal Vault in Finder" (Command-Shift-R) and the File menu.

**U36. The page offers the Mac app outside its window, and inside it sets the window's
options and makes room for the window's buttons.** (1 Dec 2026, PLAN.md 14 "Install" and
"Window"; uses the core's P12.)
- *Where the page is running* is decided by two answers from `src/platform`: whether the
  window took its options (`applyWindowOptions`), and otherwise what `install.state()` reads.
  The state is in `src/app/mac-app.ts`, the words in `views/prefs/mac-rules.ts`.
- *The options are set once per load, before the vault opens.* They are the platform layer's
  fixed `WINDOW_OPTIONS`. When they differ from the ones the window has, the window is
  rebuilt and the page loads again, so that first page does not open the vault. Waiting for
  the answer is capped at 4 seconds, and a reload that never comes is given 3 seconds, so
  the frame is never left empty.
- *The frame moves only once the window really has the options.* With the title bar hidden,
  macOS draws the window's three buttons over the page, 18 px from the top left.
  `data-window="mac"` on the root then makes the top bar reach under them (4 px from the
  top and 40 px high, so the buttons are level with its middle, with its content starting at
  96 px), starts the rail below the bar, and moves the import layer's label to the right of
  the buttons. While the options are only saved ("next_open") the window still has its
  ordinary title bar, so nothing moves.
- *What drags the window.* A strip over the top 44 px that takes no clicks, plus the bar
  itself, are `app-region: drag`; every link, button and field is `no-drag`, so nothing
  inside the strip stops working.
- *The page stays opaque.* The options ask for the "under-window" material, but the page
  paints its own background over it. Whether to let the material show through cannot be
  judged without a real Mac (it follows the system's appearance, not Meridian's theme), so
  that waits for the next check on Devesh's Mac.
- *The request to quit and reopen is made once per run of the app* (PLAN.md 14: "asks
  once"), as a card at the foot of the window with "Not now"; a reload in the same run does
  not ask again. It warns when the vault is held in memory with an import in it, because
  quitting would drop that.
- *The install offer* is a row in Settings under "Vault and privacy" and in the first-run
  setup's vault step, outside the app's window only. "Install Meridian for Mac" makes the
  request in the same task as the press, because Claude refuses a request with no press
  behind it; the row then says what Claude answered. Where the app is already on this Mac
  it says so with nothing to press, and where this window cannot install it PLAN.md's one
  line is shown. The search command "Install Meridian for Mac" goes to Settings and puts the
  button under the keyboard instead of making the request itself.
- *The rail's marker follows its link when the rail's height changes.* The lower links sit
  at the rail's foot, so the marker was left behind when the window was resized, and when
  the rail started lower in the Mac window.
- *After a restore, the sentence about what the vault holds uses the restore's own report*
  (changes U35). It used the copy Settings had read earlier, and once the core's change
  notice came a moment later (S29) it said "The vault holds no imports" until the next read.
- *Tests.* `tests/ui/mac-app.test.ts` (12 tests under Node on the platform layer's real
  wrappers with a recorded `desktop`). `tests/e2e/disk-vault.e2e.ts` drives the built page:
  the options are sent once per load and are the same on every load, the page loads again
  once when they are new, the frame makes room for the buttons, the request to quit and
  reopen is made once, and outside the window the install is asked for from the press.
- *Not checked on a real Mac.* The buttons' true size and place against this layout, the
  drag strip, and the window material. Not built: the File menu, widget mode (M14).

**U37. A card's reaction follows the card, Claude briefs each import unless told not to, an
answer opens its own record, and a backup that could not be sealed can be given up.**
(1 Dec 2026, PLAN.md 8 step 5, 10.1 and 14; uses the core's W14 and P13; changes U32 and U35.)
- *Reactions* (changes U32). A reaction to a "changed" card is kept under the card's first
  evidence id (`changed:<id>`) with which briefing it was on (`origin`, "fable" for Claude's),
  and carries the card's title as plain text, cut to 200 characters. The `claude/` prefix of
  U32 is gone. A briefing written again in another order keeps each card's reaction, and a
  reaction to Claude's card is never shown on the computed card about the same thing. The
  page looks reactions up by `reactionKey(item, origin)`; a reaction saved before `origin`
  existed counts as one to the computed card. A card with no evidence id falls back to its
  place. Earlier insights (`heldUp:<insightId>`) are still shared by both briefings.
- *Claude's briefing after an import.* When an import is published (at its end, or when a
  staged one is published after its review), `views/week/after-import.ts` asks Claude for
  the newest week the core can brief on, if the vault's `briefAfterImport` setting is on and
  `ai.status().claude` is true. It asks through the same `writeWithClaude` as the button, so
  the computed briefing is on screen first, Claude's replaces it as it arrives, the Week
  screen can stop it, and one briefing is written at a time (a second import published
  meanwhile starts none). Opening an older receipt asks nothing. A vault with no week to
  brief asks nothing and says nothing. The call follows from the person's own import and is
  made once per import, so it is not a call from a loop or timer; Claude's own consent
  question appears then if it has not been answered in this window.
- *The setting is "Brief each import"* in Settings' Claude section and the first-run setup's
  Claude step, on by default as the core has it. The line about when anything is sent used
  to say "Nothing is sent until you ask"; with the setting on that was no longer true, so the
  line now lists the three moments when something is sent, and says the old sentence only
  while the setting is off. Where Claude cannot be asked from the window the row says that
  nothing is sent from there either way.
- *An answer in Ask opens its own record* (changes U32): "What Claude was given" passes the
  answer's `ledgerId`, and still opens the list for an answer that has none.
- *Discard this copy* (changes U35). After a failed seal Settings says the copy made for the
  backup is kept beside the vault for the next try, and offers "Discard this copy", which
  calls the platform layer's `discardBackup` with the copy's name. Only Meridian's own
  unsealed copy goes; the vault and the images in the backup folder are not touched, and no
  program is started. While the copy is being removed "Try again" is held, so it cannot seal
  a copy on its way out. If the copy cannot be removed the line says so and keeps "Try
  again". Afterwards the line reads "The unfinished copy was removed. No backup was made."
- *Tests.* `tests/ui/after-import.test.ts` (12, on the mock core), `tests/ui/reactions.test.ts`
  and `tests/ui/claude-briefing.test.ts` for the keys, two more cases in
  `tests/ui/backups.test.ts` on the stand-in Mac with the real core, and "Claude's briefing
  after an import" in `tests/e2e/app-start.e2e.ts`: on the built page with a scripted Claude,
  an import is followed by one briefing with nothing pressed, and by none when the setting
  was turned off in the setup first.

**U38. A Timeline lane draws your usual range behind its days or weeks, read with the lane
itself and named under the lane's name.** (1 Dec 2026, PLAN.md 10.4 and 19.1; uses the
core's W12 and D13; adds to U29.)
- *What is drawn.* While a lane shows one value per day or per week, a shaded band behind
  it is the core's `query.baselineBand` for the same measure, window, step and snapshot:
  for each day or week, the usual low and high worked out from the days or weeks before it.
  The band's numbers are the core's, untouched. The interface works none of them out and
  does not clip them, and the lane's scale includes them so a band is never cut off.
- *One read, not two.* The lane's bins and its band are asked for together and arrive as
  one result. Read apart, the band arrived a moment after the line and the scale jumped as
  it took the band in. A band that fails to load does not hold the lane back: the lane is
  drawn without it and the key says "Usual range not available".
- *Days and weeks only.* The core refuses a band at finer steps (`invalid_query`), and an
  hour has no "usual" of its own in this sense, so a lane showing hours or minutes asks for
  none and shows no key. `bandStep(step)` in `timeline-rules.ts` is the one place that
  decides this.
- *Placed by its own bin starts.* The chart kit's band layer takes `starts` (the start of
  each bin) and uses them in the painter, the readout and the table view, in place of
  `t0 + i * step`. Day bins are not all 86,400 seconds long where the clocks change, and
  the band then stays under the day it belongs to. `bandFits` drops a band whose measure,
  snapshot or step is not the lane's, which can happen for a moment while the window moves.
- *Named on the lane, not in the plot.* The kit can write a band's name inside the plot;
  on a column of lanes that repeated the same words on every lane and ran into the event
  markers. The band layer now takes `named: false`, and the lane's label carries a small
  key instead: a swatch in the lane's colour and "Usual range". Pointing at it, or moving
  focus to it, shows the core's own sentence for how the range was worked out
  (`BaselineBand.words`) followed by "It is drawn when a lane shows days or weeks." Where
  nothing in the window has enough history before it the key reads "No usual range yet"
  with a dashed, empty swatch and says why. The page's foot note explains the band once.
- *The readout says it as one phrase.* Pointing at a lane adds the row "Usual range" with
  the low and the high together. `formatValueRange` in `src/ui/format` writes the pair with
  the unit once and the same number of decimals on both ends ("54–56 bpm", "77.8–78.7 kg",
  "6h 10m–8h 32m"), and keeps both units where they differ ("850 m–1.20 km"). The chart
  kit's fan and band readouts both use it; before, the two ends could come out in two
  styles.
- *The week's backdrop is "the lighter column".* The header used to call the highlighted
  week a shaded band; with a second shaded thing on the lane the words now tell them apart.
- *The window opens on the week only once the week is known* (fixes U29). The shared window
  was created while the top bar's week was still unset, so it opened at the first records
  and then slid across the whole history to the real week, and for a moment the title's
  dates and the axis disagreed. The Timeline now shows its placeholder until the week is
  known and opens directly on it.
- *Seen and left as the engine has it.* A measure whose days are all the same (caffeine on
  the mock) has a usual range of no height and draws as a line. A summed measure whose
  spread is wider than its middle could have a low end below zero, which would pull a bar
  lane's axis below zero; none was seen on the mock or on the synthetic exports, and the
  question of a floor at zero for measures that cannot be negative has gone to the core
  thread, because the number is the engine's to change.
- *Not built.* The choices of PLAN.md 19.1 (28 to 90 days, weekdays only, same season; row
  A85) have no control yet, so every lane uses the core's default window; the evidence
  drawer's chart does not draw this band; day replay, event alignment, clock versus body
  time, the calendar lens and drag reorder are as U29 left them.
- *Tests.* `tests/ui/timeline.test.ts` has "Timeline: your usual range behind a lane" (5)
  and a case on the mock core that the band lines up bin for bin with the lane at day and
  week steps and is refused at finer ones; `tests/ui/charts/series.test.ts` covers a band
  placed by its own starts and `formatValueRange`; "the Timeline on the real core" in
  `tests/e2e/app-start.e2e.ts` imports a synthetic export into the built page, sees the
  band and its key on the lanes, and sees neither once the lanes show hours.

**U39. The Log is a form beside a journal, ratings run from 0 to 10, and a quick check-in
floats over any screen.** (1 Dec 2026, PLAN.md 7, 10.9, 13 and 23; uses the core's
`logs` service, S20.)
- *The screen.* `#log` has two parts. The form writes one entry of one kind: a check-in (a
  rating), a symptom, a tag, a meal, a session, a note or an event. The journal lists what
  was written under the local day each entry is about, newest first, for the last 14 days
  ("Recent", the default, so an entry saved now is always in view) or for the week in the
  top bar. The top bar's week only steps through weeks the core can brief on, which is why
  the journal does not depend on it. Filters by kind show their counts.
- *Ratings are 0 to 10, not 1 to 7* (departs from PLAN.md 23.1). The plan asks for 1 to 7
  scales. The core accepts 0 to 10, the engine labels every rating column "(0–10)", and the
  entries already in the synthetic vaults are 0 to 10, so a 1 to 7 form would write numbers
  that every other screen reads on another scale. The nine scales of the plan (energy,
  focus, fog, mood, alertness, soreness, appetite, effort, sleep quality) each have fixed
  words for 0 and for 10, shown wherever the scale is. They are one table, `SCALES` in
  `log-rules.ts`; if the scale changes it changes there and in the core together.
- *What the form writes.* `entryFromDraft` gives each kind its key and value: a rating's
  key is its scale; a symptom's or tag's key is its name in lower case with hyphens; a meal
  is `light`, `normal`, `large` or `skipped` (a meal not written down stays unknown, and
  the form says so); a session is `strength`, `climb` or `study` with the person's own
  words; a note's or event's value is its text. An entry about a moment has `refersTo.start`
  equal to its end. Only a symptom and a session can say how long they lasted. Only an
  event can be about a time that has not happened yet.
- *The page stamps `recordedAt` itself*, with the same clock reading the entry's own time
  was taken from, so whether an entry was written down later never depends on two clocks
  agreeing (the mock's clock is fixed, the page's is not).
- *Written later* (PLAN.md 23.1, row A77). An entry written down more than 2 hours after
  the end of the time it is about carries the mark "Written later" and says how long after;
  one written more than 2 hours before it begins carries "Written ahead". The form says so
  before the entry is saved. This is a comparison of two fields of one entry, shown as
  saved, not a statistic. The toggle that leaves such entries out of an analysis is the
  engine's and is not built.
- *Changing an entry* fills the same form and saves through `logs.edit`, which keeps every
  earlier version; the row then carries "Changed" and can list them all. Nothing is ever
  removed: the contract has no way to withdraw an entry. Two things the form cannot show
  are kept from the entry as it was: the length of a span on a kind that has no "how long"
  field (an afternoon's fog rating keeps its four hours and moves with the time), and the
  spelling of a key the person did not retype. An entry whose value the form has no field
  for (a rating with a fraction, a tag whose value is a word, a meal in free text) is shown
  as it is and offered no "Change". A soreness pin is listed with its region's name and is
  changed on the body, which is the next slice.
- *Quick check-in.* `N` on any screen, the button on the Log, or "Quick check-in" in search
  opens a floating panel 360 px wide at the bottom right (above the tab bar on a phone). It
  rates this moment on one scale: a number key picks 0 to 9, the arrow keys reach 10, Up and
  Down change the scale, Return saves, and the panel leaves with a 140 ms ring. The numbers
  are two rows of six so each is a 44 px target. The scale used last is remembered in this
  window. The panel is not modal, so the screen behind stays readable; its keys do not
  reach the app's own shortcuts while it has the keyboard. It takes the keyboard in the
  same step that opens it (`openQuickLog` un-hides and focuses the panel itself, before the
  next frame), because the key after `N` is usually the rating and the same digits are the
  app's "go to" keys: a panel that waited 20 ms for focus sent `N` then `7` to the Canvas.
  Closing hands the keyboard back to where it was. The global `⌥⇧L` key and a panel
  outside the window need the Mac app's shortcut and overlay, which the platform layer does
  not offer yet.
- *After a save* every cached read is dropped, because a log entry changes the engine's
  daily columns and the facts built on them. The form keeps its kind (and a check-in its
  scale) for the next entry, and a line says what was saved with "Change it" beside it. A
  refusal from the core is shown in its own words after "Not saved." and the form keeps
  what was typed. A half-filled form is dropped when the vault changes.
- *Untrusted text.* Names, notes and values can come from a Shortcut, the inbox or a CSV.
  Everything is a text node; names offered from the vault are `option` values.
- *Not built.* Soreness pins on the body and a region's history (next); scheduled prompts;
  the iPhone inbox and CSV mapping (the lanes show as "From a Shortcut", "From the inbox",
  "From a CSV file" when the core has such entries); structured sets, reps and attempts for
  sessions; medication and caffeine amounts in milligrams; meal photos; the factor
  vocabulary's merges; the alertness task.
- *Tests.* `tests/ui/log.test.ts` (33): the rules, the saving flow on the mock core, and
  every kind of entry and a changed one on the real core's log store. On the built page
  with the real core (`tests/e2e/app-start.e2e.ts`, "the Log on the real core"): a check-in
  is written, a note with markup shows as text, the entry is changed and its first version
  listed, and `N`, `7`, Return pressed one after another save a second check-in without
  leaving the screen.

**U40. Soreness pins are placed on the Body screen, and the body draws the newest entry at
each spot** (1 Dec 2026, interface; PLAN.md 11.7, FEATURES A3)

- *Where.* PLAN.md 11.7 says "in Log mode, clicking a point on the body drops a pin". The
  mode lives on the Body screen, not the Log: "Log soreness" (key `S`) turns a click into a
  pin, and the form takes the side column while a pin is open. The Log's journal lists
  soreness entries and each has "On the body", which opens the Body screen on that region
  with the entry picked out.
- *What a pin writes.* `kind: "soreness"`, `key: "soreness"`, `value` repeating the
  strength (as the contract asks), `pin: { region, point?, intensity 0 to 10, type }`,
  about this moment, `lane: "app"`, with the page's own `recordedAt` as in U39. The region
  is the Atlas's id (`leftForearm`), and the point is where the click's ray met the skin, in
  the body's own metres. A pin made without pointing (a region picked from the list, Enter
  on the body's keyboard cursor, or "Log soreness here" in a region's panel) has no point
  and marks the region as a whole; the body draws it at `surfacePointOf(region)`, a point on
  the skin in the middle of the region, seen from the side the region faces.
- *Strength 0 is "it has gone".* The form accepts 0, and at 0 does not ask what it feels
  like (the stored type is then the earlier one or "other", and the words leave it out).
  "Log again" on an entry starts a new entry at the same spot with only the kind kept. This
  is what lets the core later work out how long a soreness lasted.
- *What the body draws.* One pin per spot: the newest entry at that spot in the days on
  show, and no pin where that entry says 0. Two entries are the same spot when they name
  the same region and the same point. The days on show are the week on screen; the newest
  week on record runs on to today, because the days since it have no week to pick yet and a
  pin logged in them would otherwise vanish; while pins are placed, and in a vault with no
  week at all, it is the last 14 days. This is a display rule, not a statistic.
- *A click on a pin* shows its entry in the region's panel. In pin mode it logs that spot
  again, and with a form open it moves the form's pin there. The Atlas's controller now
  gives a click on a pin to `onPinSelect` in pin mode too, where it used to drop a second
  pin a hair away.
- *Changing a pin* is `logs.edit` with the strength, kind, words and place; the time stays.
  Every earlier version is kept and listed, as in the journal.
- *Sessions.* A region's panel says that sessions are not tied to a body part, because a
  session's name cannot say which muscle was loaded. Sessions near a soreness entry and the
  time to the next entry that says 0 (PLAN.md 11.7) are computations, so they are the
  core's: `logs.regionHistory` (NOTES V8) arrived on main as this was finished and the
  panel does not show it yet.
- *A vault with nothing imported* now shows the body with nothing measured instead of "The
  body view could not be loaded", so soreness can be logged before the first import
  (`no_snapshot` from the core is not treated as a failure there).
- *Keys.* A number key on any 0 to 10 row picks that number, so a digit typed on the row is
  never read as a "go to" key. `useHotkeys` binds in a layout effect: the Body builds its 3D
  model in its first frame, and with an ordinary effect `S` pressed in that moment did
  nothing. Escape closes the pin form, then leaves pin mode, and waits while a panel sits
  over the screen (`overlayOpen()` in `src/app/overlays.ts`, which the shell's own Escape
  now uses too).
- *Touch.* Every 0 to 10 row is two rows of 44 px targets on a touch screen, in the Log's
  form as well.
- *Not built.* A pin about another time than now; the region history above; withdrawing a
  pin (`logs.withdraw`, also new on main); pins from a
  lane that names a region the Atlas does not have (`forearm.left`) are listed in the
  journal as "Soreness" and are not drawn.
- *Tests.* `tests/ui/soreness.test.ts` (22): the rules, a surface point for every region,
  and saving on the mock core and on the real core's log store. On the built page with the
  real core (`tests/e2e/app-start.e2e.ts`, "soreness pins on the real core"): `S`, a click
  on the 3D body, `6`, a kind, words with markup shown as text, a save, a change with its
  first version listed, and the way back from the journal.

**U41. A region's panel shows the core's episodes, and a log entry can be withdrawn and put
back** (4 Dec 2026, interface; PLAN.md 10.9, 15 and 23, FEATURES A3 and B10)

- *Where the episodes show.* "Soreness here" in a region's panel on the Body screen now
  reads `core.logs.regionHistory({ region, label, snapshot })` (NOTES V8) whenever the region
  has an entry, and shows the episodes newest first, two at a time with "Show all", above
  the list of entries. Nothing is worked out in the interface: which entries make an
  episode, its peak, whether an entry of 0 closed it and after how many days, and which
  sessions belong beside it are the core's.
- *What an episode card shows.* It is built from the episode's fields, not from its `text`
  (which says the same in a paragraph and is left for Ask and briefings): the days it
  covers; a chip from `resolvedAt` and `daysToSymptomFree` ("Gone after 2.5 days", "Gone
  within about an hour" for a count of 0, "Not marked as gone"); one small bar per entry in
  order, its height the strength as saved, with the same in words for a screen reader; the
  peak; the sessions that started before the first entry (`hoursBefore` above 0), each with
  its name, time, length, how long before ("22 hours before", from the core's hours) and
  what was written about it in the Log, as text; and the sessions during it behind a button,
  because a person who trains daily has many. The core's `note` ("A workout label cannot
  tell which muscle was loaded.") stands once under the cards when any episode has a
  session, and replaces the interface's own sentence about sessions.
- *No window length in the wording.* The 72 hours a session may start before an episode,
  and the 7 days that split two episodes, are constants in `src/evidence/region.ts`, which
  the interface does not import. The card says "Sessions before it" and "No session recorded
  just before it" without a number. The core thread is asked to put both in the contract.
- *To the Timeline.* A session's name opens the Timeline on that session's time, and
  "Timeline" on a card opens it from the earliest session listed to the last entry (PLAN.md
  10.9, example 1). The Timeline zooms to a range chosen elsewhere and marks it. Pinning two
  sessions and lining them up at their ends waits for the Timeline's event alignment.
- *Withdrawing.* Every journal row and every soreness row has a small button with a box
  icon (`archive`, new in the icon set: the trash would say the entry is destroyed, and
  nothing is). It calls `logs.withdraw` with no question first, because it can be undone:
  "Withdrawn just now" lists the entries withdrawn in this visit, each with "Put back"
  (`logs.restore`), above the journal and in the region's panel (there only that region's
  soreness entries). The list lasts for the visit and one vault: the core has no way to
  list withdrawn entries, so an entry withdrawn earlier cannot be reached yet; the core
  thread is asked for one. A form that was changing the withdrawn entry starts again (the
  core refuses a change to a withdrawn entry), the "Saved" line about it goes, and the pin
  picked on the body is let go.
- *One write path.* `writeLog` now takes what the write is ("saved", "changed",
  "withdrawn", "restored") and says "Withdrawn." or "Not put back. <reason>" the same way a
  save does. A withdrawal has its own busy and problem signals, so it never touches the
  form's.
- *The timing rule is the core's.* `timingOf` and `RETROSPECTIVE_AFTER` in
  `views/log/log-rules.ts` are gone; the "Written later" mark uses `logTiming` from
  `@/contracts/log-rules` (NOTES S30), the same function the store and the engine use.
- *Kit.* `IconButton` takes a `tip` when the tooltip should say more than the accessible
  name (here the name carries the entry, the tooltip says what withdrawing does).
- *Tests.* `tests/ui/soreness.test.ts` (32): the wording rules, the mock core's episodes
  put into words without a number changed, withdrawing and putting back on the mock and on
  the real core's log store with every version kept. `tests/ui/log.test.ts` (35): the
  journal side, and the form starting again. On the built page with the real core
  ("soreness pins on the real core"): an open episode appears after a pin, an entry of 0
  closes it, withdrawing the first entry removes its row and the episode, and "Put back"
  returns both. In the preview, `window.demo.soreStory()` writes an invented run of
  soreness in the left forearm (one closed episode, one open, a climbing session in the Log
  the evening before).

**U42. Option-Shift-L opens the quick check-in from any app, in the installed app's window.**
(4 Dec 2026, core thread's helper, non-visual wiring left by the interface thread; PLAN.md 13
and 14, FEATURES B10; uses the platform layer's `registerShortcut`.)
- *When it is registered.* The page's entry point calls `startQuickLogKey` once per load, after
  the window's options are set and only when the page is not about to reload, and only in the
  app's own window (`macApp` is "window"). The registration never asks for the permission, so
  it can run at start-up; shortcuts end by themselves when the page reloads.
- *What a press does.* The window is brought up (`showWindow`, new in `src/platform/desktop.ts`;
  macOS gives it the keyboard right after a press of the app's own shortcut), and the same
  floating panel as N opens in it, with the same rule as N: not over the import layer or the
  first-run setup. There is no panel of its own over other apps: that needs the overlay
  permission and an overlay window, and PLAN.md 14's fallback without it is this one ("Quick
  log opens inside the main window instead").
- *Settings says how it went,* in a row "Quick check-in from any app" after the Mac app offer
  in "Vault and privacy", shown only in the app's own window and only where the window has
  global shortcuts. When shortcuts are not allowed yet the row offers "Allow shortcuts", which
  asks in the same step as the click (Claude asks only from a click); after a no it offers
  "Open permissions" (`managePermissions`, also new), since a request after a no does not ask
  again; when another app holds the key, every shared slot is in use, or the key was refused,
  it says so and offers "Try again". Each case ends with "Inside this window, N opens the quick
  check-in." The row reuses the install row's markup and classes; the words are
  `quickKeyWords` in `mac-rules.ts`.
- *Not built.* Option-Shift-M (bring Meridian forward with search open), the overlay panel
  over other apps, and a Permissions panel in Settings for all five permissions.
- *Tests.* `tests/ui/mac-app.test.ts` (8 more): registered once per load and a press brings the
  window up with the panel; nothing outside the window or without shortcuts; the request made
  from the press itself; "Open permissions" after a no; a key held by another app, then free;
  no free slot and a refused key. "the quick check-in's global key" in
  `tests/e2e/disk-vault.e2e.ts` drives the built page against the stand-in Mac: the key is
  registered with nothing asked, a press calls `window.show` and opens the panel with the
  keyboard in it, and with shortcuts not allowed yet "Allow shortcuts" asks once and the key
  then works.

**U43. "Back up after each import" is off until turned on, is remembered by the window, and
never starts a second backup while one runs.** (4 Dec 2026, core thread's helper; PLAN.md 14,
FEATURES B12; changes U35's "Not built".)
- *Off by default.* PLAN.md 14 backs up after each published import "if turned on". Every image
  is still a full copy of the vault and nothing removes old ones, so on by default would add
  a full image to the folder every week without the person having chosen it, on the same disk
  by default. The row says what each backup costs. Revisit when backups become incremental
  and old ones are pruned.
- *Remembered by the window, like the folder (U35).* It is a choice about this Mac's backups,
  so it is in `localStorage` (`meridian.backup-after-import`), not in the vault's settings: a
  restored vault does not bring another Mac's choice, and the core's settings are unchanged.
- *One at a time.* `installBackupAfterImport` (installed by the frame next to Claude's briefing
  after an import) listens to `onImportPublished`. When the setting is on and backups are
  offered for that vault, it calls the same `backUpNow`. If a backup or a restore has the
  vault at that moment, one backup is owed and starts once the vault is free; a second import
  meanwhile adds none. Imports are held while it runs, as for any backup.
- *What it says.* The run is the same as "Back up now", on the same line; only "done" and
  "failed" say "after the import" so a backup nobody pressed for is explained. A failure shows
  there in red and never as a dialog. Settings does not jump to the backups block when such a
  backup starts, as it does for one started from the keyboard.
- *Tests.* `tests/ui/backups.test.ts` (5 more, stand-in Mac and real core): off by default, one
  backup after a published import with the line saying so, an owed backup and none extra, a
  failure on the line, nothing where backups are not offered.

**U44. Accessibility is checked by axe-core in a browser, and serious findings fail the
build's browser tests** (4 Dec 2026, core thread helper; PLAN.md 27)

- *What runs.* `tests/e2e/a11y.e2e.ts` (`npm run e2e -- tests/e2e/a11y`) builds the `app`
  preview, opens 36 states in headless Chromium at 1280 px and at 400 px (every screen, the
  seven Evidence sections, and the panels: evidence drawer, search, shortcuts, quick
  check-in, Log form, importer while idle, running and refusing a file, the export found in
  Downloads, both receipts, Ask with an answer, a record sent to Claude, soreness in a
  region and the pin form, backups in Settings, and the six first-run steps), injects
  axe-core and fails on any serious or critical violation. Moderate and minor findings are
  printed, not failed, so a new heading or landmark slip shows up without blocking.
- *Colour contrast is excluded.* Contrast is a visual decision for the interface thread;
  the findings are listed in docs/ui-status.md for it. Everything else axe checks
  (names, roles, ARIA attributes, landmarks, language, labels) is guarded.
- *Why a devDependency.* `axe-core` has no dependencies of its own and is only read by the
  test (its `axe.min.js` is injected into the page); it is never bundled into the artifact.
- *What the first run found* (dark theme, both widths, every impact level): serious:
  tooltip without a name (every state), page without a language (every state), names that
  did not contain the visible words (search button, onboarding steps, "Log again" on a
  soreness row); moderate: no level-one heading at phone width on Body and the
  placeholder screens, headings skipping a level in four Evidence views, a second page
  banner in three panels; minor: `role="status"` on a heading, `role="dialog"` on an
  `aside`. All are fixed (U45, U46). Tabbing through every screen found no unnamed or
  invisible stop; groups of choices, tabs and the region list use arrow keys within one
  stop, as designed.

**U45. Accessibility fixes change markup only, never the look** (4 Dec 2026, core thread
helper)

- The page sets `lang="en"` on `<html>` in `boot()` when the host left it empty: the
  artifact host writes the `<html>` element, and a screen reader needs the language to pick
  a voice.
- A button's name starts with, or contains, the words it shows (WCAG 2.5.3, so speech
  control can say what it sees): "Log again at this spot: …" (was "Log this spot again");
  the onboarding steps get a space between number and name (not drawn, the button is a
  grid). The top bar's key cap "⌘K" is drawn from a `data-cap` attribute by CSS, hidden from
  screen readers, and the shortcut is given as `aria-keyshortcuts="Meta+K"`: the cap is a
  hint, not part of the button's name.
- A panel's header row is a `div`, not `<header>`: inside a dialog `<header>` counts as a
  second page banner. Ask's panel is a `div` with `role="dialog"` (was an `aside`, which may
  not take that role).
- Heading levels follow the page's one `h1`: the top items of Inventory, Sources and
  Snapshots, and the blocks of a record sent to Claude, are `h2` (were `h3` and `h4`). The
  CSS selectors moved with them; all heading levels share one base style.
- At phone width the top bar's title is visually hidden instead of `display: none`, so every
  screen keeps a level-one heading.
- The Log's entry count keeps its `h2` and announces from a `role="status"` span inside it.
- Checked by screenshots of 14 states at both widths before and after: identical except a
  clock on Settings and three pixels of WebGL noise on Body, which differ between two
  runs of the unchanged page too.

**U46. The tooltip is hidden from screen readers until shown, then describes its element**
(4 Dec 2026, core thread helper)

- The single tooltip (`src/ui/kit/tooltip.ts`) carries `aria-hidden="true"` while hidden: an
  empty `role="tooltip"` element had no name in every state.
- While shown, it is linked to the element it belongs to with `aria-describedby`, unless
  that element already has a description or the tip repeats its name; the link is removed
  when the tip hides. A keyboard user hears the tip as the element's description on focus.

**U47. A closing panel gives focus back to what opened it, unless focus has moved on**
(4 Dec 2026, core thread helper; PLAN.md 27)

- *What was wrong.* Search, the keyboard shortcuts sheet and the evidence drawer left focus
  on the page body when Escape closed them, so a keyboard user started again from the top.
  The drawer meant to give it back, but checked that focus was still inside it, and a
  closing drawer turns inert first, which moves focus to the body. The quick check-in, Ask
  and the importer already gave focus back.
- *The rule.* `useFocusReturn(open, panelRef)` in `src/ui/kit/focus-return.ts` records the
  element that had focus as the panel opens and, as it closes, focuses it again only if
  focus is inside the panel or was dropped to the body. A search command that changes
  screen leaves focus on the new screen (App moves it there after the route changes), and
  a command that opens another panel leaves it in that panel. Used by `Drawer`, the
  palette and the shortcuts sheet; the quick check-in, Ask and the importer keep their own.
- *Guarded by* "focus goes back where it was when a panel closes" in
  `tests/e2e/a11y.e2e.ts`: five panels opened from the keyboard, and a search command that
  goes to Body.

**U48. The menu bar item is the latest week in numbers, put up on every load once allowed**
(5 Dec 2026, core thread; PLAN.md 8 steps 1 and 9, 14, M2.)

- *What it shows.* The title is the latest week's overnight HRV, time asleep and resting heart
  rate, as many as fit in 30 characters ("HRV 64↑ · Sleep 7h 24m"), with an arrow only where
  the core called the change meaningful; "⟳ Export due" while the weekly export is due; just
  "Meridian" for the demo or an empty vault. The menu has the week's three numbers in the
  core's own sentences (`evidence.metricStates`), today's condition in each running trial,
  then Quick check-in (with the time a waiting prompt was asked), Open Meridian, and Import the
  latest export and Back up the vault now where this window can do them. Read-only lines are
  disabled items. Words are in `views/prefs/mac-rules.ts`; the controller is
  `src/app/menu-bar.ts`, and every call to the Mac goes through `src/platform/desktop.ts`.
- *When.* Only in the app's own window. The item goes on reload, so it is put up on every
  load once the `menu-bar` permission is granted, and set again only when what it shows
  changes. It never asks by itself: Settings' row asks from a click, or opens Meridian's
  permissions after a no. Hiding it is the person's choice about this Mac, kept by the window
  (like the backup folder, U35); a hidden item is not put up on the next load.
- *Not in it.* Showing the vault in Finder (the folder moves into the encrypted volume, and
  Settings already offers it) and Listen to briefing (X13 is not built).
- *Tests.* `tests/ui/menu-bar.test.ts` under Node against a stand-in desktop, and
  `tests/e2e/disk-vault.e2e.ts` in the built page as the installed app (put up on load, a pick,
  hiding, and asking only from Settings' press).

**U49. Reminders come only while Meridian runs, and each is given once**
(5 Dec 2026, core thread; PLAN.md 5.5, 8 step 1, 22.5, 23.2, M3.)

- *The Sunday export reminder.* At 7 pm Sunday in the display zone, if nothing was imported
  since that week's Monday, one notification with PLAN.md's sentence, and the menu bar item
  says the export is due until an import arrives. A vault never imported into is not
  reminded (its first import is the setup's to ask for), nor one whose export is already
  waiting in Downloads. Missed while Meridian was closed, it is still given until 24 hours
  later.
- *Check-in prompts.* Off unless chosen. One a day in each chosen window (mornings 9 to 11,
  afternoons 2 to 4, evenings 7 to 9) at a minute drawn from a seed kept on this Mac, the date
  and the window, so it is the same all day and different each day. A prompt waits in the menu
  bar item for two hours or until a rating is saved.
- *Trial days.* The day's condition in a notification between 8 am and noon, which is recorded
  as shown (PLAN.md 22.3), and the outcome's rating asked at its measurement time when that is
  a clock time that can be read without guessing ("3 pm", "15:00"; not "after lunch").
- *Dose reminders.* Off unless turned on (the interface thread's suggestion). At each
  scheduled time of a medicine in the person's own vault (`medications.days`, NOTES Rx4 and
  Rx6), one notification for the medicines due then, naming only them and the time
  ("Preventer inhaler, 8:00 pm") and how to reach the quick check-in; no amount, no advice.
  It comes from that time for an hour, only while nothing is recorded for that time: the
  day's times are read again just before a notice, so a dose entered early stops it. Each time
  is reminded once. They come only as notifications, so turning the switch on while
  notifications are not allowed asks for them in the same click (or opens Meridian's
  permissions after a no), and the reminders are turned on only if notifications then are;
  otherwise they stay off and the row says why (the interface thread's suggestion: a switch
  that is on but can never deliver is the outcome to avoid). Settings' row says macOS may show
  them on the lock screen. The demo's medicines are never reminded.
- *Settings.* In the app's own window, after the quick check-in key's row: the menu bar item's
  row and the notifications row, each with one press as that row has; the Sunday reminder
  and dose reminders as switches; the check-in windows as a select of the eight choices. No
  new styles: the rows reuse the existing row, switch and select.
- *How.* Nothing runs while the app is quit, so what is due is looked at on load, every 30
  seconds, and when the vault, an export in Downloads or the zone changes. Notifications cannot
  be clicked, so each says how to reach the quick check-in (Option-Shift-L, the menu bar item,
  or N). Without the notifications permission, which Settings asks for from a click,
  reminders show only in the menu bar item. What has been given is kept by the window, so a
  reload does not repeat it.

**U60. What if? is a week calendar with three answers beside it, and only the sums follow the
hand** (4 Dec 2026, interface; PLAN.md 10.5 and 21, FEATURES A51, A53, A58 and B11. U48 to
U59 are left for the core thread's paused menu bar work.)

- *The week on screen.* Nine columns: the week's seven days with the evening before and the
  morning after at half width, because the night that ends on Monday starts on Sunday. Block
  times are the core's wall-clock minutes from 00:00 on the plan week's Monday. A block that
  crosses midnight is drawn as one piece in each column; only the piece that holds its start
  takes focus and carries its name, and the longest piece writes its times when it has room.
  Blocks that overlap sit side by side, a buffer takes its block's side, the plan the week
  started from is drawn as outlines, and a conflict is a wash with a bar at the column's edge
  so the names under it stay readable. Rules: `views/whatif/plan-rules.ts`.
- *Editing.* Everything lands on a 15-minute grid, or on another block's edge when the pointer
  is within 7 minutes of one. Dragging a block moves it, its top or bottom edge changes when
  it starts or ends, Option makes a copy, a double-click on an empty time adds the kind last
  added, and a locked block does not move and says so. From the keyboard the arrows move the
  chosen block (a day sideways, 15 minutes up or down), Shift changes its end and Option its
  start; a run of presses within 1.5 seconds is one undo step, and a drag is one step. Undo
  holds the whole plan. State: `views/whatif/plan-state.ts`.
- *Whose numbers.* While a block is being dragged the sums are `planArithmetic`, the core's
  own function run in the interface, so they follow the hand in the same frame; once it lands
  they are read from `core.planner.arithmetic`, which is the same sum. The history and the
  forecast come only from the core and are read again when a block lands (keyed by the
  plan's blocks without their labels, so renaming a block reads nothing). During a drag
  those two panels are dimmed and say "Read again when the block lands". The interface works
  out no statistic: it places bars and marks, and writes the core's numbers in words
  (`views/whatif/answer-rules.ts`).
- *Forecast only where earned.* An outcome whose gate passed gets a small chart: each night's
  estimate, its 80% interval and the estimate for the plan it is compared with, then the
  core's sentence and how the intervals did in testing. The others are listed under "No
  forecast" with the core's reason behind "Why not" and what to log to earn one. An outcome
  that earned a forecast but has no night to estimate (no sleep planned, or every night
  outside your experience) shows the core's sentence alone, with no chart of dashes.
- *Outside your experience (A58).* The history panel shows a chip, the core's lines (which
  name the outcomes no estimate is given for), and the night with "No close night" in place
  of the match meter; its closest recorded nights are still listed, because they show how
  far off they are. The forecast's mark for that night is a dotted "no estimate".
- *An empty usual week is explained, above the calendar.* On the built page in a browser set
  to UTC, with an export recorded in Sydney, every one of the 26 weeks counted as travel and
  the calendar opened empty under a sentence that said nothing was recorded. The screen now
  says how many weeks were left out and why (the core's reasons), offers "Count travel and
  exam weeks" (`usualWeek(week, { includeMarked: true })`, PLAN.md 21.2 "unless asked for";
  the plan on screen starts again and undo brings it back), and when every week was left
  out for travel it says that days recorded outside your time zone count as travel and links
  to Settings. The core thread will look at inferring the home zone from the export.
- *A night opens on the Timeline from 6 pm to noon on the clock.* The range was first worked
  out as midnight plus hours, which ended at 11 am on the night the clocks go back; a test
  on that night found it. It is now built from local times (`localToUtc`).
- *The top bar's week is not shown on What if?.* The screen plans a week of its own, named
  beside its calendar, and `[` and `]` step that week there. The week being read on the other
  screens is left as it was.
- *Accessibility, from the axe check.* A block's name for a screen reader is its whole line
  ("Sleep, Monday 11 pm to Tuesday 7 am, 8 h 00 min, block 2 of 14") in a visually hidden
  span, with the shortened text that is drawn hidden from it, because a label that does not
  contain the visible text fails a voice-control rule. A button takes no position-in-set
  attributes. With no block to tab to, the calendar's scrolling area takes focus itself so a
  narrow screen can still scroll it from the keyboard.
- *Guarded by* `tests/ui/whatif.test.ts` (55 tests: the rules, starting, editing, the worked
  example reading +3 h 00 min with the core's own lines, drags, scenarios, the three answers
  in words, a night like none recorded, weeks left out); "What if? on the real core" in
  `tests/e2e/app-start.e2e.ts` (an import, the usual week, the four-night example from the
  keyboard, a night dragged by its edge with the sums following and the other two answers
  waiting, undo, save; and the empty usual week in another time zone); six What if? states in
  `tests/e2e/a11y.e2e.ts`.
- *Measured.* One drag update (arithmetic, redraw and layout) took about 6 ms at the 95th
  percentile and 29 ms at worst in headless Chromium with software rendering. The frame rate
  of a drag on a real GPU has not been measured (PLAN.md 26).
- *Not built yet.* The smallest change for a goal, time-budget substitution, the trade-off
  chart, scenarios side by side, calendar import, "Save for next week" and plan versus
  actual. On a phone the sums sit below the calendar with no summary pinned in view, and the
  three answers share one column on every width.

**U61. The Lab and the Canvas are in no list the person sees in the first release, and their
keys are held for them** (5 Dec 2026, interface; FEATURES "v1 release", NOTES W15)

- *What was wrong for a release.* Both were in the rail, the phone's More sheet, search and
  on the keys 6 and 7, and opened a card headed "Not built yet". A finished version should
  not offer a screen that is not there.
- *The rule.* `src/app/routes.ts` lists the destinations of this version in `destinations`
  and the two that come later in `laterDestinations`. Everything the person can navigate
  with is built from `destinations` alone (the rail, the tab bar and its More sheet, search,
  the number keys), so a destination that comes later cannot be forgotten in one of them. An
  address of one (`#lab`, `#canvas`) opens the Week, and `go()` ignores it.
- *Keys.* 6 and 7 do nothing in this version. Evidence and Log stay on 8 and 9, as in
  PLAN.md 13 (Week to Log on 1 to 9), so no key changes when the Lab and the Canvas arrive.
  Renumbering Evidence and Log to 6 and 7 was the alternative; it would have closed the gap
  now and moved two keys later.
- *Links into them.* None existed: search, Ask's "go to" chips, the evidence drawer and the
  core's sentences were searched for both names.
- *To bring one back,* move its line from `laterDestinations` into `destinations` before
  Evidence, and register its component in `src/app/views/index.ts`.
- *Guarded by* `tests/ui/routes.test.ts` and "screens that come later" in
  `tests/e2e/app-start.e2e.ts` (the rail, both addresses, the keys 6, 7 and 8, and search).

**U62. Experiments is a designer of seven steps, a trial page, a readout and a comparison of
repeats, and the screen works nothing out itself** (5 Dec 2026, interface; PLAN.md 10.6 and
22; A61 to A69; the core's side is NOTES T1 to T6)

- *Where things are.* `src/app/views/experiments`: `Designer` (question, routines, outcome,
  smallest difference, precision, schedule, lock), `Trial` (today's routine, the calendar of
  days with how each went, the plan, the record check), `Readout`, `Replication`, and
  `TodayTrial`, the card with today's routine. Words and layout rules are in
  `experiments-rules.ts`, the signals and writes in `experiments-state.ts`. Every number is
  the core's (`core.experiments`); the screen only places intervals on an axis and writes
  amounts in the outcome's unit.
- *Addresses.* `#experiments`, `/new`, `/<id>`, `/<id>/readout`, `/repeats/<a>+<b>`. Moving
  inside the screen replaces the address without adding a step to the history, so the
  browser's Back leaves the screen in one step. The rail and the key 5 open the list.
- *The plan is checked as it is typed,* 350 ms after the last change and at once for a choice
  made with one click, never in a loop. An answer for a plan that has since changed is
  dropped. A problem from `check` is put on its step by reading the core's sentence; one that
  is not recognised shows on the Lock step. Problems show only on steps the person has
  touched. A question about a medicine, a supplement or a dose shows the core's refusal and
  goes no further.
- *The schedule that is locked is the one that was shown.* The first draw takes a seed from
  the core and keeps it with the plan; "Draw again" asks for a new one. The precision preview
  is always asked without the seed, so the same plan gives the same preview whether or not a
  schedule has been drawn. The built-page test compares the days on the schedule step with
  the days of the locked trial.
- *A new plan starts tomorrow, runs 4 weeks, is balanced within each weekday and leaves out 1
  day after a switch.* The first day can be moved to today.
- *A routine is always a letter, a shape and a colour together:* A round and teal, B square
  and amber. A day left out after a switch is hatched with a dashed edge. Verdicts carry a
  glyph and a word.
- *The readout* says the verdict in words, then draws the difference and its range against
  shaded zones that meet at the smallest difference that was locked. An end of the range the
  trial has not bounded reads "not bounded" and is drawn as an arrow, never as a number.
  While days remain it is marked "Interim". The same difference with 0, 1 and 2 days left out
  sits on one axis, and exploratory measures are apart with no verdict.
- *Today's routine* shows on the Experiments list, on the trial's page and on the Week when
  the newest week is on screen. The card records once per trial and day that it was shown
  (`shown`), and writes Done or Not done (`mark`). A later mark replaces an earlier one and
  the record keeps both. The rating of the outcome is still given in the Log.
- *The week in the top bar* is not shown on Experiments and the week keys rest there, as on
  What if?: a trial runs over its own dates.
- *Repeats.* A trial's summary does not carry its outcome, so up to 24 finished trials are
  read in full to find two with the same outcome; those can be compared and combined.
- *Stopping.* A stop asks for a reason first and Escape leaves without stopping. A stopped
  trial's later days are drawn faint and cannot be marked. A trial that has not started can
  be called off, which is the core's `stop`.
- *Reads are cached under `ex:` with the date,* so a write or the turn of a day reads again.
- *The preview's trials* (`src/app/demo-trials.ts`, `demo-experiments.ts`) put the mock's
  experiments on a clock that can be moved, so a trial can have days behind it. Only the
  preview loads them; the release page was built and searched for their strings.
- *Left for after this version.* No one-tap rating on the today card. A70 is not built. With
  weekday balance and 1 day left out after a switch, well under half the days count; the
  schedule step says how many, but nothing warns. Items for the core were sent to its thread:
  the summary lacks the outcome and the stop date, `today()` lacks the day's mark, a few of
  its sentences ("so far" on finished trials, "All 1 records", ISO dates in replication
  lines).

**U63. The release pass: nothing is dimmed by opacity, the event marks have a key, a region's
words wrap, and one investigation is tested by keyboard alone** (5 Dec 2026, interface;
FEATURES "v1 release"; U62 is the Experiments screen)

- *Quiet controls rest in a colour, not an opacity.* The journal's row buttons (55%) and the
  Timeline's move and remove buttons (45%) were dimmed until their row was pointed at, which
  put the icons under 3 to 1 on every surface. They now rest in `--text-3`, the weakest text
  colour that still holds 4.5 to 1, step to `--text-2` when the row is pointed at or holds
  focus, and to `--text-1` on the button itself. Touch screens show them in full. Opacity is
  kept only for things that are meant to read as not current: stale content, disabled
  controls and decoration.
- *The marks along the top of the Timeline's first lane have a key.* A workout, life event,
  trip, change of device, experiment or heart notification is drawn there as a small triangle
  (a bar when it lasts longer than 8 px). On the real export these read as a stray rule. The
  first lane's label now has an "Events" entry with the same triangle and a tooltip that
  lists what is marked. It is shown only when the window has events in it.
- *A body region's words wrap under its name.* The core's label is a whole sentence and
  carries units since V13 ("Resting heart rate, weekly median 52 bpm, 2 bpm below your
  normal"). Beside the name on one line it was cut with an ellipsis, usually just before
  "above" or "below". Every row is now the name with its words on the next line, so measured
  and unmeasured regions share one rhythm and nothing is cut.
- *A vault from a newer Meridian is refused in the core's words alone* (S49 to S52). The
  start-up message shows the core's sentence, offers the demo, and has no "Try again",
  because trying again cannot help until Meridian is updated.
- *One investigation by keyboard alone* (PLAN.md 30, F2 test 3) is a built-page test on the
  real core, `tests/e2e/app-start.e2e.ts`: a sentence on the Week, its evidence, "Open in
  Timeline", a range chosen with Shift and the arrow keys, "Focus every screen", a region
  from the Body list, the evidence behind its value, Escape back to the value, Backspace out
  of the selection. It counts pointer presses on the page and expects none.
- *Known and left for after this version.* In the Body screen the chosen region's panel
  comes before the region list in the tab order, so it is reached with Shift+Tab from the
  list. Each week under the body and each layer is its own tab stop. An arrow key on a chart
  moves one bin, so crossing a long window hour by hour takes zooming out first.

**U64. The release pass, second batch: what a walk through the built page on the real core
showed** (5 Dec 2026, interface; U63 is the first batch)

The built page was walked on the real core in both themes (setup, import, receipt, every
screen, Ask, search) and every picture read. What it showed, and what was done:

- *A panel that closes gives focus back without scrolling the page.* After a change of
  screen the focus is on the screen itself, which starts under the top bar. Ask and the
  import screen gave focus back with a plain `focus()`, so the browser scrolled the screen to
  the top edge and the page jumped 52 px. Both now pass `preventScroll`, as the shared
  focus-return hook of U47 already did. A built-page test opens and closes Ask, search, the
  import screen, the shortcut list and the quick check-in and expects the page not to move.
- *A tooltip follows its element.* The one tooltip kept the words it was shown with. The
  import screen's close button says "Hide. The import keeps running." while an import runs
  and "Close" afterwards, and a pointer resting on it kept the first sentence over a
  finished import. While a tooltip is shown it now watches its element: new words replace
  the old ones, and it leaves when the element leaves the page.
- *Body regions are matched to the core's own metric ids.* The hints in
  `src/ui/atlas/regions.ts` were written before the catalogue existed. "energy" (meant as
  the self-rated energy, `log.energy`) took in `energy.active`, so the Head read "Active
  energy, 594 kcal". "vo2" missed `vo2max`, "steadiness" missed `walk.steadiness`, "stairs"
  missed `stair.up` and `stair.down`, and "water" took in `water.temp`, the temperature of
  the water swum in. The hints now use the catalogue's ids and the log's `log.<key>`
  columns, a hint with a leading "=" covers one metric alone, and a unit test holds each
  region against `catalogue()`. Mood is not on the head: PLAN.md 10.3 names focus, fog and
  energy.
- *The whole body has a place.* Weight, body composition and body temperature belong to no
  region (the last row of the map in PLAN.md 10.3), so the Body screen showed nothing for
  them, even in a week whose headline was weight. While no region is selected the side now
  opens with a "Whole body" panel of those measures, with the same rows, small lines and
  sources as a region's panel. It appears only when the vault has such a measure, and not
  while soreness pins are placed.
- *A metric row writes a small change with the decimals it needs.* A percentage was
  rounded to a whole number, so body fat read "18% ↑ +0%" beside the core's own "17.9%".
  The row keeps one decimal of a percentage, a change that would round to nothing gets one
  or two more decimals, and one that still rounds to nothing reads "about your normal" with
  a level arrow. The numbers are the core's; only the number of decimals is chosen here.
- *The schedule step shows the core's warning* when fewer than half the days would count
  (T13), under the sentence that counts them. The key says "Left out after a switch" and the
  sentence names the number of days, so both are right for two days as well as one.
- *Plurals.* "1 snapshot kept" in Settings and "1 sample" on a fact.
- *The receipt's first tile says "New entries".* It sums every new item of an import, and
  those are records and also workouts, daily activity summaries and blood-pressure
  readings, so "First import: 99,217 records" stood beside "98,770 records scanned". The
  core's headline lists each kind from S53; the tile and the review group are now labelled
  for what they count.

**U65. The release pass, third batch: the Body lists the day table's columns, and the raw
sleep intervals are not a Timeline lane** (5 Dec 2026, interface)

A second walk of the built page on the real core looked inside each Body panel and each
Timeline lens. The preview's core lists the columns it works out (time asleep, sleep onset,
overnight HRV) among its recorded metrics; the real core listed them only as columns of the
day table, and the Body and the Timeline had been built on the list of metrics. So on the
real core the Head showed "Mindful minutes" and the raw "Sleep" intervals, both without a
summary, over the line "The daily values could not be loaded: Unknown day-table column
sleep", and the Timeline drew the raw intervals as a lane of a few minutes a day.

- *The Body lists day-table columns.* `bodyMeasures` (in `views/body/region-state.ts`)
  starts from `query.dayColumns()`, which is what `evidence.metricStates` summarises and what
  `query.days` can be asked for, and takes who supplied a column and how many days have it
  from `query.metrics()`: the metric of the same id, or else the one the column is worked
  out from ("sleep.asleep" from "sleep", "hr.sleep" from "hr", "hrv.night" from
  "hrv.sdnn"). A column with no such metric claims no source. Columns about the recording
  itself (`cov.*`, `mix.*`, a count of readings) are not measures of the body and are left
  out. A recorded metric with no day column, the raw sleep intervals, is not listed.
- *Rows with a week summary come first.* The core writes a week fact for 22 columns
  (`WEEK_FACTS`), so most columns of a region have daily values and no summary: 11 of 15 on
  the head, 21 of 24 on a leg. Rows with a summary lead, in the core's order. Up to three
  without one follow in the list; more are folded under "N more without a summary this
  week", each still with its small line of days. A panel with no summary at all shows every
  row. The fold is a plain `details`, as on What if?.
- *A row is a button only when it leads somewhere.* A row with a fact opens the evidence;
  a row without one opens its lane on the Timeline, when the core lists the column as a
  metric with a series; otherwise it is plain text beside its small line.
- *Values are written as the core's sentences write them.* A share of a whole arrives as a
  bare ratio (sleep efficiency 0.92, unit "none") and is written "92%", its change in
  points ("+1 point"). A breathing rate keeps its decimal and its own unit ("14.5
  breaths/min"): the canonical unit is the pulse's, and "15 bpm" read as one. A change gets
  one decimal more than its value has and no more, so overnight HRV of "49 ms" is "about
  your normal", not "−0.03 ms" (this narrows the rule of U64).
- *The raw sleep intervals are not a lane.* Their series counts intervals (the core
  confirmed this is by design), so `laneMetrics` leaves the metric "sleep" out of every lens,
  out of the lanes that can be added and out of a lane list kept from before. Chosen on
  another screen, it leads with the stages lane, which is how the intervals are drawn. The
  Sleep lens opens with the stages lane when the vault has nights, not whenever it has any
  record.

The core thread's part (its pull request 87): the day columns for sleep, overnight HRV,
heart rate asleep, overnight breathing and oxygen, and workouts are also metrics on the real
core, with day and week series and a usual range, so the Timeline's Time asleep lane works
there with no further change here.

**U66. Evidence lists what was recorded, and writes a day's totals as the core counts
them** (5 Dec 2026, interface)

With the day columns listed as metrics (the core's pull request 87), `query.metrics()` on the
real core returns 76 entries: 61 recorded kinds and 15 worked out by the day table. The
Evidence screen had been built on that list, so its Inventory tab said "76" beside the
import's "61 kinds", and Coverage and Duplicates offered Time asleep and its siblings, for
which the core answers `coverage`, `resolution` and `raw` with "Unknown metric".

- *Evidence reads recorded metrics only.* `recordedMetrics` (in
  `views/evidence/evidence-rules.ts`) keeps a metric that has a level finer than a day. A
  day-table metric has day and week levels only, in both cores, so no list of ids is kept
  here. Inventory, Coverage, Sources and Duplicates all read that one list. The Timeline and
  the Body still read every metric: a worked-out column is something to look at, and not
  something that was recorded.
- *A day's total is written as the core counted it.* `query.resolution()` gives an amount in
  the metric's unit only for a cumulative metric (steps, energy). For every other kind its
  totals count samples, and its rule sentence ends "Totals here count samples." The
  Duplicates section wrote them with the metric's unit, so a night read "Sleep · 29 min".
  `totalsCountSamples` now decides, and the row reads "29 samples", under a caption that
  says what was counted.
- *A source with no records has no dates.* A source named only on workouts has a record
  count of zero and no first or last day, and was dated "1 Jan 1970 to 1 Jan 1970". It now
  reads "No records. It is named only on other entries, such as workouts."
- *A source's rank is written in words.* "Number 7 choice" reads "seventh choice"; words to
  tenth, then figures.
- *A ratio lane reads as a percentage.* Sleep efficiency arrives as a ratio with the display
  unit "%" (unit "none"), and its lane's axis and readout showed "0.9" on every tick.
  `laneFormat` (in `views/timeline/timeline-rules.ts`) writes such a lane as a percentage,
  with a decimal only when the value has one. This is the Timeline's side of the rule U65
  set for the Body's rows.

Left as it is for the Saturday version: at the Day zoom a day-table lane has one value for
the day, so it draws one wide bar or a line between two days. Reported to the core thread,
whose files they are: the Ask answer's button that reads "Open 2026-W32"
(`src/evidence/states.ts`), and the label "HK data type sleep duration goal" for an Apple
type the catalogue does not know.

**U67. The release pass, fourth batch: every screen at the window's smallest size** (5 Dec
2026, interface)

The Mac window opens at 1440 by 900 and cannot be made smaller than 1100 by 720 (PLAN.md,
the window's options). Every screen had been read at 1440 by 900 and at phone width, and
not at the size between them that the window can really take. This batch took 34 pictures
of the preview at 1100 by 720: the eight screens in full, the seven Evidence sections, a
region panel, a running trial, a readout, three steps of designing a trial, the six steps
of setup, and the panels that open over a screen (evidence drawer, Ask, search, import,
receipt, shortcuts, quick check-in). Nothing overflowed, nothing scrolled sideways and the
page reported no errors. Four things read badly and were changed:

- *The Evidence inventory beside its dictionary entry.* The list is about 570 px wide
  there, and a row cut both the metric's name ("Walking and running di…") and its dates
  ("23 May 2025 to 30 No…"). The list is now a size container: under 660 px a row leaves
  the dates out, since the entry beside it gives them in full, and the name takes the room.
  The unit column has a fixed width, so a long unit ("mL/kg/min") no longer pushes one
  row's marks out of line with the others.
- *Apple's record type breaks between its words.* "HKQuantityTypeIdentifierStepCount" was
  broken wherever the panel ended ("…StepCou" / "nt"). It may now break before a capital;
  the text itself is unchanged, so it copies as one word.
- *A block's times on the What if? calendar are joined by a dash.* "11:15 pm to 7:15 am"
  was six pixels wider than a day's column at this size and lost its end to an ellipsis.
  The drawn label reads "11:15 pm–7:15 am", as the format module already writes a span of
  clock times; the line a screen reader hears still says "to". The very longest pair
  ("10:45 pm–10:15 am") can still lose a few pixels at exactly the smallest width.
- *The schedule's key keeps "3 · 3" on one line.* Beside the calendar of a trial's days the
  sample of the per-weekday counts wrapped under itself.

**U68. The release pass, fifth batch: a value that belongs to a whole day, and a reading
taken now and then** (5 Dec 2026, interface)

The walk of the real engine at the window's smallest size (U67) was read picture by
picture, and the Timeline's Day zoom was walked again on the real engine with the browser
in the zone the export was recorded in. What the pictures showed, and what was decided:

- *A whole-bin value is drawn flat across its bin once a bin is wide.* A night's time
  asleep, sleep onset or efficiency is one value for its day (D18). At the Day zoom the
  lane drew a line from one noon to the next, a slope across a day that has one value, and
  a bar seven tenths of the day wide that ended at clock times that mean nothing. The
  `line`, `bars` and `band` layers take `whole`: with fewer than four bins on screen
  (`flatAcrossBins`, `WHOLE_BIN_LIMIT`) a line is one flat stroke a bin, from the bin's
  start to its end in the line's own maturity style, its usual range steps at the same
  boundaries, and a whole bin's bar keeps a gap of at most 40 px (`barGap`,
  `WHOLE_BAR_GAP`). Nothing joins one bin's stroke to the next: a night's value does not
  turn into the next night's at midnight, and with exactly one day on screen a riser at
  each edge of the plot read as a frame. From four bins up nothing changes: the Week zoom
  (seven days) keeps its line through the middles of the days. A
  Timeline lane sets `whole` when its bins are a day or longer. The mark is opt-in, so no
  other chart changes. Hiding the lane or its band at the Day zoom was the alternative; a
  flat step says the true thing (Thursday's value, all Thursday) and keeps the lane where
  the eye expects it.
- *A value with no neighbour is a dot large enough to see.* HRV, blood oxygen, breathing
  rate and wrist temperature are recorded a few times a day or once a night; in
  five-minute bins every one of them is alone, and each was a 1.5 px dot. The radius now
  grows with the room between bins, from 1.5 px to 2.5 px (`singleRadius`); two such dots
  are always at least two bins apart, so they cannot overlap. A sparkline does the same on
  its own scale, 0.75 to 1.25 px (`sparkDotRadius`). The painter's clip reaches 3 px past
  the baseline, so a dot or a line at the lowest value on the axis is whole.
- *An axis never writes the same number twice.* A resting heart rate of 57 and 58 on a
  short lane was ticked at 57, 57.5 and 58 and read "57, 58, 58". `distinctTicks` coarsens
  the step until every label differs.
- *An empty lane says so.* A lane with nothing to fit an axis to wrote "0.0, 0.5, 1.0"
  beside an empty plot. An unfitted axis now has no numbers, and a lane whose slice covers
  the screen and holds no sample there reads "Nothing recorded in this stretch"
  (`nothingOnScreen`). A slice that does not reach both ends of the screen answers false:
  it may still be loading.
- *Days without a value are hatched only where most days have one.* A weigh-in twice a
  week left five days in seven hatched as missing, on the Week card and on the Timeline's
  Weight and Body fat lanes, and the hatching covered the chart. In day and week bins a
  missing bin is hatched only when at least half the bins hold a value
  (`marksMissingDays`, `hatchesGaps`). Bins finer than a day keep `isSparse`.
- *The trial designer's precision table heads its width column "Range width".* It read
  "Usual range", which everywhere else means your normal band.

Not a fault, but a trap for the next walk: the real core cuts each day at midnight in the
zone you were in (D5), and a new vault takes the browser's zone as its display zone. A
headless browser is in UTC and the synthetic exports are recorded in Sydney, so a walk
that does not set `process.env.TZ = "Australia/Sydney"` before the browser starts shows a
night in the afternoon, day bins that change at 2 pm, and a What if? screen whose usual
week is empty because every week counts as travel. Each of those is the app working as
designed for someone whose Mac is in another zone than their records.

**U69. The release pass, sixth batch: the built page on a real export** (5 Dec 2026,
interface)

The built page was walked on the real core with the owner's own export (the release check
W15 lists), in the cloud, with the browser in the zone the export was recorded in (U68):
every screen at 1440 by 900. The pictures stay outside the repository with the export, and
nothing read from them is written here; every example below uses invented values. A real
export has shapes the synthetic ones lack: a watch that reads the pulse every five to ten
minutes between workouts, nights that run from the small hours to mid-morning, a weekly
median that ends in a half, an app that names itself by a dotted identifier, and a source
with a single record. What those showed, and what was decided:

- *A zoom button keeps the week in the top bar whole, and shows whole days.* A preset kept
  the same fraction of the window under its middle and nothing else, so after "All" the
  Month button ended in the middle of the chosen week, and every window started at whatever
  minute the last one had ("Wed 25 Nov, 11:56 pm to Thu 26 Nov, 11:56 pm", with a sliver of
  a bar at each edge of a lane). `spanRange` now takes the week to keep and the display
  zone's days. While the top bar's week is on screen and no needle is set, the new window
  is placed so that the week stays inside it whenever it fits. A window of days starts and
  ends at midnight in the display zone, clock changes included (a 23-hour Sunday is still
  one day). "Day" shows the day under the needle, or the middle day of the week.
- *The Timeline's title names days and nothing else.* "Thu 26 Nov 2026", "23 Nov to 29 Nov
  2026" (`windowTitle`). The long form with two clock times wrapped the lens tabs under it
  and moved the zoom buttons 40 px down between one press and the next. Clock times are
  said in the line under the title, and only for a window shorter than a day and a half
  that does not start and end at midnight (`windowClock`).
- *A line crosses up to ten minutes without a reading.* This refines G2 ("a line is never
  drawn across missing data") for the finest bins only. Between workouts a watch reads the
  pulse every five to ten minutes, so in five-minute bins every second or third bin is
  empty, and the heart-rate lane at the Day zoom was dots and dashes with a hatch stripe
  between them: the chart said "missing" about the device's own rhythm. A line through the
  middles of its bins now crosses at most two empty five-minute bins (`bridgeBins`,
  `BRIDGE_SECONDS`, `MAX_BRIDGE`), and hatching starts at the third. Bins longer than ten
  minutes bridge nothing, so G2 stands as written for hours, days and weeks; an exact total
  and a whole-bin value (U68) are never bridged. The coverage ribbon under the lane still
  shows the true fraction of each bin.
- *An axis has a second number wherever one fits.* A resting heart rate between 71 and 89
  was ticked at 80 alone. Where the wanted number of ticks leaves fewer than two,
  `distinctTicks` looks for a finer step that gives at least two different labels and thins
  it evenly.
- *The change in a Body row is the written value minus the written usual one* (the core's
  V15, decided from the same picture). A median of 76.5 against a usual 84 reads "77 bpm",
  and the change beside it is "−7 bpm", as on the Week card and in the region's line; the
  row had "−7.5 bpm" and the card "−8". `changeWords` takes the usual value and rounds as
  the value is written. Two numbers written alike ("57 bpm" for 57.3 against 56.7) get one
  decimal more ("+0.6 bpm"), never a whole step they do not show. Where the written
  difference is more than a step from the core's own change, the change was not counted as
  value minus usual (a clock time across midnight) and the core's number stands. A row
  whose arrow points up or down and whose change rounds to nothing says "about your
  normal".
- *A breathing rate is in breaths a minute wherever the interface writes a unit.* It is
  counted a minute, as a pulse is, and read "bpm" beside its Timeline lane, under the
  pointer there, and in the Evidence inventory. `metricUnitLabel` and `metricFormat`
  (`src/ui/format`) tell it by its family. A chart's `format` may now carry a bare form for
  axis ticks and a form for a low and a high (`ValueFormat`), so the lane reads "14.5
  breaths/min" under the pointer, "14.0–15.0 breaths/min" for its usual range and "14.0" on
  its axis. Left for after v1: the trial readout would still write "bpm" for a breathing
  outcome.
- *A block's times fit a day's column at every window size.* Two times in the same half
  of the day say it once ("3:15–10:15 am", `formatClockSpan`): a late sleeper's night is
  all morning, and "3:15 am–10:15 am" lost its end to an ellipsis. A block of three hours
  or more may put its times on two lines, broken at the dash and nowhere else. Measured: a
  column leaves the label 98 px at 1100 by 720, 89 px at 1440 by 900 and 69 px at 1280 by
  800, where the answers sit beside the calendar, and "11:15 pm–7:15 am" needs 94 px. U67
  had measured the smallest window only.
- *Small wording.* A source with one record has "1 record". A source that names itself by
  a dotted identifier breaks after a dot, not inside a word (`nameParts`).
- *The keyboard-only investigation waited for the wrong thing.* Its second step failed now
  and then in a whole run. The drawer's "Open in Timeline" button is on the page from the
  start and cannot be used until the fact has been read; the test waited for the button,
  not for it to be usable. Tab skips a disabled button, leaves the drawer after its last
  one (the drawer is not modal, by design) and goes round the page behind. The test now
  waits as a person would, and a failed walk lists what focus passed. The fifth step failed
  once the same way and its cause is not confirmed; its limit is doubled so the list can
  say where focus went. *Corrected in U70:* the wait was not the whole cause. The button
  could stay unusable for good, which was a fault in the app.

Seen and left as they are: the usual range of a metric recorded now and then is drawn as
separate blocks, one for each day that has one; a resting heart rate in hourly bins is one
dot a day; and a Body row writes a distance to two decimals of a kilometre where the core's
words write one, so those two can differ in the last digit.

How the walk is done, for the next release: a temporary file beside the built-page tests
opens the page as they do, skips setup, sends the export to the app's own file input and
takes a full-page picture of each screen, writing them to a folder outside the repository.
It sets `process.env.TZ` first (U68) and is deleted after each run. About 19 seconds to
import 1.1 million records in a headless browser, and two to three minutes in all.

**U70. The release pass, seventh batch: the real export in daylight and at the smallest
window** (5 Dec 2026, interface)

After U69 was merged, the walk of the built page on the owner's export was repeated twice:
every screen in the daylight theme at 1440 by 900, and every screen at 1100 by 720, 27
pictures each, kept outside the repository as before. No label was cut, nothing scrolled
sideways and the page reported no errors, except for two things the pictures showed:

- *The inventory's unit column holds "breaths/min".* U67 gave the column a fixed 64 px
  beside the dictionary entry, sized for "mL/kg/min"; U69's unit for a breathing rate is
  68 px wide and read "breaths/…". The column is 70 px. The walk's own check for cut text
  did not look at that column, and now does.
- *A first and a last day that are the same are written once.* A source with one weigh-in
  read "8 Jan 2026 to 8 Jan 2026" (`daySpanWords`, used for a source and for a metric in
  the inventory).
- *A claim pressed in its first moment opened an empty drawer, and it stayed empty.* This
  is the real cause of the keyboard-only test failing now and then, and U69's account of it
  was incomplete. With U69's wait in place the test failed again in a whole run: the "Open
  in Timeline" button never became usable in 30 seconds. The Week shows the briefing as
  soon as it is read and reads the facts it cites a moment later. A claim's title opened
  the evidence for "the first cited fact that has been read", so a title pressed before the
  facts arrived opened the drawer with no fact and no receipt: the heading "Evidence", "This
  claim has no receipt", and a Timeline button that could never be used, until the drawer
  was closed and opened again. A person who presses Enter on the first claim as the screen
  appears gets the same. Shown directly on the preview: a press in the same instant the
  title is added to the page gave the empty drawer every time before the change and the
  full one after it. A claim now names its fact by the id the briefing cites, and the drawer
  reads the fact and its receipt itself, as a citation chip already did (`claimEvidence` in
  `src/app/evidence/text.ts`, with unit tests). The test's wait for a usable button stays:
  the button is still unusable until the fact has been read.

**U71. The release pass, eighth batch: pressing through the real export, and a breathing
rate in a trial** (5 Dec 2026, interface)

After U70 the built page on the owner's export was pressed, not only looked at. Every claim
and every citation chip on the Week opened its evidence. Every body region was chosen and
every row that leads to evidence opened it. Search was asked four words, a range was chosen
on the Timeline by keyboard, the trial designer was taken through its seven steps for six
kinds of outcome without locking one, and Ask and the quick check-in were opened by their
keys. After each press the page's text was scanned for what should never reach a person
("undefined", "NaN", "null", "Infinity", "Invalid Date", "[object", a signed zero, "of 0"),
for anything still loading, for anything the page said had gone wrong and for cut text. The
scan found nothing and the page reported no errors. A fact whose unit is not its metric's (a
count of nights, for a sleep metric) has no chart in the drawer, by design: the empty
section is hidden.

One fault, seen in the designer's pictures:

- *A trial about a breathing rate wrote "bpm".* The designer, the readout and the repeats
  wrote an outcome's numbers from its canonical unit alone, and a breathing rate shares
  "count/min" with a heart rate. The sizes to pick read "1 bpm" and the precision table
  "Within 1 bpm", directly above the core's own sentences, which say "breaths a minute".
  U69 fixed the same thing on the Timeline and in Evidence and left this one noted. An
  outcome now has a written unit (`WrittenUnit`, `writtenUnit(unit, family)` in
  `experiments-rules.ts`): its canonical unit, or "breaths/min" for a count a minute in the
  breathing family. The list of outcomes, the outcome the core has checked
  (`namedOutcome`), a readout (`readoutUnit`) and a watched measure (`unitOfColumn`) take
  the family from the day table's own list of columns, so the functions that write a
  number (`amountText`, `differenceText`, `intervalText`, `valueText`, `unitWords`) still
  take one unit and nothing else.
- *How a breathing rate is written in a trial.* With one decimal everywhere ("1.0
  breaths/min", "+0.4 breaths/min"), as the core's sentences and the Timeline write it. The
  sizes to pick from are 0.5, 1, 1.5 and 2: a night's breathing rate moves by fractions of
  a breath, a pulse by whole beats.
- *The word after the field.* For a heart rate it read "a minute", which was neutral
  because the unit could mean either. It reads "beats a minute", and "breaths a minute" for
  a breathing rate.
- *Rejected: "breaths/min" as a canonical unit.* The canonical units are the core's
  contract and its stored values are right. Only the writing differed.

Checked on the preview with an overnight breathing rate as the outcome, in the night theme
at 1440 by 900 and in daylight at 1100 by 720: the outcome, difference, precision, schedule
and lock steps, with nothing cut. And a readout with a breathing rate among its watched
measures, beside a heart rate that still reads "bpm".

The pressing walk is the walk of U69 with one change: each part is wrapped, so a control
that is not found is reported and the walk goes on. About four minutes.

**U72. The release pass, ninth batch: doing things on the real export, an example question a
new vault cannot answer, and a week of an earlier year** (5 Dec 2026, interface)

After U71 the built page on the owner's export was used, not only pressed: nine questions
were asked of the engine on this Mac, a quick check-in was logged and found in the Log, the
week was stepped back sixty times on the Week, the Body and the Timeline, a trial was locked
and its calendar and plan read, a block of a What if? plan was moved by keyboard and Evidence
was searched. The same scan of the page's text ran after each step and found nothing, and the
page reported no errors. Four findings were the core's (how the engine on this Mac words an
answer) and are in its entry V16. Two were the interface's:

- *Ask offered a question a new vault cannot answer.* The four examples in an empty Ask
  panel were fixed, and the fourth was "Was my afternoon fog different this week?". Afternoon
  fog is a rating the person logs, so a vault made from a first export does not hold it, and
  the first thing a new person might press answered that it could not be answered. The
  examples are now chosen from the day table's own list of columns (`askExamples` in
  `src/app/ask/examples.ts`, with unit tests): the fog question where the vault holds that
  rating, and "Were my steps different this week?" where it does not. Every export has steps.
  The first three are the same either way, so the panel does not reshuffle on the day a
  rating is first logged.
- *A week of an earlier year did not say its year.* Stepping back from "Week 48 · 23–29 Nov"
  a person passes "Week 1 · 29 Dec–4 Jan" and arrives at "Week 52 · 22–28 Dec", which reads
  as three weeks ahead. The top bar, the eyebrow of the Week and of the Body, and the names
  of the Body's week strip now write a week beside the newest week the vault holds
  (`formatWeek(week, { beside })`, `latestWeek` in `src/app/selection.ts`): "Week 52, 2025 ·
  22–28 Dec" when the two are of different years, and no year otherwise.
- *Why beside the newest week and not beside today.* The newest week is the vault's own
  fact, so a vault opened a year after its last import reads the same as it did then, and a
  test does not depend on the clock. It is also the week the "Latest" button returns to.
- *Why not the year on every week.* The label is read on every screen and the year is the
  same for months at a time. It is said when it is news.
- *Left as they are.* The palette's list of recent weeks shows each week's id ("2025-W52")
  beside its label, and a What if? plan is for a week ahead, so neither needs the year.

Checked by a walk of the built page on the owner's export at 1440 by 900 and 1100 by 720:
the empty Ask panel offers the steps question, the label, the eyebrows and the strip say the
year from the first week of the earlier year back, nothing in the top bar is cut or overlaps
at either size, and "Latest" returns to a label without a year.

**U73. The Medications screens: a record kept by hand** (5 Dec 2026, interface)

Devesh asked for a medication tracker, then said how he will use it: "Apple doesn't export.
I'll log manually in this only." Apple Health's export carries no medication log, so every
dose is entered in Meridian. The data side is the core's (Rx1 to Rx5, `contracts/medications.ts`);
this entry is what the screens do with it. `src/app/views/meds/`, destination "Medications",
key 0, in the tools group after the Log.

- *One press for the common case.* Today's scheduled times are a list in time order with a
  line for now. An open time has "Taken" and "Skipped". "Taken" records the dose at this
  moment while the scheduled time is within three hours either way (the window in which the
  core lets a dose fill that time), and at the scheduled time once it is further past, with
  a tooltip and an announcement that say which. A time more than three hours ahead has no
  "Taken" yet, and "Skipped" waits until the time has come (`slotActions`). "…" opens the
  form for any other moment. A medicine taken as needed is a button under the list: one
  press, a dose now.
- *The form is for everything else.* Medicine, taken or skipped, day, time, how many
  (optional, in the form's own unit: tablets, puffs, ml) and a note. The pencil on a dose
  opens the same form to change or remove it: a dose is a log entry, so a change is a new
  version and "Remove" withdraws it. A future time is refused in a sentence before the core
  is asked.
- *A second dose close to another asks first.* The core returns the nearby dose instead of
  writing (`near`). The form then asks "A dose of … is already logged at …. Is this a
  second dose?" with "Save as a second dose" and "Keep the one dose". A one-press dose that
  meets this opens the form with the question, and writes nothing until answered.
- *Nothing is counted on the screen.* The day's counts, each medicine's "20 of 22 taken" and
  every mark in the history are the core's answer to `days`, asked once for the day and once
  for each medicine over the weeks shown. The rules only choose words and order
  (`meds-rules.ts`, no DOM).
- *"Not logged", never "missed".* A scheduled time with nothing written down is drawn as an
  empty broken ring and called "not logged": the app knows that nothing was recorded, not
  that nothing was taken. No streaks, no scores, no colour for good or bad, no advice. The
  foot of the screen says it is a personal record and not a medical device.
- *The history is whole weeks.* Four or twelve weeks, Monday to Sunday, ending with this
  week, one row for each medicine and one mark for each scheduled time, a diamond for a dose
  outside a schedule. A day is a button that shows that day in the day card. A medicine that
  is no longer taken keeps its row, set back, while the weeks shown still hold a time or a
  dose of it: what was taken is the record whether or not it is still taken. When the grid
  is wider than its card (a phone, twelve weeks in a small window) it scrolls sideways from
  the newest days and the names stay in place.
- *Apple Health is not mentioned while it gives nothing.* With no dose from an export, the
  screen has no source marks, no Apple Health card and no linking field: one line at the
  foot says the export carries no medication log. The core still reads and pairs Health
  doses, so one thin path stays for a vault that ever holds them: a dose with a record there
  gets a quiet mark ("From Apple Health", or "Also in Apple Health · counted once") and no
  pencil when it is only there, the names an export held get a card with "Link to…" and "Add
  as new", and the medicine form gets its "In Apple Health" field. The panel for pairing two
  records by hand, or parting a pair, is not built: no vault has a pair to correct. The
  preview is manual by default; `?health` shows the thin path and `?nomeds` an empty list.
- *Doses stay off the Log.* The Log's lists leave doses out (the core's default), so the
  journal is not filled with "taken" lines. The Log's words for a dose entry, should one
  reach a list, say what happened and how many, and it is not changed from there.
- *From anywhere.* The quick check-in (N) lists the scheduled doses open right now, at most
  three, each with a button that says the time it records ("Taken now", "Taken at 8:00 am").
  Search has "Log a dose of …" for each medicine, in a group of its own so the list shown
  before anything is typed does not grow with the medicine list.
- *Left for later.* A reminder at a scheduled time (the core thread's menu bar work), a
  dose from the Week screen, and the pairing panel above.

Found while testing and passed to the core thread: a medicine stopped during a day kept
that day's later times, and a medicine added in the afternoon showed that morning's time as
not logged. The core changed both the same day (Rx6): each scheduled time belongs to the
medicine as it was at that moment. The screens draw whatever `days` says, so nothing changed
here; the tests now state the new rule (a medicine added at 2:00 pm has no "not logged"
time that morning), and the real-core test logs its dose through the form, so it holds at
any time of day.

Where the name column of the history is narrow (a window under 1,240 px, or twelve weeks),
"no longer taken" takes a line of its own under the count. On one line it was cut to
"no lo…".

Checks: type check clean; `tests/ui/meds.test.ts` 47 tests; the unit suite 1,624 passed and
the browser suite 149 passed on this branch before Rx6 arrived, and after it the type check,
the Medications unit tests, `tests/e2e/meds`, `tests/e2e/app-start` and `tests/e2e/a11y`
(111 tests) passed again.

**U74. What if? part 2, first of four: a card that finds a change** (5 Dec 2026, interface)

The planner can search for a plan as well as check one (NOTES L7 to L9): the smallest change
that reaches a goal, where the time for something new would come from, and the weeks that
trade one thing for another. This entry is the card that asks those three questions and
shows the answers: `views/whatif/Change.tsx`, with its words in `change-rules.ts` (no DOM)
and what was asked in `change-state.ts`. FEATURES A60, A55 and A56.

- *One card under the calendar, three tools.* "Smallest change", "Fit something in" and
  "Trade-offs" share a card below the week, because most answers move the evening and the
  night, which are the rows right above it. The row that adds blocks has a "Find a change"
  button that brings the card into view and puts the keyboard on its first choice. At wide
  sizes the smallest-change tool is two columns, so the answer and the calendar's outlines
  are seen together.
- *An answer is shown, never applied.* A proposed plan is drawn on the calendar as bright
  outlines where the blocks would be, with the blocks that would go set back. Nothing in
  the plan changes until "Make this change", "Add it here" or "Use this week" is pressed.
  That is one step: Undo, or the "Undo" beside the sentence that says what was taken,
  brings the earlier plan back. A proposal belongs to the plan it was worked out for, so it
  is no longer outlined once the plan is edited, and what was asked is put away after a
  change is taken so the same question is not asked of the new plan unprompted.
- *The planner's blocks become the person's.* A block the planner adds comes back with its
  own id ("added"). When a change is taken those blocks get ids the way a block added by
  hand does and count as the person's, so they drag, lock and save like any other.
- *The smallest change.* A goal is an amount in steps of 15 minutes (15 minutes to 10
  hours) of more sleep opportunity (going to bed earlier or getting up later), a more open
  evening, or more or less of a kind of block. The answer is a table of the blocks that
  change (block, now, would be, change), how many blocks are added, moved or changed, and
  the planner's sentence on whether it is the smallest possible or the best found with the
  gap to a bound. Changes that cost exactly the same are stepped through one at a time,
  each outlined in turn; when the planner lists fewer than it counted, the card says so. A
  night is named by both its days ("Sun night, to Mon"), since the planner dates a night by
  the morning it ends on.
- *A goal nothing reaches.* The card says so in the planner's words, then lists how far
  each night or day could change and what stops it. Nothing is outlined.
- *Fit something in.* A kind, a length (up to 4 hours) and a day. The answer is three
  cards, one for each place the time could come from: leisure, open time, that night. Each
  shows where the block would go and the planner's own three sums (leisure, free time,
  sleep opportunity), with the sum that changes marked. Resting the pointer or the keyboard
  on a card outlines that choice. A place that cannot give the time says why and offers
  nothing. The tests pin the order of the planner's sentences, so a change there fails
  loudly instead of mislabelling a sum.
- *"Leisure" and "free time" are two things.* The block kind that was labelled "Free time"
  is now "Leisure": planned time off. "Free time" keeps one meaning, the hours no block
  covers, which is how the planner's sums use it.
- *Trade-offs.* Chips choose what a week is weighed on (at least two stay on). The chart
  sets two of them against each other as changes from the plan as it is, which is a ring at
  the origin. Up to eight weeks picked by the planner are lettered dots, and every other
  week it found that no week beats is a small unlettered dot, so the shape of the trade is
  visible without eight hundred labels. Either axis can show any counted thing; choosing
  what the other axis shows swaps them. The list beside the chart says each lettered week
  in words; choosing one, in the list or on the chart, outlines it and opens its changes
  block by block under both. The chart's caption says how many weeks were found and whether
  the search covered every combination.
- *Phone width.* The tool switch takes the card's full width so no name is cut, the ask
  rows stack, and the table of changes becomes a list with each cell labelled.
- *Found on the way: the top bar on a phone with an empty vault.* "No data yet" pushed the
  search button off the screen at 400 px. Beside the week stepper, a chip that has an icon
  now shows the icon alone at phone width; its words are still read out.

Not built yet, in this order: two weeks side by side (A52), saving a plan for the week and
setting it against what happened (A59, A13), and starting a plan from a calendar file (X3).

Found by the whole browser suite: the Medications quick check-in test read the list in the
same instant the "Logged" words appeared, and failed once when the machine was busy, because
the list is read again from the core a moment later. The test now waits for the row to
leave. The screen was right.

Checks: type check clean. The whole unit suite passed on this branch (1,677 tests) before
the planner wording (L15) and the trend lines (K5) arrived on `part2`; after them the
What if? and planner tests passed again (162). The whole browser suite ran after L15: 165
passed and the one above failed, then passed with its fix; after K5 the Medications and
find-a-change browser tests passed again (15). New tests: `tests/ui/whatif-find.test.ts`
(35), `tests/e2e/whatif-find.e2e.ts` (9), five states in the accessibility check, and the
three tools on the real core in `tests/e2e/app-start.e2e.ts`.

**U75. Trend lines under the body, carried on into the coming weeks** (5 Dec 2026, interface)

Devesh asked for the Body screen to show trend lines that carry on past today, under the
body, "even for weight". The numbers are the core's (`forecasts.trends`, NOTES K5): the days,
the two ends of the fitted line, whether it is a trend at all, the values carried on, the
band around them and the sentences. This entry is the section that draws them:
`views/body/Trends.tsx` (asks and lays out), `Trend.tsx` (draws), `trend-rules.ts` (places
and words, no DOM) and `trend-state.ts`. FEATURES A1.

- *A section under the body, in the body's column.* The Body screen now scrolls. The stage
  gives up 124 px so the section's heading, its span control and the first charts' names
  show before any scrolling, which is what says there is more below. The side panel stays
  where it is while the left column scrolls. Under 1100 px there is one column: the body,
  the trends, then the side. "Hide" folds the section to its heading and gives the stage
  most of that room back. The span and whether the section is open are kept across regions
  and weeks while the app is open, and start again when the vault is switched.
- *One chart for each measure of what is selected.* The whole body while nothing is
  selected (weight, body fat and the like), else the region's measures in the side panel's
  order. The measures the side panel folds away, because the week has no summary for them,
  wait behind "Show N more" and are only asked for then: the head has seventeen measures,
  and seventeen charts at once is a wall. What is shown is asked for in one call.
- *Three spans: 3 months, 6 months, 1 year,* carried on 4, 8 and 12 weeks. Nothing shorter
  is offered, because the core never carries a line on from fewer than eight weeks, nor
  further than a third of the span, so a shorter span would never show what was asked for.
- *Dots, and no line between the days.* Each day with a value is a dot. The only lines are
  the core's trend and what it carries on. The first draft joined days that follow one
  another, and the zigzag was all the eye saw. Many days close together are drawn fainter,
  so the cloud is darkest where most days fall; a few days get larger dots.
- *How a line is drawn says what the core's verdict was.* A clear trend is solid, in the
  measure's colour; it continues dotted inside a band of the same colour and ends in a ring
  with its value written beside it. Where no trend is clear, the fitted line is thin, broken
  and grey, and where the core carries the usual value on instead, a grey hairline at that
  value continues dotted inside a grey band. Where nothing is carried on, the chart ends at
  the last recorded day. The weeks that have not happened yet are shaded and begin at a
  dashed mark.
- *The words are the core's.* The word beside a chart's name (Rising, Falling, Level, No
  clear trend; Later and Earlier for a time of day) is read from the core's verdict and the
  two ends of its line. No rate is worked out or formatted on the screen. The sentences
  under the chart are the core's `lines` as given; they carry the reason when there is no
  line or nothing is carried on. The picture is hidden from a screen reader, because the
  sentences say the same thing.
- *Too few days for a line.* The core draws no line through fewer than 8 days in 4 different
  weeks, which is what weight looks like in a vault with only a few weigh-ins. The chart
  then shows the days as larger dots joined in order by a thin line, with a sentence of the
  interface's own under the core's: "The thin line only joins the days that were recorded.
  It is not a trend." Where a longer span exists, "Look over 6 months" (or 1 year) changes
  the span for every chart. The scale is written more finely when whole numbers cannot tell
  its places apart, and not when every value is the same.
- *A past week.* Days recorded after the week on screen are hollow dots beyond the mark:
  what happened next, beside what would have been carried on.
- *Dates under a chart.* The first day, the day the span ends and the last day carried on,
  without weekdays. A span that began in an earlier year says the year once, at its start.
  The middle date moves to the left of its mark when the last date is close, and is left
  out when the two would touch; the sentences name that day too.

Checks: type check clean; `npm test` 1,722 passed (116 files; 27 of them the chart's rules in
`tests/ui/body-trend.test.ts`); `npm run e2e` 182 passed (9 files: 9 in
`tests/e2e/body-trends.e2e.ts`, 5 new states among the 89 of the accessibility check at both
widths, and the trends on the real core in `app-start`).
