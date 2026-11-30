/**
 * F0 tests that need nothing but the page itself, or only reads: 0 (environment),
 * 1 (Blob-URL worker), 5 (page storage), 6 (supporting file), 12 (answered from the export)
 * and 14 (offline launch).
 */

import { spawnWorker } from "@/workers/spawn";
import echoWorker from "../workers/echo.worker.ts?worker";
import { fromBase64, makeProbe, PROBE_BASE64, PROBE_BYTES, PROBE_WASM, unwrapWasm } from "../probe.mjs";
import { errorInfo, mibPerSecond, now, round, seconds, sha256Hex, withTimeout, MiB, type TestDef } from "../lab";
import { readLaunches } from "../report";

// ----- 0. environment -----

function measureRefreshRate(ms = 1000): Promise<number> {
  return new Promise((resolve) => {
    let frames = 0;
    let first = 0;
    const tick = (t: number): void => {
      if (first === 0) first = t;
      else frames += 1;
      if (t - first < ms) requestAnimationFrame(tick);
      else resolve(round((frames * 1000) / (t - first), 1));
    };
    requestAnimationFrame(tick);
  });
}

async function settle<T>(work: () => Promise<T>): Promise<T | { error: ReturnType<typeof errorInfo> }> {
  try {
    return await work();
  } catch (error) {
    return { error: errorInfo(error) };
  }
}

export const environment: TestDef = {
  id: "0",
  title: "Environment",
  purpose: "What this window is: system, browser engine, display, page capabilities and permission states.",
  timeoutMs: 180_000,
  needsFullAccess: false,
  async run(ctx) {
    const { desktop } = ctx;
    const nav = navigator as Navigator & { deviceMemory?: number };
    const permissionsBefore = await settle(() => desktop.permissions.state());
    const info = await settle(() => desktop.os.info());
    const os =
      "error" in info
        ? info
        : { release: info.release, cpus: info.cpus, totalmemGiB: round(info.totalmem / 1024 ** 3, 1) };
    const storage = await settle(async () => {
      const estimate = await navigator.storage.estimate();
      return { quotaMiB: round((estimate.quota ?? 0) / MiB, 0), usageMiB: round((estimate.usage ?? 0) / MiB, 1) };
    });
    const data = {
      platform: await desktop.os.platform(),
      arch: await desktop.os.arch(),
      os,
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      deviceMemoryGiB: nav.deviceMemory ?? null,
      devicePixelRatio: window.devicePixelRatio,
      screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight },
      refreshHz: await measureRefreshRate(),
      crossOriginIsolated: self.crossOriginIsolated === true,
      sharedArrayBuffer: typeof SharedArrayBuffer === "function",
      schedulerYield: typeof (globalThis as { scheduler?: { yield?: unknown } }).scheduler?.yield === "function",
      decompressionStream: typeof DecompressionStream === "function",
      offscreenCanvas: typeof OffscreenCanvas === "function",
      storage,
      permissionsBefore,
      permissionsAfter: await settle(() => desktop.permissions.state()),
      sampleLimits: ctx.sample ? await settle(() => ctx.sample!.limits()) : null,
      capabilities: ctx.capabilities,
      windowOptions: await settle(() => desktop.window.getOptions()),
      windowBounds: await settle(() => desktop.window.getBounds()),
    };
    const osText = "error" in os ? `os.info() failed (${os.error.code})` : `${os.cpus} cores, ${os.totalmemGiB} GiB`;
    return {
      status: "passed",
      summary: `${data.platform} ${data.arch}, ${osText}, display ${data.refreshHz} Hz at ${data.devicePixelRatio}x; cross-origin isolated: ${data.crossOriginIsolated ? "yes" : "no"}.`,
      data,
    };
  },
};

// ----- 1. Blob-URL worker -----

function nextMessage<T>(worker: Worker, ms: number): Promise<T> {
  return withTimeout(
    new Promise<T>((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data as T);
      worker.onerror = (event) => reject(new Error(`WORKER_ERROR: ${event.message || "the worker failed"}`));
    }),
    ms,
    "the worker",
  );
}

