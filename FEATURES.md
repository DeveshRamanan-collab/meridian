# Meridian feature ledger

Copied from PLAN.md section 29 at kickoff, with a **State** column. Update the State in the same commit as the code.

States: `Planned`, `In progress`, `Built` (code and unit tests exist), `Verified` (its test passed in the real interface), `Limited` (works with a stated limit), `Deferred`.

Every feature from the brief, its extensions and the first plan, with the milestone that delivers it, the inputs it needs, how it is built, its known limits, and the test that proves it. Copy this into `FEATURES.md` with an added **State** column (Planned, In progress, Built, Verified, Limited, Deferred), and update it in the same commit as the code. Nothing is marked Verified without its test passing in the real interface.

**Feasibility summary.** Every one of the 148 features is feasible in the installed artifact. Six depend on an F0 result, an optional install or an outside tool, and each has a stated fallback: A2 (mesh loading), X1 and X2 (a native companion needs Xcode and an Apple developer account, so they are optional after F8, with Shortcut-based lanes delivering most of the value first), X3 via Apple Calendar (needs macOS Automation consent; Google Calendar and ICS work regardless), X7 via Open-Meteo (needs `curl`; AccuWeather works through the connector), and A100's local model (optional install). None had to be dropped.

Inputs shorthand: **XML** = `export.xml`; **Watch** = Apple Watch data in the export; **GPX**, **ECG**, **FHIR** = the export's attachments; **Log** = Meridian's log store; **Plan** = What if? scenarios; **Cal** = calendar connector or ICS; **CSV** = an imported CSV.

### 29.1 Baseline feature groups (B1–B15)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| B1 | In progress | Import: drag the original ZIP, progress and work remaining, cancel or retry, unsupported files identified, a receipt per import | F1 | ZIP or XML | Lanes A/B (16.3), staged snapshots (16.5), receipt (16.6), Portal (M1); derive and facts run before publishing, receipt names thin days (NOTES S26, D15); cancel during any step, or a crash and restart, leaves the vault as it was (NOTES S29, F1 acceptance test 10) | ZIP64 checked in F0 | Cancel mid-import leaves HEAD unchanged; receipt counts match the fixture manifest |
| B2 | Planned | Inventory: every record type, source, unit, date range and attachment; unknown types kept | F1 | XML | Schema-agnostic scanner; registry with guessed kinds; raw series for unknowns | Labels for unknown types are guesses until you edit them | Fixture with 3 unknown types lists all three and keeps their records |
| B3 | Built | Reliable history: reconcile snapshots, keep equal-valued readings, isolate source overlap, edits and late arrivals, roll back a failed import | F1 | XML | Multiset digests, classification, review, atomic publish (16.5); an interrupted publish is taken back, and the next open removes what a crash left (NOTES S29); F1 acceptance tests 1 to 6 and 10 pass on the real core | Removal versus incomplete export is a judgement; ambiguous cases wait for you | The brief's milestone 1 list (section 30) |
| B4 | In progress | Time and units: raw timestamps, offsets and units kept; Sydney or chosen zone; SI or preferred units; week start; overnight sleep rule | F1 | XML | Section 18; F1 acceptance tests 7 (23- and 25-hour days), 8 (wake-date rule) and 9 (kJ and kcal) pass on the real core | Original local clock can be uncertain after travel; flagged with a correction | DST and cross-midnight fixtures; unit conversions round-trip |
| B5 | In progress | Overview: day, week, month, year and all-time views, custom periods, previous-period comparison, favourites, goals, trend cards with actual values | F2 | XML | Week plus Timeline zoom levels; `C` compare; pinned metrics; goals from onboarding | | Every period view renders from the demo vault with correct comparisons |
| B6 | In progress | Browse and search: metric dictionary with definitions and sources, raw sample tables, date and device filters, workout lists, sort, bookmarks, keyboard navigation | F1 (dictionary, raw tables), F5 (bookmarks) | XML | Evidence › Inventory; raw table virtualised list; A90 bookmarks | | Search finds any metric by name or synonym; raw table opens from any chart point |
| B7 | In progress | Charts: line, bar, distribution, calendar and scatter; units on axes; accessible tables; missing-data marks; sample counts; exact-value tooltips | F2 | | Chart kit (15.2) with maturity styles (11.5) and coverage (11.6) | | Each chart type passes screenshot review and "View as table" |
| B8 | In progress | Core domains: activity rings, steps, distance, flights, activity minutes, heart rate, resting HR, HRV, workouts, sleep, weight | F2 | XML, Watch | Derive and day table (17.4); Timeline lenses | Energy is a device estimate with large errors | Ten-day spot check against Health within 1% for steps |
| B9 | Planned | Conditional domains: respiration, temperature, oxygen, cardio fitness, hearing, mobility, nutrition, mindfulness, mood, symptoms, cycles, blood pressure, glucose, clinical data | F6 | XML, FHIR | Registry entries and lenses per domain; each activates only when its data exists | State of Mind appears absent from exports (F0 test 12) | Each domain fixture activates its lens; absent domains show what would enable them |
| B10 | In progress | Logging: quick notes, timestamped tags, editable self-ratings, context and meals, scheduled versus completed events, CSV import with column mapping | F2 (quick log), F5 (CSV mapping) | Log, CSV | Section 23; the Log screen has a form for check-ins, symptoms, tags, meals, sessions, notes and events, and a journal that keeps every version of a changed entry (NOTES U39); an entry can be withdrawn from the journal or from a region's panel and put back in the same visit, with every version kept (NOTES S30, U41) | Ratings run from 0 to 10, as the engine labels them, not 1 to 7; entries withdrawn in an earlier visit cannot be listed yet; scheduled prompts, the iPhone inbox and CSV mapping are not built | Ten-second quick log from the hotkey; CSV mapping saved and reused |
| B11 | In progress | Routine planning: recurring activities, time budgets, goals, scenario save, duplicate and undo, weekly review; planned kept apart from measured | F3 | Plan | Section 21; the usual week and saved scenarios in the core, history untouched by a hash test (NOTES L3, L4) | | A scenario never changes a historical query result (hash of history before and after) |
| B12 | In progress | Portability: CSV or JSON for selected records, original attachments, printable PDF summaries, accessible chart exports, encrypted backup, restore, selective deletion | F1 (backup, restore), F7 (exports, deletion) | | `fs` exports, `print()`, `hdiutil` images (14), selective deletion (25.1); backup, encrypted image and restore built in `src/platform/mac.ts` (P9), restore list from a folder (P12); in Settings: back up now (also Command-Shift-B), the backup folder, the passphrase on request, the list of backups and restore with a safety backup first (U35), and "Discard this copy" after a seal that failed (P13, U37) | Exports, selective deletion and automatic backup after an import not built; the image path is tested against a stand-in Mac until F0 runs on a real one | Restore onto a clean install reproduces the same facts; deleted range absent from all views and the mirror |
| B13 | In progress | Privacy: local account protection, encrypted storage or a required encrypted volume, Keychain secrets, offline mode, permission controls, no analytics with health data | F1 | | FileVault check or `hdiutil` volume, Keychain via `security`, permissions panel, Transparency Ledger; FileVault check, volume and Keychain built in `src/platform` (P7, P8, P10); the page starts the vault from its folder once full access is allowed, offers the volume and rechecks FileVault (NOTES U33) | Offline launch depends on F0 test 14; onboarding and Settings screens are the interface thread's | Settings shows the protection in force; no network calls except Claude lanes (verified by a network trace) |
| B14 | In progress | Usability: responsive layouts, light and dark, high contrast, reduced motion, VoiceOver labels, keyboard operation, undo, onboarding with demo data, clear empty states | F2 onward, audited F8 | | Sections 7, 11, 12, 13, 27 | | Accessibility audit checklist in F8; keyboard-only weekly ritual |
| B15 | Planned | Maintenance: data-version migrations, diagnostics without personal content, last-import date, storage usage, reproducible demo mode, recovery if an update fails | F1 (basics), F8 (complete) | | Versioned schema folders, safe mode, diagnostics export (14) | | Migration from v2 to a test v3 schema with rollback; diagnostics file contains no values or free text |

