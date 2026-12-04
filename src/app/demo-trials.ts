/**
 * Trials with a past, for the preview page (`demo.tsx`) and for tests. Not part of the app: the
 * built artifact never loads this file.
 *
 * The mock core's clock stands still, and a trial cannot be locked with a first day before
 * today, so on the mock alone a trial never has more than its first day behind it: no adherence
 * over weeks, no readout, nothing to combine. This file runs the same experiments service the
 * mock runs (`experimentsClient`), over the same mock core, on a clock it can move. A trial is
 * locked in the mock's past, lived through one day at a time (shown, an invented rating written
 * with `logs.add`, the day marked), and the clock is then set back to the mock's present. Every
 * number on screen afterwards is worked out by the experiments service from those entries.
 *
 * It is the one place outside the core that builds the experiments service. If the mock gains a
 * clock that can be moved, this file shrinks to `liveThrough`.
 */
import type { IsoDate, MeridianCore } from "@/contracts";
import type { Adherence, ConditionKey, Experiment, ProtocolInput } from "@/contracts/experiments";
import { createMockMeridian, type MockOptions } from "@/contracts/mock";
import { DEFAULT_NOW, DEFAULT_ZONE } from "@/contracts/mock/truth";
import { experimentsClient } from "@/experiments/client";
import { MemoryFs } from "@/store/fs";
import { dayStartUtc, isoDate, localDayOf } from "@/util/tz";

export interface TimeMachine {
  /** A mock core whose experiments read `clock`. */
  core: MeridianCore;
  clock: { now: number };
  /** Where the trials are kept, so a preview can show what a changed record looks like. */
  fs: MemoryFs;
  /** The mock's own present, where the clock is left after a trial has been lived through. */
  present: number;
  zone: string;
}

export function mockWithMovableTrials(opts: MockOptions = {}): TimeMachine {
  const present = opts.now ?? DEFAULT_NOW;
  const zone = opts.zone ?? DEFAULT_ZONE;
  const mock = createMockMeridian({ latencyMs: 0, ...opts });
  const clock = { now: present };
  const fs = new MemoryFs();
  const core: MeridianCore = { ...mock, experiments: experimentsClient({ core: () => core, fs, now: () => clock.now }) };
  return { core, clock, fs, present, zone };
}

export interface DayPlan {
  /** The rating to write on the day, or null to write none. Only used when the outcome is a rating. */
  rating: number | null;
  /** How the day is marked, or null to leave it unmarked. */
  adherence: Adherence | null;
}

export interface LivedTrial {
  /** The plan without its first day, which is set from `startedDaysAgo`. */
  protocol: Omit<ProtocolInput, "design"> & { design: Omit<ProtocolInput["design"], "start"> };
  /** How many days before the mock's present the trial began; 0 starts today, a negative number starts later. */
  startedDaysAgo: number;
  /** What happens on each day that has come: called in date order with the day's routine and its steps. */
  day(d: { index: number; date: IsoDate; condition: ConditionKey; steps: number }): DayPlan;
}

/** The hour of the local day at which a rating is written, and the trial's clock stands when a day is marked. */
const RATED_AT_HOUR = 13;

/**
 * Locks a trial in the past and lives through it up to the mock's present. Today itself is shown
 * but neither rated nor marked, so a running trial arrives with today still open.
 */
export async function liveThrough(m: TimeMachine, t: LivedTrial): Promise<Experiment> {
  const { core, clock, zone, present } = m;
  const today = localDayOf(zone, present);
  const first = today - t.startedDaysAgo;
  clock.now = Math.min(present, dayStartUtc(zone, first) + 6 * 3600);
  const locked = await core.experiments.lock({ ...t.protocol, design: { ...t.protocol.design, start: isoDate(first) } });
  const key = t.protocol.outcome.column.startsWith("log.") ? t.protocol.outcome.column.slice(4) : null;
  const last = Math.min(today, first + locked.assignments.length - 1);
  if (last >= first) {
    const table = await core.query.days({ from: isoDate(first), to: isoDate(last), columns: ["steps"] });
    const steps = table.columns.steps;
    for (const [index, a] of locked.assignments.entries()) {
      const day = first + index;
      if (day > last) break;
      const at = dayStartUtc(zone, day) + RATED_AT_HOUR * 3600;
      clock.now = Math.min(present, at + 600);
      await core.experiments.shown({ id: locked.id, date: a.date });
      if (day === today) break;
      const plan = t.day({ index, date: a.date, condition: a.condition, steps: steps?.[table.dates.indexOf(a.date)] ?? NaN });
      if (key && plan.rating !== null) await core.logs.add({ kind: "rating", key, value: plan.rating, refersTo: { start: at, end: at }, recordedAt: at + 120, lane: "app" });
      if (plan.adherence) await core.experiments.mark({ id: locked.id, date: a.date, adherence: plan.adherence });
    }
  }
  clock.now = present;
  return core.experiments.get(locked.id);
}

/**
 * Changes one line of a trial's record behind the core's back: a day marked "not done" becomes
 * "done" (or the other way round when there is none). Only for showing what the audit check says
 * then. Resolves false when the record has no mark to change.
 */
export async function tamperWithRecord(m: TimeMachine, id: string): Promise<boolean> {
  const path = `stores/experiments/${id}/audit.jsonl`;
  const bytes = await m.fs.readFile(path);
  if (!bytes) return false;
  const lines = new TextDecoder().decode(bytes).trimEnd().split("\n");
  let k = lines.findIndex((l) => l.includes('"not_done"'));
  const from = k >= 0 ? '"not_done"' : '"done"';
  if (k < 0) k = lines.findIndex((l) => l.includes('"adherence":"done"'));
  if (k < 0) return false;
  lines[k] = lines[k]!.replace(from, from === '"done"' ? '"not_done"' : '"done"');
  await m.fs.writeFile(path, new TextEncoder().encode(`${lines.join("\n")}\n`));
  return true;
}
