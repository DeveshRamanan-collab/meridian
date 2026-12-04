/**
 * CSV import into your log (PLAN.md 23.3, B10; NOTES S32 to S37): the guessed mapping, the
 * mapping's checks, turning rows into log entries, which rows an earlier import already added,
 * and the saved mappings in `stores/csv-mappings.json`. The real core and the mock core both
 * serve `logs.csvInspect`, `csvImport`, `csvMappings` and `csvRemoveMapping` through
 * `csvLogService`, so the two cannot drift; only where entries are kept differs.
 */
import type { CsvColumn, CsvDateOrder, CsvEntryMapping, CsvImportRequest, CsvImportResult, CsvInput, CsvInspection, CsvLimits, CsvMapping, CsvSkippedRow, CsvSkipReason, SavedCsvMapping } from "../contracts/csv";
import type { LogEntry, LogKind } from "../contracts/types";
import { dateOrderOf, decodeCsv, describeColumns, detectDecimal, detectDelimiter, parseCsv, readClock, readDate, readDateTime, readNumber, stripBom, type CivilTime } from "../ingest/csv";
import { coreError } from "../util/errors";
import { sha256Hex } from "../util/sha256";
import { daysFromCivil, dayStartUtc, isValidZone, localToUtc } from "../util/tz";
import { readJson, writeAtomic, type VaultFs } from "./fs";
import { LOG_KINDS, validateLogEntry, type NewLogEntry } from "./logs";

export const CSV_MAPPINGS_PATH = "stores/csv-mappings.json";

/** NOTES S35. */
export const CSV_LIMITS: CsvLimits = { maxBytes: 10 * 1024 * 1024, maxRows: 50_000, maxColumns: 100, maxEntries: 50_000, maxCell: 4000, typedRows: 1000 };

const SAMPLE_ROWS = 5;
const MAX_LISTED_SKIPS = 200;
const MAX_KEY = 200;
const CSV_KINDS = LOG_KINDS.filter((k) => k !== "soreness");

/** What the cores give the CSV import: the entries earlier imports added, and a way to add many at once. */
export interface CsvLogPort {
  /** The first version of every entry that came from a CSV, withdrawn ones included. */
  csvOrigins(): LogEntry[];
  /** Adds entries in order, as one write where the store can. */
  addMany(entries: NewLogEntry[]): Promise<LogEntry[]>;
}

// ───────────────────────────────────────────────────────────── reading the file

interface CsvFile {
  name: string;
  bytes: number;
  delimiter: "," | ";" | "\t";
  decimal: "." | ",";
  header: string[];
  /** Data rows, each padded to the header's length. */
  rows: string[][];
  /** The line each data row starts on. */
  lines: number[];
}

async function readInput(input: CsvInput): Promise<{ name: string; text: string; bytes: number }> {
  if (!input || typeof input !== "object") throw coreError("invalid_query", "A CSV is { name, file } or { name, text }.");
  const name = typeof input.name === "string" ? input.name : "";
  if (typeof input.text === "string") {
    const bytes = new TextEncoder().encode(input.text).length;
    if (bytes > CSV_LIMITS.maxBytes) throw tooLarge(bytes);
    return { name, text: stripBom(input.text), bytes };
  }
  const f = input.file as Blob | undefined;
  if (!f || typeof f.size !== "number" || typeof f.arrayBuffer !== "function") throw coreError("invalid_query", "A CSV is { name, file } or { name, text }.");
  if (f.size > CSV_LIMITS.maxBytes) throw tooLarge(f.size);
  return { name, text: decodeCsv(new Uint8Array(await f.arrayBuffer())), bytes: f.size };
}

function tooLarge(bytes: number): ReturnType<typeof coreError> {
  return coreError("invalid_query", `This file is ${(bytes / 1048576).toFixed(1)} MB; a CSV can be at most 10 MB.`, { limit: "maxBytes" });
}