### 29.2 Explore your body and your day (A1–A10)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A1 | In progress | Clickable 3D body atlas: rotate, tap a region to open its measurements, trends and records; unmeasured regions show what evidence is needed | F2 | XML | Three.js, Tier 1 procedural mesh with 40 regions, ID-buffer picking, region map (10.3) | Navigation aid only; it cannot say which tissue a measure reflects | Click each region in the demo vault opens the right metrics; an empty region shows its "would need" list |
| A2 | In progress | Anatomical layers: silhouette to cardiovascular, respiratory, musculoskeletal or sensory, keeping the selected week | F6 | | Tier 2 meshes from Z-Anatomy (CC BY-SA 4.0), meshopt-compressed supporting files, layer slider | F0 test 6; fallback to smaller inline meshes | Switching layers keeps `Selection` unchanged (state diff is empty) |
| A3 | In progress | Body-specific history: pin soreness to a location, revisit to see notes, sessions and time to next symptom-free entry | F2 | Log | Surface pins (region plus a point on the skin) in the log store; "Log soreness" on the Body screen places, changes and re-logs a pin, and a region's panel lists what was logged there (NOTES U40); `logs.regionHistory` in both cores groups a region's pins into episodes with the sessions in the 72 hours before and the days to a symptom-free pin (NOTES V8), and the region's panel shows each episode with its sessions, how it ended and a way to open it on the Timeline (NOTES U41) | A workout label cannot identify which muscle hurt; the UI says so. Two sessions cannot be pinned and lined up at their ends yet (the Timeline's event alignment is not built) | Forearm soreness scenario (10.9, example 1) |
| A4 | In progress | Whole-body time scrubber: week by week, systems changed against baseline; insufficient coverage has a distinct texture | F2 | XML | Per-region weekly deviation from facts; hatch shader for low coverage | | A fixture week with no sleep data shows the head region hatched, not neutral |
| A5 | In progress | Linked chart selections: drag across Tuesday evening and every panel focuses there, with a breadcrumb back | F2 | | Shared selection store (section 9) | | Brush on heart; map, workout, sleep and journal panels update; `⌫` restores the full week |
| A6 | Planned | Day replay: workouts, walks, meals and sleep on one clock, animating only measured intervals, skipping to changes or gaps | F2 | XML, Log | Timeline replay mode with a clock face; `J`/`K` jump | | Replay skips a planted 3-hour gap and stops at a planted change |
| A7 | In progress | Zoom from years to samples, showing the aggregation and keeping short peaks | F2 | XML | Pyramids, min/max envelopes, LTTB (17.3) | | A planted 2-minute heart-rate spike is visible at every zoom level |
| A8 | Planned | Event-aligned timelines: stack gym evenings around workout end or mornings around waking | F2 | XML | `Selection.alignment`; query worker re-indexes series around anchors; median and spread | | Two sessions ending at 19:00 and 21:00 overlay at t = 0 |
| A9 | In progress | Visual pattern search: sketch a shape, retrieve similar segments with timing tolerance, coverage and an explanation | F5 | XML | MASS plus banded DTW on pyramids (19.12) | Very long ranges at fine resolution are searched at a coarser level first | A planted rise-and-fall shape is retrieved in the top 3 |
| A10 | Planned | Metric relationship map: select a metric, unfold associated variables; each edge opens matched days, difference and a counterexample | F5 | XML, Log | Associations that pass FDR and matched-day support (19.6) | Associations, not causes; labelled | Planted lag-2 association appears; null dataset shows no edges |

