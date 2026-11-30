/**
 * The generator's command line: `npm run gen -- --help`.
 *
 * Writes each export of a preset into its own folder, as the unzipped apple_health_export/
 * folder or as export.zip, with truth.json beside it. Output goes under fixtures/generated/
 * (git-ignored) or anywhere outside the repository, never into tracked paths.
 */
import { performance } from "node:perf_hooks";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildWorld, getPreset, PRESET_NAMES, type SnapshotSpec, type Units, type WorldOptionsInput } from "./index";
import { writeSnapshot } from "./node";

const HELP = `Seeded synthetic Apple Health exports for Meridian's tests.

Usage
  npm run gen -- --preset two-exports --seed 7 --out fixtures/generated/two-exports [--zip] [--snapshot N]
  npm run gen -- --list

Each export of the preset is written to <out>/<label>/: either apple_health_export/
(export.xml and its ECG, route and clinical files) or, with --zip, export.zip; and
truth.json, the ground truth (see docs/synthetic-data.md). The same flags always give
the same bytes.

Choosing what to write
  --preset NAME        ${PRESET_NAMES.join(", ")} (default tiny)
  --seed N             a whole number (default 1)
  --snapshot N         write only export N, counted from 0 (default: every export)
  --out DIR            default fixtures/generated/<preset>-seed<N>; inside the repository it
                       must be under fixtures/generated/
  --zip                write export.zip instead of the unzipped folder
  --list               list the presets and their exports, then stop

Changing the simulated person (applied to the preset's options)
  --start YYYY-MM-DD   first day of the history
  --density X          1 gives about 2,100 records a day; lower thins the frequent types
  --no-patterns        switch off every planted statistical pattern
  --no-logs            leave the tags and ratings out of the truth
  --options JSON       any world options, merged group by group, for example
                       '{"content":{"bloodPressure":false},"time":{"trip":null}}'

Changing the exports (applied to every export written)
  --units LIST         unit preferences, for example energy=kcal,distance=mi,mass=lb,
                       temperature=degF,water=fl_oz_us
  --malformed N        inject N malformed elements of each of the five kinds
  --truncate-xml F     cut export.xml mid-element after fraction F of its elements
  --cda-filler BYTES   add an export_cda.xml filler of this size (zip only)
  --order KIND         byType (Apple's order) or chunked (by type inside 28-day chunks)
  --zip-corrupt        flip bytes inside export.xml's deflate stream (zip only)
  --zip-truncate F     keep only fraction F of the zip's bytes (zip only)
  --zip64              write ZIP64 records for export.xml whatever its size

  --help               show this text
`;

/** Folders holding a real person's data: never write there. */
const REAL_DATA = ["/home/user/health-export", "/home/user/calibration", "/mnt/project-files"];

function fail(message: string): never {
  process.stderr.write(`gen: ${message}\n`);
  process.exit(2);
}

function within(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function number(name: string, text: string | undefined, min: number, max: number): number | undefined {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || n > max) fail(`--${name} must be a number from ${min} to ${max}, not "${text}"`);
  return n;
}

const UNIT_CHOICES: Record<keyof Units, string[]> = {
  energy: ["kJ", "kcal"],
  distance: ["km", "mi"],
  mass: ["kg", "lb"],
  temperature: ["degC", "degF"],
  water: ["mL", "fl_oz_us"],
};

function parseUnits(text: string): Partial<Units> {
  const out: Record<string, string> = {};
  for (const part of text.split(",")) {
    const [k, v] = part.split("=").map((s) => s.trim());
    const choices = UNIT_CHOICES[k as keyof Units];
    if (!choices || !v || !choices.includes(v)) fail(`--units: "${part}" is not one of ${Object.entries(UNIT_CHOICES).map(([d, c]) => `${d}=${c.join("|")}`).join(", ")}`);
    out[k!] = v;
  }
  return out as Partial<Units>;
}

function mergeOptions(base: WorldOptionsInput, extra: WorldOptionsInput): WorldOptionsInput {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" ? { ...b, ...v } : v;
  }
  return out as WorldOptionsInput;
}