export async function readCsvFile(input: CsvInput): Promise<CsvFile> {
  const { name, text, bytes } = await readInput(input);
  const delimiter = detectDelimiter(text);
  const { records, lines } = parseCsv(text, delimiter);
  if (!records.length) throw coreError("invalid_query", "The file is empty: a CSV needs a header row.");
  const header = records[0]!.map((h, i) => h.trim() || `Column ${i + 1}`);
  if (header.length > CSV_LIMITS.maxColumns) throw coreError("invalid_query", `The file has ${header.length} columns; at most ${CSV_LIMITS.maxColumns} can be read.`, { limit: "maxColumns" });
  if (records.length - 1 > CSV_LIMITS.maxRows) throw coreError("invalid_query", `The file has ${records.length - 1} rows; at most ${CSV_LIMITS.maxRows} can be imported at once.`, { limit: "maxRows" });
  const rows = records.slice(1).map((r) => (r.length >= header.length ? r : [...r, ...Array<string>(header.length - r.length).fill("")]));
  const decimal = detectDecimal(rows.slice(0, CSV_LIMITS.typedRows), delimiter);
  return { name, bytes, delimiter, decimal, header, rows, lines: lines.slice(1) };
}

// ───────────────────────────────────────────────────────────── the guessed mapping

/** Rating scales the Log asks for, by the words a header might use (the Log's keys, NOTES U39). */
const RATING_NAMES: Record<string, string> = {
  energy: "energy",
  focus: "focus",
  fog: "fog",
  "brain fog": "fog",
  mood: "mood",
  alertness: "alertness",
  soreness: "soreness",
  appetite: "appetite",
  effort: "effort",
  rpe: "effort",
  "perceived effort": "effort",
  "sleep quality": "sleep-quality",
};