### 29.3 Read sleep and daily rhythms (A11–A20)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A11 | Planned | Night fingerprint: stage strip with breathing, heart rate and awakenings on one clock; stages marked as estimates; gaps as gaps | F2 | Watch | Night view from sessions and 1-minute series | Stages are wearable estimates | Planted unrecorded hour renders as a gap |
| A12 | Planned | Sleep regularity clock: a semester stacked on a 24-hour dial; later wake, later bedtime or both | F6 | Watch | Radial chart; separate bedtime and wake drift estimates | | Planted weekend wake shift is attributed to wake time |
| A13 | Planned | Sleep-opportunity accounting: planned time in bed, recorded sleep and unaccounted time kept separate | F3 | Plan, Watch | 19.13 and planner arithmetic | Actual sleep stays an estimate | Four-night example adds exactly 3 h of opportunity |
| A14 | Planned | Morning alertness map: alertness by time since waking and clock time | F6 | Log | Ratings plus wake times; 2D binned map with counts | Needs morning ratings | With fewer than 10 ratings it shows what to log instead |
| A15 | Planned | Fragmentation explorer: similar-duration nights with different interruptions, with next-day ratings | F6 | Watch, Log | Matched nights on duration; interruption counts | | Planted fragmented nights pair with their unfragmented matches |
| A16 | In progress | Nap-aware sleep ledger: naps, split sleeps, overnight episodes; choose a wake-date convention and preview totals | F1 (rule), F6 (ledger view) | Watch | Session builder (16.7) and rule preview (18); the rule preview matches the applied result on every day-table column (F1 acceptance test 8) | | Post-midnight nap fixture changes daily totals exactly as previewed |
| A17 | Planned | Schedule-shift recovery: mark travel, daylight saving or end of exams; count nights to return to your range | F6 | Watch, Log | 19.13 | Needs well-recorded nights | Planted shift returns after the known number of nights |
| A18 | Planned | Light-timing comparison: earlier versus later daylight with later sleep timing, matched on season and wake time | F6 | XML (time in daylight) | Matched-day method on daylight timing | Daylight is a device estimate; needs a recent Watch | Absent data shows the empty state |
| A19 | Planned | Competing nightly signals: ordinary duration but unusual breathing, temperature or rating | F6 | Watch, Log | 19.4 | | Planted night with high respiratory rate and normal duration is listed |
| A20 | Built | Next-night forecast with a benchmark: onset or duration range only if it beats the weekday median; error in minutes | F4 | Watch | Backtest gate, conformal intervals (19.9) | Often fails the gate; then hidden with a reason | Null-ish fixture hides the forecast with "did not beat baseline" |

### 29.4 Understand movement, workouts and recovery (A21–A30)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A21 | Planned | Workout ghost replay: two walks or runs on the same route, scrubbed by distance | F6 | GPX | Distance alignment (19.14); dual polylines, no basemap by default | No map tiles offline; route shapes on a dark ground | Two fixture runs diverge at the planted kilometre |
| A22 | Planned | Training response curve: pace versus heart rate for comparable activities, grades and durations, by month | F6 | XML, GPX | Grade-adjusted pace; comparability filters | Few comparable sessions limits it | Planted fitness gain shifts the curve |
| A23 | Planned | Post-workout recovery traces: aligned at exercise end; Apple's one-minute recovery where present; own estimates labelled | F6 | Watch | 19.14 | | Apple value and Meridian estimate shown with different maturity glyphs |
| A24 | Planned | Training mix map: the week by activity type, sized by duration and optionally effort; same totals, different mix | F6 | XML, Log | Treemap-style weekly mix | | Planted mix change with equal totals is flagged |
| A25 | Planned | Bouldering session notebook: attempts, grade scale, style, difficulty; compare similar grades; styles needing more attempts | F6 | Log | Session log type (23.1) | Requires your log | Logged fixture sessions produce the comparison |
| A26 | Planned | Strength progression: sets, reps, load; volume, peak and reps at fixed load per exercise | F6 | Log, CSV | 19.14 | Requires a log or import | Fixture CSV import yields three separate trends |
| A27 | Planned | Walking mechanics explorer: speed, step length, asymmetry, double support at similar speeds; phone-carrying and coverage changes shown | F6 | XML (iPhone mobility) | Matched-speed comparison | Depends on carrying the phone | Planted asymmetry change at matched speed is detected |
| A28 | Planned | Effort versus performance: RPE against pace, power or heart rate; hard-feeling ordinary sessions | F6 | Log, XML | 19.14 | Needs RPE logs | Planted session surfaces with its prior night |
| A29 | Planned | Movement substitution: did gym add activity or displace walking | F6 | XML | Non-workout steps on gym days versus matched weekdays | | Planted displacement shows a negative non-workout difference |
| A30 | Planned | Interrupted exercise blocks: breaks from pauses, gaps or tags; pace and density with and without | F6 | XML | Workout events and gaps; transparent rules | | Fixture with pause events computes both versions |

