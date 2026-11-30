# Core-code status (Opus thread)

Checkpoint written 1 Dec 2026 (about 9 AM Sydney) by the Opus thread. Rewrite this file at
each checkpoint; decisions go in NOTES.md.

## What works on main

- **Import and store** (`src/ingest`, `src/store`): zip reader, byte scanner, record identity,
  columnar bucket objects in pack files, snapshot manifests, reconciliation against HEAD with
  change groups, staging for review and atomic publish (NOTES S1 to S19). An import is derived
  and its newest week's facts worked out before it publishes, so progress shows every step and a
  snapshot that cannot be derived is never published (S26); receipts name thin days (D15).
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
- **Mac platform** (`src/platform`): the vault folder through `desktop.fs`, Keychain secrets,
  FileVault check, Meridian's own encrypted volume, backups sealed in AES-256 images with a
  restore list, auto-import from Downloads, notifications, Dock badge, install offer and the
  fixed window options (NOTES P6 to P12). Tested against a stand-in Mac until F0 runs on one.
- **Generator** (`tools/generate`): writes every planned daylight minute now, so the golden
  tests run on the presets as they are (N7). The **F0 feasibility page** (`spike/f0`) waits for
  Devesh to run it.

## Next, in priority order

1. Statistics results kept with the Transparency Ledger so their receipts survive a restart.
2. F1 acceptance tests (PLAN.md 30) against the real core; test 11 needs Devesh's ten daily step
   totals. AI evaluation set (PLAN 28.4).
3. Anything the interface thread asks for (it keeps its own list in docs/ui-status.md).

## Environment lessons

- Three or more parallel helpers use up the five-hour usage window quickly; keep to one or two.
- `gh pr create` fails (no GraphQL); use `gh api repos/DeveshRamanan-collab/meridian/pulls` and
  merge with `gh api -X PUT …/pulls/<n>/merge`. Assign PRs to Devesh; review cannot be requested
  from the PR author.
- Push with `git -c push.negotiate=true push`; never force-push; merge `origin/main` into a branch
  that falls behind.
