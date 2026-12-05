# Interface status

Kept by the interface thread (Fable). Read this first when resuming. Decisions are in
NOTES.md (entries U and G); this file is only where things stand.

Last updated: 4 Dec 2026, 11:30 UTC.

## How to resume

- **Deadline (Devesh, 4 Dec 2026, 10:13 PM Sydney): a finished, usable Meridian by the night
  of Saturday 5 Dec, Sydney time. Features may come later if he is told which.** The interface
  set for that version: every screen already merged, What if? part 1, Experiments, Lab and
  Canvas taken out of the navigation, and a release pass on Saturday (the contrast, focus and
  size items under Accessibility below, every screen checked by eye in both themes on the mock
  and the real core, the built-page suites green). Told to Devesh as coming later: What if?
  part 2, Lab, Canvas, the Timeline's day replay, event alignment, clock versus body time and
  calendar lens, the CSV mapping screen, scheduled prompts and the inbox, raw sample tables
  and the device bridge, saved Ask conversations, units and the Pro lane key, reading aloud,
  and the full motion pass. The core thread coordinates the cut and the publishing.
- The Lab and the Canvas are out of the navigation for the first release (NOTES U61):
  `laterDestinations` in `src/app/routes.ts`. Their addresses open the Week and the keys 6
  and 7 do nothing.
