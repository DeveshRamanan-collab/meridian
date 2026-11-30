/**
 * F0 tests of `desktop.fs`: 2 (the read cap, and how fast whole-file and sliced reads are)
 * and 11 (iCloud Drive). Every file they make is in the run's temp folder, except the one
 * probe file in iCloud Drive, which test 11 removes again.
 */

import { blobSource, memorySource, readZipDirectory } from "@/ingest/zip";
import {
  count,
  codeOf,
  errorInfo,
  join,
  mib,
  mibPerSecond,
  now,
  outcome,
  round,
  runCommand,
  seconds,
  MiB,
  type LabContext,
  type TestDef,
} from "../lab";

const CAP_SIZES_MIB = [1, 8, 32, 64, 128, 256, 512, 1024];
const SLOW_READ_MS = 20_000;

/** A sparse file of `sizeMiB`: `mkfile -n`, or `dd` with a seek where mkfile is missing. */
async function makeSparseFile(ctx: LabContext, path: string, sizeMiB: number): Promise<string> {
  const made = await runCommand(ctx.desktop, "mkfile", ["-n", `${sizeMiB}m`, path], { timeoutMs: 30_000 });
  if (made.code === 0) return "mkfile";
  const dd = await runCommand(
    ctx.desktop,
    "dd",
    ["if=/dev/zero", `of=${path}`, "bs=1", "count=0", `seek=${sizeMiB * MiB}`],
    { timeoutMs: 30_000 },
  );
  if (dd.code === 0) return "dd";
  throw new Error(`MAKEFILE: neither mkfile nor dd could make the file (mkfile ${outcome(made)}, dd ${outcome(dd)})`);
}

/** Times reading a Blob in 1 MiB slices, 200 random 64 KiB slices, and its zip directory. */
async function timeSlices(blob: Blob): Promise<Record<string, unknown>> {
  let t0 = now();
  for (let at = 0; at < blob.size; at += MiB) await blob.slice(at, at + MiB).arrayBuffer();
  const sequentialMs = round(now() - t0, 1);
  let seed = 12345;
  t0 = now();
  const reads = 200;
  for (let i = 0; i < reads; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const at = blob.size > 65536 ? seed % (blob.size - 65536) : 0;
    await blob.slice(at, at + 65536).arrayBuffer();
  }
  const randomMs = now() - t0;
  t0 = now();
  const entries = await readZipDirectory(blobSource(blob)).then((list) => list.length, (error) => codeOf(error));
  return {
    bytes: blob.size,
    sequentialMs,
    sequentialMiBps: mibPerSecond(blob.size, sequentialMs),
    random64KiBReadMs: round(randomMs / reads, 3),
    zipDirectoryMs: round(now() - t0, 1),
    zipEntries: entries,
  };
}

export const readCap: TestDef = {
  id: "2",
  title: "File read size cap",
  purpose: "The largest file desktop.fs.readFile returns whole, and how fast it reads the export.",
  timeoutMs: 300_000,
  needsFullAccess: true,
  async run(ctx) {
    const { desktop } = ctx;
    const tmp = await ctx.tmp();
    const reads: Record<string, unknown>[] = [];
    let stop: string | null = null;
    let maker = "";
    for (const sizeMiB of CAP_SIZES_MIB) {
      if (ctx.signal.aborted) break;
      const path = join(tmp, `cap-${sizeMiB}m.bin`);
      ctx.progress(`Reading a ${sizeMiB} MiB file`);
      try {
        maker = await makeSparseFile(ctx, path, sizeMiB);
        const t0 = now();
        const bytes = await desktop.fs.readFile(path);
        const ms = round(now() - t0, 1);
        const ok = bytes.length === sizeMiB * MiB;
        reads.push({ sizeMiB, ok, ms, mibPerSecond: mibPerSecond(bytes.length, ms) });
        ctx.shared.largestRead = sizeMiB * MiB;
        if (!ok) stop = `${sizeMiB} MiB came back as ${bytes.length} bytes`;
        else if (ms > SLOW_READ_MS) stop = `${sizeMiB} MiB took ${seconds(ms)}`;
      } catch (error) {
        const info = errorInfo(error);
        reads.push({ sizeMiB, ok: false, error: info });
        ctx.shared.firstFailedRead = sizeMiB * MiB;
        stop = `${sizeMiB} MiB failed with ${info.code}`;
      } finally {
        await desktop.fs.rm(path, { force: true }).catch(() => undefined);
      }
      if (stop) break;
    }

    // The export itself: stat, then a whole-file read.
    const zip: Record<string, unknown> = {};
    let zipBytes: Uint8Array | null = null;
    try {
      let t0 = now();
      const stats = await desktop.fs.stat(ctx.zipPath);
      zip.statMs = round(now() - t0, 2);
      zip.bytes = stats.size;
      ctx.progress("Reading the export zip");
      t0 = now();
      zipBytes = await desktop.fs.readFile(ctx.zipPath);
      zip.readMs = round(now() - t0, 1);
      zip.readMiBps = mibPerSecond(zipBytes.length, zip.readMs as number);
      ctx.shared.zipRead = { ok: true, bytes: zipBytes.length };
    } catch (error) {
      zip.error = errorInfo(error);
      ctx.shared.zipRead = { ok: false, code: codeOf(error) };
    }

    // Random access, which the zip reader needs: the bytes read above, as memory and as a Blob,
    // and the file itself if the person chose it in the optional file input.
    const random: Record<string, unknown> = {};
    if (zipBytes) {
      const t0 = now();
      random.memoryDirectory = await readZipDirectory(memorySource(zipBytes)).then(
        (list) => ({ entries: list.length, ms: round(now() - t0, 1) }),
        (error) => ({ error: codeOf(error) }),
      );
      random.memoryBlob = await timeSlices(new Blob([zipBytes as Uint8Array<ArrayBuffer>]));
    }
    random.pickedFile = ctx.pickedFile
      ? await timeSlices(ctx.pickedFile)
      : "not chosen (the optional file input was left empty)";
    zipBytes = null;

    // Writing: one 64 MiB file, then 1,000 small appends.
    ctx.progress("Writing 64 MiB and 1,000 appends");
    const write: Record<string, unknown> = {};
    try {
      const big = new Uint8Array(64 * MiB);
      for (let i = 0; i < big.length; i += 4096) big[i] = i & 0xff;
      const path = join(tmp, "write-64m.bin");
      const t0 = now();
      await desktop.fs.writeFile(path, big);
      write.write64MiBMs = round(now() - t0, 1);
      write.write64MiBps = mibPerSecond(big.length, write.write64MiBMs as number);
      write.sizeOnDisk = (await desktop.fs.stat(path)).size;
      await desktop.fs.rm(path, { force: true });
    } catch (error) {
      write.writeError = errorInfo(error);
    }
    try {
      const path = join(tmp, "append.txt");
      const t0 = now();
      for (let i = 0; i < 1000; i++) await desktop.fs.appendFile(path, `line ${String(i).padStart(4, "0")}\n`);
      const ms = now() - t0;
      write.append1000Ms = round(ms, 1);
      write.appendEachMs = round(ms / 1000, 2);
      write.appendedBytes = (await desktop.fs.stat(path)).size;
    } catch (error) {
      write.appendError = errorInfo(error);
    }

    const largest = reads.filter((r) => r.ok).at(-1) as { sizeMiB: number; mibPerSecond: number } | undefined;
    const zipText = zip.error
      ? `The export could not be read whole (${(zip.error as { code: string }).code}).`
      : `The export (${mib(zip.bytes as number)}) read in ${seconds(zip.readMs as number)}.`;
    return {
      status: largest ? "passed" : "failed",
      summary: `Largest whole read: ${largest ? `${largest.sizeMiB} MiB at ${largest.mibPerSecond} MiB/s` : "none"}; ${stop ? `stopped: ${stop}` : "every size read"}. ${zipText}`,
      data: { sparseFilesMadeWith: maker, reads, stoppedBecause: stop, zip, random, write },
    };
  },
};