### 29.5 Connect measurements to everyday life (A31–A40)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A31 | Planned | Overnight vitals constellation: overnight HR, breathing, temperature or oxygen against their own ranges | F6 | Watch | 19.4 | Temperature is a deviation estimate | Planted multi-signal night is selectable |
| A32 | Planned | Heart rate by context: resting, walking, workout and sleep; why the all-sample average can move while resting HR holds | F6 | Watch | 19.7 | | Planted extra-workout week shows the composition effect numerically |
| A33 | Planned | Comparable HRV windows: SDNN at similar times and circumstances; counts; excluding dense sessions | F6 | Watch | 19.15 | SDNN from short readings is noisy | Excluding a planted Breathe session changes the estimate as expected |
| A34 | Planned | Weight trend with context: smoothing with every point kept; device and time-of-day filters; unstable-slope warning | F6 | XML (scale) | 19.15 | No calorie-based forecast | Sparse fixture triggers the instability warning |
| A35 | Planned | Meal-timing explorer: first and last meal timing against appetite or afternoon energy; missing versus skipped | F6 | Log | Meal entries (23.1) | Needs meal logs | Missing logs are excluded, not treated as skipped |
| A36 | Planned | Afternoon fog investigator: one-tap intensity and onset; compare similar afternoons across sleep, lunch, caffeine, study and exercise, with contradicting days | F2 | Log, XML | Quick log, matched afternoons (19.5), counterexamples (19.8), recording-bias check (A86 basic) | Needs fog logs, ideally on ordinary days too | Fog scenario (10.9, example 3), including the "logged only on difficult days" warning |
| A37 | Planned | Medication history overlay: scheduled, taken, skipped and unknown; symptom notes alongside; no dose advice | F6 | Log, XML (medications) | Display-only lanes | No inference about which medication caused anything | UI has no dose or causal text; a validator test fails any such Claude sentence |
| A38 | Planned | Noise and listening exposure: headphone and environmental separately; which sessions contributed most | F6 | XML | 19.15 | | Planted loud commute ranks first |
| A39 | Planned | Blood-pressure pair viewer: each pair with device and time; like-for-like comparisons | F6 | XML (cuff) | Correlation records kept as pairs | Contexts only if recorded | Pairs never split in any table |
| A40 | Planned | ECG tracing desk: zoom, measure between points, original classification, attach symptoms, share | F6 | ECG | 512 Hz strip on a standard ECG grid with calipers; export via print | No interpretation beyond the device's classification | Caliper measurement equals the fixture's known interval |

### 29.6 Discover patterns that survive scrutiny (A41–A50)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A41 | In progress | Matched-day comparisons: pair on weekday, prior sleep and schedule; open every pair and the unmatched days | F2 | XML, Log, Cal | 19.5 | Small pools give wide intervals; shown | Planted effect recovered within its interval; unmatched days listed with reasons |
| A42 | In progress | Lag explorer: hours to days; how the relationship varies; extra comparisons flagged | F5 | XML, Log | 19.6 | | Planted lag-2 effect peaks at lag 2 |
| A43 | Planned | Change-point detective: sustained changes with an onset interval; context on the same timeline | F5 | XML | 19.3 | | Planted change found with its true date inside the interval |
| A44 | Planned | Routine archetypes: cluster days; show why; rename or reject | F5 | XML, Log, Cal | 19.11 | | Three planted day types recovered |
| A45 | Planned | Within-week versus between-week effects, both visible | F5 | XML, Log | 19.7 | | Planted reversal shows opposite signs |
| A46 | Planned | Interaction explorer: subgroup estimates with counts and uncertainty | F5 | XML, Log | 19.7 | Subgroups shrink fast; counts always shown | Planted interaction detected; null shows none |
| A47 | In progress | Look-alike day finder: closest historical days with features and differences listed | F3 | XML, Log, Plan | 19.5 | | Query day's nearest neighbours match the fixture's ground truth |
| A48 | In progress | Robustness controls: recompute across windows, sources, matching and outlier rules | F5 | | Multiverse and specification curve (19.8) | | Planted fragile finding flips under one choice and says which |
| A49 | Planned | False-discovery control with reproduction on unseen weeks | F5 | | BH within families; growing holdout (19.8) | | Null dataset yields no promoted findings over 52 simulated weeks |
| A50 | In progress | Counterexample finder: well-recorded opposite days; one-week-driven results flagged | F2 (basic), F5 (influence) | | 19.8 | | Planted one-week outlier flagged by the influence check |

