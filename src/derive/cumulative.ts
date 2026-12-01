/**
 * Source resolution for cumulative types (PLAN.md 16.7, A83; NOTES D2 and D16).
 *
 * A record counts unless a record from a higher-priority source overlaps it in time; then it is
 * dropped whole, as Apple's Health app does (checked against Health's daily step totals, D16).
 * Each counted record's value is spread over the one-minute bins it spans, in proportion to the
 * time it overlaps each bin (a record with no duration puts its whole value in the minute it
 * starts), and the day's total is the sum of the minutes. Every minute keeps which sources had
 * data and which counted, so the duplicate-resolution inspector can replay any total.
 *
 * The binning runs over windows of 65,536 minutes (about 45 days) with one dense lane per source,
 * so memory is bounded by the window, not the history, and nothing is sorted.
 */

import type { Samples } from "./samples";

/** The resolved one-minute series of a cumulative metric: only minutes with data are listed. */
export interface MinuteSeries {
  n: number;
  /** UTC minute index, `floor(t / 60)`, ascending. */
  minute: Int32Array;
  /** What the counted records put in this minute (0 when every record reaching it was dropped). */
  value: Float64Array;
  /** Source index of the best source with a counted record in this minute, or `NO_WINNER`. */
  winner: Uint16Array;
  /** Bit k set when `lanes[k]` had data in this minute. */
  present: Uint32Array;
  /** Source index of each lane, highest priority first (at most 32 lanes). */
  lanes: Uint16Array;
  /** Total of the dropped records: what de-duplication removed. */
  dropped: number;
}

/** The winner of a minute that only dropped records reach. */
export const NO_WINNER = 0xffff;

const W = 1 << 16;
const MAX_LANES = 32;

/**
 * Which records count (D16): 1 unless a record from a source ranked above its own
 * (`rank[src]`, 0 best) overlaps it. Overlap is strict: records that only touch do not overlap,
 * and a record with no duration counts as lasting one second. Records of the same source never
 * drop each other, and a dropped record still drops the records below it, so the answer never
 * depends on a chain. `s` is sorted by start.
 */
export function keptRecords(s: Samples, rank: ArrayLike<number>): Uint8Array {
  const kept = new Uint8Array(s.n).fill(1);
  const levels = [...new Set(Array.from(s.src, (src) => rank[src]!))].sort((a, b) => a - b);
  if (levels.length < 2) return kept;
  const end = (i: number) => (s.t1[i]! > s.t0[i]! ? s.t1[i]! : s.t0[i]! + 1);
  // the union of every record ranked above the level being checked, as sorted disjoint intervals
  let ua = new Float64Array(0);
  let uz = new Float64Array(0);
  for (const level of levels) {
    const rows: number[] = [];
    for (let i = 0; i < s.n; i++) if (rank[s.src[i]!] === level) rows.push(i);
    if (ua.length) {
      for (const i of rows) {
        // the last union interval starting before this record ends
        let lo = 0;
        let hi = ua.length;
        const z = end(i);
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (ua[mid]! < z) lo = mid + 1;
          else hi = mid;
        }
        if (lo > 0 && uz[lo - 1]! > s.t0[i]!) kept[i] = 0;
      }
    }
    // merge this level's records into the union (both lists are sorted by start)
    const na: number[] = [];
    const nz: number[] = [];
    let p = 0;
    let q = 0;
    while (p < ua.length || q < rows.length) {
      let a: number;
      let z: number;
      if (q >= rows.length || (p < ua.length && ua[p]! <= s.t0[rows[q]!]!)) {
        a = ua[p]!;
        z = uz[p++]!;
      } else {
        a = s.t0[rows[q]!]!;
        z = end(rows[q++]!);
      }
      if (na.length && a <= nz[nz.length - 1]!) nz[nz.length - 1] = Math.max(nz[nz.length - 1]!, z);
      else {
        na.push(a);
        nz.push(z);
      }
    }
    ua = Float64Array.from(na);
    uz = Float64Array.from(nz);
  }
  return kept;
}

