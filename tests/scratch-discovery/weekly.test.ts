import { it } from "vitest";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { sourceIdFor } from "@/derive/sources";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { preset, renderToBytes } from "../../tools/generate/index";
import { World } from "../../tools/generate/world";

it("weekly", async () => {
  const p = preset("null", 1);
  const w = new World(p.options);
  const days: number[] = [];
  for (let k = 1; k <= 52; k++) days.push(7 * k - 1);
  const snaps = days.map((day, i) => ({ label: `w${i}`, day, clock: "21:00:00", ...(i ? { previous: i - 1 } : {}) }));
  const vault = await Vault.open(new MemoryFs());
  let tr = 0, ti = 0, td = 0;
  const t0 = performance.now();
  for (let i = 0; i < snaps.length; i++) {
    let t = performance.now();
    const g = renderToBytes(w, snaps as never, i, { format: "xml", files: false });
    tr += performance.now() - t; t = performance.now();
    const r = await importArchive(vault, { source: { size: g.bytes.length, read: async (o: number, l: number) => g.bytes.subarray(o, Math.min(g.bytes.length, o + l)) }, name: "export.xml", importedAt: g.truth.snapshot.exportDate + 3600 });
    ti += performance.now() - t; t = performance.now();
    if (r.outcome !== "published") console.log("week", i, r.outcome);
    const d = await deriveSnapshot(vault, r.snapshot!, { ...DEFAULT_DERIVE_SETTINGS, sourcePriority: g.truth.sourcePriority.map((n) => sourceIdFor(n)) });
    td += performance.now() - t;
    if (i % 10 === 0) console.log(i, d.days.dates.length, (performance.now() - t0).toFixed(0));
  }
  console.log("render", tr.toFixed(0), "import", ti.toFixed(0), "derive", td.toFixed(0), "total", (performance.now() - t0).toFixed(0));
}, 900_000);
