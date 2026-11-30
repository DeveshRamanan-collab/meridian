/**
 * F0 tests that run programs: 3 (spawn throughput and how text chunks carry bytes),
 * 3b (the real scanner on the export), 7 (sqlite3), 8 (Mac commands) and 13 (network from
 * a child process).
 *
 * Every program is a fixed name with an argument array (`runCommand`); the path the person
 * typed is only ever one of the arguments. Files go in the run's temp folder. The disk
 * image passphrase and the Keychain probe secret are random per run and go on standard
 * input only.
 */

import { spawnWorker } from "@/workers/spawn";
import { Sha256 } from "@/util/sha256";
import scanWorker from "../workers/scan.worker.ts?worker";
import { makeProbe } from "../probe.mjs";
import { pickExportXml } from "../zipnames";
import type { ScanBenchResult } from "../scan-bench";
import {
  codeOf,
  commandSummary,
  count,
  errorInfo,
  join,
  measureText,
  mib,
  mibPerSecond,
  now,
  outcome,
  randomToken,
  round,
  runCommand,
  scrub,
  seconds,
  sha256Hex,
  withTimeout,
  MiB,
  type CommandResult,
  type LabContext,
  type TestDef,
} from "../lab";

// ----- 3. spawn throughput -----

interface Listed {
  name: string;
  size: number;
}

/** Parses `unzip -l`: the rows between the two dashed rules are "length date time name". */
function parseUnzipList(text: string): Listed[] {
  const lines = text.split("\n");
  const rules = lines.map((line, i) => (/^-{4,}/.test(line.trim()) ? i : -1)).filter((i) => i >= 0);
  if (rules.length < 2) return [];
  const out: Listed[] = [];
  for (const line of lines.slice(rules[0] + 1, rules[1])) {
    const match = /^\s*(\d+)\s+\S+\s+\S+\s+(.+?)\s*$/.exec(line);
    if (match) out.push({ size: Number(match[1]), name: match[2] });
  }
  return out;
}

