/**
 * Your log: check-ins, tags, symptoms, notes and soreness pins (PLAN.md 17.1
 * `stores/logs.jsonl`). Append-only: an edit appends a new version of the entry, so every
 * version is kept and `history` can show them all. Untrusted text (a note, a tag name from a
 * Shortcut or a CSV) is stored as given and must be rendered with `textContent`.
 */
import type { LogEntry, LogKind, SorenessPin, TimeRange } from "../contracts/types";
import { coreError } from "../util/errors";
import { readText, type VaultFs } from "./fs";

export const LOGS_PATH = "stores/logs.jsonl";

export const LOG_KINDS: LogKind[] = ["rating", "symptom", "tag", "note", "meal", "strength", "climb", "study", "life_event", "soreness"];
export const LOG_LANES: LogEntry["lane"][] = ["app", "shortcut", "inbox", "csv"];
const PIN_TYPES: SorenessPin["type"][] = ["ache", "tight", "sharp", "stiff", "tender", "other"];

/** Throws `invalid_query` when an entry (new or edited) breaks the contract's rules. */
export function validateLogEntry(e: Partial<LogEntry>): void {
  if (!e.kind || !LOG_KINDS.includes(e.kind)) throw coreError("invalid_query", `Unknown log kind: ${String(e.kind)}`);
  if (typeof e.key !== "string" || !e.key) throw coreError("invalid_query", "A log entry needs a key.");
  if (!e.lane || !LOG_LANES.includes(e.lane)) throw coreError("invalid_query", `Unknown log lane: ${String(e.lane)}`);
  const r = e.refersTo;
  if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.end) || r.end < r.start) throw coreError("invalid_query", "refersTo must be a range with end >= start.");
  const v = e.value;
  if (v !== null && v !== undefined && typeof v !== "number" && typeof v !== "string") throw coreError("invalid_query", "value must be a number, a string or null.");
  if (e.kind === "rating" && typeof v === "number" && (v < 0 || v > 10)) throw coreError("invalid_query", "Ratings run from 0 to 10.");
  if (e.kind === "soreness") {
    const p = e.pin;
    if (!p || typeof p.region !== "string" || !p.region) throw coreError("invalid_query", "A soreness entry needs a pin with a body region.");
    if (!(typeof p.intensity === "number" && p.intensity >= 0 && p.intensity <= 10)) throw coreError("invalid_query", "Soreness intensity runs from 0 to 10.");
    if (!PIN_TYPES.includes(p.type)) throw coreError("invalid_query", `Unknown soreness type: ${String(p.type)}`);
    if (p.point !== undefined && !(Array.isArray(p.point) && p.point.length === 3 && p.point.every(Number.isFinite))) throw coreError("invalid_query", "A pin point is three finite numbers.");
  } else if (e.pin !== undefined) throw coreError("invalid_query", "Only soreness entries carry a pin.");
}

export type NewLogEntry = Omit<LogEntry, "id" | "version" | "recordedAt"> & { recordedAt?: number };

export class LogStore {
  /** Every version of every entry, oldest first. */
  private readonly versions = new Map<string, LogEntry[]>();
  private seq = 0;
  /** Bumped on every write; evidence built from the log is keyed by it. */
  version = 0;

  private constructor(
    private readonly fs: VaultFs,
    private readonly clock: () => number,
  ) {}

  static async open(fs: VaultFs, clock: () => number): Promise<LogStore> {
    const s = new LogStore(fs, clock);
    const text = await readText(fs, LOGS_PATH);
    if (text) {
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let e: LogEntry;
        try {
          e = JSON.parse(line) as LogEntry;
        } catch {
          continue; // a torn last line from a crash: the entry before it stands
        }
        const vs = s.versions.get(e.id);
        if (vs) vs.push(e);
        else s.versions.set(e.id, [e]);
        const n = /^log:(\d+)$/.exec(e.id);
        if (n) s.seq = Math.max(s.seq, Number(n[1]));
      }
    }
    return s;
  }

  private async append(e: LogEntry): Promise<void> {
    await this.fs.appendFile(LOGS_PATH, new TextEncoder().encode(`${JSON.stringify(e)}\n`));
    const vs = this.versions.get(e.id);
    if (vs) vs.push(e);
    else this.versions.set(e.id, [e]);
    this.version++;
  }

  current(id: string): LogEntry | null {
    const vs = this.versions.get(id);
    return vs ? vs[vs.length - 1]! : null;
  }

  /** Current versions of every entry whose `refersTo` overlaps [start, end), by time. */
  list(range: TimeRange, kinds?: LogKind[]): LogEntry[] {
    const out: LogEntry[] = [];
    for (const vs of this.versions.values()) {
      const e = vs[vs.length - 1]!;
      const overlaps = e.refersTo.end > range.start && e.refersTo.start < range.end;
      const point = e.refersTo.end === e.refersTo.start && e.refersTo.start >= range.start && e.refersTo.start < range.end;
      if ((overlaps || point) && (!kinds || kinds.includes(e.kind))) out.push(structuredClone(e));
    }
    out.sort((a, b) => a.refersTo.start - b.refersTo.start || a.recordedAt - b.recordedAt || (a.id < b.id ? -1 : 1));
    return out;
  }

  /** Every current entry, for the day frame. */
  all(): LogEntry[] {
    return [...this.versions.values()].map((vs) => vs[vs.length - 1]!);
  }

  async add(e: NewLogEntry): Promise<LogEntry> {
    validateLogEntry(e);
    const entry: LogEntry = {
      id: `log:${++this.seq}`,
      version: 1,
      kind: e.kind,
      key: e.key,
      value: e.value ?? null,
      recordedAt: e.recordedAt ?? this.clock(),
      refersTo: { start: e.refersTo.start, end: e.refersTo.end },
      lane: e.lane,
    };
    if (e.note !== undefined) entry.note = e.note;
    if (e.pin !== undefined) entry.pin = structuredClone(e.pin);
    await this.append(entry);
    return structuredClone(entry);
  }

  async edit(id: string, patch: Partial<Omit<LogEntry, "id" | "version">>): Promise<LogEntry> {
    const cur = this.current(id);
    if (!cur) throw coreError("not_found", `No log entry ${id}.`);
    const next: LogEntry = { ...structuredClone(cur), ...structuredClone(patch), id, version: cur.version + 1 };
    validateLogEntry(next);
    await this.append(next);
    return structuredClone(next);
  }

  history(id: string): LogEntry[] {
    const vs = this.versions.get(id);
    if (!vs) throw coreError("not_found", `No log entry ${id}.`);
    return structuredClone(vs);
  }
}
