/**
 * An independent, deliberately simple and strict reader of generated export.xml, for tests.
 * It shares no code with the generator or the scanner: it checks the shapes that
 * docs/apple-export-format.md describes, line by line, and returns plain records and element
 * texts for counting, resolution and reconciliation checks.
 */

export interface CheckedRecord {
  type: string;
  source: string;
  version: string;
  /** Device text with the memory address removed, or "". */
  device: string;
  unit: string;
  creation: number;
  start: number;
  end: number;
  value: string;
  metadata: [string, string][];
  beats: number[];
  beatTimes: string[];
  line: number;
}

export interface CheckedElement {
  tag: string;
  /** "type" or "workoutActivityType" attribute, "" when absent. */
  type: string;
  source: string;
  start: number;
  end: number;
  /** Identity text: the subtree with dates in UTC seconds and device addresses removed. */
  canonical: string;
  /** Attributes of the top element. */
  attrs: Record<string, string>;
  /** FileReference paths inside. */
  paths: string[];
  /** Unit attribute values anywhere inside, sorted. */
  units: string[];
  line: number;
}

export interface CheckResult {
  errors: string[];
  exportDate: number;
  exportDateText: string;
  /** Every distinct UTC offset written on a date, as text. */
  offsets: Set<string>;
  /** Every element under HealthData by name, any depth. */
  elements: Record<string, number>;
  /** Top-level elements by "Kind:type" (ActivitySummary alone). */
  topLevel: Record<string, number>;
  records: CheckedRecord[];
  nestedRecords: Record<string, number>;
  others: CheckedElement[];
  closed: boolean;
  lines: number;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const ATTR_RE = /([A-Za-z_][A-Za-z0-9_:.-]*)="([^"]*)"/g;
