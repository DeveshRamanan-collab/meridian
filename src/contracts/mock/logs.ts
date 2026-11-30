/**
 * The person's own log entries: ratings (fog, energy, mood), tags (caffeine, alcohol), notes,
 * strength and climbing entries. Base entries are derived from the day plans (cheap, no records
 * generated); adds and edits live in memory as append-only versions (PLAN.md 17.5).
 */
import type { LogEntry, LogKind, SorenessPin, TimeRange } from "../types";
import { isoDate, localDayOf, parseIsoDate } from "../../util/tz";
import { coreError } from "./util";
import type { World } from "./world";

const KINDS: LogKind[] = ["rating", "symptom", "tag", "note", "meal", "strength", "climb", "study", "life_event", "soreness"];
const LANES: LogEntry["lane"][] = ["app", "shortcut", "inbox", "csv"];

export class LogStore {
  /** Increments on every add or edit, so caches built from logs can tell they are stale. */
  version = 0;
  private readonly baseCache = new Map<number, LogEntry[]>();
  private readonly versions = new Map<string, LogEntry[]>();
  private readonly added: string[] = [];
  private seq = 0;

  constructor(
    private readonly world: World,
    private readonly clock: () => number,
  ) {}

  /** Base entries for one home day, before any edit. */
  base(day: number): LogEntry[] {
    let out = this.baseCache.get(day);
    if (out) return out;
    out = this.makeBase(day);
    this.baseCache.set(day, out);
    return out;
  }

  private makeBase(day: number): LogEntry[] {
    const w = this.world;
    if (day < w.firstDay || day > w.lastDay) return [];
    const plan = w.plan(day);
    const night = w.nightPlan(day);
    const zone = plan.zone;
    const r = w.rng("logs", day);
    const iso = isoDate(day);
    const at = (min: number) => w.wall(zone, day, min);
    const out: LogEntry[] = [];
    const push = (key: string, kind: LogKind, value: LogEntry["value"], recordedAt: number, refersTo: TimeRange, lane: LogEntry["lane"], note?: string, suffix = "") => {
      const e: LogEntry = { id: `log:${iso}:${key}${suffix}`, version: 1, kind, key, value, recordedAt, refersTo, lane };
      if (note !== undefined) e.note = note;
      out.push(e);
    };
    if (plan.caffeine > 0 && day > w.firstDay) {
      const t = at(500 + r.int(40));
      push("caffeine", "tag", plan.caffeine, t, { start: t, end: t + 60 }, "shortcut");
    }
    if (plan.fog !== null) {
      const t = at(940 + r.int(70));
      const refersTo = { start: at(780), end: at(1020) };
      push("fog", "rating", plan.fog, t, refersTo, "app");
      push("energy", "rating", plan.energy, t + 20, refersTo, "app");
    }
    if (plan.mood !== null) {
      const t = at(1245 + r.int(30));
      push("mood", "rating", plan.mood, t, { start: night.exists ? night.wake : at(600), end: t }, "app");
    }
    if (plan.alcohol > 0) {
      const t = at(1170 + r.int(90));
      push("alcohol", "tag", plan.alcohol, t, { start: t - 1800, end: t + 1800 }, "app", plan.alcohol >= 3 ? "Dinner with friends" : undefined);
    }
    plan.workouts.forEach((wk, k) => {
      if (wk.activity !== "traditionalStrengthTraining") return;
      const s = at(wk.startMin);
      const e = s + wk.durMin * 60;
      push("strength", "strength", "Back squat 3×5, bench press 3×8, Romanian deadlift 3×8, pull-ups 3×6", e + 300, { start: s, end: e }, "app", undefined, `:${k}`);
    });
    if (plan.weekday === 2 && !plan.workouts.length && !plan.gap && r.next() < 0.8) {
      const s = at(1110);
      push("bouldering", "climb", ["V3", "V4", "V4", "V5"][r.int(4)]!, s + 5700, { start: s, end: s + 5400 }, "app", "Indoor bouldering, mostly overhang problems");
    }
    if (r.next() < 0.035 && !plan.quiet) {
      const t = at(900 + r.int(120));
      push("headache", "symptom", 2 + r.int(3), t, { start: t - 3600, end: t }, "app");
    }
    // planted notes
    const D = w.days;
    const note = (text: string, minute: number, kind: LogKind = "note") => {
      const t = at(minute);
      push("note", kind, text, t, { start: t, end: t + 60 }, "app");
    };
    if (day === D.lateStreak[0]! - 1) note("Deadline week at work: expect late nights until Friday.", 1290);
    if (day === D.departure) note("Flying to Perth for a wedding, back on Sunday.", 450, "life_event");
    if (day === D.gap[0]!) note("Watch sent away for repair.", 480);
    if (day === D.gap[D.gap.length - 1]! + 1) note("Watch is back.", 1200);
    if (D.counterexamples.includes(day)) note("Short night but felt sharp all afternoon.", 1080);
    if (day === D.rhrChange) note("Started the new training block (three runs a week).", 1230);
    return out;
  }

