/**
 * The core across a message port (PLAN.md 15.2): `serveCore` answers calls on the worker's
 * side, `connectCore` gives the page a `MeridianCore` whose every member is a message. Plain
 * calls are request and reply; long operations (`Handle`s) stream progress and can be
 * cancelled; `onChange` and `onImported` are subscriptions. Errors cross as `CoreError` objects.
 * Typed arrays and Blobs cross by structured clone, never by transfer, because the core keeps
 * its cached arrays.
 *
 * Plain TypeScript over a minimal port interface, so tests run it over a `MessageChannel`.
 */
import type { Handle, MeridianCore, Unsubscribe } from "../contracts/clients";
import type { CoreError } from "../contracts/types";
import { coreError, toCoreError } from "../util/errors";

/** The part of `MessagePort` / `Worker` / worker `self` that RPC needs. */
export interface Port {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (e: { data: unknown }) => void): void;
  removeEventListener?(type: "message", listener: (e: { data: unknown }) => void): void;
  start?(): void;
}

/** Members that return a `Handle`. */
export const HANDLE_PATHS = ["ingest.importArchive", "vault.backup", "vault.restore", "briefing.fable", "ask.ask", "engine.run"] as const;
/** Members that take a callback and return an `Unsubscribe`. */
export const SUBSCRIPTION_PATHS = ["ingest.onImported", "vault.onChange"] as const;

const SERVICES = ["ingest", "vault", "query", "evidence", "briefing", "ask", "ai", "logs", "engine", "planner", "forecasts", "experiments", "insights", "medications", "lab"] as const;

type Msg =
  | { t: "call"; id: number; path: string; args: unknown[] }
  | { t: "start"; id: number; path: string; args: unknown[] }
  | { t: "cancel"; id: number }
  | { t: "sub"; id: number; path: string }
  | { t: "unsub"; id: number }
  | { t: "ok"; id: number; value: unknown }
  | { t: "err"; id: number; error: CoreError }
  | { t: "progress"; id: number; p: unknown }
  | { t: "event"; id: number; value: unknown }
  | { t: "hello"; mode: MeridianCore["mode"] }
  | { t: "fatal"; message: string; detail?: unknown };

const isMsg = (x: unknown): x is Msg => typeof x === "object" && x !== null && typeof (x as { t?: unknown }).t === "string";

function member(core: MeridianCore, path: string): (...args: unknown[]) => unknown {
  const [svc, name] = path.split(".") as [string, string];
  if (!(SERVICES as readonly string[]).includes(svc)) throw coreError("invalid_query", `No core service ${svc}.`);
  const s = core[svc as (typeof SERVICES)[number]] as unknown as Record<string, unknown>;
  const fn = s[name];
  if (typeof fn !== "function" || !Object.prototype.hasOwnProperty.call(s, name)) throw coreError("invalid_query", `No core call ${path}.`);
  return (fn as (...a: unknown[]) => unknown).bind(s);
}

