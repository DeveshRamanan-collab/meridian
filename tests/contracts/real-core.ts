/**
 * The real core on a synthetic export imported into an in-memory vault, for the contract suites
 * (directly and over a message port).
 */
import type { MeridianCore } from "@/contracts";
import { MemoryFs } from "@/store/fs";
import { openMeridian, type CoreOptions } from "@/workers/core/meridian";
import { generate } from "../../tools/generate/index";

const exports = new Map<number, ReturnType<typeof generate>>();

export async function makeReal(seed: number, extra: Partial<CoreOptions> = {}): Promise<MeridianCore> {
  let g = exports.get(seed);
  if (!g) exports.set(seed, (g = generate("patterns", 0, { format: "zip", seed })));
  const core = await openMeridian({ fs: new MemoryFs(), now: () => g!.truth.snapshot.exportDate + 3600, zone: "Australia/Sydney", ...extra });
  const r = await core.ingest.importArchive({ kind: "file", file: new Blob([new Uint8Array(g.bytes)]), name: "export.zip" }).done;
  if (r.outcome !== "published") throw new Error(`The synthetic export did not publish: ${r.outcome} ${r.headline}`);
  // The person's own log (alcohol tags, fog ratings) as they would enter it in the app: the
  // export holds only Apple's data, and the engine's exposure methods need the log.
  for (const l of g.truth.logs) await core.logs.add({ kind: l.kind, key: l.name, value: l.value, lane: "app", refersTo: { start: l.time, end: l.time } });
  return core;
}

/** Tests the real core does not pass yet (none today; keep the list so a gap stays visible). */
export const REAL_PENDING: string[] = [];

