# Interface status

Kept by the interface thread (Fable). Read this first when resuming. Decisions are in
NOTES.md (entries U and G); this file is only where things stand.

Last updated: 30 Nov 2026, 21:15 UTC.

## How to resume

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
  `receipt(outcome)`, for example `--eval "window.demo.receipt('staged_for_review')"`.
- The code has no formatter configuration and uses long lines (about 200 columns). Do not
  run `prettier --write` with its defaults: it rewraps whole files.
- A screenshot of a state that takes time (an import, an answer) needs the eval to return a
  promise, because the script waits before the eval and only briefly after it:
  `--eval "(window.demo.ask('How did I sleep?'), new Promise(r => setTimeout(r, 2500)))"`.
- On main and not used by the interface yet: soreness pins in the log.
- The Evidence screen's sections open by address for screenshots: `--hash evidence/coverage`
  (also `inventory`, `sources`, `duplicates`, `snapshots`, `imports`).
- Settings is `--hash prefs`. The first-run setup opens by itself on an empty vault:
  `node tests/ui/shoot.mjs app --query empty`, and at a step with
  `--eval "window.demo.onboarding('goals')"` (welcome, vault, time, goals, claude, ready).
- The page entry (`src/app/main.tsx`) opens the real core with `createCore()` (an in-memory
  vault until the platform layer passes a vault folder) and offers the demo vault through
  `src/app/vaults.ts`; NOTES U30. `npm run e2e -- tests/e2e/app-start` drives the built page
  on the real core. In the `app` preview, `?empty` starts from an empty vault with the demo
  on offer, `window.demo.demoVault()` and `window.demo.ownVault()` switch vaults, and `?fail`
  makes the own vault refuse to open (`--query "empty&fail"`, then
  `--eval "window.demo.ownVault()"`).
- The core thread fixed what was seen on the real core (pull request 33): series `coverage`
  is now 1 when a bin was recorded as fully as that measure usually is, so the Timeline's
  coverage ribbon is right as drawn; the receipt headline matches its table; no 34-hour day.
- The Timeline is `--hash timeline`. Its pure rules are in
  `src/app/views/timeline/timeline-rules.ts` (lenses, how a lane is drawn, which level to
  ask for, the window presets); NOTES U29 lists what is not built (baseline band, day replay,
  event alignment, clock versus body time, calendar lens, drag reorder).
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
- Asked of the core thread and not there yet: a setting to turn the briefing after an import
  on or off (until then the interface sends nothing by itself), a record id on an Ask answer,
  and reaction keys that do not depend on a card's position.
- On main from the core thread and not used by the interface yet:
  `query.baselineBand({ metric, range, step, baselineDays?, snapshot? })` for the Timeline's
  baseline band (day and week steps only; `starts` line up with `query.series`), and the Mac
  platform layer in `src/platform` (pull request 37): `openMacPlatform()` gives the vault
  folder for `createCore({ ...(await mac.openVault()), zone })`, FileVault state, the
  encrypted volume, and sealing and opening backup images. `src/app/main.tsx` still starts
  the in-memory vault.
- Next in order: start the vault on disk through the platform layer (page entry, first-run
  setup, backups in Settings), then the Timeline's baseline band, then Log with soreness
  pins, then What if?.

## Progress, weighted

| Piece | Weight | Done | Notes |
|---|---:|---:|---|
| Design system, component kit, formatting | 8 | 8 | Merged, screenshots checked in both themes |
| App frame: rail, top bar, selection, palette, shortcuts, phone layout | 6 | 6 | Now also starting the real core, switching to and from the demo vault, and the message when a vault cannot open |
| Chart kit | 10 | 9.5 | Checked; no touch pinch yet |
| 3D Body Atlas | 10 | 8 | Checked in both themes; pinch, pin by click and a real GPU not exercised |
| Import animation (Portal) | 4 | 4 | Merged |
| Week screen and evidence drawer | 9 | 9 | Charts in cards and drawer (daily or weekly bins), card reactions, Claude's briefing when asked for |
| Timeline | 8 | 4.5 | Lanes, seven lenses, zoom from all history to minutes, chosen-range actions, checked in both themes at desktop and phone width; baseline band, day replay, event alignment, clock versus body time and the calendar lens are not built |
| Body screen (Atlas plus region panels) | 4 | 3.5 | Checked in both themes; soreness pins wait for the log screen |
| Import, receipt, review and Evidence screens | 8 | 7.5 | Import layer, receipt, review, the six Evidence sections and the list of everything sent to Claude are done; import from Downloads, raw sample tables and the device bridge are not |
| Log | 4 | 0 | |
| What if? | 7 | 0 | |
| Experiments | 5 | 0 | |
| Lab | 5 | 0 | |
| Canvas | 3 | 0 | |
| Ask | 3 | 2.7 | Conversation, definitions, charts and go-to on `core.ask`; answers on this Mac where Claude cannot be asked; saved conversations list not built |
| Settings and onboarding | 3 | 2.8 | Settings screen and six-step first run, with the preview of a sleep-date rule or time zone before it is saved and goals in your own words, checked in both themes on the mock and the real core; units, backups, the vault on disk and the Pro lane key are not built |
| Motion pass, accessibility and visual checks | 3 | 0 | |
| **Total** | **100** | **65.5** | About 66 finished and checked |
