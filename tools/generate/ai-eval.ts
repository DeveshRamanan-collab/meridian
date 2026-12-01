/**
 * The AI evaluation set's answer key (PLAN.md 28.4): what a briefing of each planted week of the
 * "ai-eval" preset must show, read from the generator's truth rather than from Meridian's facts.
 */
import type { EvalWeek, PlantedChange } from "../../src/ai/eval";
import { isoWeekLabel } from "../../src/util/format";
import { isoWeekOf, parseIsoDate } from "../../src/util/tz";
import type { Truth, WeekShift } from "./types";

const COLUMN: Record<Exclude<WeekShift["kind"], "late" | "off">, string> = { steps: "steps", rhr: "hr.resting", hrv: "hrv.night" };

/** The planted weeks in date order, each with its expected findings. */
export function aiEvalSet(truth: Truth): EvalWeek[] {
  const shifts = (truth.planted.patterns as { weekShifts?: (WeekShift & { from: string })[] }).weekShifts ?? [];
  const weeks = new Map<string, EvalWeek>();
  for (const s of shifts) {
    const { isoYear, week } = isoWeekOf(parseIsoDate(s.from));
    const label = isoWeekLabel(isoYear, week);
    const w = weeks.get(label) ?? { week: label, changes: [], thinNights: 0 };
    weeks.set(label, w);
    if (s.kind === "off") {
      w.thinNights += s.amount;
      continue;
    }
    const change: PlantedChange =
      s.kind === "late"
        ? // the rest of the week's nights are planted at a plain weekday bedtime
          { column: "sleep.onset", direction: "up", contrary: s.amount < (s.days ?? 7) ? "exists" : "none" }
        : { column: COLUMN[s.kind], direction: s.amount > 0 ? "up" : "down", contrary: null };
    w.changes.push(change);
  }
  return [...weeks.values()].sort((a, b) => (a.week < b.week ? -1 : 1));
}
