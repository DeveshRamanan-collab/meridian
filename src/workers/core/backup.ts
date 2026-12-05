/**
 * Backup and restore of the vault's durable files (PLAN.md 14, B12). A backup is a folder: a
 * copy of every file under `HEAD`, `format.json`, `vault.json`, `snapshots/`, `objects/`, `attachments/`,
 * `stores/`, `ai/` and `journal/`, plus `backup.json`, an index of each file's size and SHA-256.
 * `derived/`, `staging/` and `analyst/` are rebuildable and left out (PLAN.md 17.1). The digest a
 * backup reports is the SHA-256 of its index, so it covers every file.
 *
 * The platform wraps the folder in an encrypted disk image; this module only copies and checks.
 * Restore verifies every file against the index before writing anything, so a damaged backup
 * changes nothing, then writes the files and `HEAD` last (NOTES S21).
 */
import { FORMAT_FILE, NEWER_BACKUP_SENTENCE, newerFormatError, VAULT_FORMAT } from "../../store/format";
import { readJson, writeAtomic, type VaultFs } from "../../store/fs";
import { coreError } from "../../util/errors";
import { sha256Hex } from "../../util/sha256";

export const BACKUP_SCHEMA = 1;
const SKIP = /^(derived|staging|analyst|backups)(\/|$)|\.tmp$/;

export interface BackupIndex {
  schema: number;
  createdAt: number;
  head: string | null;
  files: { path: string; bytes: number; sha256: string }[];
}

/** Every file under `dir`, depth first, sorted, skipping rebuildable folders. */
async function walk(fs: VaultFs, dir: string, out: string[]): Promise<void> {
  const names = (await fs.list(dir)).sort();
  for (const name of names) {
    const path = dir ? `${dir}/${name}` : name;
    if (SKIP.test(path)) continue;
    const inner = await fs.list(path);
    if (inner.length) await walk(fs, path, out);
    else if ((await fs.readFile(path)) !== null) out.push(path);
  }
}

function stamp(now: number): string {
  const d = new Date(now * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `meridian-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export async function backupVault(
  vault: VaultFs,
  dest: VaultFs,
  o: { name?: string; now: number; onProgress?: (p: { bytes: number; total: number }) => void; cancelled?: () => boolean },
): Promise<{ path: string; bytes: number; digest: string; files: number }> {
  const name = o.name ?? stamp(o.now);
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,120}$/.test(name)) throw coreError("invalid_query", "A backup name is letters, digits, spaces, dots, dashes and underscores.");
  if ((await dest.list(name)).length) throw coreError("invalid_query", `A backup named ${name} already exists.`);
  const paths: string[] = [];
  await walk(vault, "", paths);
  const files: BackupIndex["files"] = [];
  const blobs: Uint8Array[] = [];
  for (const path of paths) {
    const data = (await vault.readFile(path))!;
    files.push({ path, bytes: data.length, sha256: sha256Hex(data) });
    blobs.push(data);
  }
  const total = files.reduce((a, f) => a + f.bytes, 0);
  let done = 0;
  o.onProgress?.({ bytes: 0, total });
  for (let i = 0; i < files.length; i++) {
    if (o.cancelled?.()) return { path: name, bytes: done, digest: "", files: i };
    await dest.writeFile(`${name}/files/${files[i]!.path}`, blobs[i]!);
    done += files[i]!.bytes;
    o.onProgress?.({ bytes: done, total });
  }
  const headFile = files.find((f) => f.path === "HEAD");
  const head = headFile ? new TextDecoder().decode(blobs[files.indexOf(headFile)]!).trim() || null : null;
  const index: BackupIndex = { schema: BACKUP_SCHEMA, createdAt: o.now, head, files };
  const indexBytes = new TextEncoder().encode(JSON.stringify(index));
  await writeAtomic(dest, `${name}/backup.json`, indexBytes);
  return { path: name, bytes: total, digest: sha256Hex(indexBytes), files: files.length };
}

export async function restoreVault(
  backups: VaultFs,
  name: string,
  vault: VaultFs,
  o: { onProgress?: (p: { bytes: number; total: number }) => void } = {},
): Promise<BackupIndex> {
  const index = await readJson<BackupIndex>(backups, `${name}/backup.json`);
  if (!index) throw coreError("not_found", `No backup at ${name}.`);
  if (index.schema > BACKUP_SCHEMA) throw coreError("invalid_query", "This backup was written by a newer version of Meridian.");
  const total = index.files.reduce((a, f) => a + f.bytes, 0);
  // 1. verify everything before writing anything
  const blobs: Uint8Array[] = [];
  for (const f of index.files) {
    if (SKIP.test(f.path) || f.path.split("/").some((p) => p === ".." || p === "")) throw coreError("invalid_query", `The backup lists a file outside the vault: ${f.path}.`);
    const data = await backups.readFile(`${name}/files/${f.path}`);
    if (!data || data.length !== f.bytes || sha256Hex(data) !== f.sha256) throw coreError("invalid_query", `The backup is damaged: ${f.path} does not match its digest. Nothing was restored.`);
    blobs.push(data);
  }
  // A backup saved by a newer Meridian is refused before anything is written (NOTES.md S52).
  const at = index.files.findIndex((f) => f.path === FORMAT_FILE);
  let found = 1;
  if (at >= 0) {
    try {
      found = (JSON.parse(new TextDecoder().decode(blobs[at]!)) as { format?: unknown }).format as number;
    } catch {
      found = NaN;
    }
    if (!Number.isInteger(found) || found < 1) throw coreError("invalid_query", "The backup's format file is damaged. Nothing was restored.");
  }
  if (found > VAULT_FORMAT) throw newerFormatError(found, "invalid_query", NEWER_BACKUP_SENTENCE);
  // 2. write, HEAD last, so a reader sees the old vault or the restored one. A backup from before
  // the stamp holds format 1 data, so it is stamped format 1 whatever the vault said before (S52).
  if (at < 0) await writeAtomic(vault, FORMAT_FILE, JSON.stringify({ format: 1, writtenBy: "a backup from before the format stamp", createdAt: index.createdAt }));
  let done = 0;
  o.onProgress?.({ bytes: 0, total });
  const order = index.files.map((f, i) => i).sort((a, b) => Number(index.files[a]!.path === "HEAD") - Number(index.files[b]!.path === "HEAD"));
  for (const i of order) {
    await writeAtomic(vault, index.files[i]!.path, blobs[i]!);
    done += index.files[i]!.bytes;
    o.onProgress?.({ bytes: done, total });
  }
  return index;
}