/**
 * Resolves `s` into one-minute bins, `rank[sourceIndex]` giving each source's priority (0 wins).
 * `kept` is `keptRecords(s, rank)` when the caller has it already.
 */
export function resolveCumulative(s: Samples, rank: ArrayLike<number>, kept: Uint8Array = keptRecords(s, rank)): MinuteSeries {
  // Lanes: the sources present in this metric, best first. A 33rd source (never seen in a real
  // export) shares the last lane, which can only matter in minutes where both it and the
  // 32nd-ranked source have data and nothing better does.
  const srcs = [...new Set(s.src)].sort((a, b) => rank[a]! - rank[b]! || a - b);
  const laneOf = new Map<number, number>();
  srcs.forEach((src, k) => laneOf.set(src, Math.min(k, MAX_LANES - 1)));
  const L = Math.min(srcs.length, MAX_LANES);
  const lanes = Uint16Array.from(srcs.slice(0, L));
  const sampleLane = new Uint8Array(s.n);
  for (let i = 0; i < s.n; i++) sampleLane[i] = laneOf.get(s.src[i]!)!;

  const out = new Growing();
  let dropped = 0;
  for (let i = 0; i < s.n; i++) if (!kept[i]) dropped += s.v[i]!;
  if (s.n === 0 || L === 0) return { ...out.finish(), lanes, dropped };

  const acc = new Float64Array(W * L);
  const present = new Uint32Array(W);
  const counted = new Uint32Array(W);
  let next = 0; // next sample not yet started
  let carry: number[] = []; // samples that extend past the current window
  let w0 = Math.floor(s.t0[0]! / 60);

  while (next < s.n || carry.length > 0) {
    if (carry.length === 0) w0 = Math.max(w0, Math.floor(s.t0[next]! / 60));
    const wEnd = w0 + W;
    acc.fill(0);
    present.fill(0);
    counted.fill(0);
    const nextCarry: number[] = [];
    const add = (i: number) => {
      const t0 = s.t0[i]!;
      const t1 = s.t1[i]!;
      const keep = kept[i] === 1;
      const v = keep ? s.v[i]! : 0;
      const lane = sampleLane[i]!;
      const base = lane * W;
      const bit = 1 << lane;
      const cbit = keep ? bit : 0;
      const m0 = Math.floor(t0 / 60);
      if (t1 <= t0) {
        if (m0 >= w0 && m0 < wEnd) {
          acc[base + m0 - w0] += v;
          present[m0 - w0] |= bit;
          counted[m0 - w0] |= cbit;
        }
        return;
      }
      const m1 = Math.ceil(t1 / 60); // exclusive
      const perSecond = v / (t1 - t0);
      const from = Math.max(m0, w0);
      const to = Math.min(m1, wEnd);
      for (let m = from; m < to; m++) {
        const a = Math.max(t0, m * 60);
        const b = Math.min(t1, m * 60 + 60);
        if (b <= a) continue;
        acc[base + m - w0] += perSecond * (b - a);
        present[m - w0] |= bit;
        counted[m - w0] |= cbit;
      }
      if (m1 > wEnd) nextCarry.push(i);
    };
    for (const i of carry) add(i);
    while (next < s.n && Math.floor(s.t0[next]! / 60) < wEnd) add(next++);
    for (let m = 0; m < W; m++) {
      const p = present[m]!;
      if (p === 0) continue;
      const c = counted[m]!;
      let value = 0;
      for (let k = 0; k < L; k++) if (c & (1 << k)) value += acc[k * W + m]!;
      out.push(w0 + m, value, c ? lanes[31 - Math.clz32(c & -c)]! : NO_WINNER, p);
    }
    carry = nextCarry;
    w0 = wEnd;
  }
  return { ...out.finish(), lanes, dropped };
}

class Growing {
  n = 0;
  private cap = 1024;
  minute = new Int32Array(this.cap);
  value = new Float64Array(this.cap);
  winner = new Uint16Array(this.cap);
  present = new Uint32Array(this.cap);

