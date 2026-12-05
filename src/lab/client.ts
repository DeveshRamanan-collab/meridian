/**
 * The Lab service (`core.lab`, contracts/lab.ts; NOTES LC1), built on the core's own contract like
 * the planner and the forecasts, so the real core and the demo share it. It reads the snapshot's
 * day table with your log's columns (for the vocabulary and the grammar's fallbacks) and runs every
 * answer through `core.engine`, so each answer's numbers have receipts.
 */
import type { MeridianCore } from "../contracts";
import type { LabAnswer, LabClient, LabPhrase, LabTerm, LabTool, LabVocabulary, MeridianQuery, QueryDescription } from "../contracts/lab";
import type { DayColumnInfo, SnapshotId } from "../contracts/types";
import { EngineData } from "../engine/data";
import { addLogColumns, frameFromDayTable, type DayFrame } from "../engine/frame";
import { coreError } from "../util/errors";
import { hash32 } from "../util/random";
import { dayStartUtc, isoDate, localDayOf } from "../util/tz";
import { runRelate, runWorkbench } from "./answer";
import { describeQuery } from "./describe";
import { parseQuestion } from "./grammar";
import { checkQuery, getAt, setAt, type LabSnap } from "./query";
import { labColumns, labPhrases } from "./vocabulary";
import { normalise, readClock, readDate, readDuration, readNumber, readWeekdays, type ReadResult } from "./words";

/** Days of history Lab reads, at most (the core serves 4,000 days a request). */
const MAX_DAYS = 4000;

export interface LabDeps {
  core: () => Pick<MeridianCore, "vault" | "query" | "logs" | "engine" | "forecasts">;
}

interface Loaded extends LabSnap {
  phrases: LabPhrase[];
}

const bad = (message: string) => coreError("invalid_query", message);

