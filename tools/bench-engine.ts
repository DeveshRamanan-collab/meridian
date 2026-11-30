/**
 * Times every engine method on a synthetic generator preset.
 *
 *   npx tsx tools/bench-engine.ts [preset …]        default: year
 *
 * Generates the preset, imports it into an in-memory vault, derives the snapshot and builds the
 * day frame the way the app does, then runs each method with its default parameters and with a
 * heavier variant (longest window, most lags, most folds). Each line is the median of 5 runs
 * after one warm-up. Synthetic data only.
 */
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "../src/derive/derive";
import { workouts as queryWorkouts } from "../src/derive/query";
import { sourceIdFor } from "../src/derive/sources";
import { addLogColumns, frameFromDayTable } from "../src/engine/frame";
import { ENGINE_METHOD_NAMES, runEngine, type EngineContext } from "../src/engine/run";
import { MemoryFs } from "../src/store/fs";
import { importArchive } from "../src/store/importer";
import { Vault } from "../src/store/vault";
import { isoDate } from "../src/util/tz";
import { preset, renderToBytes } from "./generate/index";
import { World } from "./generate/world";
import type { EngineMethod } from "../src/contracts/clients";

const RUNS = 5;

async function build(name: string) {
  const t0 = performance.now();
  const p = preset(name, 1);
  const { bytes, truth } = renderToBytes(new World(p.options), p.snapshots, 0, { format: "zip" });
  const tGen = performance.now();
  const vault = await Vault.open(new MemoryFs());
  const receipt = await importArchive(vault, {
    source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
    name: "export.zip",
    importedAt: 1_800_000_000,
  });
  const derived = await deriveSnapshot(vault, receipt.snapshot!, { ...DEFAULT_DERIVE_SETTINGS, sourcePriority: truth.sourcePriority.map((n) => sourceIdFor(n)) });
  const tDerive = performance.now();
  const frame = addLogColumns(
    frameFromDayTable(derived.days),
    truth.logs.map((l) => ({ at: l.time, kind: l.kind, key: l.name, value: l.value })),
    DEFAULT_DERIVE_SETTINGS.zone,
  );
  const tFrame = performance.now();
  const workouts = queryWorkouts(derived, { range: { start: 0, end: 4_000_000_000 } });
  console.log(
    `${name}: ${frame.dates.length} days, ${Object.keys(frame.columns).length} columns, ${workouts.length} workouts ` +
      `(generate ${((tGen - t0) / 1000).toFixed(1)} s, import and derive ${((tDerive - tGen) / 1000).toFixed(1)} s, frame ${(tFrame - tDerive).toFixed(0)} ms)`,
  );
  return { frame, ctx: { workouts, zone: DEFAULT_DERIVE_SETTINGS.zone } as EngineContext };
}

function time(f: () => unknown): number {
  f();
  const t: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const s = performance.now();
    f();
    t.push(performance.now() - s);
  }
  return t.sort((a, b) => a - b)[Math.floor(RUNS / 2)];
}

for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ["year"]) {
  const { frame, ctx } = await build(name);
  const first = isoDate(frame.firstDay);
  const heavy: Partial<Record<EngineMethod, Record<string, unknown>>> = {
    matched_days: { from: first },
    analogues: { from: first, k: 30 },
    lag_scan: { from: first, maxLag: 14 },
    changepoints: { from: first, maxChanges: 10 },
    within_between: { from: first },
    robustness: { from: first },
    counterexamples: { from: first, k: 20 },
    response_curve: { from: first, bins: 12 },
    pattern_search: { from: first, k: 20 },
    backtest: { folds: 26 },
    trend: { from: first },
    lookalikes: { kind: "workout", from: first, k: 30 },
  };
  let worst = 0;
  console.log(`${"method".padEnd(18)} ${"defaults".padStart(10)} ${"heavier".padStart(10)}  heavier parameters`);
  for (const m of ENGINE_METHOD_NAMES) {
    const a = time(() => runEngine(frame, m, {}, ctx));
    const hp = heavy[m];
    const b = hp ? time(() => runEngine(frame, m, hp, ctx)) : NaN;
    worst = Math.max(worst, a, Number.isFinite(b) ? b : 0);
    console.log(`${m.padEnd(18)} ${a.toFixed(1).padStart(7)} ms ${Number.isFinite(b) ? b.toFixed(1).padStart(7) + " ms" : "         -"}  ${hp ? JSON.stringify(hp) : ""}`);
  }
  console.log(`slowest: ${worst.toFixed(1)} ms`);
}