export const spawnThroughput: TestDef = {
  id: "3",
  title: "Child process output throughput",
  purpose: "How fast unzip -p streams export.xml to the page, and whether text chunks carry it byte for byte.",
  timeoutMs: 300_000,
  needsFullAccess: true,
  async run(ctx) {
    const { desktop } = ctx;
    const exists = await desktop.fs.exists(ctx.zipPath);
    if (!exists) {
      return { status: "skipped", summary: "No export zip at the path in the field.", data: { zipFound: false } };
    }

    const zip = await ctx.zipArg();
    const names = await runCommand(desktop, "unzip", ["-Z1", zip], { timeoutMs: 30_000, keepChars: 4 * MiB });
    const totals = await runCommand(desktop, "unzip", ["-Zt", zip], { timeoutMs: 30_000 });
    const listing = await runCommand(desktop, "unzip", ["-l", zip], { timeoutMs: 30_000, keepChars: 4 * MiB });
    const listed = parseUnzipList(listing.stdout);
    const totalsMatch = /(\d+) files?, (\d+) bytes uncompressed, (\d+) bytes compressed/.exec(totals.stdout);
    const entry = pickExportXml(listed);
    const zipInfo = {
      entriesZ1: names.code === 0 ? names.stdout.split("\n").filter((line) => line.trim() !== "").length : null,
      entriesListed: listed.length,
      totalUncompressedBytes: totalsMatch ? Number(totalsMatch[2]) : null,
      totalCompressedBytes: totalsMatch ? Number(totalsMatch[3]) : null,
      xmlDeclaredBytes: entry?.size ?? null,
      commands: { z1: commandSummary(names), zt: commandSummary(totals), l: commandSummary(listing) },
    };
    if (!entry) {
      return { status: "failed", summary: `unzip ${outcome(listing)}, but no export XML was found in the listing.`, data: { zipInfo } };
    }
    ctx.shared.xmlEntry = entry.name;
    ctx.shared.xmlDeclaredBytes = entry.size;

    // Stream the XML through stdout and measure what arrives.
    ctx.progress("Streaming export.xml through unzip -p");
    let chunks = 0;
    let chars = 0;
    let utf8 = 0;
    let replacements = 0;
    let largestChunk = 0;
    let firstChunkMs: number | null = null;
    const t0 = now();
    const streamed = await runCommand(desktop, "unzip", ["-p", zip, entry.name], {
      timeoutMs: 280_000,
      signal: ctx.signal,
      onStdout(chunk) {
        if (firstChunkMs === null) firstChunkMs = round(now() - t0, 1);
        chunks += 1;
        chars += chunk.length;
        if (chunk.length > largestChunk) largestChunk = chunk.length;
        const m = measureText(chunk);
        utf8 += m.utf8;
        replacements += m.replacements;
      },
    });
    const stream = {
      ...commandSummary(streamed),
      chunks,
      averageChunkChars: chunks ? Math.round(chars / chunks) : 0,
      largestChunkChars: largestChunk,
      totalChars: chars,
      utf8Bytes: utf8,
      replacementChars: replacements,
      firstChunkMs,
      mbPerSecond: mibPerSecond(utf8, streamed.ms),
      reencodesToDeclaredSize: utf8 === entry.size,
    };

    // Binary through stdout: 64 MiB of random bytes, compared by checksum.
    ctx.progress("Sending 64 MiB of random bytes through cat");
    const binary = await binaryThroughStdout(ctx);
    const exact = stream.reencodesToDeclaredSize && replacements === 0;
    return {
      status: streamed.code === 0 ? "passed" : "failed",
      summary:
        `${mib(utf8)} of XML in ${seconds(streamed.ms)} (${stream.mbPerSecond} MiB/s) as ${count(chunks, "text chunk", "text chunks")}; ` +
        `${exact ? "re-encodes to exactly the declared size, no U+FFFD" : `${replacements.toLocaleString("en-US")} U+FFFD, re-encoded ${utf8.toLocaleString("en-US")} bytes against ${entry.size.toLocaleString("en-US")} declared`}. ` +
        `Binary through cat: ${binary.summary}`,
      data: { zipInfo, stream, binary: binary.data },
    };
  },
};

async function binaryThroughStdout(ctx: LabContext): Promise<{ summary: string; data: Record<string, unknown> }> {
  const { desktop } = ctx;
  const tmp = await ctx.tmp();
  const path = join(tmp, "random-64m.bin");
  const made = await runCommand(desktop, "dd", ["if=/dev/urandom", `of=${path}`, "bs=1048576", "count=64"], { timeoutMs: 60_000 });
  if (made.code !== 0) return { summary: `could not make the file (dd ${outcome(made)}).`, data: { dd: commandSummary(made) } };
  const sum = await runCommand(desktop, "shasum", ["-a", "256", path], { timeoutMs: 60_000 });
  const expected = /^[0-9a-f]{64}/.exec(sum.stdout.trim())?.[0] ?? null;

  const utf8Hash = new Sha256();
  const latin1Hash = new Sha256();
  const encoder = new TextEncoder();
  let latin1Possible = true;
  let chars = 0;
  let utf8 = 0;
  let replacements = 0;
  let chunks = 0;
  const cat = await runCommand(desktop, "cat", [path], {
    timeoutMs: 120_000,
    signal: ctx.signal,
    onStdout(chunk) {
      chunks += 1;
      chars += chunk.length;
      const m = measureText(chunk);
      utf8 += m.utf8;
      replacements += m.replacements;
      utf8Hash.update(encoder.encode(chunk));
      if (m.maxCode > 0xff) latin1Possible = false;
      if (latin1Possible) {
        const bytes = new Uint8Array(chunk.length);
        for (let i = 0; i < chunk.length; i++) bytes[i] = chunk.charCodeAt(i);
        latin1Hash.update(bytes);
      }
    },
  });
  await desktop.fs.rm(path, { force: true }).catch(() => undefined);
  const utf8Matches = expected !== null && utf8Hash.hex() === expected;
  const latin1Matches = latin1Possible && expected !== null && latin1Hash.hex() === expected;
  return {
    summary: utf8Matches || latin1Matches
      ? `the bytes survived (${latin1Matches ? "as one character per byte" : "as UTF-8"}).`
      : `the bytes did not survive (${replacements.toLocaleString("en-US")} U+FFFD in ${chars.toLocaleString("en-US")} characters for ${(64 * MiB).toLocaleString("en-US")} bytes).`,
    data: {
      cat: commandSummary(cat),
      shasum: commandSummary(sum),
      fileBytes: 64 * MiB,
      chunks,
      chars,
      utf8Bytes: utf8,
      replacementChars: replacements,
      utf8ChecksumMatches: utf8Matches,
      oneCharPerByteChecksumMatches: latin1Matches,
    },
  };
}