export function labClient(d: LabDeps): LabClient {
  /** The day table by snapshot; your log is read each time and folded in, so a new entry shows at once. */
  const tables = new Map<string, Promise<{ frame: DayFrame; info: DayColumnInfo[]; zone: string; through: number; firstDay: number }>>();
  const snaps = new Map<string, Loaded>();

  const load = async (snapshot?: SnapshotId): Promise<Loaded> => {
    const core = d.core();
    const [info, settings] = await Promise.all([core.vault.info(), core.vault.settings()]);
    const id = snapshot ?? info.head;
    if (!id) throw coreError("no_snapshot", "There is no import yet, so Lab has nothing to read.");
    const snap = info.snapshots.find((x) => x.id === id);
    if (!snap) throw coreError("not_found", `No snapshot ${String(snapshot)}.`);
    const zone = settings.displayZone;
    const key = `${id}|${zone}`;
    let table = tables.get(key);
    if (!table) {
      table = (async () => {
        const through = localDayOf(zone, snap.exportDate) - 1;
        const first = Number.isFinite(snap.firstRecord) && snap.firstRecord > 0 ? localDayOf(zone, snap.firstRecord) : through - 365;
        const firstDay = Math.max(first, through - MAX_DAYS + 1);
        const cols = await core.query.dayColumns(id);
        const t = await core.query.days({ from: isoDate(firstDay), to: isoDate(through), columns: cols.map((c) => c.id), snapshot: id });
        return { frame: frameFromDayTable(t), info: cols, zone, through, firstDay };
      })();
      tables.set(key, table);
      table.catch(() => tables.delete(key));
    }
    const tb = await table;
    const logs = await core.logs.list({ range: { start: dayStartUtc(zone, tb.firstDay), end: dayStartUtc(zone, tb.through + 1) } });
    const numeric = logs.filter((e) => typeof e.value === "number" || e.kind === "tag").map((e) => ({ at: e.refersTo.start, kind: e.kind, key: e.key, value: typeof e.value === "number" ? e.value : null }));
    const sig = `${key}|${hash32(JSON.stringify(numeric))}`;
    const hit = snaps.get(sig);
    if (hit) return hit;
    // log columns the day table does not already have (the demo's table carries a few itself)
    const withLogs = addLogColumns(tb.frame, numeric, zone);
    const frame: DayFrame = { ...tb.frame, columns: { ...tb.frame.columns }, info: { ...tb.frame.info } };
    const infos: { id: string; label: string; unit: DayColumnInfo["unit"]; family?: DayColumnInfo["family"] }[] = [...tb.info];
    for (const [cid, col] of Object.entries(withLogs.columns)) {
      if (frame.columns[cid]) continue;
      frame.columns[cid] = col;
      frame.info[cid] = withLogs.info[cid]!;
      infos.push({ id: cid, label: withLogs.info[cid]!.label, unit: withLogs.info[cid]!.unit, family: "logs" });
    }
    const data = new EngineData(frame, { lastDay: isoDate(tb.through) });
    const columns = new Map(labColumns(infos, data, tb.firstDay, tb.through).map((c) => [c.id, c]));
    const loaded: Loaded = { snapshot: id, zone, through: tb.through, firstDay: tb.firstDay, columns, data, phrases: labPhrases(columns) };
    if (snaps.size > 8) snaps.clear();
    snaps.set(sig, loaded);
    return loaded;
  };

  /** Reads typed text for one term. */
  const readTyped = (s: LabSnap, q: MeridianQuery, term: LabTerm, text: string): unknown => {
    if (typeof text !== "string" || !text.trim()) throw bad("Type a value.");
    const fail = (r: ReadResult): number => {
      if (!r.ok) throw bad(r.why);
      return r.value;
    };
    switch (term.input) {
      case "clock": {
        const sibling = getAt(q.params, term.path.replace(/\/value$/, "/column"));
        const column = typeof sibling === "string" ? sibling : ((q.params as { measure?: { column?: string } }).measure?.column ?? undefined);
        return fail(readClock(text, column));
      }
      case "duration":
        return fail(readDuration(text));
      case "number":
        return fail(readNumber(text, term.unit ?? "none"));
      case "date":
        return isoDate(fail(readDate(text, s.through)));
      case "weekdays": {
        const r = readWeekdays(text);
        if (!r.ok) throw bad(r.why);
        return r.value;
      }
      case "column": {
        const t = normalise(text);
        if (s.columns.has(text.trim())) return text.trim();
        for (const c of s.columns.values()) if (normalise(c.label) === t || c.words.includes(t)) return c.id;
        throw bad("Pick a measure from the list, such as HRV, time asleep or steps.");
      }
      case "choice": {
        const t = normalise(text);
        const current = getAt(q.params, term.path);
        if (t === normalise(String(current))) return current;
        for (const a of term.alternatives) if (normalise(a.meaning) === t || normalise(String(a.value)) === t || normalise(a.meaning).startsWith(t)) return a.value;
        throw bad(term.alternatives.length ? `Pick one of: ${term.alternatives.map((a) => a.meaning).join("; ")}.` : "This one has no other choice.");
      }
    }
  };

  return {
    async vocabulary(q) {
      const s = await load(q?.snapshot);
      const out: LabVocabulary = { snapshot: s.snapshot, columns: [...s.columns.values()].map((c) => structuredClone(c)), phrases: structuredClone(s.phrases) };
      return out;
    },

    async parse(q) {
      if (!q || typeof q.text !== "string") throw bad("Type a question.");
      const s = await load(q.snapshot);
      return parseQuestion(q.text, s, s.phrases);
    },

    async describe(q): Promise<QueryDescription> {
      const s = await load(q?.snapshot);
      return describeQuery(s, checkQuery(q?.query, s));
    },

    async amend(q) {
      if (!q || typeof q.path !== "string") throw bad("Say which term to change, by its path.");
      const s = await load(q.snapshot);
      const query = checkQuery(q.query, s);
      if (q.value === undefined && q.text === undefined) throw bad("Give the new value, or type it.");
      let value = q.value;
      if (q.text !== undefined) {
        const term = describeQuery(s, query).terms.find((t) => t.path === q.path);
        if (!term) throw bad("That part of the question takes a choice, not typed text.");
        value = readTyped(s, query, term, q.text);
      }
      const next = checkQuery({ version: 1, tool: query.tool, params: setAt(query.params, q.path, value) }, s);
      return { query: next, description: describeQuery(s, next) };
    },

    async run<T extends LabTool>(q: { query: MeridianQuery<T>; snapshot?: SnapshotId }): Promise<LabAnswer<T>> {
      const s = await load(q?.snapshot);
      const query = checkQuery(q?.query, s);
      const core = d.core();
      if (query.tool === "workbench") return (await runWorkbench(core, s, query as MeridianQuery<"workbench">)) as LabAnswer<T>;
      return (await runRelate(core, s, query as MeridianQuery<"relate">)) as LabAnswer<T>;
    },
  };
}