/** A header in plain lower-case words, without its bracketed unit. */
function words(name: string): string {
  return name
    .replace(/[([][^()[\]]*[)\]]\s*$/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .trim();
}

/** A log key from a header: "PM2.5 (µg/m³)" gives "pm2.5", "Sleep quality" gives "sleep-quality". */
export function keyOfHeader(name: string, index: number): string {
  const k = words(name).replace(/\s+/g, "-").slice(0, 64).replace(/^-+|-+$/g, "");
  return k || `column-${index + 1}`;
}

/** A kind cell ("Rating", "life event") as a log kind, or null. */
export function kindOfCell(cell: string): LogKind | null {
  const k = cell.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (CSV_KINDS as string[]).includes(k) ? (k as LogKind) : null;
}

function kindForKeyHeader(name: string): LogKind {
  const w = words(name);
  if (/symptom/.test(w)) return "symptom";
  if (/exercise|lift|movement/.test(w)) return "strength";
  if (/climb|problem|route|boulder/.test(w)) return "climb";
  if (/scale|rating/.test(w)) return "rating";
  return "tag";
}

/** The core's guess at how a file's columns become log entries (NOTES S33). */
export function suggestMapping(columns: CsvColumn[], rows: string[][], fileName: string): CsvMapping {
  const named = (c: CsvColumn, re: RegExp) => re.test(words(c.name));
  const used = new Set<number>();
  const dated = columns.filter((c) => c.type === "datetime" || c.type === "date");
  const timeCol =
    dated.find((c) => named(c, /date|time|timestamp|when|day|start/)) ??
    dated.find((c) => c.type === "datetime") ??
    dated[0] ??
    columns.find((c) => named(c, /date|time|timestamp|when|day/)) ??
    columns[0]!;
  used.add(timeCol.index);
  const time: CsvMapping["time"] = { column: timeCol.index };
  if (timeCol.order) time.order = timeCol.order;
  if (timeCol.type === "date") {
    const clocks = columns.filter((c) => c.type === "time" && !used.has(c.index));
    const clock = clocks.find((c) => named(c, /time|clock|hour/)) ?? clocks[0];
    if (clock) {
      time.clock = clock.index;
      used.add(clock.index);
    }
  }
  const text = columns.filter((c) => c.type === "text" && !used.has(c.index));
  const kindCol = text.find((c) => named(c, /^(kind|type|entry type|category)$/) && rows.slice(0, CSV_LIMITS.typedRows).every((r) => !(r[c.index] ?? "").trim() || kindOfCell(r[c.index]!) !== null));
  if (kindCol) used.add(kindCol.index);
  const noteCol = text.find((c) => !used.has(c.index) && named(c, /note|comment|description|memo|remark|detail/));
  if (noteCol) used.add(noteCol.index);
  const keyCols = text.filter((c) => !used.has(c.index) && (c.distinct ?? Infinity) <= 50);
  const keyCol = keyCols.find((c) => named(c, /kind|type|category|tag|name|exercise|activity|symptom|key|scale|what|metric|measure/)) ?? keyCols[0];
  const numbers = columns.filter((c) => c.type === "number" && !used.has(c.index));
  const withNote = (e: CsvEntryMapping): CsvEntryMapping => (noteCol ? { ...e, note: noteCol.index } : e);
  const kindFor = (fallback: LogKind): CsvEntryMapping["kind"] => (kindCol ? { column: kindCol.index } : { value: fallback });
  let entries: CsvEntryMapping[];
  if (keyCol && numbers.length === 1) {
    entries = [withNote({ kind: kindFor(kindForKeyHeader(keyCol.name)), key: { column: keyCol.index }, amount: numbers[0]!.index })];
  } else if (numbers.length) {
    entries = numbers.map((c) => {
      const rating = RATING_NAMES[words(c.name)];
      return withNote({ kind: { value: rating ? "rating" : "tag" }, key: { value: rating ?? keyOfHeader(c.name, c.index) }, amount: c.index });
    });
  } else if (keyCol) {
    entries = [withNote({ kind: kindFor(kindForKeyHeader(keyCol.name)), key: { column: keyCol.index } })];
  } else {
    const textCol = noteCol ?? text[0];
    entries = textCol ? [{ kind: { value: "note" }, key: { value: "note" }, amount: textCol.index }] : [{ kind: { value: "tag" }, key: { value: keyOfHeader(fileName.replace(/\.[^.]*$/, ""), 0) } }];
  }
  return { time, entries };
}

// ───────────────────────────────────────────────────────────── checking a mapping

const ORDERS: CsvDateOrder[] = ["ymd", "dmy", "mdy"];

/** Throws `invalid_query` unless `m` is a mapping this file's columns can serve. Returns a clean copy. */
export function checkMapping(m: unknown, width: number): CsvMapping {
  const bad = (msg: string) => coreError("invalid_query", `CSV mapping: ${msg}`);
  const col = (v: unknown, what: string): number => {
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= width) throw bad(`${what} must be a column from 0 to ${width - 1}.`);
    return v as number;
  };
  if (!m || typeof m !== "object") throw bad("a mapping is an object with time and entries.");
  const x = m as Partial<CsvMapping>;
  if (!x.time || typeof x.time !== "object") throw bad("time is required.");
  const time: CsvMapping["time"] = { column: col(x.time.column, "time.column") };
  if (x.time.clock !== undefined) {
    time.clock = col(x.time.clock, "time.clock");
    if (time.clock === time.column) throw bad("time.clock must be a different column from time.column.");
  }
  if (x.time.order !== undefined) {
    if (!ORDERS.includes(x.time.order)) throw bad("time.order is ymd, dmy or mdy.");
    time.order = x.time.order;
  }
  if (!Array.isArray(x.entries) || !x.entries.length || x.entries.length > CSV_LIMITS.maxColumns) throw bad(`entries lists 1 to ${CSV_LIMITS.maxColumns} items.`);
  const entries = x.entries.map((e, i): CsvEntryMapping => {
    const at = `entries[${i}]`;
    if (!e || typeof e !== "object") throw bad(`${at} is an object.`);
    const out = {} as CsvEntryMapping;
    const k = e.kind as { value?: unknown; column?: unknown } | undefined;
    if (k && k.column !== undefined) out.kind = { column: col(k.column, `${at}.kind.column`) };
    else if (k && typeof k.value === "string" && (CSV_KINDS as string[]).includes(k.value)) out.kind = { value: k.value as LogKind };
    else throw bad(`${at}.kind is { value: a log kind other than soreness } or { column }.`);
    const key = e.key as { value?: unknown; column?: unknown } | undefined;
    if (key && key.column !== undefined) out.key = { column: col(key.column, `${at}.key.column`) };
    else if (key && typeof key.value === "string" && key.value.trim() && key.value.length <= MAX_KEY) out.key = { value: key.value.trim() };
    else throw bad(`${at}.key is { value: text of 1 to ${MAX_KEY} characters } or { column }.`);
    if (e.amount !== undefined) out.amount = col(e.amount, `${at}.amount`);
    if (e.note !== undefined) out.note = col(e.note, `${at}.note`);
    return out;
  });
  const out: CsvMapping = { time, entries };
  if (x.decimal !== undefined) {
    if (x.decimal !== "." && x.decimal !== ",") throw bad('decimal is "." or ",".');
    out.decimal = x.decimal;
  }
  return out;
}

