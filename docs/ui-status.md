# Interface status

Kept by the interface thread (Fable). Read this first when resuming. Decisions are in
NOTES.md (entries U and G); this file is only where things stand.

Last updated: 30 Nov 2026, 10:45 UTC.

## How to resume

- Branch `fable/interface` holds finished, checked work. `fable/wip-snapshot` is a backup of
  the whole working tree, including helper files that are not reviewed yet.
- Helpers work in the same tree, each inside its own directory, and never run git:
  chart kit in `src/ui/charts` (agent `a356ed61645b28195`), 3D Atlas in `src/ui/atlas`
  (agent `a8fe8886ec43eba6f`). Resume a stopped helper with a message to its agent id.
  The import animation in `src/ui/portal` is being finished by the lead.
- Previews: `node tests/ui/shoot.mjs <name>` for `design`, `kit`, `app`, `portal`, and
  `charts` and `atlas` once their demos exist. Images land in `dist/shots/`.
- Data for previews comes from `tests/ui/stub-core.ts` until the core thread merges
  `createMockMeridian` into `src/contracts/mock`; then switch `src/app/demo.tsx` to it and
  delete the stub.

## Progress, weighted

| Piece | Weight | Done | Notes |
|---|---:|---:|---|
| Design system, component kit, formatting | 8 | 8 | Merged or pushed, screenshots checked in both themes |
| App frame: rail, top bar, selection, palette, shortcuts, phone layout | 6 | 5.5 | Ask panel waits for the `ai/ask` contract |
| Chart kit | 10 | 4 | Helper draft, no demo yet, not checked |
| 3D Body Atlas | 10 | 3 | Helper draft, no component or demo yet, not checked |
| Import animation (Portal) | 4 | 2.5 | Helper draft with a demo, one type error, not checked |
| Week screen and evidence drawer | 9 | 0.5 | Stub data written |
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
| **Total** | **100** | **23.5** | About 14 finished and checked, about 9.5 drafted and unchecked |
