/**
 * Local days that follow the time zone you were in (PLAN.md 18 "Travel", X14; NOTES.md D5).
 *
 * Apple writes every date with the phone's offset at export time (NOTES.md E1), so the only
 * evidence of where you were is the `HKTimeZone` metadata on sleep, workouts and a few other
 * records. Health's own daily totals use the zone the phone was in that day; measured on a real
 * export, almost every day whose active energy disagreed with Apple's daily summary by more than
 * 1% was a day abroad. So days follow a zone timeline:
 *
 * - Observations (instant, zone) are grouped into runs of the same zone. Between two runs of
 *   different zones the switch is placed halfway between the last observation of the first and
 *   the first observation of the second. Before the first observation and wherever nothing is
 *   known, the home (display) zone applies.
 * - After the last observation, the export itself is evidence: its date carries the phone's
 *   offset at export time. When that offset is the last run's offset at that instant (and not
 *   the home zone's), you were still there, so the last run continues to the end of the data
 *   instead of switching back home after its last observation.
 * - Each local day takes one zone: the zone in force at noon of that day in the home zone. Day d
 *   starts at midnight of day d in its own zone, so a day of travel west is longer than 24 hours
 *   and a day of travel east shorter, as on the phone, and day numbers never go backwards.
 *
 * With no observations, or with every observation in the home zone, this is exactly the home
 * zone's calendar, including its daylight-saving days.
 */

import { dayStartUtc, isValidZone, offsetAt } from "../util/tz";

export interface ZoneObservation {
  start: number;
  end: number;
  zone: string;
}

export interface ZoneSegment {
  from: number;
  to: number;
  zone: string;
  observations: number;
}

/**
 * Zone segments from observations; times outside every segment use the home zone. `end` is the
 * export's time and the phone's offset then (minutes east of UTC; NaN when unknown).
 */
export function zoneSegments(home: string, observations: ZoneObservation[], end?: { at: number; offsetMinutes: number }): ZoneSegment[] {
  const obs = observations.filter((o) => o.zone && isValidZone(o.zone)).sort((a, b) => a.start - b.start);
  const runs: { zone: string; first: number; last: number; n: number }[] = [];
  for (const o of obs) {
    const r = runs[runs.length - 1];
    if (r && r.zone === o.zone) {
      r.last = Math.max(r.last, o.end);
      r.n++;
    } else runs.push({ zone: o.zone, first: o.start, last: o.end, n: 1 });
  }
  const segs: ZoneSegment[] = [];
  for (let k = 0; k < runs.length; k++) {
    const r = runs[k]!;
    const prev = runs[k - 1];
    const next = runs[k + 1];
    const from = prev ? (prev.last + r.first) / 2 : -Infinity;
    const to = next ? (r.last + next.first) / 2 : Infinity;
    const last = segs[segs.length - 1];
    if (last && last.zone === r.zone) {
      last.to = to;
      last.observations += r.n;
    } else segs.push({ from, to, zone: r.zone, observations: r.n });
  }
  // The open ends belong to the home zone unless the run is the home zone itself, or the export
  // shows you were still in the last run's zone when you exported.
  const stillThere = (zone: string) => {
    if (!end || !Number.isFinite(end.at) || !Number.isFinite(end.offsetMinutes)) return false;
    const there = offsetAt(zone, end.at) / 60;
    return there === end.offsetMinutes && there !== offsetAt(home, end.at) / 60;
  };
  return segs.map((s, k) => ({
    ...s,
    from: k === 0 && s.zone !== home ? Math.max(s.from, firstStart(obs, s.zone)) : s.from,
    to: k === segs.length - 1 && s.zone !== home && !stillThere(s.zone) ? Math.min(s.to, lastEnd(obs, s.zone)) : s.to,
  }));
}

function firstStart(obs: ZoneObservation[], zone: string): number {
  for (const o of obs) if (o.zone === zone) return o.start;
  return -Infinity;
}

function lastEnd(obs: ZoneObservation[], zone: string): number {
  let t = Infinity;
  for (const o of obs) if (o.zone === zone) t = o.end;
  return t;
}

/** Local days, wall-clock times and offsets under a zone timeline. */
export class DayClock {
  private readonly starts = new Map<number, number>();
  private readonly zones = new Map<number, string>();
  private segIndex = 0;
  private lastDay = NaN;

  constructor(
    readonly home: string,
    readonly segments: ZoneSegment[] = [],
  ) {}

  /** True when every day uses the home zone. */
  get isHomeOnly(): boolean {
    return this.segments.every((s) => s.zone === this.home);
  }

  /** The zone in force at instant `t`. */
  zoneAt(t: number): string {
    const segs = this.segments;
    if (segs.length === 0) return this.home;
    let k = this.segIndex;
    if (k >= segs.length || t < segs[k]!.from) k = 0;
    while (k < segs.length && t >= segs[k]!.to) k++;
    this.segIndex = Math.min(k, segs.length - 1);
    const s = segs[k];
    return s && t >= s.from && t < s.to ? s.zone : this.home;
  }

  /** The zone that defines local day `d`. */
  zoneOfDay(d: number): string {
    let z = this.zones.get(d);
    if (z === undefined) {
      z = this.segments.length === 0 ? this.home : this.zoneAt(dayStartUtc(this.home, d) + 43200);
      this.zones.set(d, z);
    }
    return z;
  }

  /** The instant local day `d` starts. */
  dayStart(d: number): number {
    let s = this.starts.get(d);
    if (s === undefined) {
      s = dayStartUtc(this.zoneOfDay(d), d);
      this.starts.set(d, s);
    }
    return s;
  }

  dayLength(d: number): number {
    return this.dayStart(d + 1) - this.dayStart(d);
  }

  /** The local day containing `t`. */
  day(t: number): number {
    let d = this.lastDay;
    if (!(d === d) || t < this.dayStart(d) - 86400 * 2 || t >= this.dayStart(d + 1) + 86400 * 2) {
      d = Math.floor((t + offsetAt(this.zoneAt(t), t)) / 86400);
    }
    while (t < this.dayStart(d)) d--;
    while (t >= this.dayStart(d + 1)) d++;
    this.lastDay = d;
    return d;
  }

  /** Seconds east of UTC at `t` in the zone in force then. */
  offset(t: number): number {
    return offsetAt(this.zoneAt(t), t);
  }

  /** Wall-clock seconds since the midnight that starts `t`'s local day (may exceed 86,400 on a long travel day). */
  secondOfDay(t: number): number {
    const d = this.day(t);
    return t + offsetAt(this.zoneOfDay(d), t) - d * 86400;
  }
}