// ----- 3b. scanner benchmark -----

/** Reads the zip whole, or, when that is over the read cap, in pieces cut by `split`. */
async function readZip(ctx: LabContext): Promise<{ bytes: Uint8Array; how: Record<string, unknown> }> {
  const { desktop } = ctx;
  const t0 = now();
  try {
    const bytes = await desktop.fs.readFile(ctx.zipPath);
    return { bytes, how: { split: false, readMs: round(now() - t0, 1) } };
  } catch (error) {
    if (codeOf(error) !== "EFBIG") throw error;
  }
  const tmp = await ctx.tmp();
  const prefix = "zip-part-";
  const removeParts = async (): Promise<void> => {
    for (const entry of await desktop.fs.readdir(tmp)) {
      if (entry.name.startsWith(prefix)) await desktop.fs.rm(join(tmp, entry.name), { force: true });
    }
  };
  // 8 MiB pieces, halved while a piece is still over the cap.
  for (let partBytes = 8 * MiB; partBytes >= 64 * 1024; partBytes /= 2) {
    ctx.progress(`Over the read cap: splitting into ${mib(partBytes)} pieces`);
    await removeParts();
    const t1 = now();
    const cut = await runCommand(desktop, "split", ["-b", String(partBytes), await ctx.zipArg(), join(tmp, prefix)], {
      timeoutMs: 120_000,
    });
    if (cut.code !== 0) throw new Error(`SPLIT: split ${outcome(cut)}`);
    const splitMs = round(now() - t1, 1);
    const names = (await desktop.fs.readdir(tmp)).map((e) => e.name).filter((n) => n.startsWith(prefix)).sort();
    const parts: Uint8Array[] = [];
    try {
      const t2 = now();
      for (const name of names) parts.push(await desktop.fs.readFile(join(tmp, name)));
      const readMs = round(now() - t2, 1);
      const total = parts.reduce((n, p) => n + p.length, 0);
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const part of parts) {
        bytes.set(part, at);
        at += part.length;
      }
      await removeParts();
      return { bytes, how: { split: true, partBytes, parts: names.length, splitMs, readMs } };
    } catch (error) {
      if (codeOf(error) !== "EFBIG") throw error;
    }
  }
  await removeParts();
  throw new Error("EFBIG: even 64 KiB pieces are over the read cap");
}

interface ScanReply {
  ok: boolean;
  code?: string;
  entries: number;
  directoryMs: number;
  xmlBytes: number;
  declaredBytes: number;
  inflateMs: number;
  inflateScanMs: number;
  scan: ScanBenchResult;
}

