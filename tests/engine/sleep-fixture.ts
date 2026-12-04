/**
 * Hand-made nights for the sleep method tests: sessions built from wall-clock intervals in
 * Sydney, a day frame whose sleep columns agree with them, and a derived preset with its real
 * sessions. Invented values only.
 */
import type { IsoDate, SleepSession, SleepStage } from "@/contracts/types";
import { DEFAULT_DERIVE_SETTINGS, deriveSnapshot } from "@/derive/derive";
import { sleepSessions as querySessions } from "@/derive/query";
import { sourceIdFor } from "@/derive/sources";
import { addLogColumns, frameFromDayTable, type DayFrame, type FrameColumnInfo, type FrameLog } from "@/engine/frame";
import { MemoryFs } from "@/store/fs";
import { importArchive } from "@/store/importer";
import { Vault } from "@/store/vault";
import { civilFromDays, isoDate, localToUtc, parseIsoDate } from "@/util/tz";
import { preset, renderToBytes } from "../../tools/generate/index";
import { World } from "../../tools/generate/world";

export const ZONE = "Australia/Sydney";

/** The instant Sydney's wall clock reads `minute` minutes after the midnight starting local day `day` (minute may be negative or past 1440). */
export function at(day: number, minute: number): number {
  const extra = Math.floor(minute / 1440);
  const m = minute - extra * 1440;
  const c = civilFromDays(day + extra);
  return localToUtc(ZONE, c.year, c.month, c.day, Math.floor(m / 60), m % 60);
}

/** "23:30" → minutes from the evening's midnight (1410); times before noon belong to the morning after (07:00 → 1860). */
export function eve(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const min = h * 60 + m;
  return min < 12 * 60 ? min + 1440 : min;
}

/** A main session ending on wake date `date`, from intervals given as [from, to, stage] wall-clock strings. */
export function session(date: IsoDate, parts: [string, string, SleepStage][], kind: SleepSession["kind"] = "main"): SleepSession {
  const day = parseIsoDate(date);
  const intervals = parts.map(([a, b, stage]) => ({ start: at(day - 1, eve(a)), end: at(day - 1, eve(b)), stage, source: "src:watch" }));
  const start = Math.min(...intervals.map((i) => i.start));
  const end = Math.max(...intervals.map((i) => i.end));
  const asleep = intervals.filter((i) => i.stage !== "awake" && i.stage !== "in_bed");
  const minutes = (xs: { start: number; end: number }[]) => xs.reduce((s, i) => s + (i.end - i.start) / 60, 0);
  const onset = Math.min(...asleep.map((i) => i.start));
  const wake = Math.max(...asleep.map((i) => i.end));
  const clock = (t: number) => (t - at(day - 1, 0)) / 60;
  return {
    id: `ev:sleep:${date}`,
    date,
    kind,
    start,
    end,
    inBedMin: (end - start) / 60,
    asleepMin: minutes(asleep),
    stagesMin: {},
    awakenings: intervals.filter((i) => i.stage === "awake").length,
    wasoMin: minutes(intervals.filter((i) => i.stage === "awake")),
    efficiency: minutes(asleep) / ((end - start) / 60),
    onsetClock: clock(onset),
    wakeClock: clock(wake),
    primarySource: "src:watch",
    intervals,
  };
}

const INFO: Record<string, FrameColumnInfo> = {
  "sleep.inbed": { label: "Time in bed", unit: "min", maturity: "device_estimate" },
  "sleep.asleep": { label: "Time asleep", unit: "min", maturity: "device_estimate" },
  "sleep.awake": { label: "Awake in bed", unit: "min", maturity: "device_estimate" },
  "sleep.onset": { label: "Sleep onset", unit: "clock", maturity: "device_estimate" },
  "sleep.wake": { label: "Wake time", unit: "clock", maturity: "device_estimate" },
  "sleep.midpoint": { label: "Sleep midpoint", unit: "clock", maturity: "calculated" },
  "sleep.awakenings": { label: "Awakenings", unit: "count", maturity: "calculated" },
  "sleep.waso": { label: "Awake after sleep onset", unit: "min", maturity: "calculated" },
  "cov.sleep": { label: "Sleep recorded", unit: "none", maturity: "calculated" },
  "hr.resting": { label: "Resting heart rate", unit: "count/min", maturity: "device_estimate" },
  "hrv.night": { label: "Overnight HRV (median)", unit: "ms", maturity: "device_estimate" },
  "resp.night": { label: "Overnight respiratory rate", unit: "count/min", maturity: "device_estimate" },
  "temp.wrist": { label: "Sleeping wrist temperature", unit: "degC", maturity: "device_estimate" },
  "workout.min": { label: "Workout minutes", unit: "min", maturity: "recorded_event" },
};

