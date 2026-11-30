# Core-code status (Opus thread)

Checkpoint written 30 Nov 2026, 05:58 UTC, when the first Opus thread handed over to a fresh
Opus thread (the old session had a plugin hook loaded that asked for approval on every
commit and push). Update this file at each checkpoint; decisions go in NOTES.md.

## On main

- PR #1 (from the Fable thread): scanner, record identity, zip reader, SHA-256, CRC-32,
  time zones (`src/util/tz.ts`), hashing (`src/util/hash.ts`), vendored runtime types
  (`src/platform/contract/*.d.ts`), `tools/bench.ts`. 61 tests.
- PR #2: `src/contracts/` (types.ts and clients.ts: `MeridianCore` with ingest, vault,
  query, evidence, briefing, logs, engine), `src/util/random.ts` (seeded RNG),
  `src/util/num.ts` (NaN-aware median, quantile, MAD, ranks, normal CDF and inverse),
  NOTES.md W1 to W3 (the split). 66 tests pass, typecheck clean.
- This branch (`opus/build`): `scripts/build.mjs` (single-file fragment build with `?worker`,
  `?raw`, `?base64` imports; verified in Chromium: a Blob-URL worker echoes a string
  containing `</script>`), `scripts/serve.mjs` (watch, rebuild, serve wrapped page on
  http://127.0.0.1:5178/), `src/workers/spawn.ts`, `src/env.d.ts`.

## Not on main

- `fable/handover-wip` (remote branch): `tools/generate/` (world.ts, emit.ts, no CLI, no
  tests) and `tests/harness/` (desktop/sample/tts/dictation/downloads stand-in, no tests).
  Typechecks, never run, unreviewed. Each has a HANDOVER.md with its full brief, which is
  the spec. Cherry-pick commit f953d3b onto a new branch to continue.

## Next, in priority order

1. **Mock core** `createMockMeridian()` in `src/contracts/mock/` (the Fable thread is
   waiting on it to build screens). Must implement every `MeridianCore` member with seeded,
   realistic, internally consistent synthetic data (about 80 weeks, Sydney DST correct via
   `src/util/tz.ts`, planted patterns), plus contract tests. Then tell the Fable thread.
2. **F0 feasibility page** (`spike/f0/`, spec in tests/harness/HANDOVER.md piece B and
   PLAN.md section 3) and finishing `tests/harness/` (piece A). Devesh runs F0 on his Mac.
3. **Generator**: finish `tools/generate` (CLI, tests that scan back to ground truth).
4. **Store, reconciliation, import pipeline** per NOTES.md S11 to S15, then F1 acceptance
   tests 1 to 10 and 12.
5. **Derive**: source resolution, sleep sessions, pyramids, day table (PLAN.md 16.7, 17.3,
   17.4); calibrate on the real export outside the repo.
6. Parallel pure modules (were briefed to helpers, none produced code before the usage
   limit stopped them): `src/engine/stats/` (baselines, Theil–Sen and Hamed–Rao
   Mann–Kendall, BOCPD change points, anomalies, Spearman and lag scan, BH FDR, weekly
   summaries), `src/engine/match/` + `resample.ts` + `decompose.ts` + `robustness.ts`
   (matched days, look-alikes, analogues, Oaxaca, multiverse), `src/ai/` + `src/evidence/`
   (display rounding, briefing contract parser, validator per PLAN 20.4, deterministic
   briefing, prompt builder, ledger), `src/planner/` (scenario model, exact arithmetic,
   usual week, minimum-change DP and beam search, frontier, plan versus actual, F3 tests).
   Give each helper its own worktree and file set; helpers commit locally, the lead pushes.

## Environment lessons

- The usage window was used up in about 25 minutes by five parallel helpers. Prefer two or
  three helpers at a time. When the limit hits, schedule a one-shot resume for the reset
  (Devesh asked for that) and carry on.
- `gh pr create` fails (no GraphQL); use `gh api repos/DeveshRamanan-collab/meridian/pulls`.
  Review cannot be requested from the PR author (Devesh's account), so only assign.