// ----- 11. iCloud Drive -----

const ICLOUD = "~/Library/Mobile Documents/com~apple~CloudDocs";

async function timed<T>(steps: Record<string, unknown>, name: string, work: () => Promise<T>): Promise<T | undefined> {
  const t0 = now();
  try {
    const value = await work();
    steps[name] = { ok: true, ms: round(now() - t0, 1) };
    return value;
  } catch (error) {
    steps[name] = { ok: false, ms: round(now() - t0, 1), error: errorInfo(error) };
    return undefined;
  }
}

export const iCloudDrive: TestDef = {
  id: "11",
  title: "iCloud Drive",
  purpose: "Whether desktop.fs can read and write in iCloud Drive, for the check-in inbox.",
  timeoutMs: 60_000,
  needsFullAccess: true,
  async run(ctx) {
    const { fs } = ctx.desktop;
    const steps: Record<string, unknown> = {};
    const exists = await timed(steps, "exists", () => fs.exists(ICLOUD));
    if (!exists) {
      return {
        status: exists === false ? "skipped" : "failed",
        summary: exists === false ? "There is no iCloud Drive folder on this Mac." : "Could not check for the iCloud Drive folder.",
        data: { exists: exists ?? null, steps },
      };
    }
    const entries = await timed(steps, "readdir", () => fs.readdir(ICLOUD));
    const folder = `${ICLOUD}/Meridian`;
    const probe = `${folder}/f0-probe.txt`;
    const folderExisted = await fs.exists(folder).catch(() => false);
    if (!folderExisted) await timed(steps, "mkdir", () => fs.mkdir(folder));
    if (await fs.exists(probe).catch(() => false)) {
      // Not made by this run, so it is left alone.
      return {
        status: "skipped",
        summary: "A file named Meridian/f0-probe.txt is already in iCloud Drive, so nothing was written.",
        data: { exists: true, entries: entries?.length ?? null, probeAlreadyThere: true, steps },
      };
    }
    const text = `Meridian Lab probe ${new Date().toISOString()}\n`;
    await timed(steps, "write", () => fs.writeFile(probe, text, "utf8"));
    const back = await timed(steps, "read", () => fs.readFile(probe, "utf8"));
    await timed(steps, "remove", () => fs.rm(probe));
    // Only a folder this test made, and only while it is empty (rmdir refuses otherwise).
    if (!folderExisted) await timed(steps, "removeFolder", () => fs.rmdir(folder));
    const readBack = back === text;
    const failed = Object.entries(steps).filter(([, step]) => !(step as { ok: boolean }).ok);
    return {
      status: readBack && failed.length === 0 ? "passed" : "failed",
      summary: readBack
        ? `Listed ${entries ? count(entries.length, "entry", "entries") : "no entries"}; wrote, read back and removed a probe file (write ${seconds((steps.write as { ms: number }).ms)}).`
        : `Failed at ${failed.map(([name, step]) => `${name} (${(step as { error?: { code: string } }).error?.code ?? "?"})`).join(", ")}.`,
      data: { exists: true, entries: entries?.length ?? null, folderExisted, readBack, steps },
    };
  },
};