  push(minute: number, value: number, winner: number, present: number): void {
    if (this.n === this.cap) {
      const c = this.cap * 2;
      const i32 = new Int32Array(c);
      i32.set(this.minute);
      this.minute = i32;
      const f = new Float64Array(c);
      f.set(this.value);
      this.value = f;
      const u16 = new Uint16Array(c);
      u16.set(this.winner);
      this.winner = u16;
      const u32 = new Uint32Array(c);
      u32.set(this.present);
      this.present = u32;
      this.cap = c;
    }
    const i = this.n++;
    this.minute[i] = minute;
    this.value[i] = value;
    this.winner[i] = winner;
    this.present[i] = present;
  }

  finish() {
    const n = this.n;
    return {
      n,
      minute: this.minute.slice(0, n),
      value: this.value.slice(0, n),
      winner: this.winner.slice(0, n),
      present: this.present.slice(0, n),
    };
  }
}

/**
 * Replays one range with a different priority order: what the inspector shows when you switch
 * priorities (A83). Returns the resolved total, each source's undeduplicated total and what each
 * source counted.
 */
export function replayRange(
  s: Samples,
  rank: ArrayLike<number>,
  from: number,
  to: number,
): { total: number; bySource: Map<number, number>; winsBySource: Map<number, number> } {
  const bySource = new Map<number, number>();
  const winsBySource = new Map<number, number>();
  const around = samplesAround(s, from, to);
  const kept = keptRecords(around, rank);
  let total = 0;
  for (let i = 0; i < around.n; i++) {
    const t0 = around.t0[i]!;
    const t1 = around.t1[i]!;
    const v = around.v[i]!;
    const part = t1 <= t0 ? (t0 >= from && t0 < to ? v : 0) : (v * Math.max(0, Math.min(t1, to) - Math.max(t0, from))) / (t1 - t0);
    const src = around.src[i]!;
    bySource.set(src, (bySource.get(src) ?? 0) + part);
    if (!kept[i]) continue;
    total += part;
    winsBySource.set(src, (winsBySource.get(src) ?? 0) + part);
  }
  return { total, bySource, winsBySource };
}

/** The samples that overlap [from, to), unclipped, in their original order. */
export function samplesOverlapping(s: Samples, from: number, to: number): Samples {
  const rows: number[] = [];
  for (let i = 0; i < s.n; i++) {
    if (s.t0[i]! >= to) break;
    const t1 = s.t1[i]! > s.t0[i]! ? s.t1[i]! : s.t0[i]!;
    if (t1 < from || (t1 === from && s.t1[i]! > s.t0[i]!)) continue;
    rows.push(i);
  }
  return subset(s, rows);
}

/**
 * The samples a resolution of [from, to) needs: those overlapping it, and those overlapping any
 * of them, since a better source's record just outside the range can still drop one inside it.
 */
export function samplesAround(s: Samples, from: number, to: number): Samples {
  const inner = samplesOverlapping(s, from, to);
  if (inner.n === 0) return inner;
  let lo = from;
  let hi = to;
  for (let i = 0; i < inner.n; i++) {
    lo = Math.min(lo, inner.t0[i]!);
    hi = Math.max(hi, inner.t1[i]! > inner.t0[i]! ? inner.t1[i]! : inner.t0[i]! + 1);
  }
  return samplesOverlapping(s, lo, hi);
}

function subset(s: Samples, rows: number[]): Samples {
  const n = rows.length;
  const out: Samples = {
    def: s.def,
    n,
    t0: new Float64Array(n),
    t1: new Float64Array(n),
    v: new Float64Array(n),
    src: new Uint16Array(n),
    cat: new Uint16Array(n),
    values: s.values,
  };
  rows.forEach((i, k) => {
    out.t0[k] = s.t0[i]!;
    out.t1[k] = s.t1[i]!;
    out.v[k] = s.v[i]!;
    out.src[k] = s.src[i]!;
    out.cat[k] = s.cat[i]!;
  });
  return out;
}