- What if? (NOTES U60) is `--hash whatif`: `views/whatif/WhatIf.tsx` (toolbar, the row that
  adds blocks, the chosen block's controls, where the plan started, saved scenarios),
  `Calendar.tsx` (nine columns, blocks, drags), `Answers.tsx` (Arithmetic, History, Forecast),
  with the rules in `plan-rules.ts` and `answer-rules.ts` and the plan on screen in
  `plan-state.ts` (undo, drags, scenarios). Preview states: `window.demo.plan(state)` with
  `usual`, `example` (the plan's four nights 45 minutes earlier), `chosen`, `conflict`,
  `saved`, `away` (an empty usual week, every week left out as travel) and `outside` (a
  night like none recorded). Part 1 is done: the calendar, the three answers, scenarios
  saved, opened, copied and archived. Part 2, first of four, is done on `part2` (NOTES U74):
  the card under the calendar that finds a change, `Change.tsx` with `change-rules.ts` and
  `change-state.ts`, on `planner.minimumChange`, `substitute` and `frontier`. A proposed
  plan is only outlined on the calendar (`proposal` in `change-state.ts`, `.wi-offer` in
  `Calendar.tsx`) until it is taken as one undoable step (`replaceBlocks`). Preview states:
  `window.demo.find(state)` with `smallest`, `cannot`, `evening`, `fit`, `trade`, `week` and
  `taken`; tests in `tests/ui/whatif-find.test.ts` and `tests/e2e/whatif-find.e2e.ts`. Still
  to build: scenarios side by side (`planner.compare`), `saveForWeek`, `savedPlans` and
  `versusActual`, then `calendarWeek` and `calendarRules`. Known
  gaps in part 1: on a phone the sums sit below the calendar with nothing pinned in view; the
  three answers share one column at every width; the frame rate of a drag has not been
  measured on a real GPU (one update is about 6 ms of work in headless Chromium).
- Experiments (NOTES U62) is `src/app/views/experiments/`, with rules tests in
  `tests/ui/experiments.test.ts`, 21 states in the accessibility check and a built-page test
  on the real core. Preview states: `window.demo.experiment(step, variant)`,
  `window.demo.trial(state)`, `window.demo.readout(kind)` and `window.demo.replication()`.
  Today's routine also shows on the Week, on the newest week.

- Taken by the core thread (Opus) on 4 Dec 2026, while the interface thread's weekly allowance
  was used up. Landed: the quick check-in's global key and "Back up after each import" (pull
  request 72, NOTES U42 and U43: wiring that reuses existing controls and words, no new
  styling) and the core side of CSV import with column mapping (pull request 73, NOTES S32 to
  S37; the mapping screen is yours), and the semantic half of the accessibility pass with an
  automated axe check (pull request 75, NOTES U44 to U47: names, roles, focus and keyboard order,
  no change to how anything looks; its visual findings are listed under Accessibility below).
  Paused with work saved on its branch, to be finished at normal pace: `opus/mac-tray` (menu bar
  item, Sunday reminder and scheduled rating prompts, today's experiment, Reveal Vault in Finder;
  touches `src/platform`, `src/app/main.tsx`, `views/prefs/MacApp.tsx` and `mac-rules.ts`, NOTES
  U50 to U59). Everything visual, the motion pass and the unbuilt screens stay with the interface
  thread.
- On main from the core thread and not used yet: personal experiments (F5, PLAN.md 22, NOTES T1
  to T7, shapes in `src/contracts/experiments.ts`) on `core.experiments`, in the mock core too:
  `check(protocol)` (the refusal sentence for medicines and the like, and each problem as a
  sentence), `schedule(protocol)` (the seed's allocation and the weekday balance),
  `precision(protocol)` (lines like "With 2 weeks you would usually be unable to tell a 1-point
  difference"), `lock`, `list`, `get`, `today({ date? })` (each running trial's condition for
  the day, for the tray and Week), `shown`, `mark({ id, date, adherence })`, `stop`,
  `readout({ id })` (verdict, interval, every observation, carryover rows, adherence and the
  busy-day warning, and plain `lines`), `audit(id)` and `replication({ ids })`. The designer,
  the trial view and the readout are yours to draw.
- Branch `fable/interface` holds finished, checked work and is merged into main one pull
  request at a time (Devesh approved merging interface pull requests once tests pass).
- No helpers are running. The chart kit (`src/ui/charts`) and the 3D Atlas (`src/ui/atlas`)
  were written by helpers, reviewed and committed; they are now maintained here.
- Previews: `node tests/ui/shoot.mjs <name>` for `design`, `kit`, `app`, `portal`, `charts`
  and `atlas`. Images land in `dist/shots/`. Add `--eval "window.demo.evidence()"` to the
  `app` preview for the evidence drawer.
- Data for previews comes from `createMockMeridian()` in `src/contracts/mock` (seeded,
  invented data with planted patterns listed in `MOCK_TRUTH`). `window.demo` in the `app`
  preview opens states that need a gesture: `evidence()`, `palette(q)`, `shortcuts()`,
  `ask(question)`, `narrow()`, `importer()`, `importing(hide)`, `notExport()` and
  `receipt(outcome)`, for example `--eval "window.demo.receipt('staged_for_review')"`; also
  `found(state, open)` for the export found in Downloads (new, checking, reading, already,
  too_big, failed; `open` false shows only the top bar's button), `nothingNew()`, and
  `backups(state)` for backups in Settings (list, copying, done, failed, confirm, passphrase,
  restoring, restored, empty); `macWindow()` lays the frame out as in the Mac app's own window,
  with stand-ins for the window's buttons, `reopen()` shows the request to quit and reopen,
  and `install(state, run)` shows the install offer in Settings.
- The code has no formatter configuration and uses long lines (about 200 columns). Do not
  run `prettier --write` with its defaults: it rewraps whole files.
- A screenshot of a state that takes time (an import, an answer) needs the eval to return a
  promise, because the script waits before the eval and only briefly after it:
  `--eval "(window.demo.ask('How did I sleep?'), new Promise(r => setTimeout(r, 2500)))"`.
- Devesh paused auto-resume on 1 Dec 2026: after a usage limit, do not start again without
  him until Friday 4 Dec 2026, Sydney time. Commit and push finished work often.
- From Devesh's Mac run of the feasibility page on 1 Dec 2026 (the core thread has the full
  results): the installed window has no built-in speech or dictation (`claude.use("tts")`
  and `claude.use("dictation")` are null), so reading aloud will come from a platform
  `speak` call and questions are typed; his screen is 60 Hz, so 60 frames a second is the
  target there, and 200,000 triangles at Atlas size held it; the global shortcut, menus,
  notifications and the Dock badge all worked, so the quick check-in's global key waits
  only on a platform call.
- The Evidence screen's sections open by address for screenshots: `--hash evidence/coverage`
  (also `inventory`, `sources`, `duplicates`, `snapshots`, `imports`).
- Settings is `--hash prefs`. The first-run setup opens by itself on an empty vault:
  `node tests/ui/shoot.mjs app --query empty`, and at a step with
  `--eval "window.demo.onboarding('goals')"` (welcome, vault, time, goals, claude, ready).
- The page entry (`src/app/main.tsx`) opens the person's own vault through
  `src/app/disk-vault.ts` (NOTES U33): from its folder on the Mac once full access is
  allowed, in memory otherwise, and it offers the demo vault through `src/app/vaults.ts`
  (NOTES U30). `npm run e2e -- tests/e2e/app-start` drives the built page on the real core
  in a browser, and `npm run e2e -- tests/e2e/disk-vault` drives it as the installed app
  against the stand-in Mac of `tests/harness` (set `MERIDIAN_SHOTS=dist/shots/disk`, and
  `MERIDIAN_SHOT_THEME=light` or `MERIDIAN_SHOT_WIDTH=400`, to save pictures of each state).
  The controls are `views/prefs/DiskVault.tsx` with their words in `disk-rules.ts`. In the
  `app` preview, `?empty` starts from an empty vault with the demo on offer,
  `window.demo.demoVault()` and `window.demo.ownVault()` switch vaults, and `?fail` makes
  the own vault refuse to open (`--query "empty&fail"`, then
  `--eval "window.demo.ownVault()"`).
- The core thread fixed what was seen on the real core (pull request 33): series `coverage`
  is now 1 when a bin was recorded as fully as that measure usually is, so the Timeline's
  coverage ribbon is right as drawn; the receipt headline matches its table; no 34-hour day.
- The Timeline is `--hash timeline`. Its pure rules are in
  `src/app/views/timeline/timeline-rules.ts` (lenses, how a lane is drawn, which level to
  ask for, the window presets); NOTES U29 lists what is not built (day replay, event
  alignment, clock versus body time, calendar lens, drag reorder).
- Your usual range behind a lane (NOTES U38): `MetricLane.tsx` reads the lane's bins and
  `query.baselineBand` together as one `LaneRead`, at day and week steps only (`bandStep`,
  `bandFits`, `bandShows` and the key's words `bandKey` are in `timeline-rules.ts`). The
  lane's root carries `data-band="drawn"` or `"none"`, and the key under the lane's name is
  `.tl-label-band`. The chart kit's band layer takes `starts` and `named: false`
  (`src/ui/charts/types.ts`), and `formatValueRange` in `src/ui/format` writes a low and a
  high as one phrase. The Timeline waits for the top bar's week before it opens its window.
  Tests: `tests/ui/timeline.test.ts`, `tests/ui/charts/series.test.ts`, and "the Timeline
  on the real core" in `tests/e2e/app-start.e2e.ts`. Not built: a control for the baseline
  window (FEATURES A85), the band in the evidence drawer.
- The settings preview and the goals text box are in `src/app/views/prefs/`
  (`preview-rules.ts`, `preview-state.ts`, `ChangePreview.tsx`, `GoalsText` in `Prefs.tsx`);
  NOTES U31. `tests/ui/prefs-preview.test.ts` covers the rules and the flow on the mock core,
  and `tests/e2e/app-start.e2e.ts` previews and applies a rule on the real core.
- Claude in the interface (NOTES U32): the Week screen's controls are `ClaudeBar.tsx`, with
  the rules in `week/fable-rules.ts` and the running state in `week/fable-state.ts`; the
  Transparency Ledger is `evidence/Ledger.tsx` with `ledger-rules.ts` (`--hash evidence/claude`).
  In the `app` preview `window.demo.write()` asks Claude for the week on screen,
  `window.demo.ledger()` opens the newest record, and `?noclaude` is a window where Claude
  cannot be asked. Tests: `tests/ui/claude-briefing.test.ts`, `tests/ui/ledger.test.ts`.
- Reactions, the briefing after an import and the record link in Ask (NOTES U37): a card's
  reaction is kept under `changed:<the card's first evidence id>` with `origin` and `title`
  (`reactionOf` in `week/fable-rules.ts`, `reactionKey` in `week/reaction-rules.ts`);
  `import/state.ts` calls `onImportPublished` listeners when an import publishes, and
  `week/after-import.ts` then asks Claude for the newest week if "Brief each import" is on
  and Claude can be asked; "What Claude was given" in Ask opens the answer's own record.
  Tests: `tests/ui/after-import.test.ts`, `tests/ui/reactions.test.ts`, and "Claude's
  briefing after an import" in `tests/e2e/app-start.e2e.ts` (it needs an export with full
  weeks: the tiny synthetic one has no week to brief).
- Exports in Downloads (NOTES U34): `src/app/downloads.ts` watches while the person's own
  vault is open from its folder on the Mac; the card is `import/FoundCard.tsx` with its words
  in `import/found-rules.ts`; the top bar's "New export" button is in `shell/Shell.tsx`; the
  search command and Command-I call `importLatest()`. Tests: `tests/ui/downloads.test.ts`
  and the "waiting in Downloads" part of `tests/e2e/disk-vault.e2e.ts`.
- Backups and restore (NOTES U35): the state and every step are in `src/app/backups.ts`
  (`backUpNow`, `refreshBackups`, `setBackupFolder`, `askRestore`, `restoreBackup`), the
  controls in `views/prefs/Backups.tsx`, the words in `views/prefs/backup-rules.ts`. They
  show only for the person's own vault on the Mac. Command-Shift-B and the search command
  "Back up the vault now" start a backup. A restore backs up the vault as it is first. To
  picture a part lower on the Settings page:
  `--eval "(demo.backups('list'), new Promise(r => setTimeout(() => { document.querySelector('.pf-backup-list')?.scrollIntoView({block:'center'}); setTimeout(r, 400); }, 700)))"`.
  After a failed seal "Discard this copy" removes Meridian's unsealed copy
  (`discardPendingBackup`, NOTES U37; preview with `demo.backups('failed')` and
  `demo.backups('discarded')`).
  Tests: `tests/ui/backups.test.ts` and the "backing up and restoring" part of
  `tests/e2e/disk-vault.e2e.ts`. "Back up after each import" (NOTES U43) is a switch in the
  same block, off until turned on and kept in `localStorage`; `installBackupAfterImport` in
  `backups.ts` starts one backup per published import, never two at once; preview with
  `demo.backups('done', true)` or `demo.backups('failed', true)`. Not built: a pointer to
  restore in the first-run setup, "Reveal Vault in Finder".
- Meridian as a Mac app (NOTES U36): `src/app/mac-app.ts` sets the window's options once
  per load from `main.tsx`, before the vault opens, and says where the page is running.
  `html[data-window="mac"]` (rules at the top of `shell/shell.css`) lays the frame out
  around the window's buttons; `shell/WindowNote.tsx` is the request to quit and reopen;
  `views/prefs/MacApp.tsx` with `mac-rules.ts` is the install offer in Settings and the
  setup. In the app's own window, `main.tsx` calls `startQuickLogKey` so Option-Shift-L brings
  the window up with the quick check-in open (NOTES U42); Settings' row about it is
  `QuickLogKey` in `MacApp.tsx` with `quickKeyWords` in `mac-rules.ts` (preview:
  `demo.quickKey(state, run)`, states on, ask, denied, taken, full, failed). Tests:
  `tests/ui/mac-app.test.ts`, and "Meridian as a Mac app" and "the quick check-in's global
  key" in `tests/e2e/disk-vault.e2e.ts`.
  Not checked on a real Mac: the buttons against the layout, the drag strip, whether the
  window's material should show through the page, and the global key.
- The Log (NOTES U39) is `--hash log`: `views/log/Log.tsx` with the form (`Composer.tsx`),
  the journal (`Journal.tsx`), the 0 to 10 picker (`RatingRow.tsx`) and the floating quick
  check-in (`QuickLog.tsx`, mounted in `App.tsx`, opened by `N` and `quickLogOpen` in
  `ui.ts`). Every rule and word is in `log-rules.ts`; the form being filled in, saving and
  the journal's choices are in `log-state.ts` (`saveDraft`, `saveQuick`, `startEdit`). The
  Log reads its clock from `logClock.now`, which the preview sets to the moment the mock's
  data ends. In the preview: `window.demo.quickLog()`,
  `window.demo.logForm('symptom', { key: 'headache', amount: 4 })` and
  `window.demo.logSave()`. Tests: `tests/ui/log.test.ts` and "the Log on the real core" in
  `tests/e2e/app-start.e2e.ts`. Option-Shift-L opens the same panel from any app in the
  installed app (NOTES U42). Not built: scheduled prompts, the inbox and CSV mapping, a
  panel over other apps (overlay).
- Soreness pins (NOTES U40) are on the Body screen: `views/body/Soreness.tsx` (the pin form
  and a region's list), `soreness-rules.ts` (every rule: the form, which pins the body
  draws, the words) and `soreness-state.ts` (`pinMode`, `pinDraft`, `placePin`, `savePin`,
  `changePin`, `logAgainAt`). `S` or "Log soreness" turns a click into a pin. A pin for a
  region as a whole sits at `surfacePointOf(region)` in `src/ui/atlas/pins.ts`. In the
  preview: `window.demo.soreMode()`, `window.demo.sorePin(0.275, 1.08, { intensity: 7,
  type: 'tight' })` (sideways and height in metres, a ray from the front; pass `true` last
  for the back) and `window.demo.soreSave()`. Tests: `tests/ui/soreness.test.ts` and
  "soreness pins on the real core" in `tests/e2e/app-start.e2e.ts`. The mock core has no
  soreness entries, so previews start with none.
- A region's panel on the Body screen shows the core's episodes
  (`core.logs.regionHistory`), each with its sessions, how it ended and links to the
  Timeline; journal rows and soreness rows can be withdrawn and put back in the same visit
  (NOTES U41). In the preview, `window.demo.soreStory()` writes an invented run of soreness
  in the left forearm so the episodes can be seen. Asked of the core thread and not there
  yet: the session window (72 hours) and the episode gap (7 days) in the contract, and a
  way to list entries withdrawn earlier.
- On main from the core's pull request 61 and not used yet:
  `MacPlatform.speech` (`speak`, `stop`, `voices`) for reading
  a briefing aloud; `isRetrospective` in `@/contracts/log-rules` for A77's toggle.
- On main once the core's branch `opus/csv-mapping` is merged, and not used yet: the CSV
  import's core (NOTES S32 to S37, shapes and every rule in `src/contracts/csv.ts`).
  `core.logs.csvInspect({ name, file })` (or `{ name, text }`) gives the delimiter, header, row
  count, first five rows, each column's type with the share that parses, a `suggested` mapping
  and the `saved` mapping for this header, if any; `csvImport({ name, file, mapping, save?,
  zone?, dryRun? })` adds the rows as log entries (`lane: "csv"`) and returns `added`,
  `present` (already imported), `blank`, `skipped` (line, column, reason and a sentence) and
  the first and last time; call it with `dryRun: true` as the mapping changes for the preview.
  `csvMappings()` lists saved mappings and `csvRemoveMapping(id)` forgets one. Header names,
  sample cells and skip sentences are the file's text: `textContent` only. A column with
  `orderAmbiguous` needs the person to choose day first or month first.
- A screen's keys (`useHotkeys`) are bound as the screen is put on the page, not a frame
  later. `overlayOpen()` in `src/app/overlays.ts` says whether a panel sits over the screen;
  a screen's own Escape should check it.
- Accessibility, the non-visual half (NOTES U44 to U46, done by a core-thread helper on 4 Dec
  2026): axe-core audited every screen, the seven Evidence sections and the panels (drawer,
  search, shortcuts, quick check-in, Log form, importer states, receipts, Ask, a record sent
  to Claude, soreness, backups, the six setup steps) at desktop and 400 px, and a Tab walk
  went through each screen and panel. Names, landmarks, heading levels, the page language
  and the tooltip were fixed with markup only; screenshots before and after match.
  `npm run e2e -- tests/e2e/a11y` (89 states, eleven of them What if? and five the Body trends, both widths) fails on any serious or critical
  axe finding except colour contrast, and prints moderate ones. Focus now goes back to the
  opener when search, the shortcuts sheet or the evidence drawer closes
  (`useFocusReturn` in `src/ui/kit/focus-return.ts`; the same test checks five panels). Left for this thread, as
  visual questions: (1) the Log journal's row actions are dimmed to `opacity: 0.55` until
  hover or focus (`.lg-row-actions` in `log.css`), so "Change" is 3.44:1 in Night and
  2.68:1 in Daylight against 4.5:1 needed, and the icon buttons beside it are as faint;
  (2) axe cannot judge text on glass and gradient surfaces, so those need a look by eye;
  (3) the focus ring, sizes and motion were not reviewed. Only the Night theme was audited
  for everything; Daylight was audited for contrast at desktop width.
- `core.planner` for What if? (part 1 uses `usualWeek`, `arithmetic`, `history`, `forecast`,
  `scenarios`, `scenario`, `save` and `archive`; the rest waits for part 2; pull requests 55, 57 and 58,
  NOTES L1 onward, shapes in `src/contracts/planner.ts`): `usualWeek(week)`,
  `arithmetic({ week, blocks, base?, constraints?, zone? })`, `history(q)` and
  `forecast(q)` (call them when a drag ends, they take 10 to 40 ms), `minimumChange(...)`,
  `substitute(...)`, `scenarios()`, `scenario(id)`, `save(input)`, `archive(id)`, and from
  pull request 63 `frontier({ week, blocks, priorities?, constraints?, zone? })`, which gives
  the trade-off chart its points (`points[0]` is the plan as it is; draw the ids in `shown`,
  list the rest; `exhaustive` false means some weeks may be missing, and `lines` says so). A
  `PlanEdit.change` can now be "removed", with `to` null. `planArithmetic` in `src/planner/arithmetic.ts` is the same sum as a plain
  function, for redrawing while a block is dragged; call `planner.arithmetic` when the drag
  ends. Block times are wall-clock minutes from 00:00 on the plan week's Monday, and a
  block's label is the person's own text.
- The real import's progress now reports stage, derive, facts, publish, done in that order
  and fills `receipt.thinCoverageDays` (pull request 43); the receipt and the Portal have not
  been checked against it yet.
- The release pass's second batch (NOTES U64) walked the built page on the real core from
  setup and import through every screen, Ask and search in both themes, and read each
  picture. Fixed from it: the page jumping when Ask or the import screen closed, a tooltip
  keeping old words, the Body regions matched to the core's metric ids, a Whole body panel
  for weight and body composition, a small change written as "+0%", and two plurals. The
  phone width of Log, Evidence, Settings and Ask was read too.
- The third batch (NOTES U65) looked inside each Body panel on the real core. The Body now
  lists the day table's columns, so the Head shows time asleep, sleep efficiency, sleep onset
  and wake time there; rows with a week summary lead and the rest fold under one line; a
  breathing rate is written in breaths a minute; and the raw sleep intervals are no longer a
  Timeline lane. The core lists the nightly columns as metrics (its pull request 87), which
  gives the Timeline its Time asleep lane on the real core.
- The same batch read Evidence, the Sleep lens, Settings, Ask, search, Log and the seven steps
  of designing a trial on the real core (NOTES U66). Evidence now lists only what was
  recorded (61 kinds, not the 76 metrics the core lists), writes a day's sample counts as
  samples, gives a source with no records no dates, and writes a source's rank in words;
  the sleep efficiency lane reads as a percentage.
- The fourth batch (NOTES U67) read every screen and panel at the Mac window's smallest
  size, 1100 by 720: 34 pictures of the preview, none overflowing or scrolling sideways.
  Fixed from it: the Evidence inventory's cut names and dates beside its dictionary entry,
  Apple's record type breaking inside a word, a block's times cut short on the What if?
  calendar, and the trial schedule's key wrapping.
- The fifth batch (NOTES U68) read the real engine's walk at that size and the Timeline's
  Day zoom on the real engine. A nightly value (time asleep, sleep onset) is drawn flat
  across its day once a day is wide on screen, with its usual range; a reading taken a few
  times a day gets a dot large enough to see; an axis never repeats a number; an empty
  lane says "Nothing recorded in this stretch"; a metric recorded a few times a week no
  longer has every other day hatched; and the trial designer's "Usual range" column is
  "Range width". A real-core walk must set the browser's zone to the export's (U68).
- The sixth batch (NOTES U69) walked the built page on the real core with the owner's own
  export; the pictures stay outside the repository. Fixed from it: a Timeline zoom button
  keeps the chosen week whole and shows whole days, and the title names days only; a
  heart-rate line crosses up to ten minutes without a reading; an axis has a second number
  wherever one fits; a Body row's change is the written value minus the written usual one,
  as the core now writes it; a breathing rate says "breaths/min" on its Timeline lane and
  in Evidence; a What if? block's times fit a day's column at every window size; and the
  keyboard-only investigation waits for a button it can use.
- The seventh batch (NOTES U70) repeated that walk in the daylight theme and at 1100 by
  720. Two small fixes: the inventory's unit column holds "breaths/min", and a source or a
  metric recorded on one day says that day once. And one fault in the app, found through
  the keyboard-only test: a claim on the Week pressed before its figure appeared opened an
  empty evidence drawer that stayed empty. A claim now names its fact from the start.
- The eighth batch (NOTES U71) pressed through the built page on the real export: every
  claim, citation, body region and evidence row, search, the trial designer for six kinds
  of outcome, Ask and the quick check-in, with a scan of the text after each press. One
  fault: a trial about a breathing rate wrote "bpm". The designer, the readout and the
  repeats now write "breaths/min", with one decimal, as the core's sentences do.
- The ninth batch (NOTES U72) used the built page on the real export: questions asked of
  the engine on this Mac, a check-in logged, sixty weeks stepped back, a trial locked, a plan
  block moved. Two interface fixes: the empty Ask panel no longer offers a question about a
  rating a new vault does not hold, and a week of an earlier year says its year in the top
  bar, on the Week and on the Body.
- Version 1 is published (version 7, main befd6f5). Part 2 is built on the shared branch
  `part2` (pull requests go against it, not main; main takes only fixes to version 1) and
  is published at milestones.
- Part 2, Medications (NOTES U73, 5 Dec): `--hash meds`, key 0. `views/meds/Meds.tsx` (the
  day card, the history grid, the medicine list), `Forms.tsx` (the dose form and the
  medicine form, each in a drawer), `QuickDoses.tsx` (the open doses inside the quick
  check-in), with the rules in `meds-rules.ts`, what is asked of the core in
  `meds-actions.ts` and the forms' state in `meds-state.ts`. Doses are logged by hand only
  (Devesh, 5 Dec: Apple Health does not export its medication log), so the preview's vault
  has no Health doses; `--query health` shows a vault whose export carried some and
  `--query nomeds` an empty list. Preview states: `window.demo.dose('new' | 'near')` and
  `window.demo.medicine('new' | 'edit')`. Tests: `tests/ui/meds.test.ts`,
  `tests/e2e/meds.e2e.ts`, six states in the accessibility check, and "Medications on the
  real core" in `tests/e2e/app-start.e2e.ts`. Not built: the panel that pairs or parts a
  dose's two records (no vault has a pair), a dose from the Week screen, and reminders at a
  scheduled time (the core thread's menu bar work, with a Settings row).
- Body, the trends under the body (NOTES U75; Devesh, 5 Dec): `views/body/Trends.tsx` asks
  `core.forecasts.trends` for the measures of the selection in one call and lays the charts
  out, `Trend.tsx` draws one, `trend-rules.ts` places it (no DOM) and `trend-state.ts` keeps
  the span and whether the section is open. Spans of 3 months, 6 months and 1 year; a clear
  trend carried on dotted inside its band, an unclear one carried on flat in grey, too few
  days joined thinly with the core's reason and a longer span offered. The Body screen
  scrolls now, with the side panel staying in place. Preview states: `demo.region(id)` and
  `demo.trends(span, open)`. Tests: `tests/ui/body-trend.test.ts`,
  `tests/e2e/body-trends.e2e.ts`, five states in the accessibility check, and "the Body
  trends on the real core" in `tests/e2e/app-start.e2e.ts`.
- Next in order: the rest of What if? part 2 (side by side on `planner.compare`, then saving for the week
  and plan against what happened on `versusActual`, NOTES L13 and L14, then a plan from a
  calendar file), the insights inbox (`core.insights`, NOTES I1 to I10), then Lab, Canvas,
  the Timeline's remaining lenses, the CSV mapping screen and the motion pass.

## Progress, weighted

| Piece | Weight | Done | Notes |
|---|---:|---:|---|
| Design system, component kit, formatting | 8 | 8 | Merged, screenshots checked in both themes |
| App frame: rail, top bar, selection, palette, shortcuts, phone layout | 6 | 6 | Now also starting the real core, switching to and from the demo vault, the message when a vault cannot open, and the layout inside the Mac app's own window |
| Chart kit | 10 | 9.5 | Checked; no touch pinch yet |
| 3D Body Atlas | 10 | 8.5 | Checked in both themes; a pin placed by a click is tested on the built page; pinch and a real GPU not exercised |
| Import animation (Portal) | 4 | 4 | Merged |
| Week screen and evidence drawer | 9 | 9 | Charts in cards and drawer (daily or weekly bins), card reactions, Claude's briefing when asked for |
| Timeline | 8 | 5 | Lanes, seven lenses, zoom from all history to minutes, chosen-range actions and your usual range behind each lane at day and week bins, checked in both themes at desktop and phone width and on the real core; day replay, event alignment, clock versus body time and the calendar lens are not built |
| Body screen (Atlas plus region panels) | 4 | 3.95 | Checked in both themes, with soreness pins, each region's episodes from the core with the sessions near them, and its list of entries; the body shown in a vault with nothing imported; regions matched to the core's own metric ids, and a Whole body panel for weight and body composition (NOTES U64); panels list the day table's columns, checked on the real core, with summarised rows first and the rest folded (NOTES U65) |
| Import, receipt, review and Evidence screens | 8 | 7.7 | Import layer, receipt, review, the six Evidence sections (listing recorded metrics only, with sample counts written as samples, NOTES U66), the list of everything sent to Claude and the offer of an export found in Downloads are done; raw sample tables and the device bridge are not |
| Log | 4 | 3.2 | The form for seven kinds of entry, the journal with changes and every earlier version, withdrawing an entry and putting it back, the quick check-in on N and soreness pins placed on the body, checked in both themes at desktop and phone width and on the real core; scheduled prompts, the inbox and CSV mapping are not built |
| What if? | 7 | 4 | Part 1: the week calendar with blocks that drag, resize, copy and lock, the exact sums following the hand, similar past nights, a forecast only where earned, and saved scenarios, checked in both themes at desktop and phone width and on the built page with the real core. Part 2 so far: the card that finds a change (smallest change, fit something in, trade-off chart), checked in both themes and at phone width on the preview; scenarios side by side, calendar import and plan versus actual are not built |
| Experiments | 5 | 4.5 | The designer in seven steps, the list, the trial page with its calendar and record check, the readout with four verdicts, the comparison of repeats and today's routine on the Week, checked in both themes at desktop and phone width on invented trials and by a built-page test on the real core (NOTES U62). No one-tap rating on the today card; value-of-information prompts (A70) not built |
| Lab | 5 | 0 | |
| Canvas | 3 | 0 | |
| Ask | 3 | 2.8 | Conversation, definitions, charts and go-to on `core.ask`; answers on this Mac where Claude cannot be asked; each answer opens its own record of what Claude was given; saved conversations list not built |
| Settings and onboarding | 3 | 2.95 | Settings screen and six-step first run, with the preview of a sleep-date rule or time zone before it is saved and goals in your own words, checked in both themes on the mock and the real core; the vault kept on the Mac from "Create local vault", with the encrypted volume and the FileVault recheck; backups and restore; the offer to install the Mac app; units and the Pro lane key are not built |
| Motion pass, accessibility and visual checks | 3 | 1.5 | Release pass (NOTES U63, U64): every screen state passes the automated accessibility check, quiet buttons no longer dimmed by opacity, the Timeline's event marks have a key, Body region words wrap, one investigation runs by keyboard alone on the real core, and the built page was walked and read on the real core in both themes. The motion pass comes after v1 |
| **Total** | **100** | **81** | About 81 finished and checked |

Outside these weights, added in part 2: the Medications screens (NOTES U73), built and
checked in both themes at desktop and phone width, on the mock and on the real core.
