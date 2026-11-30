/**
 * The patterns planted in the simulated person's data. Every date is fixed relative to the
 * mock's "now" (they do not depend on the seed; the seed only changes the noise), so tests
 * and screens can assert them. `MOCK_TRUTH` is the truth for the default options.
 */
import type { IsoDate, IsoWeek } from "../types";
import { dayStartUtc, isoDate, isoWeekOf, localDayOf, transitionsBetween, weekStartOf } from "../../util/tz";
import { isoWeekLabel } from "./util";

export const DEFAULT_NOW = Date.UTC(2026, 10, 30, 3, 0, 0) / 1000; // 2026-11-30T03:00:00Z
export const DEFAULT_ZONE = "Australia/Sydney";
export const DEFAULT_SEED = 20261130;
export const TRAVEL_ZONE = "Australia/Perth";
/** Days of history before today's local date: the first day is 23 May 2025 for the default now. */
export const HISTORY_DAYS = 556;

export interface MockTruth {
  zone: string;
  now: number;
  /** First local day with data (data starts at 10:00 that day) and the local day of `now`. */
  firstDate: IsoDate;
  lastDate: IsoDate;
  /** The last complete week, which the Week screen opens on. */
  latestWeek: IsoWeek;
  /** Resting heart rate steps down on this date (a gradual three-day ramp starts here). */
  restingHrChange: { date: IsoDate; week: IsoWeek; metric: "hr.resting"; before: number; after: number };
  /** Afternoon fog rises after short nights; these dates are short, well-recorded nights followed by low fog. */
  shortSleepFog: { driver: "sleep.asleep"; outcome: "log.fog"; shortBelowMin: number; counterexamples: IsoDate[] };
  /** An evening alcohol tag lowers the next night's HRV (column hrv.night). */
  alcoholHrv: { tag: "alcohol"; outcome: "hrv.night"; effectMs: number };
  /** Nights (wake dates) when the watch stopped recording part-way through. */
  thinNights: IsoDate[];
  /** A week in which only three of seven nights were recorded well. */
  thinWeek: IsoWeek;
  /** Days with no watch data at all (watch away for repair); phone and apps keep recording. */
  watchOffGap: { from: IsoDate; to: IsoDate; days: IsoDate[] };
  /** A week in which no weekly fact crosses its meaningful-change threshold. */
  quietWeek: IsoWeek;
  /** Consecutive nights (wake dates) with sleep onset after 01:00. */
  lateNightStreak: { from: IsoDate; to: IsoDate; week: IsoWeek };
  /** Three nights in Perth: records carry a UTC+08:00 offset and a travel event. */
  travel: { zone: string; departure: IsoDate; returnDate: IsoDate; nights: IsoDate[] };
  /**
   * A night with two sleeps: a short one starting just after midnight (00:20, 75 minutes) and the
   * main one from about 03:05. Under the real core's rules the short one is not a nap (naps start
   * between 09:00 and 20:00) but split sleep: `ev:sleep:<date>:split`, counted in that night's totals.
   */
  splitSleep: IsoDate;
  /** Days of 23 and 25 hours in the display zone inside the history. */
  dstDays: { date: IsoDate; hours: 23 | 25 }[];
  /** In the import staged for review: a revised historical night and a possible removal. */
  staged: { revisedNight: IsoDate; possibleRemoval: IsoDate };
  ecg: IsoDate;
  highHeartRateNotification: IsoDate;
}

/** Day numbers behind the truth, used by the generator. */
export interface TruthDays {
  first: number;
  today: number;
  monday: number; // Monday of today's week
  rhrChange: number;
  counterexamples: number[];
  thinNights: number[];
  gap: number[];
  quietMonday: number;
  lateStreak: number[];
  travelNights: number[];
  departure: number;
  splitSleep: number;
  revisedNight: number;
  removal: number;
  ecg: number;
  hrNotification: number;
}

export function truthDays(now: number, zone: string): TruthDays {
  const today = localDayOf(zone, now);
  const M = weekStartOf(today);
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  return {
    first: today - HISTORY_DAYS,
    today,
    monday: M,
    rhrChange: M - 70,
    counterexamples: [M - 105, M - 63, M - 20],
    thinNights: [M - 260, M - 190, M - 150, M - 98, M - 56, M - 28, M - 27, M - 25, M - 24, M - 1],
    gap: range(M - 49, M - 45),
    quietMonday: M - 14,
    lateStreak: range(M - 6, M - 2),
    travelNights: range(M - 87, M - 85),
    departure: M - 88,
    splitSleep: M - 40,
    revisedNight: M - 34,
    removal: M - 27,
    ecg: M - 180,
    hrNotification: M - 140,
  };
}

function weekOf(day: number): IsoWeek {
  const w = isoWeekOf(day);
  return isoWeekLabel(w.isoYear, w.week);
}

export function mockTruth(opts: { now?: number; zone?: string } = {}): MockTruth {
  const now = opts.now ?? DEFAULT_NOW;
  const zone = opts.zone ?? DEFAULT_ZONE;
  const t = truthDays(now, zone);
  const dst: { date: IsoDate; hours: 23 | 25 }[] = [];
  for (const tr of transitionsBetween(zone, dayStartUtc(zone, t.first), now)) {
    const day = localDayOf(zone, tr.at);
    dst.push({ date: isoDate(day), hours: tr.after > tr.before ? 23 : 25 });
  }
  return {
    zone,
    now,
    firstDate: isoDate(t.first),
    lastDate: isoDate(t.today),
    latestWeek: weekOf(t.monday - 7),
    restingHrChange: { date: isoDate(t.rhrChange), week: weekOf(t.rhrChange), metric: "hr.resting", before: 58.3, after: 54.2 },
    shortSleepFog: { driver: "sleep.asleep", outcome: "log.fog", shortBelowMin: 390, counterexamples: t.counterexamples.map(isoDate) },
    alcoholHrv: { tag: "alcohol", outcome: "hrv.night", effectMs: -12 },
    thinNights: t.thinNights.map(isoDate),
    thinWeek: weekOf(t.monday - 28),
    watchOffGap: { from: isoDate(t.gap[0]!), to: isoDate(t.gap[t.gap.length - 1]!), days: t.gap.map(isoDate) },
    quietWeek: weekOf(t.quietMonday),
    lateNightStreak: { from: isoDate(t.lateStreak[0]!), to: isoDate(t.lateStreak[t.lateStreak.length - 1]!), week: weekOf(t.lateStreak[0]!) },
    travel: { zone: TRAVEL_ZONE, departure: isoDate(t.departure), returnDate: isoDate(t.travelNights[t.travelNights.length - 1]!), nights: t.travelNights.map(isoDate) },
    splitSleep: isoDate(t.splitSleep),
    dstDays: dst,
    staged: { revisedNight: isoDate(t.revisedNight), possibleRemoval: isoDate(t.removal) },
    ecg: isoDate(t.ecg),
    highHeartRateNotification: isoDate(t.hrNotification),
  };
}

export const MOCK_TRUTH: MockTruth = mockTruth();
