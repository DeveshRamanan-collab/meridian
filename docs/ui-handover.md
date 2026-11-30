# Interface work: handover of 30 Nov 2026

For the thread that continues Meridian's design, visual and 3D work. Delete this file once
its contents are done or have moved into NOTES.md.

## Why the work changed threads

The first interface thread started while a plugin that asks for approval on every
`git commit` and `git push` was enabled. Devesh has since disabled it, but a running session
keeps the hooks it started with, so that thread kept asking him. A fresh thread does not.
Devesh's standing asks: no approval prompts, everything at xhigh effort, several helper
agents in parallel, and resume automatically after each 5-hour usage reset.

## What exists

| Path | What it is |
|---|---|
| `src/design/palette.ts` | Every colour for Night and Daylight, family-to-colour mapping, colour arithmetic. The source of truth (NOTES.md U1 to U4). |
| `src/design/scales.ts`, `build-tokens.ts`, `tokens.css` | Type, spacing, radii, motion and layout scales; the generator; the generated stylesheet. Regenerate with `npx tsx src/design/build-tokens.ts`. |
| `src/design/base.css` | Page ground, type classes (`t-11` to `t-72`, `eyebrow`, `mono`), focus ring, `surface-flat`, `surface-glass`, `surface-float`, the `hatch` for missing data, reduced-motion rules. |
| `src/design/tokens.ts` | Live tokens for drawing code: `colors`, `theme`, `reducedMotion`, `pixelRatio` signals, `rgba()`, `springs`, `dur`, `easeOut`, `canvasFont`. |
| `src/ui/motion/frame.ts`, `spring.ts` | The one frame loop; `spring`, `springVec`, `tween` (NOTES.md U5). |
| `src/ui/demo/mount.tsx` | `mountDemo(title, view)` and `DemoSection` for demo pages. |
| `src/design/demo.tsx` | The design-system reference page (preview name `design`). |
| `tests/ui/preview.mjs`, `shoot.mjs`, `lib/build-preview.mjs` | Build a demo into one HTML file; screenshot it in both themes at 1440x900 and 400x860 (NOTES.md U6). |
| `tests/ui/palette.test.ts`, `spring.test.ts` | 22 tests: contrast rules, stylesheet freshness, spring behaviour. |
| `src/contracts/` | Owned by the core-code thread: data types and client interfaces (`MeridianCore`). Build screens against these. |

Checked on 30 Nov 2026: `npm test` and `npm run typecheck` pass, and the `design` demo was
reviewed by screenshot in both themes at desktop width. The phone-width screenshots were
taken but not yet looked at.

## Still owed by the core-code thread

A mock `MeridianCore` backed by seeded synthetic data, `npm run build`, and a way to open
the page against the stand-in for the Mac runtime. It said it would message when they land.
Until then, demos make their own small synthetic inputs (use `src/util/random.ts`).

## Next steps, in order

