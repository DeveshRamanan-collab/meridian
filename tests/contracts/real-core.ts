/**
 * The real core on a synthetic export imported into an in-memory vault, for the contract suites
 * (directly and over a message port).
 */
import type { MeridianCore } from "@/contracts";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

const exports = new Map<number, ReturnType<typeof generate>>();

export async function makeReal(seed: number): Promise<MeridianCore> {
  let g = exports.get(seed);
  if (!g) exports.set(seed, (g = generate("patterns", 0, { format: "zip", seed })));
  const core = await openMeridian({ fs: new MemoryFs(), now: () => g.truth.snapshot.exportDate + 3600, zone: "Australia/Sydney" });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  if (r.outcome !== "published") throw new Error(`The synthetic export did not publish: ${r.outcome} ${r.headline}`);
  return core;
}

/** Tests the real core does not pass yet. */
export const REAL_PENDING = [
  // the statistics engine is being built on its own branch and is wired in when it lands
  "every engine method returns its typed result, reports progress and is citable",
];

