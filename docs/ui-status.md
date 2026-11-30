# Interface status

Kept by the interface thread (Fable). Read this first when resuming. Decisions are in
NOTES.md (entries U and G); this file is only where things stand.

Last updated: 30 Nov 2026, 11:35 UTC.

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
  `ask()`, `narrow()`, `importer()`, `importing(hide)`, `notExport()` and
  `receipt(outcome)`, for example `--eval "window.demo.receipt('staged_for_review')"`.
- The code has no formatter configuration and uses long lines (about 200 columns). Do not
  run `prettier --write` with its defaults: it rewraps whole files.
- On main and not used by the interface yet: `evidence.factsByIds`, `evidence.metricStates`
  (with an optional better or worse verdict), `briefing.react` and `briefing.reactions`,
  `core.ask`, and soreness pins in the log. The Body screen should move from its adapter
  over `evidence.facts` to `metricStates`, the Week cards should get reactions, and the Ask
  panel can be built.
- Next in order: adopt those calls (Body, Week, Ask), then the Evidence screen and
  Settings, then Timeline (the mock core now serves series at every resolution).

## Progress, weighted

| Piece | Weight | Done | Notes |
|---|---:|---:|---|
| Design system, component kit, formatting | 8 | 8 | Merged, screenshots checked in both themes |
| App frame: rail, top bar, selection, palette, shortcuts, phone layout | 6 | 5.5 | Ask panel waits for the `ai/ask` contract |
| Chart kit | 10 | 9.5 | Checked; no touch pinch yet |
| 3D Body Atlas | 10 | 8 | Checked in both themes; pinch, pin by click and a real GPU not exercised |
| Import animation (Portal) | 4 | 4 | Merged |
| Week screen and evidence drawer | 9 | 8.5 | Charts in cards and drawer; card reactions wait for the contract |
| Timeline | 8 | 0 | |
| Body screen (Atlas plus region panels) | 4 | 3.5 | Checked in both themes; soreness pins wait for the log screen |
| Import, receipt, review and Evidence screens | 8 | 3.5 | Import layer, top-bar pill, receipt and review are done; Evidence screen and import from Downloads are not |
| Log | 4 | 0 | |
| What if? | 7 | 0 | |
| Experiments | 5 | 0 | |
| Lab | 5 | 0 | |
| Canvas | 3 | 0 | |
| Ask | 3 | 0 | |
| Settings and onboarding | 3 | 0 | |
| Motion pass, accessibility and visual checks | 3 | 0 | |
| **Total** | **100** | **50.5** | About 50 finished and checked |
