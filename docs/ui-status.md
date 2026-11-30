# Interface status

Kept by the interface thread (Fable). Read this first when resuming. Decisions are in
NOTES.md (entries U and G); this file is only where things stand.

Last updated: 30 Nov 2026, 11:10 UTC.

## How to resume

- Branch `fable/interface` holds finished, checked work and is merged into main one pull
  request at a time (Devesh approved merging interface pull requests once tests pass).
- No helpers are running. The chart kit (`src/ui/charts`) and the 3D Atlas (`src/ui/atlas`)
  were written by helpers, reviewed and committed; they are now maintained here.
- Previews: `node tests/ui/shoot.mjs <name>` for `design`, `kit`, `app`, `portal`, `charts`
  and `atlas`. Images land in `dist/shots/`. Add `--eval "window.demo.evidence()"` to the
  `app` preview for the evidence drawer.
- Data for previews comes from `tests/ui/stub-core.ts` until the core thread merges
  `createMockMeridian` into `src/contracts/mock`; then switch `src/app/demo.tsx` to it and
  delete the stub.
- Asked of the core thread, to be added to the contract after the mock lands: a call that
  stores a reaction to a briefing card, the `ai/ask` call, and one call that returns several
  facts at once.
- Next in order: the Body screen around the Atlas, then Timeline, then the import review
  and Evidence screens.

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
| Body screen (Atlas plus region panels) | 4 | 0 | |
| Import, receipt, review and Evidence screens | 8 | 0 | |
| Log | 4 | 0 | |
| What if? | 7 | 0 | |
| Experiments | 5 | 0 | |
| Lab | 5 | 0 | |
| Canvas | 3 | 0 | |
| Ask | 3 | 0 | |
| Settings and onboarding | 3 | 0 | |
| Motion pass, accessibility and visual checks | 3 | 0 | |
| **Total** | **100** | **43.5** | About 43 finished and checked |