export const scanBenchmark: TestDef = {
  id: "3b",
  title: "Scanner on the export, in a worker",
  purpose: "Inflate export.xml with the app's zip reader and run the real scanner in a Blob worker.",
  timeoutMs: 600_000,
  needsFullAccess: true,
  async run(ctx) {
    if (!(await ctx.desktop.fs.exists(ctx.zipPath))) {
      return { status: "skipped", summary: "No export zip at the path in the field.", data: { zipFound: false } };
    }
    ctx.progress("Reading the export zip");
    const { bytes, how } = await readZip(ctx);
    const zipBytes = bytes.length;
    ctx.progress("Inflating and scanning in a worker");
    const worker = spawnWorker(scanWorker, "f0-scan");
    try {
      const reply = await withTimeout(
        new Promise<ScanReply>((resolve, reject) => {
          worker.onmessage = (event) => resolve(event.data as ScanReply);
          worker.onerror = (event) => reject(new Error(`WORKER_ERROR: ${scrub(event.message || "the worker failed")}`));
          const buffer = bytes.buffer.byteLength === bytes.length ? bytes.buffer : bytes.slice().buffer;
          worker.postMessage({ zip: buffer }, [buffer as ArrayBuffer]);
        }),
        540_000,
        "the scan worker",
      );
      if (!reply.ok) throw new Error(`${reply.code ?? "SCAN"}: the worker could not read the export`);
      const inflateMBps = mibPerSecond(reply.xmlBytes, reply.inflateMs);
      const scanMBps = mibPerSecond(reply.xmlBytes, reply.inflateScanMs);
      return {
        status: reply.scan.closed ? "passed" : "failed",
        summary:
          `${how.split ? `Read in ${how.parts} pieces cut by split (the zip is over the read cap). ` : ""}` +
          `${mib(reply.xmlBytes)} of XML: inflate alone ${inflateMBps} MiB/s, inflate and scan ${scanMBps} MiB/s; ` +
          `${reply.scan.records} records of ${reply.scan.recordTypes} types.`,
        data: {
          zipBytes,
          read: how,
          entries: reply.entries,
          directoryMs: round(reply.directoryMs, 1),
          xmlBytes: reply.xmlBytes,
          declaredBytes: reply.declaredBytes,
          inflateMs: round(reply.inflateMs, 0),
          inflateScanMs: round(reply.inflateScanMs, 0),
          inflateMiBps: inflateMBps,
          inflateScanMiBps: scanMBps,
          scan: reply.scan,
        },
      };
    } finally {
      worker.terminate();
    }
  },
};

// ----- 7. sqlite3 -----

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.trim() || "null");
  } catch {
    return undefined;
  }
}