function main(): void {
  let parsed;
  try {
    parsed = parseArgs({
      options: {
        preset: { type: "string" },
        seed: { type: "string" },
        snapshot: { type: "string" },
        out: { type: "string" },
        zip: { type: "boolean" },
        list: { type: "boolean" },
        start: { type: "string" },
        density: { type: "string" },
        "no-patterns": { type: "boolean" },
        "no-logs": { type: "boolean" },
        options: { type: "string" },
        units: { type: "string" },
        malformed: { type: "string" },
        "truncate-xml": { type: "string" },
        "cda-filler": { type: "string" },
        order: { type: "string" },
        "zip-corrupt": { type: "boolean" },
        "zip-truncate": { type: "string" },
        zip64: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: false,
    });
  } catch (e) {
    fail(`${(e as Error).message}\nRun "npm run gen -- --help" for the flags.`);
  }
  const a = parsed.values;
  if (a.help) {
    process.stdout.write(HELP);
    return;
  }
  const seed = number("seed", a.seed, 0, 2 ** 32 - 1) ?? 1;
  if (!Number.isInteger(seed)) fail("--seed must be a whole number");
  if (a.list) {
    for (const name of PRESET_NAMES) {
      const p = getPreset(name, seed);
      process.stdout.write(`${name}\n  ${p.description}\n`);
      p.snapshots.forEach((s, i) => process.stdout.write(`  ${i}: ${s.label} (day ${s.day} at ${s.clock}${s.previous !== undefined ? `, reconciled against ${s.previous}` : ""})\n`));
    }
    return;
  }
  const name = a.preset ?? "tiny";
  if (!(PRESET_NAMES as readonly string[]).includes(name)) fail(`unknown preset "${name}"; choose one of ${PRESET_NAMES.join(", ")}`);
  const p = getPreset(name, seed);

  let options: WorldOptionsInput = { ...p.options, seed };
  if (a.start !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.start)) fail(`--start must be YYYY-MM-DD, not "${a.start}"`);
    options.startDate = a.start;
  }
  const density = number("density", a.density, 0.001, 4);
  if (density !== undefined) options.density = density;
  if (a["no-patterns"]) options.patterns = { rhrChange: null, alcoholHrv: null, lag2: null, reversal: null, recordingBias: null, fog: null };
  if (a["no-logs"]) options.logs = false;
  if (a.options !== undefined) {
    let extra: unknown;
    try {
      extra = JSON.parse(a.options);
    } catch (e) {
      fail(`--options is not valid JSON: ${(e as Error).message}`);
    }
    if (!extra || typeof extra !== "object" || Array.isArray(extra)) fail("--options must be a JSON object");
    options = mergeOptions(options, extra as WorldOptionsInput);
  }

  const over: Partial<SnapshotSpec> = {};
  if (a.units !== undefined) over.units = parseUnits(a.units);
  const malformed = number("malformed", a.malformed, 0, 1000);
  if (malformed !== undefined) over.malformed = Math.floor(malformed);
  const trunc = number("truncate-xml", a["truncate-xml"], 0, 1);
  if (trunc !== undefined) over.truncateXml = trunc;
  const filler = number("cda-filler", a["cda-filler"], 0, 2 ** 31);
  if (filler !== undefined) over.cdaFillerBytes = Math.floor(filler);
  if (a.order !== undefined) {
    if (a.order !== "byType" && a.order !== "chunked") fail(`--order must be byType or chunked, not "${a.order}"`);
    over.order = a.order;
  }
  if (a["zip-corrupt"]) over.zipCorrupt = true;
  const zt = number("zip-truncate", a["zip-truncate"], 0, 1);
  if (zt !== undefined) over.zipTruncate = zt;
  if ((over.zipCorrupt || over.zipTruncate !== undefined || over.cdaFillerBytes) && !a.zip) fail("--zip-corrupt, --zip-truncate and --cda-filler need --zip");
  const snapshots = p.snapshots.map((s) => ({ ...s, ...over }));

  let which = snapshots.map((_, i) => i);
  if (a.snapshot !== undefined) {
    const n = number("snapshot", a.snapshot, 0, snapshots.length - 1);
    if (!Number.isInteger(n)) fail(`--snapshot must be a whole number from 0 to ${snapshots.length - 1}`);
    which = [n!];
  }

  const repo = fileURLToPath(new URL("../..", import.meta.url));
  const out = resolve(a.out ?? join(repo, "fixtures", "generated", `${name}-seed${seed}`));
  for (const d of REAL_DATA) if (within(out, d) || within(d, out)) fail(`refusing to write into or above ${d}, which holds real health data`);
  if (within(out, repo) && !within(out, join(repo, "fixtures", "generated"))) {
    fail(`refusing to write into the repository outside fixtures/generated/ (${relative(repo, out) || "."}); generated exports must never be tracked`);
  }

  const world = buildWorld(options);
  for (const i of which) {
    const s = snapshots[i]!;
    const dir = join(out, s.label);
    const t0 = performance.now();
    const w = writeSnapshot(world, snapshots, i, dir, { zip: !!a.zip, archive: a.zip64 ? { zip64: true } : undefined });
    const sec = (performance.now() - t0) / 1000;
    const mb = w.xmlBytes / 1e6;
    const shown = relative(process.cwd(), dir).split(sep).join("/") || ".";
    process.stdout.write(
      `${i}: ${s.label} -> ${shown}/${a.zip ? "export.zip" : "apple_health_export/"}  ` +
        `${mb.toFixed(1)} MB of XML, ${w.truth.counts.records.total} records, ${a.zip ? `${w.truth.archive?.entries.length ?? 0} archive members` : `${w.paths.length - 1} files`}, ${sec.toFixed(1)} s (${(mb / sec).toFixed(0)} MB/s)\n`,
    );
  }
}

main();
