/**
 * Source resolution for cumulative types (PLAN.md 16.7, A83).
 *
 * Each record's value is spread over the one-minute bins it spans, in proportion to the time it
 * overlaps each bin (a record with no duration puts its whole value in the minute it starts).
 * In each bin the highest-priority source with data wins and the others are dropped; the day's
 * total is the sum of the winning bins. Every bin keeps which sources were present and which one
 * won, so the duplicate-resolution inspector can replay any total.
 *
 * The work runs over windows of 65,536 minutes (about 45 days) with one dense lane per source,
 * so memory is bounded by the window, not the history, and nothing is sorted.
 */

import type { Samples } from "./samples";

/** The resolved one-minute series of a cumulative metric: only minutes with data are listed. */
export interface MinuteSeries {
  n: number;
  /** UTC minute index, `floor(t / 60)`, ascending. */
  minute: Int32Array;
  /** The winning source's value in this minute. */
  value: Float64Array;
  /** Source index of the winner. */
  winner: Uint16Array;
  /** Bit k set when `lanes[k]` had data in this minute. */
  present: Uint32Array;
  /** Source index of each lane, highest priority first (at most 32 lanes). */
  lanes: Uint16Array;
  /** Total the dropped sources would have added, over all minutes: what de-duplication removed. */
  dropped: number;
}

const W = 1 << 16;
const MAX_LANES = 32;

/** Resolves `s` into one-minute bins, `rank[sourceIndex]` giving each source's priority (0 wins). */
export function resolveCumulative(s: Samples, rank: ArrayLike<number>): MinuteSeries {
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
  if (s.n === 0 || L === 0) return { ...out.finish(), lanes, dropped };

  const acc = new Float64Array(W * L);
  const present = new Uint32Array(W);
  let next = 0; // next sample not yet started
  let carry: number[] = []; // samples that extend past the current window
  let w0 = Math.floor(s.t0[0]! / 60);

  while (next < s.n || carry.length > 0) {
    if (carry.length === 0) w0 = Math.max(w0, Math.floor(s.t0[next]! / 60));
    const wEnd = w0 + W;
    acc.fill(0);
    present.fill(0);
    const nextCarry: number[] = [];
    const add = (i: number) => {
      const t0 = s.t0[i]!;
      const t1 = s.t1[i]!;
      const v = s.v[i]!;
      const lane = sampleLane[i]!;
      const base = lane * W;
      const bit = 1 << lane;
      const m0 = Math.floor(t0 / 60);
      if (t1 <= t0) {
        if (m0 >= w0 && m0 < wEnd) {
          acc[base + m0 - w0] += v;
          present[m0 - w0] |= bit;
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
      }
      if (m1 > wEnd) nextCarry.push(i);
    };
    for (const i of carry) add(i);
    while (next < s.n && Math.floor(s.t0[next]! / 60) < wEnd) add(next++);
    for (let m = 0; m < W; m++) {
      const p = present[m]!;
      if (p === 0) continue;
      const lane = 31 - Math.clz32(p & -p);
      const value = acc[lane * W + m]!;
      for (let k = lane + 1; k < L; k++) if (p & (1 << k)) dropped += acc[k * W + m]!;
      out.push(w0 + m, value, lanes[lane]!, p);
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
 * priorities (A83). Returns the resolved total and each source's undeduplicated total.
 */
export function replayRange(
  s: Samples,
  rank: ArrayLike<number>,
  from: number,
  to: number,
): { total: number; bySource: Map<number, number>; winsBySource: Map<number, number> } {
  const bySource = new Map<number, number>();
  const sub = samplesOverlapping(s, from, to);
  const series = resolveCumulative(sub, rank);
  let total = 0;
  const winsBySource = new Map<number, number>();
  const m0 = Math.floor(from / 60);
  const m1 = Math.ceil(to / 60);
  for (let k = 0; k < series.n; k++) {
    const m = series.minute[k]!;
    if (m < m0 || m >= m1) continue;
    total += series.value[k]!;
    const w = series.winner[k]!;
    winsBySource.set(w, (winsBySource.get(w) ?? 0) + series.value[k]!);
  }
  for (let i = 0; i < sub.n; i++) {
    const t0 = sub.t0[i]!;
    const t1 = sub.t1[i]!;
    const v = sub.v[i]!;
    const part = t1 <= t0 ? (t0 >= from && t0 < to ? v : 0) : (v * Math.max(0, Math.min(t1, to) - Math.max(t0, from))) / (t1 - t0);
    bySource.set(sub.src[i]!, (bySource.get(sub.src[i]!) ?? 0) + part);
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