export const worker: TestDef = {
  id: "1",
  title: "Web Worker from a Blob URL",
  purpose: "Whether parsing can run off the main thread, and how fast a 64 MiB buffer crosses.",
  timeoutMs: 60_000,
  needsFullAccess: false,
  async run() {
    let t0 = now();
    const w = spawnWorker(echoWorker, "f0-echo");
    try {
      w.postMessage({ kind: "echo" });
      const echo = await nextMessage<{ text: string }>(w, 10_000);
      const startEchoMs = round(now() - t0, 1);

      const size = 64 * MiB;
      const buffer = new ArrayBuffer(size);
      const view = new Uint8Array(buffer);
      view[0] = 7;
      view[size - 1] = 9;
      t0 = now();
      w.postMessage({ kind: "buffer", buffer }, [buffer]);
      const back = await nextMessage<{ buffer: ArrayBuffer; first: number; last: number }>(w, 20_000);
      const roundTripMs = round(now() - t0, 1);
      const intact = back.buffer.byteLength === size && back.first === 7 && back.last === 9;
      const transferred = buffer.byteLength === 0;

      w.postMessage({ kind: "features" });
      const features = await nextMessage<Record<string, unknown>>(w, 10_000);
      delete features.kind;
      return {
        status: echo.text === "echo-ok" && intact ? "passed" : "failed",
        summary: `Started and answered in ${seconds(startEchoMs)}; 64 MiB went there and back in ${seconds(roundTripMs)} (${intact ? "intact" : "damaged"}, ${transferred ? "transferred" : "copied"}). Nested worker: ${features.nestedWorker === true ? "yes" : String(features.nestedWorker)}.`,
        data: { echo: echo.text === "echo-ok", startEchoMs, roundTripMs, bufferIntact: intact, transferred, inWorker: features },
      };
    } finally {
      w.terminate();
    }
  },
};

// ----- 5. page storage -----

const MARKER_KEY = "meridian-f0-marker";
const MARKER_FILE = "meridian-f0-marker.json";

interface Marker {
  count: number;
  at: string;
}

function readMarker(text: string | null | undefined): number | null {
  if (!text) return null;
  try {
    const marker = JSON.parse(text) as Partial<Marker>;
    return typeof marker.count === "number" ? marker.count : null;
  } catch {
    return null;
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("meridian-f0", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("markers");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IDB: open failed"));
  });
}

function idb<T>(db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = work(db.transaction("markers", mode).objectStore("markers"));
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error("IDB: request failed"));
  });
}

type StoreName = "opfs" | "indexedDb" | "localStorage";

const stores: Record<StoreName, { read(): Promise<number | null>; write(marker: Marker): Promise<void> }> = {
  opfs: {
    async read() {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(MARKER_FILE).catch(() => null);
      return handle ? readMarker(await (await handle.getFile()).text()) : null;
    },
    async write(marker) {
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(MARKER_FILE, { create: true });
      const writable = await handle.createWritable();
      await writable.write(JSON.stringify(marker));
      await writable.close();
    },
  },
  indexedDb: {
    async read() {
      const db = await openDb();
      try {
        return readMarker(await idb<string | undefined>(db, "readonly", (s) => s.get(MARKER_KEY)));
      } finally {
        db.close();
      }
    },
    async write(marker) {
      const db = await openDb();
      try {
        await idb(db, "readwrite", (s) => s.put(JSON.stringify(marker), MARKER_KEY));
      } finally {
        db.close();
      }
    },
  },
  localStorage: {
    async read() {
      return readMarker(localStorage.getItem(MARKER_KEY));
    },
    async write(marker) {
      localStorage.setItem(MARKER_KEY, JSON.stringify(marker));
    },
  },
};

/** What each store holds from earlier runs, without writing. Safe on load. */
export async function readStorageMarkers(): Promise<Record<StoreName, number | null | string>> {
  const out = {} as Record<StoreName, number | null | string>;
  for (const name of Object.keys(stores) as StoreName[]) {
    try {
      out[name] = await stores[name].read();
    } catch (error) {
      out[name] = `error ${errorInfo(error).code}`;
    }
  }
  return out;
}

export const storage: TestDef = {
  id: "5",
  title: "Page storage persistence",
  purpose: "Whether OPFS, IndexedDB and localStorage keep a marker between launches of the installed app.",
  timeoutMs: 30_000,
  needsFullAccess: false,
  async run() {
    const before = await readStorageMarkers();
    const previous = Math.max(0, ...Object.values(before).filter((v): v is number => typeof v === "number"));
    const marker: Marker = { count: previous + 1, at: new Date().toISOString() };
    const writes: Record<string, string> = {};
    for (const name of Object.keys(stores) as StoreName[]) {
      try {
        await stores[name].write(marker);
        writes[name] = "ok";
      } catch (error) {
        writes[name] = errorInfo(error).code;
      }
    }
    const after = await readStorageMarkers();
    let persisted: boolean | string = "absent";
    let persist: boolean | string = "absent";
    try {
      persisted = await navigator.storage.persisted();
      persist = await navigator.storage.persist();
    } catch (error) {
      persist = errorInfo(error).code;
    }
    const found = (Object.keys(before) as StoreName[]).filter((name) => typeof before[name] === "number");
    const readBack = (Object.keys(after) as StoreName[]).filter((name) => after[name] === marker.count);
    return {
      status: readBack.length === 3 ? "passed" : "failed",
      summary: `Run ${marker.count}. Markers from an earlier run found in: ${found.length ? found.join(", ") : "none"}. Written and read back: ${readBack.join(", ") || "none"}. persisted() ${String(persisted)}, persist() ${String(persist)}.`,
      data: { before, writes, after, runCount: marker.count, persisted, persist },
    };
  },
};

