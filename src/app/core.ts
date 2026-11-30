/**
 * How views reach the core, and how they wait for it.
 *
 * `core` holds the one `MeridianCore` (the real one behind workers, or the mock). Views
 * never import the core's modules: they call the contract through `useCore()`.
 *
 * `useResource(key, load)` runs an async read and caches its result by key, so returning to
 * a selection costs nothing (PLAN.md 9.2: under 100 ms). Keys include the snapshot id, so an
 * import or the time machine never shows a result from another snapshot. `slow` turns true
 * only after 120 ms, which is when a skeleton should appear (PLAN.md 26). While a new key
 * loads, `data` keeps the previous result and `stale` is true, so charts do not blink.
 */
import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { CoreError, MeridianCore } from "@/contracts";

export const core = signal<MeridianCore | null>(null);

export function setCore(next: MeridianCore): void {
  core.value = next;
  invalidateResources();
}

export function useCore(): MeridianCore {
  const c = core.value;
  if (!c) throw new Error("Meridian core is not ready");
  return c;
}

interface Entry {
  value?: unknown;
  error?: CoreError;
  promise?: Promise<unknown>;
  done: boolean;
}

const cache = new Map<string, Entry>();
const MAX_ENTRIES = 400;
const epoch = signal(0);

/** Drops every cached read: after an import is published, a log entry is saved, or the core changes. */
export function invalidateResources(prefix?: string): void {
  if (prefix) {
    for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
  } else cache.clear();
  epoch.value++;
}

function toCoreError(e: unknown): CoreError {
  if (e && typeof e === "object" && "code" in e && "message" in e) return e as CoreError;
  return { code: "internal", message: e instanceof Error ? e.message : String(e) };
}

function fetchEntry(key: string, load: () => Promise<unknown>): Entry {
  let entry = cache.get(key);
  if (entry) {
    // Refresh recency for the LRU.
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  entry = { done: false };
  const created = entry;
  created.promise = load().then(
    (v) => {
      created.value = v;
      created.done = true;
    },
    (e) => {
      created.error = toCoreError(e);
      created.done = true;
    },
  );
  cache.set(key, created);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return created;
}

export interface Resource<T> {
  data: T | undefined;
  error: CoreError | undefined;
  /** No result for this key yet. */
  loading: boolean;
  /** Loading has taken more than 120 ms: time to show a skeleton. */
  slow: boolean;
  /** `data` belongs to the previous key while the new one loads. */
  stale: boolean;
}

/**
 * Reads through the cache. Pass `null` as the key to skip (for example while the core is
 * not ready). `load` is only called when the key has no cached result.
 */
export function useResource<T>(key: string | null, load: () => Promise<T>): Resource<T> {
  const [, bump] = useState(0);
  const [slow, setSlow] = useState(false);
  const previous = useRef<T | undefined>(undefined);
  const version = epoch.value;

  const entry = key === null ? null : fetchEntry(key, load as () => Promise<unknown>);

  // Whether the render that scheduled the effect below already saw the result.
  const sawDone = useRef(false);
  sawDone.current = !!entry?.done;

  useEffect(() => {
    if (!entry || entry.done) {
      setSlow(false);
      // The read can finish between the render and this effect; render again to show it.
      if (entry && !sawDone.current) bump((n) => n + 1);
      return;
    }
    let live = true;
    const timer = setTimeout(() => live && setSlow(true), 120);
    void entry.promise?.then(() => {
      if (!live) return;
      setSlow(false);
      bump((n) => n + 1);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, version, entry]);

  if (entry?.done && entry.error === undefined) previous.current = entry.value as T;
  const ready = !!entry?.done;
  return {
    data: ready ? (entry!.error === undefined ? (entry!.value as T) : undefined) : previous.current,
    error: ready ? entry!.error : undefined,
    loading: key !== null && !ready,
    slow: key !== null && !ready && slow,
    stale: key !== null && !ready && previous.current !== undefined,
  };
}