### 29.7 Change your plans and inspect possible futures (A51–A60)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A51 | In progress | Editable future week: drag sleep, study, meals, workouts and commitments; free time, opportunity, conflicts and buffers recalculate immediately | F3 | Plan, Cal | Section 21; the exact arithmetic is in the core and the contract, passing the four-night, cross-midnight and two-commitment tests (NOTES L1, L2); the canvas is the interface thread's | | Four-night example; cross-midnight shift; two simultaneous commitments flagged |
| A52 | Planned | Side-by-side futures: usual week and two alternatives with shared constraints | F3 | Plan | Shared constraint set across scenarios | | A locked class appears identically in all three |
| A53 | In progress | Historical analogue forecast: most similar past days, dates and closeness | F3 | XML, Log | 19.5; the core's `planner.history` lists each planned night's five closest recorded nights with what followed them and a quality score, and retrieves the planted analogue nights in `tests/planner/history.test.ts` (NOTES L5); the panel is the interface thread's | Thin history means weak analogues; quality bar shows it | Fixture plan retrieves the planted analogue days |
| A54 | Built | Personal response curves with prediction intervals and data density | F4 | XML, Log | 19.10; `response_curve` returns the curve over the observed range only, an 80% conformal band for a single day, the range and a rug (NOTES N15); F4 test 5 passes on the real core | Stops outside the observed range | Curve truncates at the observed bedtime range |
| A55 | In progress | Time-budget substitution: where 30 minutes would come from, with arithmetic | F3 | Plan | 21.3; the core's `planner.substitute` gives leisure, open time and that day's night as sources, each with its exact arithmetic, and matches the hand calculation in `tests/planner/solver.test.ts` (NOTES L8); the panel is the interface thread's | | Arithmetic matches hand calculation for three sources |
| A56 | Built | Schedule trade-off frontier: materially different feasible weeks with costs in hours | F3 | Plan | 21.5; the core's `planner.frontier` merges each day's choices (lights-out earlier or later, evening workouts and study moved into daytime or dropped) keeping only weeks no other beats on every priority for no more change, checks every week with the arithmetic, and picks up to eight spread-out weeks to show (NOTES L9) | Heuristic beyond simple goals; gap reported. Only lights-out moves (the wake time stays); past 2,000 weeks a spread-out subset is kept and the result says it is not exhaustive | Frontier on a small exhaustive case equals brute force |
| A57 | Built | Uncertainty fan: 1, 2, 4 weeks; stops where skill is lost; baseline beside | F4 | | 19.9 | | Fan stops at the horizon where the fixture model loses skill |
| A58 | In progress | Outside-experience detector: no precedents; calculable effects only | F3 | Plan | Analogue distance threshold (21.4); in the core, a night is outside your experience when its closest recorded night is further than the 95th percentile of past nights' distances to their own closest night, and the forecast then gives no estimate (NOTES L5, L6; F3 test 5 passes on both cores) | | Unprecedented scenario shows arithmetic and an "unsupported" list, no estimate (brief demo) |
| A59 | Built | Plan-versus-actual replay: intended, actual and forecast error as three tracks | F3 | Plan | Frozen saved versions (21.6); the core's `planner.saveForWeek` writes each saved plan once with the panels as shown and every version stamp, and `planner.versusActual` lays each day out as intended, recorded and the saved forecast's error without recomputing it (NOTES L10); `tests/planner/saved.test.ts` imports a second export and acts out a model update. The weekly briefing's plan-versus-actual line cites facts from the newest plan saved for the week (NOTES L12, `tests/evidence/plan-facts.test.ts`). The tracks on Week and What if? are the interface thread's | Workouts pair by the closest start on the same day; the forecast assumed the planned night, so error on nights not kept to the plan is counted apart | Saved forecast unchanged after a new import and a model update |
| A60 | In progress | Minimum-change search: smallest edit achieving a goal, with equal alternatives | F3 | Plan | 21.5; the core's `planner.minimumChange` solves sleep and weekly-total goals exactly (a dynamic programme over nights or days, every tie counted, checked against brute force) and evening goals by beam search with the gap to a lower bound (NOTES L7) | Ties are listed up to 50, the most even first | "+3 h opportunity, keep work and gym" returns the optimal edit and all ties |