// ----- 6. supporting file -----

interface Carrier {
  ok: boolean;
  httpStatus: number | null;
  contentType: string | null;
  fetchedBytes: number;
  ms: number;
  decodeMs: number;
  checksumMatches: boolean;
  wasmValidates?: boolean;
  error?: ReturnType<typeof errorInfo>;
}

/** Fetches one published form of the probe, decodes it and compares it with the bytes it should hold. */
async function fetchCarrier(file: string, decode: (response: Response) => Promise<{ fetched: number; bytes: Uint8Array; extra?: Partial<Carrier> }>): Promise<Carrier> {
  const t0 = now();
  let response: Response | null = null;
  try {
    response = await fetch(file, { cache: "no-store" });
    const fetchedAt = now();
    const { fetched, bytes, extra } = await decode(response);
    const ms = round(now() - t0, 1);
    const checksumMatches = bytes.length === PROBE_BYTES && (await sha256Hex(bytes)) === (await sha256Hex(makeProbe()));
    return {
      ok: response.ok && checksumMatches,
      httpStatus: response.status,
      contentType: response.headers.get("content-type"),
      fetchedBytes: fetched,
      ms,
      decodeMs: round(now() - fetchedAt, 1),
      checksumMatches,
      ...extra,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: response?.status ?? null,
      contentType: response?.headers.get("content-type") ?? null,
      fetchedBytes: 0,
      ms: round(now() - t0, 1),
      decodeMs: 0,
      checksumMatches: false,
      error: errorInfo(error),
    };
  }
}

export const supportingFile: TestDef = {
  id: "6",
  title: "Fetch a published supporting file",
  purpose: "Whether the page can fetch binary data published beside it, as the 3D meshes will be. The host refuses .bin and .glb, so this tries the two served forms that can carry bytes.",
  timeoutMs: 30_000,
  needsFullAccess: false,
  async run() {
    const wasm = await fetchCarrier(PROBE_WASM, async (response) => {
      const raw = new Uint8Array(await response.arrayBuffer());
      const wasmValidates = typeof WebAssembly === "object" ? WebAssembly.validate(raw) : false;
      return { fetched: raw.length, bytes: unwrapWasm(raw), extra: { wasmValidates } };
    });
    const base64 = await fetchCarrier(PROBE_BASE64, async (response) => {
      const text = await response.text();
      return { fetched: text.length, bytes: fromBase64(text) };
    });
    const describe = (name: string, c: Carrier): string =>
      c.ok
        ? `${name} ${seconds(c.ms)} (${mibPerSecond(PROBE_BYTES, c.ms)} MiB/s), checksum matches`
        : `${name} failed (${c.error ? c.error.code : `HTTP ${c.httpStatus}, checksum ${c.checksumMatches ? "matches" : "does not match"}`})`;
    const worked = [wasm, base64].filter((c) => c.ok).length;
    return {
      status: worked > 0 ? "passed" : "failed",
      summary: `1 MiB of bytes: ${describe("as WebAssembly", wasm)}; ${describe("as base64 text", base64)}.`,
      data: { expectedBytes: PROBE_BYTES, wasm, base64 },
    };
  },
};

// ----- 12. answered from the export -----

export const shortcutsLogging: TestDef = {
  id: "12",
  title: "Shortcuts symptoms and State of Mind",
  purpose: "Whether symptoms logged with Shortcuts reach export.xml. Not run here: answered from the export.",
  timeoutMs: 1000,
  needsFullAccess: false,
  async run() {
    return {
      status: "external",
      summary: "Answered from the export, not on the Mac. The lead fills this in.",
      data: { answeredFromExport: true, note: null },
    };
  },
};

// ----- 14. offline launch -----

export const OFFLINE_STEPS =
  "To test an offline launch: quit Meridian Lab, turn Wi-Fi off, open the app again, then turn Wi-Fi back on. Each launch is logged.";

export const offlineLaunch: TestDef = {
  id: "14",
  title: "Launch with no network",
  purpose: "Whether the installed app opens offline. Counted from the launch log this page writes on every load.",
  timeoutMs: 20_000,
  needsFullAccess: true,
  async run(ctx) {
    const counts = await readLaunches(ctx.desktop);
    return {
      status: "passed",
      summary: `${counts.launches} launch${counts.launches === 1 ? "" : "es"} logged, ${counts.offline} offline. ${counts.offline > 0 ? "The app opened with no network." : OFFLINE_STEPS}`,
      data: { ...counts, onLineNow: navigator.onLine },
    };
  },
};
