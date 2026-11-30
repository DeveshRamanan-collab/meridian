/**
 * The page's way to a core. Each core runs in its own worker and the page talks to it over
 * messages (src/workers/rpc.ts), so no parsing or statistics run on the page's thread.
 *
 * - `createCore()` starts the real core. With `fs` (the platform's `desktop.fs` adapter) the
 *   vault lives on disk behind the page; without it the vault lives in the worker's memory
 *   for this session.
 * - `createDemoCore()` starts the demo vault: the mock core's synthetic person, mode "mock".
 *
 * Only one core runs at a time. Starting one stops the one before it, and calls still waiting
 * on the old core reject with `cancelled`, so a view that outlives the switch fails cleanly
 * instead of waiting forever. Browser only; tests use `openMeridian` and `serveCore` directly.
 */
import type { MeridianCore } from "../contracts/clients";
import type { CoreError, VaultInfo } from "../contracts/types";
import type { VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import type { CoreWorkerInit } from "./core.worker";
import workerSource from "./core.worker.ts?worker";
import { serveFs } from "./fsrpc";
import { connectCore, waitForHello } from "./rpc";
import { spawnWorker } from "./spawn";

export interface StartOptions {
  /** The vault's file system on the page's side. Left out: an in-memory vault. */
  fs?: VaultFs;
  /** Home time zone for a new vault. Default: the browser's zone. */
  zone?: string;
  location?: VaultInfo["location"];
  persistent?: boolean;
  /** What the platform knows about disk encryption where the vault lives (Settings shows it). */
  encrypted?: VaultInfo["encrypted"];
  /** The vault folder's path, for Settings. */
  path?: string;
}

interface Running {
  core: MeridianCore;
  stop: (why?: CoreError) => void;
}

let current: Running | null = null;
/** Bumped by every start and stop, so a start overtaken by a newer one never becomes current. */
let generation = 0;

async function start(init: CoreWorkerInit, fs?: VaultFs): Promise<Running> {
  const worker = spawnWorker(workerSource, init.store === "demo" ? "meridian-demo" : "meridian-core");
  let close!: (e: CoreError) => void;
  const closed = new Promise<CoreError>((resolve) => (close = resolve));
  let stopFs = () => {};
  const stop = (why: CoreError = coreError("cancelled", "The core was stopped.")) => {
    stopFs();
    worker.terminate();
    close(why);
  };
  worker.addEventListener("error", (e) => stop(coreError("internal", `The core worker failed: ${e.message || "unknown error"}`)));
  const hello = waitForHello(worker);
  if (fs) {
    const channel = new MessageChannel();
    stopFs = serveFs(fs, channel.port1);
    worker.postMessage({ ...init, fsPort: channel.port2 } satisfies CoreWorkerInit, [channel.port2]);
  } else worker.postMessage(init);
  let mode: MeridianCore["mode"];
  try {
    mode = await hello;
  } catch (err) {
    stop();
    throw err;
  }
  return { core: connectCore(worker, mode, { closed }), stop };
}

async function replace(init: CoreWorkerInit, fs?: VaultFs): Promise<MeridianCore> {
  stopCore();
  const mine = generation;
  const next = await start(init, fs);
  if (mine !== generation) {
    next.stop();
    throw coreError("cancelled", "Another core was started meanwhile.");
  }
  current = next;
  return next.core;
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Starts the real core, stopping any core already running. */
export function createCore(o: StartOptions = {}): Promise<MeridianCore> {
  const init: CoreWorkerInit = {
    t: "init",
    store: o.fs ? "port" : "memory",
    zone: o.zone ?? browserZone(),
    location: o.location ?? (o.fs ? "desktop" : "memory"),
    persistent: o.persistent ?? !!o.fs,
    encrypted: o.encrypted,
    path: o.path,
  };
  return replace(init, o.fs);
}

/** Starts the demo vault (mode "mock"), stopping any core already running. */
export function createDemoCore(o: { zone?: string } = {}): Promise<MeridianCore> {
  return replace({ t: "init", store: "demo", zone: o.zone });
}

/** Stops the running core, if any. Calls still waiting on it reject with `cancelled`. */
export function stopCore(): void {
  generation++;
  const c = current;
  current = null;
  c?.stop();
}
