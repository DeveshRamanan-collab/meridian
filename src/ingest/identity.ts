/**
 * Record and element identity (PLAN.md 16.5 step 2, NOTES.md E1, E2, E4, S2).
 *
 * An identity is computed from parsed values, never from raw bytes, so the scanner and the
 * vault decoder produce the same hash for the same record. Two things Apple writes are left
 * out on purpose because they change between exports of unchanged data: the UTC offset on
 * dates (it is the phone's offset at export time) and the memory address at the front of the
 * device string. Heart-rate-variability beat lists contribute their beat count and bpm
 * sequence, not their locale-formatted clock strings.
 */

import { Hash4, hashString4, LANES } from "../util/hash";
import type { RecordTable, XmlNode } from "./model";

const TAG_RECORD = 0x5245434f; // "RECO"
const TAG_ELEMENT = 0x454c454d; // "ELEM"

const tmp = new Int32Array(LANES);

/** Computes the identity of record `i` and stores it in `table.hash`. */
export function hashRecordAt(table: RecordTable, i: number, h: Hash4): void {
  const sl = table.strings.lanes;
  h.reset();
  h.add(TAG_RECORD);
  h.addFrom(sl, table.type[i]! * LANES);
  h.addFrom(sl, table.source[i]! * LANES);
  h.addFrom(sl, table.version[i]! * LANES);
  h.addFrom(sl, table.device[i]! * LANES);
  h.addFrom(sl, table.unit[i]! * LANES);
  h.addF64(table.creation[i]!);
  h.addF64(table.start[i]!);
  h.addF64(table.end[i]!);
  const vstr = table.vstr[i]!;
  if (vstr !== 0) {
    h.add(2);
    h.addFrom(sl, vstr * LANES);
  } else {
    h.add(1);
    h.addF64(table.vnum[i]!);
  }
  h.addFrom(table.metaSets.lanes, table.meta[i]! * LANES);
  const beats = table.beatN[i]!;
  if (beats !== 0) {
    h.add(beats);
    const bpm = table.beats.bpm;
    const at = table.beatAt[i]!;
    for (let k = 0; k < beats; k++) h.addF64(bpm[at + k]!);
  }
  const extras = table.extras.get(i);
  if (extras !== undefined) {
    // Parts of the record this version does not understand (each one an XmlNode as JSON) are
    // compared as an unordered collection of their canonical text.
    const sorted = extras.map((json) => canonicalText(JSON.parse(json) as XmlNode)).sort();
    h.add(sorted.length);
    for (const text of sorted) {
      hashString4(text, tmp, 0);
      h.addFrom(tmp, 0);
    }
  }
  h.finish().writeTo(table.hash, i * LANES);
}

const APPLE_DATE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const DEVICE_ADDRESS = /^<<HKDevice: 0x[0-9a-fA-F]+>/;

/** Removes the per-export memory address from a device description. */
export function canonicalDevice(text: string): string {
  return text.replace(DEVICE_ADDRESS, "<<HKDevice>");
}

/** UTC seconds for text in Apple's export date format, or NaN. */
export function appleDateToUtc(text: string): number {
  const m = APPLE_DATE.exec(text);
  if (!m) return NaN;
  const y = +m[1]!;
  const mo = +m[2]!;
  const d = +m[3]!;
  const days = Math.floor(Date.UTC(y, mo - 1, d) / 86400000);
  const offset = (m[7] === "-" ? -1 : 1) * (+m[8]! * 3600 + +m[9]! * 60);
  return days * 86400 + +m[4]! * 3600 + +m[5]! * 60 + +m[6]! - offset;
}

/** The form of an attribute value that takes part in identity. */
export function canonicalAttr(name: string, value: string): string {
  if (value.length === 25) {
    const utc = appleDateToUtc(value);
    if (utc === utc) return `@${utc}`;
  }
  if (name === "device") return canonicalDevice(value);
  // A route file is named after the workout's end on the export's clock, so its name changes
  // with the offset (NOTES.md E1, E10); the workout already identifies its route.
  if (name === "path" && value.startsWith("/workout-routes/")) return "/workout-routes/";
  return value;
}

/**
 * A canonical text form of an element tree: attributes sorted by name with dates reduced to
 * UTC seconds, children sorted by their own canonical text. Two trees with the same canonical
 * text are the same element as far as Meridian is concerned.
 */
export function canonicalText(node: XmlNode): string {
  const attrs = node[1]
    .map(([k, v]) => [k, canonicalAttr(k, v)] as [string, string])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const children = node[2].map(canonicalText).sort();
  return JSON.stringify([node[0], attrs, children]);
}

const elementHash = new Hash4();

/** The four identity lanes of a non-record element. */
export function hashElement(node: XmlNode): Int32Array {
  const out = new Int32Array(LANES);
  hashString4(canonicalText(node), tmp, 0);
  elementHash.reset();
  elementHash.add(TAG_ELEMENT);
  elementHash.addFrom(tmp, 0);
  elementHash.finish().writeTo(out, 0);
  return out;
}