export const sqlite: TestDef = {
  id: "7",
  title: "sqlite3",
  purpose: "The system sqlite3: version, -json output, and whether -readonly and -safe hold.",
  timeoutMs: 180_000,
  needsFullAccess: true,
  async run(ctx) {
    const { desktop } = ctx;
    const tmp = await ctx.tmp();
    const db = join(tmp, "f0.db");
    const sql = (args: string[], stdin?: string, timeoutMs = 30_000): Promise<CommandResult> =>
      runCommand(desktop, "sqlite3", args, { stdin, timeoutMs, cwd: tmp });

    const version = await sql(["--version"]);
    const versionText = /^\d+\.\d+(\.\d+)?/.exec(version.stdout.trim())?.[0] ?? null;
    if (version.error || version.code !== 0) {
      return { status: "failed", summary: `sqlite3 ${outcome(version)}.`, data: { version: commandSummary(version) } };
    }
    const json = await sql(["-json", ":memory:", "select 1 as one, 'two' as two"]);
    const jsonValue = parseJson(json.stdout) as { one?: unknown; two?: unknown }[] | undefined;
    const jsonWorks = Array.isArray(jsonValue) && jsonValue[0]?.one === 1 && jsonValue[0]?.two === "two";

    const create = await sql(
      [db],
      "create table t(id integer primary key, name text, value real);\n" +
        "insert into t(name, value) values ('a', 1.5), ('b', 2.5), ('c', 3.5);\n",
    );
    const query = await sql(["-readonly", "-safe", "-json", db, "select count(*) as n, sum(value) as total from t"]);
    const rows = parseJson(query.stdout) as { n?: unknown; total?: unknown }[] | undefined;
    const readonlySafeQuery = Array.isArray(rows) && rows[0]?.n === 3 && rows[0]?.total === 7.5;

    const shell = await sql(["-safe", db], ".shell echo f0-shell-ran\n");
    const safeBlocksShell = !shell.stdout.includes("f0-shell-ran");
    const write = await sql(["-readonly", db, "insert into t(name, value) values ('d', 4.5)"]);
    const after = await sql(["-json", db, "select count(*) as n from t"]);
    const afterRows = parseJson(after.stdout) as { n?: unknown }[] | undefined;
    const readonlyBlocksWrite = write.code !== 0 && Array.isArray(afterRows) && afterRows[0]?.n === 3;

    ctx.progress("Importing 200,000 CSV rows");
    const csvLines = ["id,name,value"];
    for (let i = 1; i <= 200_000; i++) csvLines.push(`${i},row${i},${(i % 997) / 10}`);
    await desktop.fs.writeFile(join(tmp, "rows.csv"), `${csvLines.join("\n")}\n`, "utf8");
    const imported = await sql([db], ".mode csv\n.import rows.csv big\nselect count(*) from big;\n", 120_000);
    const importedRows = Number(/(\d+)\s*$/.exec(imported.stdout.trim())?.[1] ?? NaN);

    const all = [jsonWorks, readonlySafeQuery, safeBlocksShell, readonlyBlocksWrite, importedRows === 200_000];
    return {
      status: all.every(Boolean) ? "passed" : "failed",
      summary:
        `sqlite3 ${versionText ?? "?"}. JSON output ${jsonWorks ? "works" : "fails"}; a query in read-only safe mode ${readonlySafeQuery ? "works" : "fails"}; ` +
        `safe mode ${safeBlocksShell ? "blocks" : "allows"} .shell; read-only mode ${readonlyBlocksWrite ? "blocks" : "allows"} a write; ` +
        `200,000-row import ${importedRows === 200_000 ? `in ${seconds(imported.ms)}` : `failed (${outcome(imported)})`}.`,
      data: {
        version: versionText,
        program: version.program ?? "sqlite3",
        jsonWorks,
        readonlySafeQuery,
        safeBlocksShell,
        readonlyBlocksWrite,
        importRows: Number.isFinite(importedRows) ? importedRows : null,
        importMs: imported.ms,
        commands: {
          version: commandSummary(version),
          json: commandSummary(json),
          create: commandSummary(create),
          query: commandSummary(query),
          shell: commandSummary(shell),
          write: commandSummary(write),
          import: commandSummary(imported),
        },
      },
    };
  },
};

// ----- 8. Mac commands -----

async function sizeOf(desktop: ClaudeDesktop, path: string): Promise<number | null> {
  return desktop.fs.stat(path).then((s) => s.size, () => null);
}

