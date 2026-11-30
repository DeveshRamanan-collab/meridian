/**
 * Encrypted disk images with `hdiutil` (PLAN.md 14, B12, B13): AES-256 backup images of a backup
 * folder, and the AES-256 sparse bundle that holds the vault when FileVault is off. The
 * passphrase goes on standard input (`-stdinpass`), never in the arguments. Every path is
 * absolute: there is no shell to expand `~`.
 */
import type { Commands } from "./commands";

const LONG = 30 * 60_000;

function absolute(path: string): string {
  if (!path.startsWith("/") || path.split("/").includes("..")) throw new Error(`EINVAL: hdiutil needs an absolute path ("${path}")`);
  return path;
}

async function hdiutil(commands: Commands, args: string[], input?: string): Promise<string> {
  const r = await commands.run("hdiutil", args, { ...(input !== undefined ? { input } : {}), timeoutMs: LONG });
  if (r.code !== 0) throw new Error(`EHDIUTIL: hdiutil ${args[0]} failed (exit ${r.code}): ${r.stderr.trim().slice(0, 300)}`);
  return r.stdout;
}

/** An AES-256, compressed, read-only image of `folder` at `image` (which must not exist yet). */
export async function createBackupImage(commands: Commands, o: { folder: string; image: string; passphrase: string; volumeName: string }): Promise<void> {
  await hdiutil(commands, ["create", "-encryption", "AES-256", "-stdinpass", "-srcfolder", absolute(o.folder), "-format", "UDZO", "-volname", o.volumeName, absolute(o.image)], o.passphrase);
}

/** An empty AES-256 sparse bundle, which grows as it fills, up to `size` (for example "200g"). */
export async function createVolume(commands: Commands, o: { bundle: string; passphrase: string; size: string; volumeName: string }): Promise<void> {
  if (!/^\d{1,5}[mg]$/.test(o.size)) throw new Error(`EINVAL: size is a number of megabytes or gigabytes such as 200g ("${o.size}")`);
  await hdiutil(commands, ["create", "-type", "SPARSEBUNDLE", "-fs", "APFS", "-size", o.size, "-encryption", "AES-256", "-stdinpass", "-volname", o.volumeName, absolute(o.bundle)], o.passphrase);
}

/** Mounts an image at `mountPoint`, hidden from Finder's sidebar. */
export async function attach(commands: Commands, o: { image: string; passphrase: string; mountPoint: string; readOnly?: boolean }): Promise<string> {
  const out = await hdiutil(commands, ["attach", "-stdinpass", "-nobrowse", "-plist", ...(o.readOnly ? ["-readonly"] : []), "-mountpoint", absolute(o.mountPoint), absolute(o.image)], o.passphrase);
  return mountPointIn(out) ?? o.mountPoint;
}

export async function detach(commands: Commands, mountPoint: string): Promise<void> {
  await hdiutil(commands, ["detach", absolute(mountPoint)]);
}

/** The first mount point in `hdiutil attach -plist` output. */
export function mountPointIn(plist: string): string | null {
  const m = /<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/.exec(plist);
  if (!m) return null;
  return m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