// ───────────────────────────────────────────────────────────── rows to entries

/** Which entries are the same (NOTES S34): kind, key, the time it is about and the value. The note is left out. */
export function entryIdentity(e: Pick<LogEntry, "kind" | "key" | "refersTo" | "value">): string {
  const v = e.value === null || e.value === undefined ? "-" : typeof e.value === "number" ? `n${e.value}` : `s${e.value}`;
  return `${e.kind}\u0000${e.key}\u0000${e.refersTo.start}\u0000${e.refersTo.end}\u0000${v}`;
}

function quote(cell: string): string {
  const t = cell.trim();
  return `“${t.length > 40 ? `${t.slice(0, 40)}…` : t}”`;
}

class Skip {
  constructor(
    readonly reason: CsvSkipReason,
    readonly text: string,
    readonly column?: number,
  ) {}
}

/** The time a row is about, in UTC seconds. */
function rowTime(row: string[], t: CsvMapping["time"], order: CsvDateOrder, zone: string): { start: number; end: number } {
  const cell = row[t.column]!;
  if (!cell.trim()) throw new Skip("no_time", "The time is empty.", t.column);
  const moment = (c: CivilTime) => (c.offset !== undefined ? daysFromCivil(c.y, c.mo, c.d) * 86400 + c.h * 3600 + c.mi * 60 + c.s - c.offset : localToUtc(zone, c.y, c.mo, c.d, c.h, c.mi, c.s));
  if (t.clock !== undefined) {
    const day = readDate(cell, order) ?? readDateTime(cell, order);
    if (!day) throw new Skip("bad_time", `${quote(cell)} is not a date.`, t.column);
    const clockCell = row[t.clock]!;
    if (!clockCell.trim()) throw new Skip("no_time", "The time of day is empty.", t.clock);
    const clock = readClock(clockCell);
    if (!clock) throw new Skip("bad_time", `${quote(clockCell)} is not a time of day.`, t.clock);
    const at = localToUtc(zone, day.y, day.mo, day.d, clock.h, clock.mi, clock.s);
    return { start: at, end: at };
  }
  const dt = readDateTime(cell, order);
  if (dt) {
    const at = moment(dt);
    return { start: at, end: at };
  }
  const d = readDate(cell, order);
  if (d) {
    const n = daysFromCivil(d.y, d.mo, d.d);
    return { start: dayStartUtc(zone, n), end: dayStartUtc(zone, n + 1) };
  }
  throw new Skip("bad_time", `${quote(cell)} is not a date or a date and time${order === "ymd" ? "" : ` (read as ${order === "dmy" ? "day, month, year" : "month, day, year"})`}.`, t.column);
}

export interface CsvPlan {
  entries: NewLogEntry[];
  /** Per planned entry: already in the log. */
  present: boolean[];
  blank: number;
  skipped: CsvSkippedRow[];
  skippedCount: number;
}