### 29.8 Run experiments on your own routines (A61–A70)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A61 | Built | Personal experiment designer | F5 | Log | 22.1, guided flow (10.6); `experiments.check` refuses medicines, supplements, doses, alcohol and other drugs with one sentence and says what is wrong with each field (NOTES T1); the designer screen is the interface thread's | Low-risk routines only | Medication question is refused with an explanation |
| A62 | Built | Balanced scheduling with retained assignments | F5 | | Seeded blocked randomisation (22.2); `experiments.schedule`: pairs within each weekday, drawn from the stored seed (NOTES T2) | | Same seed gives the same schedule; weekday balance holds |
| A63 | Built | Carryover-aware comparisons | F5 | | Buffers and lagged analyses (22.2); carryover days left out after each switch, and the readout's estimate with 0, 1 and 2 (NOTES T2, T4) | | Results shown under each carryover assumption |
| A64 | Built | Outcome lock and audit trail | F5 | | SHA-256 hash chain (22.3); `protocol.json` hashed at lock and `audit.jsonl` chained by SHA-256; `experiments.audit` finds the first changed record (NOTES T3) | | Editing an audit line is detected |
| A65 | Built | Meaningful-difference threshold chosen in advance | F5 | | Protocol field; readout drawn against it; `meaningfulDifference` and `better` are part of the locked protocol; the verdict reads them (NOTES T4) | | Readout verdict uses the locked threshold |
| A66 | Built | Precision preview for 2 versus 6 weeks | F5 | Log history | AR(1) simulation (22.4); `experiments.precision`: AR(1) around a weekday profile from 180 past days, trials simulated with the protocol's design (NOTES T6) | Needs some history of the outcome | Simulated interval widths match an analytic check |
| A67 | Built | Adherence and missingness view | F5 | Log | 22.5; adherence marks and missing outcomes per condition, with a warning when one condition loses its busiest days by steps (NOTES T5); the tray menu and Week's assignment are the interface thread's | | Planted busy-day dropout in one arm triggers the warning |
| A68 | Built | Experiment readout, including "inconclusive" | F5 | Log | 22.6; `experiments.readout`: randomisation-inference interval, week bootstrap beside it, four verdicts (NOTES T4) | | Fixture trial with no effect returns inconclusive or no meaningful difference |
| A69 | Built | Replication tracker | F5 | | Inverse-variance combination (22.6); `experiments.replication`: inverse-variance combination (NOTES T4) | | Combined estimate matches the hand calculation |
| A70 | Planned | Value-of-information prompts | F5 | | 22.6; also drives Week's "measure next" | | Fog scenario suggests ordinary-day ratings |

### 29.9 Make each weekly import tell a story (A71–A80)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A71 | In progress | Weekly change briefing: the few changes that matter; every sentence opens chart, denominator, dates, comparison and source | F1 (deterministic), F2 (Fable) | XML | Facts, insight scoring, templates, then Fable with validation (24.3); Fable path in the core (NOTES A1, A2); on the Week screen Claude writes when asked, over the computed briefing (NOTES U32); reactions keyed by card and a setting to brief after each import (NOTES W14), both used by the interface: Claude is asked for the newest week once an import is published, unless "Brief each import" is off (NOTES U37); the AI evaluation set and scorer pass for the deterministic briefing and a scripted R lane, a live R-lane run waits for the Mac and the P lane (NOTES A6); contrary examples must be usual days (V6) | | AI evaluation (28.4); thin-coverage week says so |
| A72 | Planned | What changed the average: mix versus within-group, with numbers | F5 | XML | Kitagawa–Oaxaca (19.7) | | Contributions sum to the total change exactly |
| A73 | Planned | New, replicated and retired insights across imports | F5 | | Lifecycle (20.3) | | Planted transient pattern retires; planted stable one replicates |
| A74 | In progress | Question-to-chart workbench: plain English, editable definitions, then the chart | F2 (basic), F5 (full) | | Offline grammar, then Fable to MQ (17.6, 24.2) | | "late gym days vs next morning" shows its definitions before running |
| A75 | Planned | Reverse the question: an unusual day's uncommon features with base rates | F5 | XML, Log | 19.5 | | Planted unusual Tuesday ranks its planted feature first |
| A76 | Planned | Insight inbox with memory: thresholds, snooze, pins, resurfacing on material change | F5 | | 20.3 | | Dismissed insight returns only after its estimate moves past threshold |
| A77 | Planned | Missing-explanation panel: relevant unmeasured context; add a timestamped note; retrospective marked | F5 | Log | Fable plus rules (24.2); recorded-at versus refers-to (23.1); the Log already marks an entry written more than 2 hours after the time it is about (NOTES U39), by the rule the core shares (`src/contracts/log-rules.ts`, NOTES S30) | The panel, and the toggle that leaves such entries out of an analysis, are not built | Retrospective note excluded by the toggle |
| A78 | Planned | Competing explanations side by side | F5 | | Decompositions and matched alternatives; Fable narrates (24.2) | | Planted two-cause change shows both, with what each explains |
| A79 | Planned | Weekly visual replay: a short, scrubbable recap of the nights and sessions behind the changes | F5 | | Sequenced views from the briefing's charts; pause opens evidence | | Every frame links to an evidence drawer |
| A80 | Planned | Saved question monitoring with definition and evidence changes flagged | F5 | | 20.6 | | Revised history flags "evidence changed"; edited definition flags "definition changed" |

