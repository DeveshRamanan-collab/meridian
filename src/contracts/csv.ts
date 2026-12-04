/**
 * CSV import with column mapping (PLAN.md 23.3, B10; NOTES S32 to S37).
 *
 * The Log's import screen hands the core a CSV and gets back what it found (`logs.csvInspect`),
 * shows it, lets the person change the mapping, previews the result (`logs.csvImport` with
 * `dryRun`) and imports (`logs.csvImport`). A mapping can be saved; it is found again by the
 * file's header, so the next file from the same sensor or app opens already mapped.
 *
 * Everything read from a CSV (header names, sample cells, keys, notes, the reasons that quote a
 * cell) is untrusted text: render it with `textContent`, never as HTML. Cells stay strings until
 * the core parses them; nothing in a CSV is ever evaluated.
 */
import type { LogEntry, LogKind, UtcSeconds } from "./types";

/** A CSV to read: a dropped or picked file, or text (a paste). `name` is the file's name, for the screen and the saved mapping. */
export type CsvInput = { name: string; file: Blob; text?: undefined } | { name: string; text: string; file?: undefined };

/** What a column's cells read as. "empty": no cell has text. */
export type CsvColumnType = "datetime" | "date" | "time" | "number" | "text" | "empty";

/** The order of a date's day, month and year when it is written with numbers. */
export type CsvDateOrder = "ymd" | "dmy" | "mdy";

export interface CsvColumn {
  /** 0-based position in the row. Mappings name columns by this. */
  index: number;
  /** The header cell as written, trimmed; "Column 3" when the header cell is empty. Untrusted text. */
  name: string;
  type: CsvColumnType;
  /** Share (0 to 1) of the column's non-empty cells that read as `type`; 1 for text. */
  parses: number;
  /** Share (0 to 1) of rows with a non-empty cell in this column. */
  filled: number;
  /** Dates and date-times: how the numbers were read. */
  order?: CsvDateOrder;
  /** Dates and date-times: every day and month was 12 or less, so day-month and month-day both fit. Ask the person. */
  orderAmbiguous?: boolean;
  /** Date-times: every cell that parsed carries its own UTC offset ("Z", "+11:00"), so the import's zone does not apply. */
  offsets?: boolean;
  /** A unit written in the header's brackets, "Weight (kg)" gives "kg". Untrusted text. */
  unit?: string;
  /** Text columns: how many different values the sampled rows hold (a small number suggests a category). */
  distinct?: number;
}

/** Where a value comes from: fixed for every row, or a column's cell. */
export type CsvField<T> = { value: T; column?: undefined } | { column: number; value?: undefined };

/**
 * When each row happened. A date-time column gives a moment (`refersTo.start === end`). A date
 * column alone gives the whole local day; with `clock` (a column of times of day) a moment.
 * Wall-clock times are read in the import's zone unless the cell carries an offset.
 */
export interface CsvTimeMapping {
  column: number;
  /** A separate column with the time of day, when the file splits date and time. */
  clock?: number;
  /** How to read a date written with numbers. Default: the order `csvInspect` found. */
  order?: CsvDateOrder;
}

/**
 * One log entry per row. A file whose columns are separate measurements (time, PM2.5,
 * humidity) maps each to its own item; a file with one row per entry (date, exercise, load)
 * has one item whose key comes from a column.
 */
export interface CsvEntryMapping {
  /** The entry's kind, the same for every row or read from a column ("rating", "tag", "life event"…). Never "soreness": a pin needs the body. */
  kind: CsvField<LogKind>;
  /** The entry's key ("fog", "pm2.5", a tag name), fixed or a column's cell. */
  key: CsvField<string>;
  /**
   * The column read as the entry's value: a number when the cell reads as one, otherwise its
   * text (a rating must be a number from 0 to 10). Absent: the value is null (a plain tag). A row
   * whose amount cell is empty makes no entry for this item and is counted in `blank`.
   */
  amount?: number;
  /** The column read as the entry's note. */
  note?: number;
}

