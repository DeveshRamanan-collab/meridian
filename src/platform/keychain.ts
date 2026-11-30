/**
 * Meridian's secrets in the macOS Keychain (PLAN.md 14, 24.10): the encrypted volume's and the
 * backups' passphrases and the Pro lane's API key, under the service "Meridian". A secret is
 * written by giving `security -i` an `add-generic-password` command on standard input, so it
 * never appears in a process's arguments, and read back with `find-generic-password -w`. It is
 * never written to the vault, a log or the page's storage.
 */
import type { Commands } from "./commands";

export const KEYCHAIN_SERVICE = "Meridian";
export type SecretName = "vault-passphrase" | "backup-passphrase" | "api-key";
const NAMES: readonly SecretName[] = ["vault-passphrase", "backup-passphrase", "api-key"];

/** `security` exits 44 when the item is not in the Keychain. */
const NOT_FOUND = 44;

/** Printable ASCII without spaces, quotes or backslashes, so it reads back exactly as written. */
const SECRET = /^[\x21\x23-\x5b\x5d-\x7e]{8,1024}$/;

export class Keychain {
  constructor(private readonly commands: Commands) {}

  async get(name: SecretName): Promise<string | null> {
    check(name);
    const r = await this.commands.run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", name, "-w"]);
    if (r.code === 0) return r.stdout.replace(/\r?\n$/, "");
    if (r.code === NOT_FOUND) return null;
    throw new Error(`EKEYCHAIN: the Keychain could not be read (security exited ${r.code})`);
  }

  /** Stores (or replaces) a secret, then reads it back to make sure. */
  async set(name: SecretName, secret: string): Promise<void> {
    check(name);
    if (!SECRET.test(secret)) throw new Error("EINVAL: a secret is 8 to 1024 printable characters without spaces, quotes or backslashes");
    await this.commands.run("security", ["-i"], { input: `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -w "${secret}"\n` });
    if ((await this.get(name)) !== secret) throw new Error("EKEYCHAIN: the Keychain did not keep the secret");
  }

  async delete(name: SecretName): Promise<void> {
    check(name);
    const r = await this.commands.run("security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", name]);
    if (r.code !== 0 && r.code !== NOT_FOUND) throw new Error(`EKEYCHAIN: the Keychain item could not be removed (security exited ${r.code})`);
  }

  /** The stored secret, or a new random one stored now. */
  async getOrCreate(name: SecretName): Promise<string> {
    const had = await this.get(name);
    if (had) return had;
    const made = newPassphrase();
    await this.set(name, made);
    return made;
  }
}

function check(name: string): void {
  if (!NAMES.includes(name as SecretName)) throw new Error(`EINVAL: ${name} is not one of Meridian's secrets`);
}

/** 32 random bytes as base64url: 43 characters. */
export function newPassphrase(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
