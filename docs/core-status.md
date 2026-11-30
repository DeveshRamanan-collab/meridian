# Core-code status (Opus thread)

Checkpoint written 1 Dec 2026 (about 8 AM Sydney) by the Opus thread. Rewrite this file at
each checkpoint; decisions go in NOTES.md.

## What works on main

- **Import and store** (`src/ingest`, `src/store`): zip reader, byte scanner, record identity,
  columnar bucket objects in pack files, snapshot manifests, reconciliation against HEAD with
  change groups, staging for review and atomic publish (NOTES S1 to S19).
- **Derive** (`src/derive`): sources and priority, minute-level resolution of cumulative types,
  sleep sessions, workouts, travel-aware days (the export ends a trip, D12), pyramids with
  coverage against the usual (D11), the day table, the two-tier derived cache (a cached
  snapshot lists metrics in full, S25), the baseline band (D13) and every query in the
  contract's shapes.
- **Evidence** (`src/evidence`): weekly and daily facts with receipts and `reproduce`, the
  shared fact table, the deterministic weekly briefing, metric states, offline Ask answers, and
  the validator for text (NOTES V1 to V5).
- **Statistics engine** (`src/engine`): 15 methods, citable results (S24).
- **Claude, lane R** (`src/ai`): prompt builder, Fable's briefing and Ask with tools, the
  validator on every reply, the Transparency Ledger, and the `sample` bridge from the page into
  the core's worker (NOTES A1 to A5, W11).
- **The real core** runs in a worker (`createCore()` in `src/workers/start.ts`) and passes the
  whole contract suite; the mock shares its briefing, states, settings, preview and band code.
- **Generator** (`tools/generate`) and the **F0 feasibility page** (`spike/f0`, Devesh runs it).

## Next, in priority order

1. Platform layer (`src/platform`): the vault folder through `desktop.fs`, backups wrapped with
   `hdiutil`, auto-import from Downloads, Keychain, FileVault check; then tell the interface
   thread which options to pass `createCore` (fs, path, encrypted).
2. The import's derive and facts phases inside the importer, so progress shows them in order.
3. Per-day source counts kept in the derived cache, so receipts read after a restart name their
   sources (V3); engine results kept with the ledger so their receipts survive a restart.
4. Thin-night detection for sleep coverage; generator daylight density fix (N7) and golden
   tests at preset density.
5. F1 acceptance tests (PLAN.md 30) against the real core; 11 needs Devesh's ten daily step
   totals. AI evaluation set (PLAN 28.4).

## Environment lessons

- Three or more parallel helpers use up the five-hour usage window quickly; keep to one or two.
- `gh pr create` fails (no GraphQL); use `gh api repos/DeveshRamanan-collab/meridian/pulls` and
  merge with `gh api -X PUT …/pulls/<n>/merge`. Assign PRs to Devesh; review cannot be requested
  from the PR author.
- Push with `git -c push.negotiate=true push`; never force-push; merge `origin/main` into a branch
  that falls behind.
