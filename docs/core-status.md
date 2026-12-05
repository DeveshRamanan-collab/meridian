# Core-code status (Opus thread)

Checkpoint written 5 Dec 2026 (about 5:30 AM Sydney) by the Opus thread. Rewrite this file at
each checkpoint; decisions go in NOTES.md.

## What works on main

- **Import and store** (`src/ingest`, `src/store`): zip reader, byte scanner, record identity,
  columnar bucket objects in pack files, snapshot manifests, reconciliation against HEAD with
  change groups, staging for review and atomic publish (NOTES S1 to S19). An import is derived
  and its newest week's facts worked out before it publishes, so progress shows every step and a
  snapshot that cannot be derived is never published (S26); receipts name thin days (D15).
- **Derive** (`src/derive`): sources and priority, resolution of cumulative types the way Health
  does it (a phone record overlapping a watch record is dropped whole, D16),
  sleep sessions, workouts, travel-aware days (the export ends a trip, D12), pyramids with
  coverage against the usual (D11), the day table, the two-tier derived cache (a cached
  snapshot lists metrics in full, S25), the baseline band (D13) and every query in the
  contract's shapes.
- **Evidence** (`src/evidence`): weekly and daily facts with receipts and `reproduce`, the
  shared fact table, the deterministic weekly briefing, metric states, offline Ask answers, and
  the validator for text (NOTES V1 to V5).
- **Statistics engine** (`src/engine`): 15 methods, citable results (S24).
- **Claude, lane R** (`src/ai`): prompt builder, Fable's briefing and Ask with tools, the
  validator on every reply, the Transparency Ledger, and the `sample` bridge from the page into
  the core's worker (NOTES A1 to A5, W11).
- **AI evaluation** (PLAN 28.4, NOTES A6): the generator's `ai-eval` preset plants findings in
  twenty weeks; `src/ai/eval.ts` scores a briefing on six checks and `evalLaneR` runs Fable's
  lane through the contract, scoring the raw reply and what is shown. The deterministic briefing
  and a scripted Claude pass all twenty; a live run needs `sample` on Devesh's Mac.
- **What if? planner, part 1** (`src/planner`, `contracts/planner.ts`, NOTES L1 to L4): the usual
  week from eight comparable weeks, the exact arithmetic (sleep opportunity, free time, conflicts
  with buffers, rules) and saved scenarios, on the mock and the real core.
- **What if? planner, part 2** (NOTES L5, L6): `planner.history` lists each planned night's
  closest recorded nights with what followed and marks nights outside your experience;
  `planner.forecast` shows an 80% interval only for outcomes whose backtest beat the weekday
  median by 10%, and otherwise says what to log and for how long. F3 tests 1 to 6 pass at the
  core on both cores.
- **What if? planner, part 3a** (NOTES L7, L8): `planner.minimumChange` finds the smallest edit
  for a goal (exact with every tie for sleep and weekly totals, beam search with a gap for
  evenings); `planner.substitute` shows where 30 minutes would come from, with the arithmetic.
- **What if? planner, part 3b** (NOTES L9): `planner.frontier` lays out the weeks no other week
  beats on every priority at no more change (lights-out moves, evening workouts and study moved
  into the daytime or dropped), up to 200 listed and 8 shown, the plan as it is first. Equal to
  brute force on a small case; a realistic week takes about 0.4 s with every combination weighed.
- **What if? planner, part 4** (NOTES L10): `planner.saveForWeek` freezes a scenario with its
  arithmetic, the panels as shown and every version stamp, written once; `planner.versusActual`
  gives each day's three tracks (intended, recorded, the saved forecast's error) and never
  recomputes the forecast. Tested with a second import and an acted-out model update. The
  weekly briefing's plan-versus-actual line now comes from the newest plan saved for the week,
  through three cited facts (NOTES L12).
- **Calendar input for What if?** (NOTES L11, X3): calendar files (`src/ingest/ics.ts`: zones,
  weekly and daily repeats, excluded and moved occurrences) and Apple Calendar through one fixed
  `osascript` script (`readCalendar` on the Mac platform) become next week's blocks, sorted by
  rules you edit; titles are left out unless kept. Google Calendar waits for the F7 connectors.
- **Log support** (NOTES S30, V8, P15, P16): the log rules the store, the mock and the Log view
  share (moments, retrospective entries), withdraw and restore, soreness region history with
  nearby sessions, global shortcuts that say why they are off, and reading aloud with `say`.
- **The real core** runs in a worker (`createCore()` in `src/workers/start.ts`) and passes the
  whole contract suite; the mock shares its briefing, states, settings, preview and band code.
- **Mac platform** (`src/platform`): the vault folder through `desktop.fs`, Keychain secrets,
  FileVault check, Meridian's own encrypted volume, backups sealed in AES-256 images with a
  restore list, auto-import from Downloads, notifications, Dock badge, install offer and the
  fixed window options (NOTES P6 to P12). Tested against a stand-in Mac until F0 runs on one.
- **Generator** (`tools/generate`): writes every planned daylight minute now, so the golden
  tests run on the presets as they are (N7), and its answer key matches receipts class by class
  (S28). The **F0 feasibility page** (`spike/f0`) waits for Devesh to run it.
- **F0 on Devesh's Mac** (NOTES P14): almost everything passed. Fallbacks taken: the in-page
  import only (child processes cannot open files in Downloads), and `say` with typed questions
  (no `tts` or `dictation` in the installed window). The offline launch still needs one run.
- **F3 acceptance tests** (`tests/acceptance/f3.test.ts`, PLAN.md 30): 1 to 6 pass on the real
  core on the patterns world, including a shift across the night Sydney's clocks go back and two
  overlapping events from a calendar file. "Verified" waits for the same flows on screen.
