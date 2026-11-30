# Interface status

Kept by the interface thread (Fable). Read this first when resuming. Decisions are in
NOTES.md (entries U and G); this file is only where things stand.

Last updated: 30 Nov 2026, 11:00 UTC.

## How to resume

- Branch `fable/interface` holds finished, checked work and is merged into main one pull
  request at a time (Devesh approved merging interface pull requests once tests pass).
  `fable/wip-snapshot` is a backup of the whole working tree, including helper files that
  are not reviewed yet.
- One helper is still working in the same tree and never runs git: the 3D Atlas in
  `src/ui/atlas` (agent `a8fe8886ec43eba6f`). Resume a stopped helper with a message to its
  agent id. The chart kit helper has finished and its work is committed.
- Previews: `node tests/ui/shoot.mjs <name>` for `design`, `kit`, `app`, `portal`, `charts`,
  and `atlas` once its demo is checked. Images land in `dist/shots/`.
- Data for previews comes from `tests/ui/stub-core.ts` until the core thread merges
  `createMockMeridian` into `src/contracts/mock`; then switch `src/app/demo.tsx` to it and
  delete the stub.
- Asked of the core thread, not yet in the contract: a call that stores a reaction to a
  briefing card, the `ai/ask` call, and one call that returns several facts at once.

## Progress, weighted

| Piece | Weight | Done | Notes |
|---|---:|---:|---|
| Design system, component kit, formatting | 8 | 8 | Merged, screenshots checked in both themes |
| App frame: rail, top bar, selection, palette, shortcuts, phone layout | 6 | 5.5 | Ask panel waits for the `ai/ask` contract |
| Chart kit | 10 | 9 | Committed and checked; no touch pinch yet, day bins ignore daylight saving |
| 3D Body Atlas | 10 | 6 | Helper draft with component, demo and tests; not checked yet |
| Import animation (Portal) | 4 | 4 | Merged |
| Week screen and evidence drawer | 9 | 7 | Built and checked on stub data; charts in cards and drawer still to add |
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
| **Total** | **100** | **39.5** | About 33 finished and checked, about 6 drafted and unchecked |
