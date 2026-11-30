/**
 * Whether FileVault protects the Mac's disk (PLAN.md 14, B13), from `fdesetup status`, which
 * needs no administrator rights. Settings shows what protects the vault; when FileVault is off,
 * onboarding offers an encrypted volume instead (src/platform/hdiutil.ts).
 */
import type { Commands } from "./commands";

export type FileVaultState = "on" | "off" | "unknown";

export function parseFdesetup(stdout: string): FileVaultState {
  if (/FileVault is On\b/.test(stdout)) return "on";
  if (/FileVault is Off\b/.test(stdout)) return "off";
  return "unknown";
}

export async function fileVaultState(commands: Commands): Promise<FileVaultState> {
  const r = await commands.run("fdesetup", ["status"], { timeoutMs: 15_000 }).catch(() => null);
  return r && r.code === 0 ? parseFdesetup(r.stdout) : "unknown";
}