export const macCommands: TestDef = {
  id: "8",
  title: "Mac commands",
  purpose: "Whether say, afconvert, hdiutil, fdesetup, security, shasum, ditto and osascript run without a blocking prompt.",
  timeoutMs: 300_000,
  needsFullAccess: true,
  async run(ctx) {
    const { desktop } = ctx;
    const tmp = await ctx.tmp();
    const results: Record<string, Record<string, unknown>> = {};
    const run = async (name: string, command: string, args: string[], stdin?: string, timeoutMs = 30_000): Promise<CommandResult> => {
      ctx.progress(`Running ${command}`);
      const result = await runCommand(desktop, command, args, { stdin, timeoutMs, cwd: tmp, signal: ctx.signal });
      results[name] = commandSummary(result);
      return result;
    };

    // Speech to a file, never aloud.
    const aiff = join(tmp, "say.aiff");
    if ((await run("say", "say", ["-o", aiff, "Meridian Lab speech test."], undefined, 60_000)).code === 0) {
      results.say.fileBytes = await sizeOf(desktop, aiff);
    }
    const voices = await run("sayVoices", "say", ["-v", "?"]);
    results.sayVoices.voices = voices.code === 0 ? voices.stdout.split("\n").filter((line) => line.trim()).length : null;
    const m4a = join(tmp, "say.m4a");
    if ((await run("afconvert", "afconvert", ["-f", "m4af", "-d", "aac", aiff, m4a], undefined, 60_000)).code === 0) {
      results.afconvert.fileBytes = await sizeOf(desktop, m4a);
    }

    // An encrypted 4 MB disk image. The passphrase is random and goes on standard input only.
    const passphrase = randomToken(16);
    const dmg = join(tmp, "f0.dmg");
    const mountpoint = join(tmp, "mnt");
    const created = await run(
      "hdiutilCreate",
      "hdiutil",
      ["create", "-size", "4m", "-fs", "APFS", "-encryption", "AES-256", "-stdinpass", "-volname", "MeridianF0", dmg],
      passphrase,
      90_000,
    );
    if (created.code === 0) {
      const attached = await run("hdiutilAttach", "hdiutil", ["attach", "-stdinpass", "-nobrowse", "-mountpoint", mountpoint, dmg], passphrase, 60_000);
      if (attached.code === 0) {
        const probe = join(mountpoint, "probe.txt");
        results.hdiutilAttach.writeInside = await desktop.fs.writeFile(probe, "probe", "utf8").then(() => true, (e) => codeOf(e));
        const detached = await run("hdiutilDetach", "hdiutil", ["detach", mountpoint], undefined, 60_000);
        if (detached.code !== 0) await run("hdiutilDetachForce", "hdiutil", ["detach", "-force", mountpoint], undefined, 60_000);
      }
    }

    const fde = await run("fdesetup", "fdesetup", ["status"]);
    results.fdesetup.fileVault = /FileVault is On/i.test(fde.stdout) ? "on" : /FileVault is Off/i.test(fde.stdout) ? "off" : null;

    // A Keychain round trip through `security -i`, commands on standard input.
    const secret = randomToken(12);
    const keychain = await run(
      "security",
      "security",
      ["-i"],
      [
        `add-generic-password -a meridian-f0 -s meridian-f0-probe -w ${secret}`,
        "find-generic-password -a meridian-f0 -s meridian-f0-probe -w",
        "delete-generic-password -a meridian-f0 -s meridian-f0-probe",
        "quit",
        "",
      ].join("\n"),
      30_000,
    );
    results.security.readBack = keychain.stdout.includes(secret);
    results.security.stalled = keychain.timedOut;
    // If the delete did not happen, remove the probe item: it is this page's own.
    const left = await runCommand(desktop, "security", ["find-generic-password", "-a", "meridian-f0", "-s", "meridian-f0-probe"], { timeoutMs: 15_000 });
    results.security.probeLeftBehind = left.code === 0;
    if (left.code === 0) {
      const removed = await runCommand(desktop, "security", ["delete-generic-password", "-a", "meridian-f0", "-s", "meridian-f0-probe"], { timeoutMs: 15_000 });
      results.security.probeRemovedAfter = removed.code === 0;
    }

    const probePath = join(tmp, "probe.bin");
    const probe = makeProbe();
    await desktop.fs.writeFile(probePath, probe);
    const shasum = await run("shasum", "shasum", ["-a", "256", probePath]);
    results.shasum.matches = shasum.stdout.trim().startsWith(await sha256Hex(probe));

    const dittoSource = join(tmp, "ditto-src");
    await desktop.fs.mkdir(dittoSource, { recursive: true });
    await desktop.fs.writeFile(join(dittoSource, "a.txt"), "Meridian Lab ditto probe A\n", "utf8");
    await desktop.fs.writeFile(join(dittoSource, "b.txt"), "Meridian Lab ditto probe B\n", "utf8");
    const dittoZip = join(tmp, "ditto.zip");
    if ((await run("ditto", "ditto", ["-c", "-k", "--sequesterRsrc", dittoSource, dittoZip])).code === 0) {
      results.ditto.fileBytes = await sizeOf(desktop, dittoZip);
    }

    const osa = await run("osascript", "osascript", ["-e", "return 1 + 1"]);
    results.osascript.answer = osa.stdout.trim() === "2";

    const sw = await run("swVers", "sw_vers", []);
    results.swVers.productVersion = /ProductVersion:\s*(\S+)/.exec(sw.stdout)?.[1] ?? null;
    results.swVers.buildVersion = /BuildVersion:\s*(\S+)/.exec(sw.stdout)?.[1] ?? null;
    const cpu = await run("sysctl", "sysctl", ["-n", "machdep.cpu.brand_string"]);
    results.sysctl.cpu = cpu.code === 0 ? scrub(cpu.stdout.trim()) : null;
    const batt = await run("pmset", "pmset", ["-g", "batt"]);
    results.pmset.powerSource = /drawing from '([^']+)'/.exec(batt.stdout)?.[1] ?? null;

    // `exec` with a fixed command string, to see that it works and how it reports.
    try {
      const t0 = now();
      const exec = await desktop.childProcess.exec("sw_vers -productVersion", { timeout: 15_000 });
      results.exec = { exitCode: exec.code, ms: round(now() - t0, 1), truncated: exec.truncated, output: /^\d+(\.\d+)*$/.test(exec.stdout.trim()) };
    } catch (error) {
      results.exec = { error: errorInfo(error) };
    }

    const ran = Object.entries(results).filter(([, r]) => r.exitCode === 0 || (r.exitCode === undefined && !r.error));
    const failed = Object.entries(results).filter(([, r]) => !(r.exitCode === 0 || (r.exitCode === undefined && !r.error)));
    const stalled = Object.entries(results).filter(([, r]) => r.timedOut || r.stalled).map(([name]) => name);
    return {
      status: "passed",
      summary:
        `${ran.length} of ${Object.keys(results).length} ran cleanly` +
        `${failed.length ? `; not clean: ${failed.map(([name]) => name).join(", ")}` : ""}` +
        `${stalled.length ? `; stalled: ${stalled.join(", ")}` : "; none stalled"}. Keychain read back: ${results.security.readBack ? "yes" : "no"}.`,
      data: results,
    };
  },
};

