/**
 * Reading a CSV (PLAN.md 23.3, NOTES S32): decoding, the delimiter, the records, and what each
 * column's cells read as. Plain TypeScript, no DOM, so it runs in the core's worker and under
 * Node. Every cell stays a string; the cell readers below return numbers or civil times and
 * never evaluate anything.
 */
import type { CsvColumn, CsvColumnType, CsvDateOrder } from "../contracts/csv";
import { daysFromCivil } from "../util/tz";

export const CSV_DELIMITERS = [",", ";", "\t"] as const;
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

/**
 * Bytes to text: UTF-8 unless a UTF-16 byte-order mark says otherwise (spreadsheets save
 * "Unicode text" as UTF-16). The byte-order mark itself is dropped; malformed bytes become U+FFFD.
 */
export function decodeCsv(bytes: Uint8Array): string {
  let text: string;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder("utf-16le").decode(bytes.subarray(2));
  else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder("utf-16be").decode(bytes.subarray(2));
  else text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  return stripBom(text);
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Splits CSV text into records (RFC 4180, loosely): fields separated by `delimiter`, a field in
 * double quotes may hold the delimiter, line breaks and doubled quotes (""), and lines end with
 * CRLF, LF or CR. Blank lines are left out. A quote inside an unquoted field is kept as text.
 * Stops after `maxRecords` records when given. `lines[i]` is the record's first line, 1-based.
 */
export function parseCsv(text: string, delimiter: string, maxRecords = Infinity): { records: string[][]; lines: number[] } {
  const records: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false; // inside a quoted field
  let wasQuoted = false; // the current field started with a quote
  let line = 1;
  let rowLine = 1;
  const n = text.length;
  const endRow = () => {
    row.push(field);
    if (!(row.length === 1 && row[0] === "" && !wasQuoted)) {
      records.push(row);
      lines.push(rowLine);
    }
    row = [];
    field = "";
    wasQuoted = false;
  };
  for (let i = 0; i < n; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        field += c;
      }
      continue;
    }
    if (c === '"' && field === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
      wasQuoted = false;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      line++;
      rowLine = line;
      if (records.length >= maxRecords) return { records, lines };
    } else field += c;
  }
  if (field !== "" || row.length || wasQuoted) endRow();
  return { records, lines };
}

/**
 * The delimiter that splits the first records most consistently: the header must have more than
 * one field, and the most records with the header's number of fields wins; ties go to comma,
 * then semicolon, then tab.
 */
export function detectDelimiter(text: string): CsvDelimiter {
  const head = text.slice(0, 65536);
  let best: CsvDelimiter = ",";
  let bestScore = -1;
  for (const d of CSV_DELIMITERS) {
    const { records } = parseCsv(head, d, 50);
    const width = records[0]?.length ?? 0;
    if (width < 2) continue;
    const score = records.filter((r) => r.length === width).length * 1000 + width;
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

// ───────────────────────────────────────────────────────────── cells

/**
 * A number as people write it in a spreadsheet: an optional sign, digits with an optional
 * decimal part in the given mark, optionally thousands groups in the other mark ("1,234.5" or
 * "1.234,5"), and optionally a short unit after it ("72 kg", "45%"). Null when it is not one.
 */
export function readNumber(cell: string, decimal: "." | "," = "."): number | null {
  const t = cell.trim();
  if (!t) return null;
  const group = decimal === "." ? "," : ".";
  const g = group === "." ? "\\." : ",";
  const d = decimal === "." ? "\\." : ",";
  const re = new RegExp(`^([+-]?)(\\d{1,3}(?:${g}\\d{3})+|\\d+)?(?:${d}(\\d+))?\\s*(%|[A-Za-zµ°/²³]{1,8})?$`);
  const m = re.exec(t);
  if (!m || (m[2] === undefined && m[3] === undefined)) return null;
  const whole = (m[2] ?? "0").split(group).join("");
  const v = Number(`${m[1]}${whole}${m[3] !== undefined ? `.${m[3]}` : ""}`);
  return Number.isFinite(v) ? v : null;
}

/** A civil date and time; `offset` is seconds east of UTC when the cell wrote one. */
export interface CivilTime {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  offset?: number;
}

const DATE_RE = /^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,4})$/;
const CLOCK = "(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,]\\d+)?)?\\s*([ap]\\.?m\\.?)?";
const TIME_RE = new RegExp(`^${CLOCK}$`, "i");
const DATETIME_RE = new RegExp(`^(\\d{1,4})[-/.](\\d{1,2})[-/.](\\d{1,4})(?:T|,?\\s+)${CLOCK}\\s*(Z|[+-]\\d{2}:?\\d{2})?$`, "i");