  /** The current version of an entry, or null. */
  current(id: string): LogEntry | null {
    const vs = this.versions.get(id);
    if (vs) return vs[vs.length - 1]!;
    const m = /^log:(\d{4}-\d{2}-\d{2}):/.exec(id);
    if (!m) return null;
    const day = parseIsoDate(m[1]!);
    return this.base(day).find((e) => e.id === id) ?? null;
  }

  /** Current versions of every entry whose `refersTo` overlaps [start, end). */
  list(range: TimeRange, kinds?: LogKind[], recordedBefore = Infinity): LogEntry[] {
    const w = this.world;
    const from = Math.max(w.firstDay, localDayOf(w.zone, Math.max(range.start, -1e10)) - 1);
    const to = Math.min(w.lastDay, localDayOf(w.zone, Math.min(range.end, 1e10)) + 1);
    const out: LogEntry[] = [];
    const keep = (e: LogEntry) =>
      e.refersTo.end > range.start && e.refersTo.start < range.end && (!kinds || kinds.includes(e.kind)) && e.recordedAt <= recordedBefore;
    for (let d = from; d <= to; d++) {
      for (const b of this.base(d)) {
        const cur = this.versions.get(b.id);
        const e = cur ? cur[cur.length - 1]! : b;
        if (keep(e)) out.push(e);
      }
    }
    for (const id of this.added) {
      const vs = this.versions.get(id)!;
      const e = vs[vs.length - 1]!;
      if (keep(e)) out.push(e);
    }
    out.sort((a, b) => a.refersTo.start - b.refersTo.start || a.recordedAt - b.recordedAt || (a.id < b.id ? -1 : 1));
    return out;
  }

  add(e: Omit<LogEntry, "id" | "version" | "recordedAt"> & { recordedAt?: number }): LogEntry {
    validate(e);
    const id = `log:new:${++this.seq}`;
    const entry: LogEntry = {
      id,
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
    this.versions.set(id, [entry]);
    this.added.push(id);
    this.version++;
    return structuredClone(entry);
  }

  edit(id: string, patch: Partial<Omit<LogEntry, "id" | "version">>): LogEntry {
    const cur = this.current(id);
    if (!cur) throw coreError("not_found", `No log entry ${id}.`);
    const next: LogEntry = { ...structuredClone(cur), ...structuredClone(patch), id, version: cur.version + 1 };
    validate(next);
    const vs = this.versions.get(id) ?? [cur];
    vs.push(next);
    this.versions.set(id, vs);
    this.version++;
    return structuredClone(next);
  }

  history(id: string): LogEntry[] {
    const vs = this.versions.get(id);
    if (vs) return structuredClone(vs);
    const cur = this.current(id);
    if (!cur) throw coreError("not_found", `No log entry ${id}.`);
    return [structuredClone(cur)];
  }
}

function validate(e: Partial<LogEntry>): void {
  if (!e.kind || !KINDS.includes(e.kind)) throw coreError("invalid_query", `Unknown log kind: ${String(e.kind)}`);
  if (typeof e.key !== "string" || !e.key) throw coreError("invalid_query", "A log entry needs a key.");
  if (!e.lane || !LANES.includes(e.lane)) throw coreError("invalid_query", `Unknown log lane: ${String(e.lane)}`);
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

const PIN_TYPES: SorenessPin["type"][] = ["ache", "tight", "sharp", "stiff", "tender", "other"];