1. Schedule the automatic resume Devesh asked for (the old thread's two were cancelled),
   and commit this work: the old thread could not commit without asking Devesh again.
2. Start three helper agents in parallel, one per directory below. They share the working
   tree, so they never run git commands that write, never edit `package.json`, `tsconfig.json`
   or anything outside their directory, add no dependencies, and never read
   `/home/user/health-export/`, `/home/user/calibration/` or `/mnt/project-files/`. Each
   delivers a `demo.tsx`, screenshots in both themes at both sizes reviewed by itself, unit
   tests for its pure logic, and a clean `npx tsc --noEmit` for its own files. Each uses
   `@/design/tokens` for every colour and `@/ui/motion` for every animation.
3. Meanwhile build the component kit (`src/ui/kit`) and the app shell (`src/app`) yourself.
4. When the mock core and build arrive: first-milestone screens (import, receipt and review,
   Week with the deterministic briefing, evidence drawer, inventory, data-source and
   duplicate inspectors, coverage map, onboarding, settings), then Timeline, What if? and the
   rest, then the micro-interaction and visual passes.
5. Record decisions in NOTES.md as U (interface) and G (graphics) entries and update
   FEATURES.md states in the same commit as the code. Commit in batches at milestones.

### Helper 1: Body Atlas, `src/ui/atlas/`

PLAN.md 10.3 (line 445), 11.7 (line 595), the Atlas parts of 12.7 (line 661), 26 (line 1573)
and 27 (line 1597). Three.js 0.170.0 is installed with its types.

- A procedural humanoid from lofted and blended capsules, with about 40 named regions painted
  into a vertex attribute; front and back distinguishable. Region ids are the Atlas's to
  define (`BodyRegionId` in the contract is opaque to the core); export the id list, labels,
  groups and a region-to-metric-family hint.
- A Preact component, roughly `<Atlas values={Record<regionId, {intensity, colorKey, empty?}>}
  selected={regionId} onSelect onHover layer time />`, that owns a canvas and nothing global.
- Orbit with inertia, double-click to fly to a region, `R` to reset, left and right arrows in
  45 degree steps, hover lift and label, idle rotation that stops on pointer movement,
  picking through an id buffer at quarter resolution, a layers slider, soreness pins, empty
  regions shown as empty, and a parallel accessible list of regions.
- The look: translucent shell, fresnel rim, glowing layers, floor reflection, both themes.
- Below 720 px and without WebGL: a 2D front and back map with the same props.
- Budget: 60 frames a second on a Mac. Measure with `shoot.mjs atlas --fps 3000` and report
  the software-rendered number.

### Helper 2: the Portal (import visualisation), `src/ui/portal/`

PLAN.md 12.6 (line 654), 8 (line 358), 26 and 27. Driven only by `ImportProgress` and
`ImportReceipt` from `src/contracts/types.ts`.

- A drop zone that behaves like a gravity well, then particles (each standing for about
  10,000 records, coloured by family from `familyCounts`) spiralling into rings, live
  counters, a throughput sparkline, and the real step message for each phase.
- WebGL2 instanced points, about 20,000 at 120 frames a second; a plain progress bar with
  the same counters when motion is reduced or WebGL is missing.
- States: idle, dragging over, importing (every `ImportPhase`), waiting for review, done
  (the receipt headline), failed, cancelled. Cancel is always reachable.
- The demo drives it with a scripted fake progress stream and exposes `window.demo` hooks
  so each state can be screenshotted.

### Helper 3: chart kit, `src/ui/charts/`

PLAN.md 11.3 (line 560), 11.5 (line 572), 11.6 (line 588), 12.3 (line 625), 12.4 (line 634),
26 and 27. Input is `SeriesSlice`, `DayTable`, `SleepSession` and `CoverageMap` from the
contract; the kit never computes statistics, it only draws what it is given.

- An in-house Canvas2D scene graph: time and linear scales, axes, a layout that handles
  device pixel ratio and resizing, and redraws only when something changed.
- Marks: 1.5 px line with glow, baseline band at 8 percent, bars, anomaly rings, real gaps
  where values are NaN, hatch for missing spans, coverage ribbon, hypnogram, sparkline,
  forecast fan (12 to 35 percent), dashed plan outlines, and a line style per evidence
  maturity so it never depends on colour alone.
- Interaction: a time needle that follows the pointer one to one and snaps within 10 px
  (14 px on touch), a range lens with a small toolbar, gridlines on hover, keyboard parity,
  and a shared focus-time signal so linked charts move together.
- "View as table" for every chart, from the same data.
- Budget: scrubbing under 8 ms a frame with five linked charts.

### Yours: kit and shell

`src/ui/kit`: buttons (primary is a bright fill with dark text, magnetic within 48 px),
chips, keys, segmented control, slider, toggle, tooltip, drawer, popover, rolling numbers
(240 ms, 20 ms stagger), skeletons shaped like the data, the seven maturity glyphs
(PLAN.md 11.5), stroked 1.5 px icons at 16 and 20 px, the app icon drawn on a 256 px canvas,
the cursor aura. `src/app`: left rail with the nine destinations and bottom bar below
720 px, the top bar with the shared selection and snapshot indicator, hash router (plain
`#name` only; `settings`, `sidebar`, `customize`, `upgrade`, `downloads` and `comment-*` are
reserved by the host, so Settings needs another name), the selection store (PLAN.md 9), the
hotkeys of PLAN.md 13 and the command palette.
