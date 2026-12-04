/**
 * The vault's format stamp and the steps that bring an older vault up to date (NOTES.md S49 to
 * S52, PLAN.md 17.1 and B15).
 *
 *   format.json     { format, writtenBy, createdAt, upgradedAt? }
 *
 * `format` is the one number a later version of Meridian raises when it changes what the vault
 * holds in a way an older version would misread. Every vault written before the stamp existed is
 * format 1, so a vault without `format.json` is stamped as format 1 the first time it opens.
 *
 * Opening checks the stamp before anything else is read or written. A vault stamped with a
 * higher format than this build knows is refused, untouched, with a sentence that says to update
 * Meridian. A vault with a lower format runs the upgrade steps in order; before each step the
 * stamp and every file the step touches are copied into `upgrades/<from>-<to>/`, and the stamp
 * is rewritten only once every step has finished. A failed step puts the copied files back, so
 * the vault is left as it was, still stamped with its old format, and the next open tries again.
 *
 * Plain TypeScript with no DOM: it runs in the core worker and under Node.
 */

import type { CoreError } from "../contracts/types";
import { coreError, isCoreError } from "../util/errors";
import { readJson, writeAtomic, type VaultFs } from "./fs";
import { version as APP_VERSION } from "../../package.json";

/** The vault format this build writes and reads. */
export const VAULT_FORMAT = 1;
/** The `vault.json` schema this build reads (the vault's older, inner stamp; NOTES.md S49). */
export const VAULT_JSON_SCHEMA = 2;
export const FORMAT_FILE = "format.json";
export const WRITTEN_BY = `meridian ${APP_VERSION}`;

export interface FormatStamp {
  format: number;
  /** The build that wrote the stamp last: `meridian <version>`. Information only, never compared. */
  writtenBy: string;
  /** When the stamp was first written, UTC seconds. For a vault older than the stamp, its first open by a stamping build. */
  createdAt: number;
  /** When an upgrade last raised the format, UTC seconds. */
  upgradedAt?: number;
}

/** One upgrade from format `from` to `to`. `touches` lists the vault files and folders `run` may change or replace. */
export interface UpgradeStep {
  from: number;
  to: number;
  touches: string[];
  run(fs: VaultFs): Promise<void>;
}

/** The upgrade steps, in order. Empty: every vault so far is format 1. */
export const UPGRADES: readonly UpgradeStep[] = [];

/** What the page is told when a vault cannot be opened because of its format (`CoreError.detail`). */
export type VaultFormatProblem =
  | { kind: "newer_format"; found: number; supported: number }
  | { kind: "upgrade_failed"; from: number; to: number; restored: boolean };

export const NEWER_FORMAT_SENTENCE = "This vault was saved by a newer version of Meridian. Update Meridian to open it; nothing in the vault was changed.";
export const NEWER_BACKUP_SENTENCE = "This backup was saved by a newer version of Meridian. Update Meridian to restore it; nothing in the vault was changed.";

export function newerFormatError(found: number, code: CoreError["code"] = "storage_unavailable", message = NEWER_FORMAT_SENTENCE): CoreError {
  return coreError(code, message, { kind: "newer_format", found, supported: VAULT_FORMAT } satisfies VaultFormatProblem);
}

/** The format problem a core error carries, if it is one. */
export function formatProblemOf(e: unknown): VaultFormatProblem | null {
  if (!isCoreError(e) || typeof e.detail !== "object" || e.detail === null) return null;
  const k = (e.detail as { kind?: unknown }).kind;
  return k === "newer_format" || k === "upgrade_failed" ? (e.detail as VaultFormatProblem) : null;
}

/** A stamp's format, or a reason it cannot be read. A missing stamp is format 1. */
function formatOf(stamp: unknown): number {
  if (stamp === null) return 1;
  const f = (stamp as { format?: unknown }).format;
  if (typeof f !== "number" || !Number.isInteger(f) || f < 1) throw coreError("storage_unavailable", "The vault's format file is damaged, so Meridian did not open the vault. Nothing in the vault was changed.");
  return f;
}

async function readStampFile(fs: VaultFs): Promise<unknown> {
  try {
    return await readJson<unknown>(fs, FORMAT_FILE);
  } catch {
    throw coreError("storage_unavailable", "The vault's format file is damaged, so Meridian did not open the vault. Nothing in the vault was changed.");
  }
}

/**
 * Reads the vault's format without writing anything, and refuses a vault this build cannot open.
 * Reads only `format.json` and `vault.json`. `stamped` is false for a vault older than the stamp
 * (or a new, empty one).
 */
export async function checkVaultFormat(fs: VaultFs, supported = VAULT_FORMAT): Promise<{ format: number; stamped: boolean }> {
  const stamp = await readStampFile(fs);
  const format = formatOf(stamp);
  if (format > supported) throw newerFormatError(format);
  // The vault's older stamp: a build after this one that raised it would be refused too (S49).
  const meta = await readJson<{ schema?: unknown }>(fs, "vault.json").catch(() => null);
  if (meta && typeof meta.schema === "number" && meta.schema > VAULT_JSON_SCHEMA) throw newerFormatError(format + 1);
  return { format, stamped: stamp !== null };
}