function daysIn(y: number, mo: number): number {
  return daysFromCivil(mo === 12 ? y + 1 : y, mo === 12 ? 1 : mo + 1, 1) - daysFromCivil(y, mo, 1);
}

/** The three numbers of a date in the given order, or null when they make no calendar date. */
function dateOf(a: string, b: string, c: string, order: CsvDateOrder): { y: number; mo: number; d: number } | null {
  let y: number, mo: number, d: number;
  if (order === "ymd") {
    if (a.length !== 4) return null;
    [y, mo, d] = [+a, +b, +c];
  } else {
    if (a.length > 2 || (c.length !== 2 && c.length !== 4)) return null;
    y = c.length === 2 ? 2000 + +c : +c;
    [mo, d] = order === "dmy" ? [+b, +a] : [+a, +b];
  }
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return null;
  return { y, mo, d };
}

/** Hours, minutes and seconds of a time of day ("07:14", "7:14:05 pm"), or null. */
function clockOf(h: string, mi: string, s: string | undefined, ampm: string | undefined): { h: number; mi: number; s: number } | null {
  let hh = +h;
  const mm = +mi;
  const ss = s === undefined ? 0 : +s;
  if (ampm) {
    if (hh < 1 || hh > 12) return null;
    const pm = ampm[0]!.toLowerCase() === "p";
    hh = (hh % 12) + (pm ? 12 : 0);
  }
  if (hh > 23 || mm > 59 || ss > 59) return null;
  return { h: hh, mi: mm, s: ss };
}

function offsetOf(z: string | undefined): number | undefined {
  if (z === undefined) return undefined;
  if (z.toUpperCase() === "Z") return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z)!;
  return (m[1] === "-" ? -1 : 1) * (+m[2]! * 3600 + +m[3]! * 60);
}

/** A date with no time ("2026-11-29", "29/11/2026", "11.29.26"), read in `order`. */
export function readDate(cell: string, order: CsvDateOrder): CivilTime | null {
  const m = DATE_RE.exec(cell.trim());
  if (!m) return null;
  const date = dateOf(m[1]!, m[2]!, m[3]!, order);
  return date && { ...date, h: 0, mi: 0, s: 0 };
}

/** A date and a time, with an optional offset ("2026-11-29T07:14:00+11:00", "29/11/2026 7:14 pm"). */
export function readDateTime(cell: string, order: CsvDateOrder): CivilTime | null {
  const m = DATETIME_RE.exec(cell.trim());
  if (!m) return null;
  const date = dateOf(m[1]!, m[2]!, m[3]!, order);
  const clock = date && clockOf(m[4]!, m[5]!, m[6], m[7]);
  if (!date || !clock) return null;
  const offset = offsetOf(m[8]);
  return offset === undefined ? { ...date, ...clock } : { ...date, ...clock, offset };
}

/** A time of day alone ("07:14", "19:14:05", "7:14 pm"). */
export function readClock(cell: string): { h: number; mi: number; s: number } | null {
  const m = TIME_RE.exec(cell.trim());
  return m ? clockOf(m[1]!, m[2]!, m[3], m[4]) : null;
}

// ───────────────────────────────────────────────────────────── columns

/**
 * A column takes the first type (date-time, date, time, number) that more than this share of its
 * non-empty cells read as; otherwise it is text. Half, so a column with a few bad rows keeps its
 * type and `parses` shows how many rows will be skipped (NOTES S33).
 */
