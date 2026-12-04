import { it } from "vitest";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { sourceIdFor } from "@/derive/sources";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { preset, renderToBytes } from "../../tools/generate/index";
import { World } from "../../tools/generate/world";

async function run(label: string, opts: any, fmt: "xml" | "zip") {
  const w = new World(opts);
  const snaps = [{ label: "a", day: 185, clock: "21:00:00" }];
  let t = performance.now();
  const g0 = renderToBytes(w, snaps as never, 0, { format: fmt, files: false });
  const tr = performance.now() - t;
  t = performance.now();
  const vault = await Vault.open(new MemoryFs());
  const r0 = await importArchive(vault, { source: { size: g0.bytes.length, read: async (o: number, l: number) => g0.bytes.subarray(o, Math.min(g0.bytes.length, o + l)) }, name: fmt === "zip" ? "export.zip" : "export.xml", importedAt: 1_800_000_000 });
  const ti = performance.now() - t;
  t = performance.now();
  const d0 = await deriveSnapshot(vault, r0.snapshot!, { ...DEFAULT_DERIVE_SETTINGS, sourcePriority: g0.truth.sourcePriority.map((n) => sourceIdFor(n)) });
  const td = performance.now() - t;
  console.log(label, fmt, "render", tr.toFixed(0), "bytes", g0.bytes.length, "import", ti.toFixed(0), r0.outcome, "derive", td.toFixed(0), "cols", Object.keys(d0.days.columns).length, "records", g0.truth.snapshot);
}

it("times", async () => {
  const p = preset("null", 1);
  await run("null", p.options, "zip");
  await run("null", p.options, "xml");
  const lean = { ...p.options, content: { ecgs: 0, clinical: false, sleepApp: false, stepsApp: false, scale: true, bottle: false, runApp: false, bloodPressure: false, symptoms: false, audiogram: false, unknownTypes: false, duplicates: 0, routes: false } };
  await run("lean", lean, "xml");
  await run("lean02", { ...lean, density: 0.02 }, "xml");
}, 600_000);