export interface OpenFormatOptions {
  /** UTC seconds. */
  now: number;
  /** The format this build writes. Tests raise it with a fake step. */
  current?: number;
  steps?: readonly UpgradeStep[];
  writtenBy?: string;
}

export interface OpenFormatResult {
  /** The format found on disk (1 when unstamped). */
  from: number;
  /** The format the vault has now. */
  to: number;
  /** True when this open wrote the stamp for the first time. */
  stamped: boolean;
  /** The steps that ran, as `<from>-<to>`. */
  ran: string[];
}

/**
 * Checks the vault's format when it opens: refuses a newer vault untouched, stamps an unstamped
 * one, and runs the upgrade steps on an older one. Run before anything else reads the vault.
 */
export async function openVaultFormat(fs: VaultFs, o: OpenFormatOptions): Promise<OpenFormatResult> {
  const current = o.current ?? VAULT_FORMAT;
  const steps = o.steps ?? UPGRADES;
  const writtenBy = o.writtenBy ?? WRITTEN_BY;
  const { format, stamped } = await checkVaultFormat(fs, current);
  const old = stamped ? ((await readStampFile(fs)) as FormatStamp) : null;

  // Work out the whole path first, so a gap in the steps changes nothing.
  const path: UpgradeStep[] = [];
  for (let at = format; at < current; ) {
    const step = steps.find((s) => s.from === at);
    if (!step || !(step.to > at) || step.to > current) throw coreError("internal", `This build has no way to update a vault from format ${at}. Nothing in the vault was changed.`);
    path.push(step);
    at = step.to;
  }

  if (path.length === 0) {
    if (stamped) return { from: format, to: format, stamped: false, ran: [] };
    await writeAtomic(fs, FORMAT_FILE, JSON.stringify({ format, writtenBy, createdAt: o.now } satisfies FormatStamp));
    return { from: format, to: format, stamped: true, ran: [] };
  }

  const done: { step: UpgradeStep; saved: string[] }[] = [];
  for (const step of path) {
    const dir = `upgrades/${step.from}-${step.to}`;
    let saved: string[] = [];
    try {
      saved = await saveCopies(fs, dir, [FORMAT_FILE, ...step.touches]);
      done.push({ step, saved });
      await step.run(fs);
    } catch (e) {
      const restored = await putBack(fs, done).then(
        () => true,
        () => false,
      );
      const detail: VaultFormatProblem = { kind: "upgrade_failed", from: format, to: current, restored };
      const why = e instanceof Error ? e.message : isCoreError(e) ? e.message : String(e);
      throw coreError(
        "storage_unavailable",
        restored
          ? `Meridian could not update this vault to its new format, so it put the vault back as it was and did not open it. ${why}`
          : `Meridian could not update this vault to its new format and did not open it. Copies of the files it was changing are in the vault's upgrades folder. ${why}`,
        detail,
      );
    }
  }
  const stamp: FormatStamp = { format: current, writtenBy, createdAt: old?.createdAt ?? o.now, upgradedAt: o.now };
  await writeAtomic(fs, FORMAT_FILE, JSON.stringify(stamp));
  await fs.appendFile("journal/migrations.jsonl", new TextEncoder().encode(JSON.stringify({ at: o.now, from: format, to: current, steps: path.map((s) => `${s.from}-${s.to}`), writtenBy }) + "\n"));
  return { from: format, to: current, stamped: !stamped, ran: path.map((s) => `${s.from}-${s.to}`) };
}

/** Every file under `paths` (files or folders), depth first. */
async function filesUnder(fs: VaultFs, path: string, out: string[]): Promise<void> {
  const inner = await fs.list(path);
  if (inner.length === 0) {
    if ((await fs.readFile(path)) !== null) out.push(path);
    return;
  }
  for (const n of inner.sort()) await filesUnder(fs, `${path}/${n}`, out);
}

/** Copies each existing file under `paths` to `<dir>/files/<path>` and returns the files copied. */
async function saveCopies(fs: VaultFs, dir: string, paths: string[]): Promise<string[]> {
  const files: string[] = [];
  for (const p of paths) await filesUnder(fs, p, files);
  for (const f of files) await writeAtomic(fs, `${dir}/files/${f}`, (await fs.readFile(f))!);
  await writeAtomic(fs, `${dir}/files.json`, JSON.stringify(files));
  return files;
}

/** Writes the saved copies back, newest step first. Files a step added are left; nothing is removed. */
async function putBack(fs: VaultFs, done: { step: UpgradeStep; saved: string[] }[]): Promise<void> {
  for (const { step, saved } of [...done].reverse()) {
    const dir = `upgrades/${step.from}-${step.to}`;
    for (const f of saved) {
      const bytes = await fs.readFile(`${dir}/files/${f}`);
      if (bytes === null) throw new Error(`The saved copy of ${f} is missing.`);
      await writeAtomic(fs, f, bytes);
    }
  }
}
