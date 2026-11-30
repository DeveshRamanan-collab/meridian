/**
 * Builds a `DayFrame` from a synthetic generator preset, the way the app would: generate the
 * export, import it into an in-memory vault, derive the snapshot with the truth's source
 * priority, then add the person's log as `log.<key>` columns. Synthetic data only.
 */
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { workouts as queryWorkouts } from "@/derive/query";
import { sourceIdFor } from "@/derive/sources";
import { addLogColumns, frameFromDayTable, type DayFrame } from "@/engine/frame";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { preset, renderToBytes } from "../../tools/generate/index";
import { World } from "../../tools/generate/world";
import type { Truth } from "../../tools/generate/types";
import type { WorkoutSummary } from "@/contracts/types";

export interface PresetFrame {
  frame: DayFrame;
  truth: Truth;
  /** Every workout in the snapshot, as the query service lists them. */
  workouts: WorkoutSummary[];
}

/**
 * `density` overrides the preset's record density (same world, same seed, same planted patterns).
 * The golden tests render "patterns" and "null" at 0.3: at the presets' 0.05 the generator's
 * daylight emitter drops most records, which hides the lag-2 pattern from the export (NOTES.md N7).
 */
export async function presetFrame(name: string, opts: { seed?: number; density?: number } = {}): Promise<PresetFrame> {
  const p = preset(name, opts.seed ?? 1);
  const options = opts.density === undefined ? p.options : { ...p.options, density: opts.density };
  const { bytes, truth } = renderToBytes(new World(options), p.snapshots, 0, { format: "zip" });
  const vault = await Vault.open(new MemoryFs());
  const receipt = await importArchive(vault, {
    source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
    name: "export.zip",
    importedAt: 1_800_000_000,
  });
  const derived = await deriveSnapshot(vault, receipt.snapshot!, {
    ...DEFAULT_DERIVE_SETTINGS,
    sourcePriority: truth.sourcePriority.map((n) => sourceIdFor(n)),
  });
  const base = frameFromDayTable(derived.days);
  const frame = addLogColumns(
    base,
    truth.logs.map((l) => ({ at: l.time, kind: l.kind, key: l.name, value: l.value })),
    DEFAULT_DERIVE_SETTINGS.zone,
  );
  const workouts = queryWorkouts(derived, { range: { start: 0, end: 4_000_000_000 } });
  return { frame, truth, workouts };
}