### 29.10 See exactly what the data can support (A81–A90)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A81 | In progress | Coverage map by hour, metric and device | F1 | XML | 19.15 | | Planted watch-off nights are blank, not low |
| A82 | Planned | Device-change bridge: overlap difference; old, new and overlap traces; break if indefensible | F6 | XML | Bland–Altman (19.15) | Needs an overlap period | Planted offset is estimated; no-overlap fixture breaks the trend visibly |
| A83 | In progress | Duplicate-resolution inspector: replay how overlapping records became a total; switch priorities; compare with a checked Health total | F1 | XML | Per-bin source record (16.7) | | Switching priority changes the total by the fixture's known amount |
| A84 | In progress | Snapshot time machine: the app as of an earlier export; late additions, corrections and disappearances | F1 (data), F5 (full UI) | | Manifests over immutable objects (17.1) | | Opening the previous snapshot reproduces its facts byte for byte |
| A85 | In progress | Personal baseline sensitivity: 28 to 90 days, weekdays only, same season | F2 | | 19.1; `query.baselineBand` with `baselineDays` (W12, D13); the Timeline's lanes draw the band at the default window while they show days or weeks (NOTES U38) | Weekdays only and same season are not built yet; there is no control for the window yet, and the drawer does not draw the band | Band and verdict change together in the drawer |
| A86 | Planned | Recording-bias diagnostic | F5 (basic in F2) | XML, Log | 19.15 | | Planted bad-day-only ratings flagged |
| A87 | In progress | Per-claim evidence receipt | F1 | | 20.5; statistics results' receipts survive a restart (NOTES S27) | | Every displayed number has a receipt; "Reproduce" matches |
| A88 | Built | Forecast calibration report | F4 | | 19.9 | | Coverage of 80% intervals reported against nominal |
| A89 | In progress | Evidence maturity labels everywhere | F1 | | 11.5 and the validator (20.4) | | Every chart mark and card carries one of seven kinds |
| A90 | Planned | Reproducible analysis bookmarks | F5 | | 20.6 | | Bookmark reopens identically after two later imports |

### 29.11 Use the app as an interactive workspace (A91–A100)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| A91 | Planned | Persistent comparison canvas: nights, workouts, claims and scenarios on one board; synced axes; notes; survives imports | F7 | | Board store (17.5); cards are serialised selections | | Board reopens after an import with cards pinned to their snapshots |
| A92 | Planned | Clock-time versus body-time toggle | F2 | XML | `Selection.alignment` (9.1) | | Planted "3 pm dip" that is really "6 h after waking" disappears under clock alignment and appears under wake alignment |
| A93 | Planned | Multi-scale calendar lens: semester heat map, magnify in place, compare weekdays with surrounding weeks | F7 | XML | Fisheye calendar (10.4) | | Magnified week keeps neighbouring context visible |
| A94 | In progress | Visual cohort builder with survivor counts per filter | F5 | | MQ filter chains (17.6) | | Counts at each step match a direct SQL count |
| A95 | Planned | Interactive overlap diagram: intersections with counts, outcomes and dates | F5 | | UpSet-style matrix (12.7) | | Clicking an intersection selects exactly those dates |
| A96 | Planned | Audio chart exploration: pitch, silence for gaps, spoken values, keyboard control | F7 | | Web Audio and `tts`/`say` (12.7) | | Gap produces silence; `V` speaks the needle value |
| A97 | Planned | Private annotated route atlas with a shareable redacted view | F6 | GPX | Route clustering by start, end and shape; segment splits; redaction (25.1) | No basemap offline | Shared view contains no points within 500 m of home or work |
| A98 | Planned | Session-to-system navigation | F6 | XML, Log | Selection entity path (9.3) | | Bouldering session leads to the next night and next rating and back |
| A99 | Planned | Build your own derived metric: constrained formula with units, English preview, coverage preview | F5 | | A typed expression language over day-table columns with unit checking | Day-level only at first | "Non-workout walking minutes per campus day" previews coverage before saving |
| A100 | Planned | Offline evidence-based assistant: proposed read-only query, then the result; optional local model | F7 | | 24.10 | Local model optional | Ten standard questions answered offline with their queries shown |

### 29.12 Extensions (X1–X15)

