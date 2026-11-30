/**
 * File output and the command line: what lands on disk equals what the in-memory API returns.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildWorld, generate, getPreset } from "../../tools/generate/index";
import { writeSnapshot } from "../../tools/generate/node";

const ROOT = resolve(__dirname, "../..");
const TMP = mkdtempSync(join(tmpdir(), "meridian-gen-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else out.push(p.slice(base.length + 1));
  }
  return out.sort();
}

describe("file output", () => {
  it("writes the unzipped folder and truth.json, equal to the in-memory export", () => {
    const p = getPreset("tiny");
    const w = writeSnapshot(buildWorld(p.options), p.snapshots, 1, join(TMP, "folder"));
    const mem = generate("tiny", 1);
    const xml = readFileSync(join(TMP, "folder", "apple_health_export", "export.xml"));
    expect(Buffer.compare(xml, Buffer.from(mem.bytes))).toBe(0);
    expect(listFiles(join(TMP, "folder"))).toEqual(["apple_health_export/export.xml", ...mem.files.map((f) => `apple_health_export/${f.path}`), "truth.json"].sort());
    for (const f of mem.files) expect(Buffer.compare(readFileSync(join(TMP, "folder", "apple_health_export", f.path)), Buffer.from(f.bytes))).toBe(0);
    expect(JSON.parse(readFileSync(join(TMP, "folder", "truth.json"), "utf8"))).toEqual(JSON.parse(JSON.stringify(mem.truth)));
    expect(w.xmlBytes).toBe(mem.bytes.length);
  });

  it("writes export.zip and cuts a truncated zip on disk exactly as in memory", () => {
    const p = getPreset("bad-input");
    for (const i of [2, 3]) {
      const dir = join(TMP, `zip${i}`);
      const w = writeSnapshot(buildWorld(p.options), p.snapshots, i, dir, { zip: true });
      const mem = generate("bad-input", i, { format: "zip" });
      const disk = readFileSync(join(dir, "export.zip"));
      expect(disk.length).toBe(w.bytes);
      expect(Buffer.compare(disk, Buffer.from(mem.bytes))).toBe(0);
      expect(w.truth.archive).toEqual(mem.truth.archive);
    }
  });
});

describe("command line", () => {
  const tsx = join(ROOT, "node_modules", ".bin", "tsx");
  const cli = join(ROOT, "tools", "generate", "cli.ts");
  const run = (...args: string[]): string => execFileSync(tsx, [cli, ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  it("prints its help", () => {
    const help = run("--help");
    expect(help).toContain("--preset NAME");
    expect(help).toContain("two-exports");
  });

  it("writes the same bytes as generate()", () => {
    const out = join(TMP, "cli");
    const said = run("--preset", "tiny", "--seed", "1", "--snapshot", "1", "--zip", "--out", out);
    expect(said).toMatch(/^1: day-3 -> .*export\.zip {2}0\.6 MB of XML, \d+ records/);
    const disk = readFileSync(join(out, "day-3", "export.zip"));
    expect(Buffer.compare(disk, Buffer.from(generate("tiny", 1, { format: "zip" }).bytes))).toBe(0);
    expect(statSync(join(out, "day-3", "truth.json")).size).toBeGreaterThan(1000);
  });

  it("refuses to write generated exports into tracked paths", () => {
    expect(() => run("--out", join(ROOT, "tools", "never"))).toThrow(/outside fixtures\/generated/);
  });
});