const TYPE_SHARE = 0.5;

/** The unit in a header's brackets: "Weight (kg)" gives "kg". */
export function unitOfHeader(name: string): string | undefined {
  const m = /[([]\s*([^()[\]]{1,16}?)\s*[)\]]\s*$/.exec(name);
  return m ? m[1] : undefined;
}

/** The decimal mark the file's numbers use: comma only when cells like "12,5" outnumber cells like "12.5". */
export function detectDecimal(rows: string[][], delimiter: string): "." | "," {
  if (delimiter === ",") return ".";
  let dot = 0;
  let comma = 0;
  for (const r of rows) {
    for (const c of r) {
      const t = c.trim();
      if (/^[+-]?\d+\.\d+$/.test(t)) dot++;
      else if (/^[+-]?\d+,\d+$/.test(t)) comma++;
    }
  }
  return comma > dot ? "," : ".";
}

const ORDERS: CsvDateOrder[] = ["ymd", "dmy", "mdy"];

/** The date order most cells read in, from each order's share. Day-month and month-day fitting equally is ambiguous and reads day first. */
function pickOrder(shares: number[]): { order: CsvDateOrder; share: number; ambiguous: boolean } {
  const best = Math.max(...shares);
  const i = shares.indexOf(best);
  const ambiguous = i !== 0 && shares[1] === shares[2];
  return { order: ambiguous ? "dmy" : ORDERS[i]!, share: best, ambiguous };
}

/** The order to read a column's dates in (dates or date-times, whichever more cells are). */
export function dateOrderOf(cells: string[]): { order: CsvDateOrder; ambiguous: boolean } {
  const filled = cells.map((c) => c.trim()).filter(Boolean);
  const share = (f: (c: string) => unknown) => (filled.length ? filled.filter((c) => f(c) !== null).length / filled.length : 0);
  const dt = pickOrder(ORDERS.map((o) => share((c) => readDateTime(c, o))));
  const da = pickOrder(ORDERS.map((o) => share((c) => readDate(c, o))));
  const p = dt.share >= da.share ? dt : da;
  return { order: p.order, ambiguous: p.ambiguous };
}

/** What each column holds, from the given rows (the first `typedRows` of the file). */
export function describeColumns(header: string[], rows: string[][], decimal: "." | ","): CsvColumn[] {
  return header.map((name, index) => {
    const cells: string[] = [];
    for (const r of rows) {
      const c = (r[index] ?? "").trim();
      if (c) cells.push(c);
    }
    const col: CsvColumn = { index, name, type: "empty", parses: 0, filled: rows.length ? cells.length / rows.length : 0 };
    const unit = unitOfHeader(name);
    if (unit !== undefined) col.unit = unit;
    if (!cells.length) return col;
    const share = (f: (c: string) => unknown) => cells.filter((c) => f(c) !== null).length / cells.length;
    const dt = pickOrder(ORDERS.map((o) => share((c) => readDateTime(c, o))));
    const da = pickOrder(ORDERS.map((o) => share((c) => readDate(c, o))));
    const tryTypes: [CsvColumnType, number][] = [
      ["datetime", dt.share],
      ["date", da.share],
      ["time", share(readClock)],
      ["number", share((c) => readNumber(c, decimal))],
    ];
    const found = tryTypes.find(([, s]) => s > TYPE_SHARE);
    if (found) {
      col.type = found[0];
      col.parses = found[1];
      if (found[0] === "datetime" || found[0] === "date") {
        const p = found[0] === "datetime" ? dt : da;
        col.order = p.order;
        if (p.ambiguous) col.orderAmbiguous = true;
      }
      if (found[0] === "datetime") col.offsets = cells.every((c) => readDateTime(c, col.order!)?.offset !== undefined || readDateTime(c, col.order!) === null);
    } else {
      col.type = "text";
      col.parses = 1;
      col.distinct = new Set(cells).size;
    }
    return col;
  });
}