/** Every entry a mapping makes from the rows, and which of them earlier imports already added. */
export function planCsvImport(file: CsvFile, mapping: CsvMapping, o: { zone: string; now: number; origins: LogEntry[]; order: CsvDateOrder }): CsvPlan {
  const decimal = mapping.decimal ?? file.decimal;
  const order = mapping.time.order ?? o.order;
  const mapped = new Set<number>([mapping.time.column, ...(mapping.time.clock === undefined ? [] : [mapping.time.clock])]);
  for (const e of mapping.entries) for (const c of [e.kind.column, e.key.column, e.amount, e.note]) if (c !== undefined) mapped.add(c);
  const entries: NewLogEntry[] = [];
  const skipped: CsvSkippedRow[] = [];
  let skippedCount = 0;
  let blank = 0;
  file.rows.forEach((row, i) => {
    try {
      for (const c of mapped) if (row[c]!.length > CSV_LIMITS.maxCell) throw new Skip("too_long", `The cell is longer than ${CSV_LIMITS.maxCell} characters.`, c);
      const refersTo = rowTime(row, mapping.time, order, o.zone);
      const made: NewLogEntry[] = [];
      let rowBlank = 0;
      for (const m of mapping.entries) {
        let kind: LogKind;
        if (m.kind.column !== undefined) {
          const k = kindOfCell(row[m.kind.column]!);
          if (!k) throw new Skip("bad_kind", `${quote(row[m.kind.column]!)} is not a kind of log entry.`, m.kind.column);
          kind = k;
        } else kind = m.kind.value!;
        const key = m.key.column !== undefined ? row[m.key.column]!.trim() : m.key.value!;
        if (!key) throw new Skip("no_key", "The name of the entry is empty.", m.key.column);
        if (key.length > MAX_KEY) throw new Skip("too_long", `The name is longer than ${MAX_KEY} characters.`, m.key.column);
        let value: LogEntry["value"] = null;
        if (m.amount !== undefined) {
          const cell = row[m.amount]!.trim();
          if (!cell) {
            rowBlank++;
            continue;
          }
          value = readNumber(cell, decimal) ?? cell;
          if (kind === "rating" && (typeof value !== "number" || value < 0 || value > 10)) throw new Skip("bad_value", `${quote(cell)} is not a rating from 0 to 10.`, m.amount);
        }
        const e: NewLogEntry = { kind, key, value, refersTo, lane: "csv", recordedAt: o.now };
        const note = m.note === undefined ? "" : row[m.note]!.trim();
        if (note) e.note = note;
        try {
          validateLogEntry(e);
        } catch (err) {
          throw new Skip("invalid", (err as Error).message);
        }
        made.push(e);
      }
      entries.push(...made);
      blank += rowBlank;
    } catch (err) {
      if (!(err instanceof Skip)) throw err;
      skippedCount++;
      if (skipped.length < MAX_LISTED_SKIPS) {
        const s: CsvSkippedRow = { row: file.lines[i]!, reason: err.reason, text: err.text };
        if (err.column !== undefined) s.column = err.column;
        skipped.push(s);
      }
    }
  });
  // An earlier import's entries, counted by identity: the n-th identical row of this file is
  // present when earlier imports added at least n such entries.
  const before = new Map<string, number>();
  for (const e of o.origins) {
    const id = entryIdentity(e);
    before.set(id, (before.get(id) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const present = entries.map((e) => {
    const id = entryIdentity({ ...e, value: e.value ?? null });
    const k = (seen.get(id) ?? 0) + 1;
    seen.set(id, k);
    return k <= (before.get(id) ?? 0);
  });
  return { entries, present, blank, skipped, skippedCount };
}

// ───────────────────────────────────────────────────────────── saved mappings

interface MappingsFile {
  v: 1;
  mappings: SavedCsvMapping[];
}

/** The text a header is matched by: each cell trimmed and in lower case. */
export function headerKey(header: string[]): string {
  return header.map((h) => h.trim().toLowerCase()).join("\u001f");
}

export function mappingId(header: string[]): string {
  return `csvmap:${sha256Hex(new TextEncoder().encode(headerKey(header))).slice(0, 16)}`;
}

async function readMappings(fs: VaultFs): Promise<SavedCsvMapping[]> {
  try {
    const f = await readJson<MappingsFile>(fs, CSV_MAPPINGS_PATH);
    return f && Array.isArray(f.mappings) ? f.mappings : [];
  } catch {
    return []; // an unreadable file reads as no saved mappings; the next save rewrites it
  }
}

async function writeMappings(fs: VaultFs, mappings: SavedCsvMapping[]): Promise<void> {
  await writeAtomic(fs, CSV_MAPPINGS_PATH, JSON.stringify({ v: 1, mappings } satisfies MappingsFile));
}

// ───────────────────────────────────────────────────────────── the service

export interface CsvLogService {
  inspect(input: CsvInput): Promise<CsvInspection>;
  import(input: CsvInput & CsvImportRequest): Promise<CsvImportResult>;
  mappings(): Promise<SavedCsvMapping[]>;
  removeMapping(id: string): Promise<void>;
}

export function csvLogService(o: { fs: VaultFs; logs: () => CsvLogPort; zone: () => string; now: () => number }): CsvLogService {
  const savedFor = async (header: string[]) => {
    const id = mappingId(header);
    return (await readMappings(o.fs)).find((m) => m.id === id) ?? null;
  };
  const columnsOf = (file: CsvFile) => describeColumns(file.header, file.rows.slice(0, CSV_LIMITS.typedRows), file.decimal);

  return {
    async inspect(input) {
      const file = await readCsvFile(input);
      const columns = columnsOf(file);
      return {
        name: file.name,
        bytes: file.bytes,
        delimiter: file.delimiter,
        decimal: file.decimal,
        header: file.header,
        rows: file.rows.length,
        sample: file.rows.slice(0, SAMPLE_ROWS).map((r) => r.slice(0, file.header.length)),
        columns,
        suggested: suggestMapping(columns, file.rows, file.name),
        saved: await savedFor(file.header),
        limits: { ...CSV_LIMITS },
      };
    },

    async import(req) {
      if (!req || typeof req !== "object") throw coreError("invalid_query", "csvImport takes { name, file or text, mapping }.");
      const dryRun = req.dryRun === true;
      if (req.save && dryRun) throw coreError("invalid_query", "A dry run saves nothing: leave out save or dryRun.");
      const zone = req.zone ?? o.zone();
      if (typeof zone !== "string" || !isValidZone(zone)) throw coreError("invalid_query", `Unknown time zone ${String(zone)}.`);
      const file = await readCsvFile(req);
      let mapping: CsvMapping;
      if (req.mapping !== undefined) mapping = checkMapping(req.mapping, file.header.length);
      else {
        const saved = await savedFor(file.header);
        if (!saved) throw coreError("invalid_query", "No mapping given and none is saved for this file's columns.");
        mapping = checkMapping(saved.mapping, file.header.length);
      }
      const order = dateOrderOf(file.rows.slice(0, CSV_LIMITS.typedRows).map((r) => r[mapping.time.column]!)).order;
      const now = o.now();
      const logs = o.logs();
      const plan = planCsvImport(file, mapping, { zone, now, origins: logs.csvOrigins(), order });
      const toAdd = plan.entries.filter((_, i) => !plan.present[i]);
      if (toAdd.length > CSV_LIMITS.maxEntries) throw coreError("invalid_query", `This mapping makes ${toAdd.length} entries; one import can add at most ${CSV_LIMITS.maxEntries}.`, { limit: "maxEntries" });
      let first: number | null = null;
      let last: number | null = null;
      for (const e of plan.entries) {
        if (first === null || e.refersTo.start < first) first = e.refersTo.start;
        if (last === null || e.refersTo.end > last) last = e.refersTo.end;
      }
      let sample: LogEntry[];
      let saved: SavedCsvMapping | null = null;
      if (dryRun) {
        sample = toAdd.slice(0, SAMPLE_ROWS).map((e, i) => ({ id: `csv:preview:${i + 1}`, version: 1, ...e, value: e.value ?? null, recordedAt: now }));
      } else {
        const added = toAdd.length ? await logs.addMany(toAdd) : [];
        sample = added.slice(0, SAMPLE_ROWS);
        if (req.save) {
          saved = { id: mappingId(file.header), header: [...file.header], name: file.name, mapping, savedAt: now };
          const rest = (await readMappings(o.fs)).filter((m) => m.id !== saved!.id);
          await writeMappings(o.fs, [saved, ...rest]);
        }
      }
      return { dryRun, rows: file.rows.length, added: toAdd.length, present: plan.entries.length - toAdd.length, blank: plan.blank, skipped: plan.skipped, skippedCount: plan.skippedCount, first, last, sample, saved };
    },

    async mappings() {
      return (await readMappings(o.fs)).sort((a, b) => b.savedAt - a.savedAt || (a.id < b.id ? -1 : 1));
    },

    async removeMapping(id) {
      const all = await readMappings(o.fs);
      const rest = all.filter((m) => m.id !== id);
      if (rest.length === all.length) throw coreError("not_found", `No saved CSV mapping ${String(id)}.`);
      await writeMappings(o.fs, rest);
    },
  };
}