export interface CsvMapping {
  time: CsvTimeMapping;
  /** At least one. */
  entries: CsvEntryMapping[];
  /** The decimal mark numbers use. Default: the one `csvInspect` found ("12,5" in many European files). */
  decimal?: "." | ",";
}

/** A mapping saved for next time, found again by the file's header. */
export interface SavedCsvMapping {
  /** "csvmap:" and a digest of the header; saving for the same header replaces it. */
  id: string;
  /** The header it was saved for, as written. Untrusted text. */
  header: string[];
  /** The name of the file it was saved from. Untrusted text. */
  name: string;
  mapping: CsvMapping;
  savedAt: UtcSeconds;
}

export interface CsvLimits {
  /** Largest file read, in bytes (10 MiB). */
  maxBytes: number;
  /** Most data rows in a file (50,000). */
  maxRows: number;
  /** Most columns (100). */
  maxColumns: number;
  /** Most entries one import adds, after splitting rows into items (50,000). */
  maxEntries: number;
  /** Longest cell, in characters (4,000); a row with a longer cell is skipped. */
  maxCell: number;
  /** Rows read to work out column types (1,000). */
  typedRows: number;
}

export interface CsvInspection {
  name: string;
  bytes: number;
  delimiter: "," | ";" | "\t";
  /** The decimal mark the numbers seem to use. */
  decimal: "." | ",";
  /** Header cells as written, trimmed. Untrusted text. */
  header: string[];
  /** Data rows (the header and blank lines left out). */
  rows: number;
  /** The first five data rows as plain strings, each as long as the header. Untrusted text. */
  sample: string[][];
  columns: CsvColumn[];
  /** The core's guess at a mapping. */
  suggested: CsvMapping;
  /** The saved mapping for this header (same cells, ignoring case and surrounding spaces), if any. Use it in place of `suggested`. */
  saved: SavedCsvMapping | null;
  limits: CsvLimits;
}

export type CsvSkipReason =
  /** The time cell is empty. */
  | "no_time"
  /** The time cell does not read as a date or time. */
  | "bad_time"
  /** The kind cell is not a log kind. */
  | "bad_kind"
  /** The key cell is empty. */
  | "no_key"
  /** The value does not fit the kind (a rating that is not a number from 0 to 10). */
  | "bad_value"
  /** A cell is longer than `limits.maxCell`. */
  | "too_long"
  /** The entry breaks another log rule; `text` says which. */
  | "invalid";

export interface CsvSkippedRow {
  /**
   * The line of the file the row starts on: the header is line 1 and, without blank lines or
   * line breaks inside cells, the first data row is line 2, as a spreadsheet numbers rows.
   */
  row: number;
  /** The mapped column the problem is in, when there is one. */
  column?: number;
  reason: CsvSkipReason;
  /** One plain sentence; it may quote the cell. Untrusted text. */
  text: string;
}

export interface CsvImportRequest {
  /** Default: the file's saved mapping, if it has one; otherwise `invalid_query`. */
  mapping?: CsvMapping;
  /** Save `mapping` for this header, replacing any saved before. Not with `dryRun`. */
  save?: boolean;
  /** IANA zone wall-clock times are in. Default: the display zone. */
  zone?: string;
  /** Work everything out and write nothing: the counts say what an import would do. */
  dryRun?: boolean;
}

export interface CsvImportResult {
  dryRun: boolean;
  /** Data rows read. */
  rows: number;
  /** Entries added (or that would be). */
  added: number;
  /** Entries already in the log from an earlier import of the same rows (a withdrawn one counts): not added again. */
  present: number;
  /** Items left out because their amount cell was empty. */
  blank: number;
  /** Rows skipped, in order, at most 200 listed. A row with any problem is skipped whole, so it adds none of its items. */
  skipped: CsvSkippedRow[];
  /** All rows skipped, listed or not. */
  skippedCount: number;
  /** The earliest and latest time the added and present entries are about, or null when none. */
  first: UtcSeconds | null;
  last: UtcSeconds | null;
  /** Up to five of the entries added (or that would be), for the preview. */
  sample: LogEntry[];
  /** The mapping saved by this call, when `save` was set. */
  saved: SavedCsvMapping | null;
}
