# Core-code status (Opus thread)

Checkpoint written 1 Dec 2026 (about 3:30 AM Sydney) by the Opus thread. Rewrite this file at
each checkpoint; decisions go in NOTES.md.

## What works on main

- **Import and store** (`src/ingest`, `src/store`): zip reader, byte scanner, record identity,
  columnar bucket objects in pack files, snapshot manifests, reconciliation against HEAD with
  change groups, staging for review and atomic publish (NOTES S1 to S19).
- **Derive** (`src/derive`): sources and priority, minute-level resolution of cumulative types,
  sleep sessions, workouts, travel-aware days, pyramids, the day table, the two-tier derived
  cache, and every query in the contract's shapes (NOTES D1 to D10).
- **Evidence** (`src/evidence`): weekly and daily facts with receipts and `reproduce`, the
  shared fact table, the deterministic weekly briefing, metric states, offline Ask answers, and
  the validator for text (NOTES V1 to V5).
- **The real core** (`src/workers/core/meridian.ts`, `openMeridian`): the whole `MeridianCore`
  in process, plus backup and restore as verified folders. It passes the contract suite on the
  synthetic `patterns` export except the engine test, which is pending (NOTES S20 to S22).
- **The mock core** (`src/contracts/mock`), which the interface uses for previews, now shares
  the briefing, metric states, settings and log validation with the real core.
- **Generator** (`tools/generate`): seeded synthetic exports, presets from `tiny` to `decade`.
- **F0 feasibility page** (`spike/f0`), published privately; Devesh runs it on his Mac.

## In progress

- **Statistics engine** (`src/engine/stats`, branch `opus/engine-methods`, worktree
  `/home/user/wt/engine`): a helper is building the 15 engine methods with tests on the
  `patterns` and `null` presets. When it lands: review, merge, pass it to `openMeridian` as
  `engine`, and drop the pending entry in `tests/contracts/real.test.ts`.

## Next, in priority order

1. Wire the engine into the real core (above).
2. Run the real core in the engine worker and let the app choose it over the mock when a vault
   exists (`src/app/core.ts` belongs to the interface thread: agree the switch with it).
3. The import's derive and facts phases inside the importer, so progress shows them in order.
4. The Fable lane: prompt builder, briefing contract parser, the validator on its output, the
   Transparency Ledger, then Fable's briefing and Ask answers (PLAN.md 24).
5. Platform layer (`src/platform`): vault folder via `desktop.fs`, backups wrapped with
   `hdiutil`, auto-import from Downloads, Keychain.
6. F1 acceptance tests (PLAN.md 30): run each against the real core; 11 needs Devesh's ten
   daily step totals.
7. Known gaps: real sleep coverage has no thin-night detection; receipts read from the derive
   cache lack source counts (V3).

## Environment lessons

- Three or more parallel helpers use up the five-hour usage window quickly; keep to one or two.
- `gh pr create` fails (no GraphQL); use `gh api repos/DeveshRamanan-collab/meridian/pulls` and
  merge with `gh api -X PUT …/pulls/<n>/merge`. Assign PRs to Devesh; review cannot be requested
  from the PR author.
- Push with `git -c push.negotiate=true push`; never force-push; merge `origin/main` into a branch
  that falls behind.
