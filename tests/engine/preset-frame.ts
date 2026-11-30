/**
 * Builds a `DayFrame` from a synthetic generator preset, the way the app would: generate the
 * export, import it into an in-memory vault, derive the snapshot with the truth's source
 * priority, then add the person's log as `log.<key>` columns. Synthetic data only.
 */
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { sourceIdFor } from "@/derive/sources";
import { addLogColumns, frameFromDayTable, type DayFrame } from "@/engine/frame";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { generate } from "../../tools/generate/index";
import type { Truth } from "../../tools/generate/types";

export interface PresetFrame {
  frame: DayFrame;
  truth: Truth;
}

export async function presetFrame(name: string, seed = 1): Promise<PresetFrame> {
  const { bytes, truth } = generate(name, 0, { format: "zip", seed });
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
  return { frame, truth };
}