// ----- 13. network from a child process -----

export const network: TestDef = {
  id: "13",
  title: "Network from a child process",
  purpose: "Whether curl reaches api.anthropic.com (the Pro lane) and a local model server on port 11434.",
  timeoutMs: 60_000,
  needsFullAccess: true,
  async run(ctx) {
    const { desktop } = ctx;
    const anthropic = await runCommand(
      desktop,
      "curl",
      ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "15", "https://api.anthropic.com/v1/models"],
      { timeoutMs: 25_000 },
    );
    const status = Number(/(\d{3})\s*$/.exec(anthropic.stdout.trim())?.[1] ?? NaN);
    const local = await runCommand(
      desktop,
      "curl",
      ["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "2", "http://localhost:11434/api/tags"],
      { timeoutMs: 10_000 },
    );
    const localStatus = Number(/(\d{3})\s*$/.exec(local.stdout.trim())?.[1] ?? NaN);
    const reachable = Number.isFinite(status) && status > 0;
    const localReachable = local.code === 0 && Number.isFinite(localStatus) && localStatus > 0;
    return {
      status: anthropic.error ? "failed" : "passed",
      summary:
        `api.anthropic.com: ${reachable ? `HTTP ${status} in ${seconds(anthropic.ms)}${status === 401 ? " (reachable; no key sent)" : ""}` : `not reached (${outcome(anthropic)})`}. ` +
        `localhost:11434: ${localReachable ? `HTTP ${localStatus}` : "not reachable"}.`,
      data: {
        anthropic: { httpStatus: Number.isFinite(status) ? status : null, ...commandSummary(anthropic) },
        localModel: { reachable: localReachable, httpStatus: Number.isFinite(localStatus) ? localStatus : null, ...commandSummary(local) },
      },
    };
  },
};
