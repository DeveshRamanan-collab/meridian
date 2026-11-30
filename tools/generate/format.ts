/**
 * Text formatting shared by the renderer, the attachments and the ground truth.
 * All local-time arithmetic goes through src/util/tz.
 */
import { civilFromDays, formatAppleDate, formatOffset, offsetAt } from "../../src/util/tz";

/** Apple prints quantities with up to six significant digits and no trailing zeros. */
export function fmt6(x: number): string {
  if (Number.isInteger(x)) return String(x);
  return String(+x.toPrecision(6));
}

const ESC_RE = /[&<>"']/;

/** XML attribute escaping as Apple writes it: & < > " ' become entities, everything else is raw. */
export function escAttr(s: string): string {
  if (!ESC_RE.test(s)) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 38) out += "&amp;";
    else if (c === 60) out += "&lt;";
    else if (c === 62) out += "&gt;";
    else if (c === 34) out += "&quot;";
    else if (c === 39) out += "&apos;";
    else out += s[i];
  }
  return out;
}

export const PAD2: string[] = [];
for (let i = 0; i < 100; i++) PAD2.push(i < 10 ? `0${i}` : String(i));

/**
 * Formats instants in Apple's export date shape at one fixed offset (the phone's offset at
 * export time). formatAppleDate does the work once per minute; seconds are spliced in.
 */
export class AppleDates {
  readonly offset: number;
  readonly suffix: string;
  private readonly keys = new Float64Array(4096).fill(NaN);
  private readonly vals: string[] = new Array<string>(4096).fill("");

  constructor(offsetSec: number) {
    this.offset = offsetSec;
    this.suffix = ` ${formatOffset(offsetSec)}`;
  }

  /** "2026-11-29 07:14:23 +1100" for whole UTC seconds. */
  fmt(utc: number): string {
    const minute = Math.floor(utc / 60);
    const slot = minute & 4095;
    let prefix: string;
    if (this.keys[slot] === minute) {
      prefix = this.vals[slot]!;
    } else {
      prefix = formatAppleDate(minute * 60, this.offset).slice(0, 17);
      this.keys[slot] = minute;
      this.vals[slot] = prefix;
    }
    return prefix + PAD2[utc - minute * 60]! + this.suffix;
  }
}

/** "7:46:38.87 pm": the 12-hour locale clock string Apple writes for HRV beats, in `zone`. */
export function beatClock(zone: string, utc: number): string {
  const whole = Math.floor(utc);
  const local = whole + offsetAt(zone, whole);
  const sod = ((local % 86400) + 86400) % 86400;
  const h24 = Math.floor(sod / 3600);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const cc = Math.min(99, Math.floor((utc - whole) * 100 + 1e-6));
  return `${h12}:${PAD2[Math.floor((sod % 3600) / 60)]}:${PAD2[sod % 60]}.${PAD2[cc]} ${h24 < 12 ? "am" : "pm"}`;
}

/** Beat clock strings when the zone offset is already known (the hot path). */
export function beatClockAt(offsetSec: number, utc: number): string {
  const whole = Math.floor(utc);
  const local = whole + offsetSec;
  const sod = ((local % 86400) + 86400) % 86400;
  const h24 = Math.floor(sod / 3600);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const cc = Math.min(99, Math.floor((utc - whole) * 100 + 1e-6));
  return `${h12}:${PAD2[Math.floor((sod % 3600) / 60)]}:${PAD2[sod % 60]}.${PAD2[cc]} ${h24 < 12 ? "am" : "pm"}`;
}

/** "2026-11-29T20:14:23Z" for whole UTC seconds. */
export function isoUtc(utc: number): string {
  const whole = Math.floor(utc);
  const day = Math.floor(whole / 86400);
  const sod = whole - day * 86400;
  const c = civilFromDays(day);
  return `${String(c.year).padStart(4, "0")}-${PAD2[c.month]}-${PAD2[c.day]}T${PAD2[Math.floor(sod / 3600)]}:${
    PAD2[Math.floor((sod % 3600) / 60)]
  }:${PAD2[sod % 60]}Z`;
}

/** Calendar date and 12-hour clock parts of an instant shown at a fixed offset. */
export function clockParts(utc: number, offsetSec: number): { date: string; h12: number; minute: string; ampm: string } {
  const local = Math.floor(utc) + offsetSec;
  const day = Math.floor(local / 86400);
  const sod = local - day * 86400;
  const c = civilFromDays(day);
  const h24 = Math.floor(sod / 3600);
  return {
    date: `${String(c.year).padStart(4, "0")}-${PAD2[c.month]}-${PAD2[c.day]}`,
    h12: h24 % 12 === 0 ? 12 : h24 % 12,
    minute: PAD2[Math.floor((sod % 3600) / 60)]!,
    ampm: h24 < 12 ? "am" : "pm",
  };
}

const HEX = "0123456789abcdef";

/** Lower-case hex of an unsigned 32-bit integer, eight digits. */
export function hex8(n: number): string {
  let s = "";
  for (let i = 28; i >= 0; i -= 4) s += HEX[(n >>> i) & 15];
  return s;
}

/** A UUID-shaped identifier (upper case, as Apple writes them) from two 32-bit hashes. */
export function uuidFrom(a: number, b: number, c: number, d: number): string {
  const h = (hex8(a) + hex8(b) + hex8(c) + hex8(d)).toUpperCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-A${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Fixed decimals without exponent notation, for attachment files. */
export function fixed(x: number, digits: number): string {
  return x.toFixed(digits);
}