/** A frame of `n` days from `first`, with the named columns (NaN where `f` gives NaN or nothing). */
export function frameOf(first: number, n: number, cols: Record<string, (day: number) => number>, logs: FrameLog[] = []): DayFrame {
  const dates: string[] = [];
  for (let i = 0; i < n; i++) dates.push(isoDate(first + i));
  const columns: Record<string, Float64Array> = {};
  const info: Record<string, FrameColumnInfo> = {};
  for (const [id, f] of Object.entries(cols)) {
    const c = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = f(first + i);
      c[i] = typeof v === "number" ? v : NaN;
    }
    columns[id] = c;
    info[id] = INFO[id] ?? { label: id, unit: "none", maturity: "calculated" };
  }
  const frame: DayFrame = { firstDay: first, dates, columns, info };
  return logs.length ? addLogColumns(frame, logs, ZONE) : frame;
}

/** The sleep columns of a frame, from sessions (main and split only, by wake date), the way derive writes them. */
export function sleepColumns(sessions: SleepSession[]): Record<string, (day: number) => number> {
  const by = new Map<number, SleepSession[]>();
  for (const s of sessions) {
    if (s.kind === "nap") continue;
    const d = parseIsoDate(s.date);
    by.set(d, [...(by.get(d) ?? []), s]);
  }
  const sum = (f: (s: SleepSession) => number) => (day: number) => (by.has(day) ? by.get(day)!.reduce((t, s) => t + f(s), 0) : NaN);
  const main = (f: (s: SleepSession) => number | null) => (day: number) => {
    const m = by.get(day)?.find((s) => s.kind === "main");
    return m ? (f(m) ?? NaN) : NaN;
  };
  return {
    "sleep.inbed": sum((s) => s.inBedMin ?? 0),
    "sleep.asleep": sum((s) => s.asleepMin ?? 0),
    "sleep.awake": sum((s) => s.wasoMin ?? 0),
    "sleep.awakenings": sum((s) => s.awakenings),
    "sleep.waso": sum((s) => s.wasoMin ?? 0),
    "sleep.onset": main((s) => s.onsetClock),
    "sleep.wake": main((s) => s.wakeClock),
    "sleep.midpoint": main((s) => (s.onsetClock === null || s.wakeClock === null ? null : (s.onsetClock + s.wakeClock) / 2)),
    "cov.sleep": (day) => (by.has(day) ? 1 : NaN),
  };
}

/** A synthetic preset imported and derived as the app does, with its frame and every sleep session. */
export async function presetNights(name: string): Promise<{ frame: DayFrame; sessions: SleepSession[]; lastDay: IsoDate }> {
  const p = preset(name, 1);
  const { bytes, truth } = renderToBytes(new World(p.options), p.snapshots, 0, { format: "zip" });
  const vault = await Vault.open(new MemoryFs());
  const receipt = await importArchive(vault, {
    source: { size: bytes.length, read: async (o: number, l: number) => bytes.subarray(o, Math.min(bytes.length, o + l)) },
    name: "export.zip",
    importedAt: 1_800_000_000,
  });
  const derived = await deriveSnapshot(vault, receipt.snapshot!, { ...DEFAULT_DERIVE_SETTINGS, sourcePriority: truth.sourcePriority.map((n) => sourceIdFor(n)) });
  const frame = frameFromDayTable(derived.days);
  const sessions = querySessions(derived, { from: "0000-01-01", to: "9999-12-31", includeNaps: true });
  return { frame, sessions, lastDay: frame.dates[frame.dates.length - 2]! };
}
