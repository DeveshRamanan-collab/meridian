/**
 * Rules about log entries that the store, the mock core, the engine and the Log view must agree
 * on, kept in one place so they cannot drift (NOTES S30). Plain TypeScript, no DOM.
 */
import type { LogEntry, TimeRange } from "./types";

/** PLAN.md 23.1: an entry whose recorded-at and refers-to times differ by more than this is retrospective. */
export const RETROSPECTIVE_AFTER_S = 2 * 3600;

/** "later": written more than two hours after the time it is about ended; "ahead": more than two hours before it began. */
export type LogTiming = "at_the_time" | "later" | "ahead";

export function logTiming(e: Pick<LogEntry, "recordedAt" | "refersTo">): LogTiming {
  if (e.recordedAt > e.refersTo.end + RETROSPECTIVE_AFTER_S) return "later";
  if (e.recordedAt < e.refersTo.start - RETROSPECTIVE_AFTER_S) return "ahead";
  return "at_the_time";
}

/** A77's toggle: analyses that exclude retrospective entries drop both "later" and "ahead". */
export function isRetrospective(e: Pick<LogEntry, "recordedAt" | "refersTo">): boolean {
  return logTiming(e) !== "at_the_time";
}

/**
 * Whether `logs.list` returns an entry for [start, end): its time overlaps the range, or it is
 * about a moment (start === end) that falls inside the range, the range's first second included.
 */
export function logInRange(e: Pick<LogEntry, "refersTo">, range: TimeRange): boolean {
  const { start, end } = e.refersTo;
  if (end === start) return start >= range.start && start < range.end;
  return end > range.start && start < range.end;
}
