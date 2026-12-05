/**
 * The core worker: opens the vault and serves a `MeridianCore` to the page (PLAN.md 15.2).
 * The page sends one `init` message. `store: "port"` carries a `MessagePort` on which the page
 * serves the vault's file system (src/workers/fsrpc.ts), `backupsPort` one for the folder backups
 * are written to and restored from, and `samplePort` one on which it serves
 * Claude (src/workers/samplerpc.ts); `store: "memory"` keeps the vault in
 * memory for this session; `store: "demo"` serves the demo vault (the mock core's synthetic
 * person), so even the demo's statistics run off the page's thread. After that every message
 * is a core call (src/workers/rpc.ts).
 */
import type { MeridianCore } from "../contracts/clients";
import type { VaultInfo } from "../contracts/types";
import { createMockMeridian } from "../contracts/mock";
import { MemoryFs, type VaultFs } from "../store/fs";
import { isCoreError } from "../util/errors";
import { openMeridian } from "./core/meridian";
import { PortFs } from "./fsrpc";
import { serveCore, type Port } from "./rpc";
import { portSampler } from "./samplerpc";

export interface CoreWorkerInit {
  t: "init";
  store: "memory" | "port" | "demo";
  fsPort?: MessagePort;
  zone?: string;
  location?: VaultInfo["location"];
  persistent?: boolean;
  /** What the platform knows about disk encryption where the vault lives. */
  encrypted?: VaultInfo["encrypted"];
  /** The vault folder's path, shown in Settings. */
  path?: string;
  /** Where the page serves its Claude (src/workers/samplerpc.ts); absent: no Claude. */
  samplePort?: MessagePort;
  /** Where the page serves the backups folder, like `fsPort`; absent: backups stay in memory. */
  backupsPort?: MessagePort;
}

const scope = self as unknown as Port & { postMessage(m: unknown): void };

async function open(m: CoreWorkerInit): Promise<MeridianCore> {
  // The demo shows what an Apple Health export can really give: doses entered here, none from Health (NOTES Rx5).
  if (m.store === "demo") return createMockMeridian({ latencyMs: 0, zone: m.zone, medicationsHealth: false });
  const onDisk = m.store === "port" && !!m.fsPort;
  const fs: VaultFs = onDisk ? new PortFs(m.fsPort!) : new MemoryFs();
  return openMeridian({
    fs,
    zone: m.zone,
    location: m.location ?? (onDisk ? "desktop" : "memory"),
    persistent: m.persistent ?? onDisk,
    encrypted: m.encrypted,
    path: m.path,
    ...(onDisk && m.backupsPort ? { backups: new PortFs(m.backupsPort) } : {}),
    ...(m.samplePort ? { sample: portSampler(m.samplePort).sampler } : {}),
  });
}

const onInit = async (e: { data: unknown }) => {
  const m = e.data as CoreWorkerInit;
  if (!m || m.t !== "init") return;
  scope.removeEventListener?.("message", onInit);
  try {
    serveCore(await open(m), scope);
  } catch (err) {
    // A vault refused for its format carries what it found (`detail.kind`), so the page can say why (NOTES.md S50).
    const detail = isCoreError(err) ? err.detail : undefined;
    const message = err instanceof Error || isCoreError(err) ? err.message : String(err);
    scope.postMessage(detail === undefined ? { t: "fatal", message } : { t: "fatal", message, detail });
  }
};

scope.addEventListener("message", onInit);