| ID | State | Feature | F | Needs | How it is built | Limits | Test |
|---|---|---|---|---|---|---|---|
| X1 | Planned | Native iPhone sync with HealthKit anchored queries | F9 (optional) | Xcode, Apple developer account | A Swift companion that keeps per-type anchors and writes additions and deletions to the iCloud inbox; ZIP import stays for recovery | Needs a signed app; not an artifact | Anchored deltas reconcile with the next full export with zero differences |
| X2 | Planned | One-tap Watch check-ins | F2 (Shortcut lanes), F9 (native) | Shortcuts, Watch | Section 23.2 lanes | Shortcut on Watch subject to F0 test 12 | A 10-second check-in reaches Log within one polling cycle |
| X3 | Built | Read-only calendar context | F3 | Cal | Google Calendar via `mcp`, ICS import, optional Apple Calendar via `osascript` | Apple Calendar needs Automation consent | Categories derived; titles discarded when chosen. ICS import, the rules and Apple Calendar are built (NOTES L11); Google Calendar waits for the F7 connector work |
| X4 | Planned | Personal best-duration curves | F6 | XML (speed, power) | 19.14 | Rejects windows spanning gaps | Fixture best efforts match brute force |
| X5 | Planned | Factor-naming assistant | F5 | Log | 23.4 | | Merge preview shows changed analyses before applying |
| X6 | Planned | Indoor environment overlay | F6 | CSV | 23.3 | | Purifier-setting comparison from a fixture CSV |
| X7 | Planned | Outdoor environment context | F7 | Connector or `curl` | 24.12 | An approximation of exposure | Source, timestamp and station distance shown on every value |
| X8 | Planned | Study-performance diary with an alertness task | F6 | Log | 23.5 | Practice effects | Practice-effect trend shown separately |
| X9 | Planned | Appointment packet | F7 | | One-page chronology with original units, devices, selected medication entries and your questions; `print()` | | Packet contains only selected measures and redacted routes |
| X10 | Planned | Lab trend notebook | F6 | FHIR, PDF | Structured observations with assay, lab, units and reference intervals; PDF values confirmed by you | No interpretation beyond the lab's own reference interval | Points connect only within the same assay and units |
| X11 | Planned | Food log with confirmation | F7 | Log, photos | 23.6 | Guessed nutrients separated | Unconfirmed portions stay unknown |
| X12 | Planned | Recording consistency plan | F5 | | VOI engine (22.6) with incremental coverage per entry | | Weigh-in plan shows its coverage gain |
| X13 | In progress | Private weekly audio briefing with chapter markers | F2 | | 24.11; `say` reads the lines one at a time with a callback as each starts, stops on request, and takes the Mac's voices and a rate (NOTES P16) | `tts` is not offered in the installed window (F0, NOTES P14), so `say` is the voice; the player and "Export audio" are not built | Each line opens its chart as spoken; offline `say` path works |
| X14 | In progress | Travel-aware recap | F6 | XML, Log | Offset-based travel segments; local, home and elapsed time (18) | Uncertain zones flagged | Planted trip detected and correctable |
| X15 | Planned | Portable personal data dictionary | F7 | | Export definitions, vocabulary, scenarios, analysis and source versions as JSON and readable Markdown | | Re-importing the dictionary into a clean vault reproduces derived metrics |

### 29.13 Meridian features beyond the brief (M1–M18)

| ID | State | Feature | F | How it is built | Test |
|---|---|---|---|---|---|
| M1 | Built | The Portal import visualisation | F1 | WebGL2 particles (12.6); reduced-motion progress bar | 120 fps during import on the demo export |
| M2 | Planned | Menu bar item | F1 | `tray` with headline numbers and quick actions (14) | Re-created after every reload |
| M3 | In progress | Auto-import, Dock badge and Sunday reminder | F1 | Polling, `notification`, `dock.setBadge` (14); finding, reading and digesting exports built in `src/platform/downloads.ts` (P11); the page watches Downloads for the vault on this Mac, notifies once, badges the Dock and offers the import on the import screen, in the top bar, from the search command and with Command-I, importing only on the press (U34); the Sunday reminder, the menu bar item and the Trash setting are not built | AirDrop to Downloads produces a notification within 60 s |
| M4 | Planned | Time needle, range lens and linked scrubbing | F2 | Section 12.3 and 12.4 | Frame budget held while scrubbing ten years |
| M5 | In progress | Command palette with natural-language parsing | F2 | Section 13 | "sleep vs HRV last 90 days" renders editable chips |
| M6 | Planned | Explain this chart (chart vision) | F2 | Canvas PNG to `sample` with images (24.2) | Explanation cites only the chart's data |
| M7 | In progress | Ask with full-data tools | F2 | Section 24.4; core done (NOTES A1, A3, A5): eight read-only tools, validated prose, offline fallback; Ask offers no Claude mode where Claude cannot be asked (NOTES U32) | Answers cite tool results; validator passes |
| M8 | Built | Transparency Ledger | F2 | Section 24.14; core done (NOTES A4, W11): `ai/ledger.jsonl`, `ai.ledger`/`ledgerEntry`/`forget`; screen is Evidence, "Sent to Claude" (NOTES U32) | Every call logged with its full payload |
| M9 | In progress | Global hotkeys and floating quick log | F2 | Section 13 and 23.2; `N` opens the floating quick check-in inside the window (NOTES U39); `registerShortcut` in the platform registers `⌥⇧L` and says why when it cannot (NOTES P15); the panel outside the window is not built | `⌥⇧L` to saved entry in under 10 s |
| M10 | Planned | Chapters | F5 | 19.3 | You can name, edit and reject proposed chapters |
| M11 | Planned | Multi-signal overnight pattern card | F6 | 19.4 | Planted pattern triggers a calm, non-diagnostic card |
| M12 | Planned | Training load (acute, chronic, balance) | F6 | 19.14 | Matches a hand-computed TRIMP series |
| M13 | Planned | Optional readiness score | F6 | 19.16 | Off the headline; weights editable |
| M14 | Planned | Widget mode | F7 | Section 14 | Enter and leave without a reload loop |
| M15 | Planned | Deep Read | F7 | 24.5 | Token count checked before sending; cost shown |
| M16 | Planned | Analyst sessions | F7 | 24.6 | Claude's numbers marked re-checked or not |
| M17 | Planned | Read-through and long view | F7 | 24.7 | Revised weeks re-read in the next batch |
| M18 | Planned | Year in Review | F7 | Engine facts plus Fable narrative and printable layout | Every number cited and verified |