/** Answers messages on `port` with `core`. Returns a function that stops serving. */
export function serveCore(core: MeridianCore, port: Port): () => void {
  const handles = new Map<number, Handle<unknown, unknown>>();
  const subs = new Map<number, Unsubscribe>();
  const reply = (m: Msg) => port.postMessage(m);
  const fail = (id: number, e: unknown) => reply({ t: "err", id, error: toCoreError(e) });

  const onMessage = (e: { data: unknown }) => {
    const m = e.data;
    if (!isMsg(m)) return;
    switch (m.t) {
      case "call": {
        let p: Promise<unknown>;
        try {
          if ((HANDLE_PATHS as readonly string[]).includes(m.path) || (SUBSCRIPTION_PATHS as readonly string[]).includes(m.path)) throw coreError("invalid_query", `${m.path} is not a plain call.`);
          p = Promise.resolve(member(core, m.path)(...m.args));
        } catch (err) {
          fail(m.id, err);
          return;
        }
        p.then(
          (value) => reply({ t: "ok", id: m.id, value }),
          (err) => fail(m.id, err),
        );
        return;
      }
      case "start": {
        let h: Handle<unknown, unknown>;
        try {
          if (!(HANDLE_PATHS as readonly string[]).includes(m.path)) throw coreError("invalid_query", `${m.path} does not return a handle.`);
          h = member(core, m.path)(...m.args) as Handle<unknown, unknown>;
        } catch (err) {
          fail(m.id, err);
          return;
        }
        handles.set(m.id, h);
        h.onProgress((p) => reply({ t: "progress", id: m.id, p }));
        h.done.then(
          (value) => reply({ t: "ok", id: m.id, value }),
          (err) => fail(m.id, err),
        ).finally(() => handles.delete(m.id));
        return;
      }
      case "cancel":
        handles.get(m.id)?.cancel();
        return;
      case "sub": {
        try {
          if (!(SUBSCRIPTION_PATHS as readonly string[]).includes(m.path)) throw coreError("invalid_query", `${m.path} is not a subscription.`);
          const off = member(core, m.path)((value: unknown) => reply({ t: "event", id: m.id, value })) as Unsubscribe;
          subs.set(m.id, off);
        } catch (err) {
          fail(m.id, err);
        }
        return;
      }
      case "unsub":
        subs.get(m.id)?.();
        subs.delete(m.id);
        return;
      default:
        return;
    }
  };
  port.addEventListener("message", onMessage);
  port.start?.();
  reply({ t: "hello", mode: core.mode });
  return () => {
    port.removeEventListener?.("message", onMessage);
    for (const off of subs.values()) off();
    subs.clear();
    for (const h of handles.values()) h.cancel();
    handles.clear();
  };
}

export interface ConnectOptions {
  /**
   * Settles when the other side is gone (the worker stopped or crashed). Every call still
   * waiting then rejects with the error it carries, and every later call rejects at once.
   */
  closed?: Promise<CoreError>;
}

