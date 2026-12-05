/**
 * What Lab can read on a snapshot (A74; NOTES LC2): the columns with at least one value, the words
 * the grammar reads as each, and named sets of days ("gym days", "short nights", "weekends") with
 * the rule each stands for. A phrase is offered only when its columns are in the snapshot.
 */
import type { CohortFilter } from "../contracts/engine";
import type { LabColumn, LabPhrase } from "../contracts/lab";
import type { DayColumnInfo, IsoDate, MetricFamily } from "../contracts/types";
import type { EngineData } from "../engine/data";
import { isNightly } from "../engine/data";
import { isoDate } from "../util/tz";
import { columnKind, columnWords } from "./words";

const FAMILY_ORDER: MetricFamily[] = ["sleep", "heart", "breathing", "activity", "workouts", "body", "mobility", "environment", "nutrition", "mind", "logs", "reproductive", "other"];

/** The columns Lab offers: every column with a value in [first, last], coverage columns left out. */
export function labColumns(info: (DayColumnInfo | { id: string; label: string; unit: DayColumnInfo["unit"]; family?: MetricFamily })[], data: EngineData, first: number, last: number): LabColumn[] {
  const out: LabColumn[] = [];
  for (const c of info) {
    if (c.id.startsWith("cov.") || !data.has(c.id)) continue;
    const s = data.series(c.id);
    let days = 0;
    let a = -1;
    let b = -1;
    for (let d = first; d <= last; d++) {
      if (!Number.isFinite(s(d))) continue;
      days++;
      if (a < 0) a = d;
      b = d;
    }
    if (!days) continue;
    const family: MetricFamily = c.family ?? (c.id.startsWith("log.") ? "logs" : "other");
    out.push({
      id: c.id,
      label: c.label,
      unit: c.unit,
      family,
      timing: isNightly(c.id) ? "night" : "day",
      days,
      first: isoDate(a) as IsoDate,
      last: isoDate(b) as IsoDate,
      kind: columnKind(c.id, c.unit),
      words: columnWords(c.id, c.label),
    });
  }
  return out.sort((x, y) => FAMILY_ORDER.indexOf(x.family) - FAMILY_ORDER.indexOf(y.family) || x.label.localeCompare(y.label, "en"));
}

interface PhraseDef {
  words: string[];
  meaning: string;
  where: CohortFilter[];
  weekdays?: number[];
}

const PHRASES: PhraseDef[] = [
  {
    words: ["gym days", "gym", "gym sessions", "strength days", "strength training days", "strength training", "strength workouts", "lifting days", "lifting", "weights days", "weights", "weight training"],
    meaning: "days with a strength workout",
    where: [{ column: "workout.strength.min", op: ">", value: 0 }],
  },
  { words: ["cardio days", "cardio", "cardio workouts", "run days", "running days", "runs", "running"], meaning: "days with a cardio workout", where: [{ column: "workout.cardio.min", op: ">", value: 0 }] },
  { words: ["workout days", "workouts", "workout", "training days", "training", "exercise days", "days i worked out", "days i trained", "days with a workout"], meaning: "days with a workout", where: [{ column: "workout.count", op: ">", value: 0 }] },
  { words: ["rest days", "days off", "no workout days", "days without a workout", "days without workouts", "days i did not work out", "days i didnt work out"], meaning: "days without a workout", where: [{ column: "workout.count", op: "==", value: 0 }] },
  { words: ["short nights", "short sleep", "short sleeps", "bad nights", "little sleep"], meaning: "nights with under 6 h asleep", where: [{ column: "sleep.asleep", op: "<", value: 360 }] },
  { words: ["long nights", "long sleep", "long sleeps", "good nights", "lots of sleep"], meaning: "nights with 8 h or more asleep", where: [{ column: "sleep.asleep", op: ">=", value: 480 }] },
  { words: ["late nights", "late bedtimes", "late bedtime", "nights i went to bed late"], meaning: "nights with a bedtime after midnight", where: [{ column: "sleep.onset", op: ">", value: 1440 }] },
  { words: ["early nights", "early bedtimes", "early bedtime"], meaning: "nights with a bedtime before 10:30 pm", where: [{ column: "sleep.onset", op: "<", value: 1350 }] },
  { words: ["drinking days", "days i drank", "days with alcohol", "alcohol days", "drinking", "drinks", "nights out"], meaning: "days with alcohol logged", where: [{ column: "log.alcohol", op: ">", value: 0 }] },
  { words: ["sober days", "dry days", "days without alcohol", "no alcohol days"], meaning: "days you logged and logged no alcohol", where: [{ column: "log.alcohol", op: "==", value: 0 }] },
  { words: ["coffee days", "caffeine days", "days with coffee", "days with caffeine"], meaning: "days with caffeine logged", where: [{ column: "log.caffeine", op: ">", value: 0 }] },
  { words: ["active days", "high step days", "busy days", "big step days"], meaning: "days with 10,000 steps or more", where: [{ column: "steps", op: ">=", value: 10000 }] },
  { words: ["lazy days", "quiet days", "low step days", "sedentary days", "inactive days"], meaning: "days under 5,000 steps", where: [{ column: "steps", op: "<", value: 5000 }] },
  { words: ["weekends", "weekend", "weekend days", "saturdays and sundays"], meaning: "Saturdays and Sundays", where: [], weekdays: [5, 6] },
  { words: ["weekdays", "weekday", "work days", "workdays", "week days"], meaning: "Mondays to Fridays", where: [], weekdays: [0, 1, 2, 3, 4] },
  { words: ["mondays", "monday"], meaning: "Mondays", where: [], weekdays: [0] },
  { words: ["tuesdays", "tuesday"], meaning: "Tuesdays", where: [], weekdays: [1] },
  { words: ["wednesdays", "wednesday"], meaning: "Wednesdays", where: [], weekdays: [2] },
  { words: ["thursdays", "thursday"], meaning: "Thursdays", where: [], weekdays: [3] },
  { words: ["fridays", "friday"], meaning: "Fridays", where: [], weekdays: [4] },
  { words: ["saturdays", "saturday"], meaning: "Saturdays", where: [], weekdays: [5] },
  { words: ["sundays", "sunday"], meaning: "Sundays", where: [], weekdays: [6] },
];

/** The named sets of days whose columns the snapshot has. */
export function labPhrases(columns: Map<string, LabColumn>): LabPhrase[] {
  return PHRASES.filter((p) => p.where.every((f) => columns.has(f.column))).map((p) => ({
    words: [...p.words],
    meaning: p.meaning,
    where: p.where.map((f) => ({ ...f })),
    ...(p.weekdays ? { weekdays: [...p.weekdays] } : {}),
  }));
}