const OPEN_RE = /^( *)<([A-Za-z][A-Za-z0-9]*)((?: [A-Za-z_][A-Za-z0-9_:.-]*="[^"]*")*)(\/?)>$/;
const CLOSE_RE = /^( *)<\/([A-Za-z][A-Za-z0-9]*)>$/;
const VALUE_TEXT_RE = /^(?:[^&<>"']|&(?:lt|gt|amp|quot|apos);)*$/;
const DEVICE_RE = /^&lt;&lt;HKDevice: 0x[0-9a-f]{10}&gt;(, name:.*&gt;)$/;
const NUMBER_RE = /^-?(?:\d+)(?:\.\d+)?$/;
const BEAT_TIME_RE = /^(1[0-2]|[1-9]):[0-5]\d:[0-5]\d\.\d\d (am|pm)$/;

const RECORD_ORDER = ["type", "sourceName", "sourceVersion", "device", "unit", "creationDate", "startDate", "endDate", "value"];
const RECORD_REQUIRED = ["type", "sourceName", "startDate", "endDate"];

export function parseDate(text: string): number {
  const m = DATE_RE.exec(text);
  if (!m) return NaN;
  const off = (m[7] === "-" ? -1 : 1) * (+m[8]! * 3600 + +m[9]! * 60);
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000 - off;
}

export function unescape(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos);/g, (_, e: string) => ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" })[e]!);
}

function sigDigits(text: string): number {
  const digits = text.replace("-", "").replace(".", "").replace(/^0+/, "");
  return digits.length;
}

interface Node {
  tag: string;
  attrs: [string, string][];
  kids: Node[];
  line: number;
}

/**
 * Checks `text` (the whole export.xml) and collects what it holds. `skipLines` are line
 * numbers (from 1) of planted malformed text, which are checked only for being present.
 */
export function checkExport(text: string, prolog: string, skipLines: Set<number> = new Set()): CheckResult {
  const errors: string[] = [];
  const err = (line: number, msg: string): void => {
    if (errors.length < 50) errors.push(`line ${line}: ${msg}`);
  };
  if (!text.startsWith(prolog)) err(1, "the prolog and DTD are not Apple's, byte for byte");
  const body = text.slice(prolog.length);
  const prologLines = prolog.split("\n").length - 1;
  const lines = body.split("\n");
  const last = lines.pop();
  if (last !== "") err(prologLines + lines.length + 1, "file does not end with a newline");
  const res: CheckResult = {
    errors,
    exportDate: NaN,
    exportDateText: "",
    offsets: new Set(),
    elements: {},
    topLevel: {},
    records: [],
    nestedRecords: {},
    others: [],
    closed: false,
    lines: prologLines + lines.length,
  };
  const stack: Node[] = [];
  const bump = (m: Record<string, number>, k: string): void => {
    m[k] = (m[k] ?? 0) + 1;
  };

  const finishTop = (n: Node): void => {
    const a = Object.fromEntries(n.attrs);
    if (n.tag === "Record") {
      collectRecord(n, res, err);
      bump(res.topLevel, `Record:${a.type}`);
      return;
    }
    if (n.tag === "ExportDate") {
      res.exportDateText = a.value ?? "";
      res.exportDate = parseDate(res.exportDateText);
      return;
    }
    if (n.tag === "Me") {
      if (a.HKCharacteristicTypeIdentifierDateOfBirth !== "1990-01-01") err(n.line, "date of birth is not 1990-01-01");
      return;
    }
    bump(res.topLevel, n.tag === "ActivitySummary" ? "ActivitySummary" : `${n.tag}:${a.type ?? a.workoutActivityType ?? ""}`);
    const paths: string[] = [];
    const units = new Set<string>();
    const walk = (x: Node, depth: number): void => {
      for (const [k, v] of x.attrs) {
        if (k === "path") paths.push(v);
        if (/unit$|Unit$/.test(k)) units.add(v);
      }
      for (const c of x.kids) {
        if (c.tag === "Record") bump(res.nestedRecords, Object.fromEntries(c.attrs).type ?? "");
        walk(c, depth + 1);
      }
    };
    walk(n, 0);
    res.others.push({
      tag: n.tag,
      type: a.type ?? a.workoutActivityType ?? "",
      source: unescape(a.sourceName ?? ""),
      start: parseDate(a.startDate ?? a.receivedDate ?? ""),
      end: parseDate(a.endDate ?? a.receivedDate ?? ""),
      canonical: canonical(n),
      attrs: Object.fromEntries(n.attrs.map(([k, v]) => [k, unescape(v)])),
      paths,
      units: [...units].sort(),
      line: n.line,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = prologLines + i + 1;
    const line = lines[i]!;
    if (skipLines.has(lineNo)) continue;
    let m = CLOSE_RE.exec(line);
    if (m) {
      const depth = m[1]!.length;
      const top = stack.pop();
      if (!top || top.tag !== m[2]) {
        err(lineNo, `close tag </${m[2]}> does not match <${top?.tag}>`);
        continue;
      }
      if (depth !== stack.length) err(lineNo, `indentation ${depth}, expected ${stack.length}`);
      if (top.tag === "HealthData") {
        res.closed = true;
        if (i !== lines.length - 1) err(lineNo, "content after </HealthData>");
        continue;
      }
      if (stack.length === 1) finishTop(top);
      continue;
    }
    m = OPEN_RE.exec(line);
    if (!m) {
      err(lineNo, `not one element per line: ${line.slice(0, 80)}`);
      continue;
    }
    const depth = m[1]!.length;
    const tag = m[2]!;
    const selfClosing = m[4] === "/";
    if (depth !== stack.length) err(lineNo, `<${tag}> indented ${depth}, expected ${stack.length}`);
    const attrs: [string, string][] = [];
    for (const am of m[3]!.matchAll(ATTR_RE)) {
      const [, k, v] = am as unknown as [string, string, string];
      if (!VALUE_TEXT_RE.test(v)) err(lineNo, `attribute ${k} is not escaped: ${v.slice(0, 60)}`);
      if (/date$|Date$/.test(k) && k !== "dateComponents" || (tag === "ExportDate" && k === "value")) {
        const dm = DATE_RE.exec(v);
        if (!dm) err(lineNo, `${k} is not an Apple date: ${v}`);
        else res.offsets.add(v.slice(-5));
      }
      if (k === "device" && !DEVICE_RE.test(v)) err(lineNo, `device does not start with an address: ${v.slice(0, 60)}`);
      attrs.push([k, v]);
    }
    if (stack.length === 0 && tag !== "HealthData") err(lineNo, `root element is <${tag}>`);
    if (tag === "HealthData" && attrs[0]?.[1] !== "en_AU") err(lineNo, "HealthData has no locale");
    res.elements[tag] = (res.elements[tag] ?? 0) + (tag === "HealthData" ? 0 : 1);
    const node: Node = { tag, attrs, kids: [], line: lineNo };
    if (stack.length) stack[stack.length - 1]!.kids.push(node);
    if (tag === "Record") checkRecordAttrs(attrs, lineNo, err);
    if (selfClosing) {
      if (stack.length === 1) finishTop(node);
    } else stack.push(node);
  }
  delete res.elements.HealthData;
  if (!res.closed) err(res.lines, "</HealthData> missing");
  if (res.offsets.size > 1) err(0, `more than one UTC offset in one export: ${[...res.offsets].join(", ")}`);
  return res;
}

function checkRecordAttrs(attrs: [string, string][], line: number, err: (l: number, m: string) => void): void {
  let last = -1;
  for (const [k] of attrs) {
    const i = RECORD_ORDER.indexOf(k);
    if (i < 0) err(line, `unexpected Record attribute ${k}`);
    else if (i <= last) err(line, `Record attribute ${k} out of order`);
    last = Math.max(last, i);
  }
  const names = new Set(attrs.map((a) => a[0]));
  for (const r of RECORD_REQUIRED) if (!names.has(r)) err(line, `Record without ${r}`);
  const a = Object.fromEntries(attrs);
  const v = a.value;
  if (v !== undefined) {
    if (a.unit !== undefined) {
      if (!NUMBER_RE.test(v)) err(line, `quantity value is not a plain number: ${v}`);
      else {
        if (sigDigits(v) > 6 && v.includes(".")) err(line, `more than six significant digits: ${v}`);
        if (v.includes(".") && v.endsWith("0")) err(line, `trailing zero: ${v}`);
      }
    } else if (!v.startsWith("HKCategoryValue")) err(line, `category value is not an identifier: ${v}`);
  }
}

function collectRecord(n: Node, res: CheckResult, err: (l: number, m: string) => void): void {
  const a = Object.fromEntries(n.attrs);
  const metadata: [string, string][] = [];
  const beats: number[] = [];
  const beatTimes: string[] = [];
  for (const k of n.kids) {
    if (k.tag === "MetadataEntry") {
      const ka = Object.fromEntries(k.attrs);
      metadata.push([unescape(ka.key ?? ""), unescape(ka.value ?? "")]);
    } else if (k.tag === "HeartRateVariabilityMetadataList") {
      for (const b of k.kids) {
        const ba = Object.fromEntries(b.attrs);
        if (b.tag !== "InstantaneousBeatsPerMinute" || !BEAT_TIME_RE.test(ba.time ?? "")) err(b.line, `bad beat ${ba.time}`);
        beats.push(+ba.bpm!);
        beatTimes.push(ba.time!);
      }
    } else err(k.line, `unexpected <${k.tag}> in a Record`);
  }
  const dev = a.device ? DEVICE_RE.exec(a.device) : null;
  res.records.push({
    type: a.type!,
    source: unescape(a.sourceName!),
    version: a.sourceVersion ?? "",
    device: dev ? unescape(dev[1]!) : "",
    unit: a.unit ?? "",
    creation: parseDate(a.creationDate ?? ""),
    start: parseDate(a.startDate!),
    end: parseDate(a.endDate!),
    value: a.value ?? "",
    metadata,
    beats,
    beatTimes,
    line: n.line,
  });
}

function canonical(n: Node): string {
  let s = `<${n.tag}`;
  for (const [k, v] of n.attrs) {
    let x = v;
    if (DATE_RE.test(v)) x = String(parseDate(v));
    else if (k === "device") x = (DEVICE_RE.exec(v)?.[1] ?? v);
    else if (k === "path" && v.startsWith("/workout-routes/")) x = "(route file)"; // named in the export's offset
    s += ` ${k}=${JSON.stringify(unescape(x))}`;
  }
  s += ">";
  for (const k of n.kids) s += canonical(k);
  return `${s}</${n.tag}>`;
}

/** Identity of a record in the sense of NOTES.md S2: parsed values, no offset, no address, no beat times. */
export function recordIdentity(r: CheckedRecord): string {
  const meta = [...r.metadata].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  return JSON.stringify([r.type, r.source, r.version, r.device, r.unit, r.creation, r.start, r.end, r.value, meta, r.beats]);
}