/** A `MeridianCore` whose members send messages over `port` to a `serveCore` on the other side. */
export function connectCore(port: Port, mode: MeridianCore["mode"] = "real", o: ConnectOptions = {}): MeridianCore {
  let next = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: CoreError) => void; progress?: (p: unknown) => void }>();
  const listeners = new Map<number, (v: unknown) => void>();
  let gone: CoreError | null = null;
  void o.closed?.then((e) => {
    gone = e;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
    listeners.clear();
  });
  const send = (m: Msg, id: number) => {
    if (gone) {
      const p = pending.get(id);
      pending.delete(id);
      p?.reject(gone);
      return;
    }
    port.postMessage(m);
  };

  port.addEventListener("message", (e) => {
    const m = e.data;
    if (!isMsg(m)) return;
    if (m.t === "ok" || m.t === "err") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.t === "ok") p.resolve(m.value);
      else p.reject(m.error);
    } else if (m.t === "progress") pending.get(m.id)?.progress?.(m.p);
    else if (m.t === "event") listeners.get(m.id)?.(m.value);
  });
  port.start?.();

  const call = (path: string) => (...args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      send({ t: "call", id, path, args }, id);
    });

  const start = (path: string) => (...args: unknown[]): Handle<unknown, unknown> => {
    const id = next++;
    const subsP = new Set<(p: unknown) => void>();
    let last: unknown;
    let seen = false;
    const done = new Promise<unknown>((resolve, reject) => {
      pending.set(id, {
        resolve,
        reject,
        progress: (p) => {
          last = p;
          seen = true;
          for (const cb of [...subsP]) {
            try {
              cb(p);
            } catch {
              // a subscriber's error never breaks the operation
            }
          }
        },
      });
    });
    done.catch(() => undefined);
    send({ t: "start", id, path, args }, id);
    return {
      id: `${path}:${id}`,
      done,
      onProgress(cb) {
        subsP.add(cb);
        if (seen) {
          try {
            cb(last);
          } catch {
            // ignore
          }
        }
        return () => {
          subsP.delete(cb);
        };
      },
      cancel() {
        if (!gone) port.postMessage({ t: "cancel", id } satisfies Msg);
      },
    };
  };

  const subscribe = (path: string) => (cb: (v: unknown) => void): Unsubscribe => {
    const id = next++;
    if (gone) return () => {};
    listeners.set(id, cb);
    port.postMessage({ t: "sub", id, path } satisfies Msg);
    return () => {
      listeners.delete(id);
      if (!gone) port.postMessage({ t: "unsub", id } satisfies Msg);
    };
  };

  const service = (svc: string, names: string[]) => {
    const out: Record<string, unknown> = {};
    for (const name of names) {
      const path = `${svc}.${name}`;
      out[name] = (HANDLE_PATHS as readonly string[]).includes(path) ? start(path) : (SUBSCRIPTION_PATHS as readonly string[]).includes(path) ? subscribe(path) : call(path);
    }
    return out;
  };

  return {
    mode,
    ingest: service("ingest", ["importArchive", "decide", "discardStaged", "changes", "changeRecords", "receipts", "onImported"]),
    vault: service("vault", ["info", "setViewSnapshot", "backup", "restore", "settings", "updateSettings", "previewSettings", "onChange"]),
    query: service("query", ["metrics", "sources", "series", "baselineBand", "seriesBatch", "raw", "days", "dayColumns", "events", "sleepSessions", "night", "workouts", "workout", "coverage", "resolution"]),
    evidence: service("evidence", ["facts", "fact", "factsByIds", "metricStates", "receipt", "reproduce"]),
    briefing: service("briefing", ["deterministic", "fable", "saved", "weeks", "react", "reactions"]),
    ask: service("ask", ["ask", "conversations", "conversation"]),
    ai: service("ai", ["status", "ledger", "ledgerEntry", "forget"]),
    logs: service("logs", ["list", "add", "edit", "history", "withdraw", "restore", "withdrawn", "regionHistory", "csvInspect", "csvImport", "csvMappings", "csvRemoveMapping"]),
    engine: service("engine", ["run"]),
    planner: service("planner", ["usualWeek", "arithmetic", "scenarios", "scenario", "save", "archive", "history", "forecast", "minimumChange", "substitute", "frontier", "compare", "saveForWeek", "savedPlans", "savedPlan", "versusActual", "calendarRules", "setCalendarRules", "calendarWeek"]),
    forecasts: service("forecasts", ["next", "fan", "calibration", "records", "trends"]),
    experiments: service("experiments", ["check", "schedule", "precision", "lock", "list", "get", "today", "shown", "mark", "stop", "readout", "audit", "replication"]),
    insights: service("insights", ["inbox", "list", "get", "report", "dismiss", "snooze", "restore", "pin", "thresholds", "setThreshold", "answer", "saveQuestion", "editQuestion", "questions", "question", "removeQuestion", "bookmark", "bookmarks", "openBookmark", "rerunBookmark", "removeBookmark"]),
    medications: service("medications", ["list", "add", "edit", "archive", "unarchive", "history", "healthNames", "addDose", "doses", "pair", "unpair", "days"]),
    lab: service("lab", ["vocabulary", "parse", "describe", "amend", "run"]),
  } as unknown as MeridianCore;
}

/**
 * Resolves with the served core's mode once the worker says hello; rejects with
 * `storage_unavailable` when it reports that it could not open the vault, or stays silent.
 */
export function waitForHello(port: Port, timeoutMs = 30_000): Promise<MeridianCore["mode"]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      port.removeEventListener?.("message", on);
      reject(coreError("storage_unavailable", "The core worker did not start."));
    }, timeoutMs);
    const on = (e: { data: unknown }) => {
      const m = e.data;
      if (!isMsg(m) || (m.t !== "hello" && m.t !== "fatal")) return;
      clearTimeout(timer);
      port.removeEventListener?.("message", on);
      if (m.t === "hello") resolve(m.mode);
      // A refusal with a detail (a vault saved by a newer Meridian, NOTES.md S50) is already a whole sentence for the person.
      else if (m.detail !== undefined) reject(coreError("storage_unavailable", m.message, m.detail));
      else reject(coreError("storage_unavailable", `The core could not open the vault: ${m.message}`));
    };
    port.addEventListener("message", on);
    port.start?.();
  });
}