- **F1 acceptance tests** (`tests/acceptance/f1.test.ts`, PLAN.md 30): 1 to 10 and 12 pass on
  the real core; 11 passed by hand on Devesh's real export against ten days from his Health app
  (all within 1%, every gap in the inspector; no margin added, NOTES D17). A cancel, a crash
  or a failed publish at any import step leaves the vault as it was, and the next open removes
  what a crash left (S29).
- **Forecasts that earn their place** (`src/forecast`, `contracts/forecast.ts`, NOTES K1 to K4,
  F4): `forecasts.next` gives tomorrow night's sleep onset and time asleep only while a weekly
  backtest beats the weekday median by 10% (else hidden with the reason); a forecast that passed
  and then fails four weeks running is retired until four passing weeks; `forecasts.fan` reaches
  1, 2 and 4 weeks and stops at the first horizon without skill; each published import writes a
  record once, and `forecasts.calibration` scores the shown ones against the advertised 80%.
  The backtest's forecast moved to `src/engine/stats/rolling.ts`. F4 tests 1 to 4 pass on the
  real core (`tests/acceptance/f4.test.ts`).
- **Personal response curves** (A54, `src/engine/stats/loess.ts`, NOTES N15): `response_curve`
  also returns a smooth curve drawn only across the observed range, an 80% band for a single day
  from week-fold conformal residuals, an optional rising or falling constraint, the range and a
  rug of the observed values. F4 test 5 checks it stops at the observed bedtimes. F4's core work
  is done; the panels on screen are the interface thread's.
- **CSV import with column mapping** (B10, `src/ingest/csv.ts`, `src/store/csv-logs.ts`, NOTES
  S32 to S37): `logs.csvInspect`, `csvImport` (with a dry run; re-importing adds nothing),
  `csvMappings` and `csvRemoveMapping`, in both cores. Built by a helper, merged in pull request 73.
- **Personal experiments** (F5, A61 to A69, `src/experiments`, `contracts/experiments.ts`, NOTES
  T1 to T7): refusals, the seeded weekday-paired schedule, the locked protocol and SHA-256
  audit chain, the readout with a randomisation-inference interval and four verdicts, carryover
  rows, adherence with a busy-day warning, the precision preview and replication, in both cores.
  F5's experiment acceptance tests pass on the real core (`tests/acceptance/f5-experiments.test.ts`).
- **Pattern tools in the engine** (pull requests 76 and 77, NOTES N27 to N40): `subgroups`,
  `overlap`, `competing_explanations` and `relationship_map`, with `promotionGate` in
  `src/engine/promotion.ts` (false-discovery control with reproduction on later weeks). Their
  screens are the Lab's, which is not in v1.
- **Release pass for v1** (pull requests 80 to 87 and this one, NOTES S49 to S53, T13, T14,
  V13, V14, D18): the vault format stamp, units on every number in states and offline answers,
  experiment wording (no residue shown as 5e-9, "so far" only while a trial runs, readable dates,
  a warning when few days count), a trial-length preview that counts trials too short to tell,
  the receipt's headline naming records, workouts and daily summaries, nightly and daily values
  from the day table served as Timeline metrics at day and week steps, wrist temperature as the
  reading it is, week-fact kinds from the catalogue, and Ask's week button by number and dates.
  A release candidate built from main is published to the app's artifact.
- **Interface items done by Opus** while the interface thread's allowance was used up: the quick
  check-in's global key and automatic backup after an import (pull request 72, NOTES U42, U43);
  the semantic accessibility pass (pull request 75, NOTES U44 to U47).

## Next, in priority order (v1 release, NOTES W15)

1. v1 ships Saturday 5 Dec 2026, Sydney (FEATURES.md, "v1 release"). Feature merges stop at 6 PM
   Sydney Saturday; then fixes only, the full suite and every browser test on the final main,
   the real-export run of the built page (local test `tests/e2e/zz-real-export.local.e2e.ts`,
   excluded from git, run with `TZ=Australia/Sydney`), `npm run build`, and a republish to the
   app's artifact (https://claude.ai/artifact/SZY3vdSdRoeSAdHArQ3g4Z, the release candidate is
   there now). Devesh installs it and runs the offline launch check.
2. Before the cut-off: only what the interface thread asks for, and fixes from release checks.
   Day-table metrics keep resolutions [86400, 604800] only, in both cores: the Evidence screen
   relies on that to leave them out of coverage, resolution and raw reads.
3. After v1: open and merge `opus/f5-insights` (A73, A76, A80, A90, NOTES I1 to I10), then the
   helper queue in memory (measure, routines, metrics, sleep, mac-tray, f5finish, ecg,
   workspace, and the ones not started). Infer the home zone from the export when the
   browser's zone disagrees with every day (raised by the interface thread).

## Environment lessons

- Three or more parallel helpers use up the five-hour usage window quickly; keep to one or two.
- `gh pr create` fails (no GraphQL); use `gh api repos/DeveshRamanan-collab/meridian/pulls` and
  merge with `gh api -X PUT …/pulls/<n>/merge`. Assign PRs to Devesh; review cannot be requested
  from the PR author.
- Push with `git -c push.negotiate=true push`; never force-push; merge `origin/main` into a branch
  that falls behind.
- A test file that runs past 60 s without reaching the event loop makes vitest report "Timeout
  calling onTaskUpdate" though every test passed; `tests/setup/yield.ts` prevents it. Keep it.
- Before merging a change to the vault, restore or import, run
  `npm run e2e -- tests/e2e/disk-vault tests/e2e/app-start` (the installed-app path).
