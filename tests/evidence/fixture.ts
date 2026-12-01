/**
 * The real evidence pipeline on a synthetic export: import → derive → day frame with the log.
 * The `patterns` preset (220 days) plants a resting heart rate step, alcohol lowering next-night
 * HRV and fog after short nights, so the facts and briefings have something to find.
 */
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot, type Derived } from "@/derive/derive";
import { sourceIdFor } from "@/derive/sources";
import { Evidence } from "@/evidence/facts";
import { evidenceInputFromDerived, type FromDerivedOptions } from "@/evidence/fromDerived";
import { MemoryFs } from "@/store/fs";
import { importArchive, IMPORTER_VERSION } from "@/store/importer";
import { Vault } from "@/store/vault";
import { HOME_ZONE } from "../../tools/generate/types";
import { generate } from "../../tools/generate/index";
import type { PresetName } from "../../tools/generate/presets";

export interface PatternsWorld {
  derived: Derived;
  options: FromDerivedOptions;
  ev: Evidence;
  truth: ReturnType<typeof generate>["truth"];
}

export async function loadPatterns(seed = 1): Promise<PatternsWorld> {
  return loadPreset("patterns", seed, 60);
}

/** Any preset's first snapshot through the same pipeline (the AI evaluation set uses "ai-eval"). */
export async function loadPreset(preset: PresetName, seed: number, baselineDays: 28 | 60 | 90): Promise<PatternsWorld> {
  const { bytes, truth } = generate(preset, 0, { format: "zip", seed });
  const vault = await Vault.open(new MemoryFs());
  const receipt = await importArchive(vault, {
    source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
    name: "export.zip",
    importedAt: 1_800_000_000,
  });
  const derived = await deriveSnapshot(vault, receipt.snapshot!, { ...DEFAULT_DERIVE_SETTINGS, sourcePriority: truth.sourcePriority.map((n) => sourceIdFor(n)) });
  const options: FromDerivedOptions = {
    snapshot: receipt.snapshot!,
    zone: HOME_ZONE,
    end: truth.snapshot.exportDate,
    importerVersion: IMPORTER_VERSION,
    baselineDays,
    logs: truth.logs.map((l) => ({ at: l.time, kind: l.kind, key: l.name, value: l.value })),
  };
  return { derived, options, ev: new Evidence(evidenceInputFromDerived(derived, options)), truth };
}
