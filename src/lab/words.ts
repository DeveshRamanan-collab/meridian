/**
 * Lab's words (NOTES LC2): what the grammar reads as each column, sets of days in words, values as
 * the screens write them (times on the 12-hour clock) and values as a person types them ("8 pm",
 * "6 h 30", "65 kg"). Plain functions, no data: the same text always reads the same way.
 */
import type { CohortFilter } from "../contracts/engine";
import type { CanonicalUnit } from "../contracts/types";
import { isNightly } from "../engine/data";
import { formatAmount, formatDelta, formatValue } from "../engine/format";
import { formatClock, groupThousands, lowerLabel, monthName, weekdayName } from "../util/format";
import { civilFromDays, daysFromCivil, isoDate } from "../util/tz";

// ───────────────────────────────────────────────────────────── columns in words

/** Words the grammar reads as a column, beyond its own label. Longer phrases win over shorter ones. */
const COLUMN_WORDS: Record<string, string[]> = {
  "sleep.asleep": ["sleep", "time asleep", "hours of sleep", "sleep duration", "how long i slept", "how much i slept", "total sleep"],
  "sleep.inbed": ["time in bed", "in bed"],
  "sleep.deep": ["deep sleep", "deep"],
  "sleep.rem": ["rem sleep", "rem"],
  "sleep.core": ["core sleep", "light sleep"],
  "sleep.awake": ["time awake", "awake time", "awake at night"],
  "sleep.onset": ["bedtime", "bed time", "fell asleep", "time i fell asleep", "sleep onset", "went to sleep", "sleep time"],
  "sleep.wake": ["wake time", "wake up time", "woke up", "wake up", "waking time"],
  "sleep.efficiency": ["sleep efficiency", "efficiency"],
  "hrv.night": ["hrv", "heart rate variability", "overnight hrv", "night hrv", "nightly hrv"],
  "hrv.sdnn": ["daytime hrv", "hrv sdnn", "sdnn"],
  "hr.resting": ["resting heart rate", "resting hr", "rhr", "resting pulse"],
  hr: ["heart rate", "average heart rate", "pulse"],
  "hr.sleep": ["sleeping heart rate", "heart rate during sleep", "heart rate asleep", "overnight heart rate"],
  "hr.walking": ["walking heart rate"],
  "hr.min": ["lowest heart rate", "minimum heart rate"],
  "hr.max": ["highest heart rate", "maximum heart rate", "max heart rate"],
  resp: ["respiratory rate", "breathing rate"],
  "resp.night": ["overnight breathing rate", "breathing rate during sleep", "sleeping respiratory rate"],
  steps: ["steps", "step count", "walking"],
  "steps.nonworkout": ["steps outside workouts", "everyday steps"],
  distance: ["distance", "walking distance", "running distance"],
  flights: ["flights", "flights climbed", "stairs"],
  "energy.active": ["active energy", "active calories", "calories burned", "move calories"],
  "energy.basal": ["resting energy", "resting calories", "basal energy"],
  "exercise.min": ["exercise minutes", "exercise time", "exercise"],
  "stand.min": ["stand minutes", "standing time"],
  "stand.hours": ["stand hours"],
  "daylight.min": ["daylight", "time in daylight", "sunlight", "time outside", "outdoors"],
  water: ["water", "water intake", "hydration"],
  "mindful.min": ["mindful minutes", "mindfulness", "meditation"],
  weight: ["weight", "body weight", "bodyweight"],
  bodyfat: ["body fat", "body fat percentage"],
  "temp.wrist": ["wrist temperature", "temperature", "skin temperature"],
  "walk.speed": ["walking speed"],
  "audio.env": ["noise", "environmental noise", "sound levels"],
  "workout.count": ["workouts", "number of workouts"],
  "workout.min": ["workout minutes", "workout time", "training time", "minutes of training"],
  "workout.kcal": ["workout calories", "workout energy"],
  "workout.strength.min": ["strength minutes", "strength training time", "lifting time", "gym time"],
  "workout.cardio.min": ["cardio minutes", "cardio time"],
  "workout.end": ["workout end time", "when my workout ended"],
  "workout.strength.end": ["gym end time", "when my gym session ended", "strength workout end time"],
  "log.alcohol": ["alcohol", "drinks", "drinking", "booze", "wine", "beer"],
  "log.caffeine": ["caffeine", "coffee", "coffees", "cups of coffee"],
  "log.fog": ["fog", "brain fog", "afternoon fog"],
  "log.energy": ["energy", "energy level", "energy rating"],
  "log.mood": ["mood"],
  "log.focus": ["focus"],
  "log.soreness": ["soreness", "sore"],
  "log.stress": ["stress"],
};

/** The words for a column: its own label, the built-in words, and for a log column its key. */
export function columnWords(id: string, label: string): string[] {
  const out = new Set<string>();
  const add = (w: string) => {
    const t = normalise(w);
    if (t) out.add(t);
  };
  add(label.replace(/\s*\([^)]*\)\s*$/, ""));
  for (const w of COLUMN_WORDS[id] ?? []) add(w);
  if (id.startsWith("log.")) add(id.slice(4).replace(/[-_]/g, " "));
  return [...out];
}

/** Lower case, words separated by single spaces, apostrophes dropped, other punctuation a space (":" kept for times). */
export function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9:.%\s-]/g, " ")
    .replace(/(?<![0-9])[.-]|[.-](?![0-9])/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function columnKind(id: string, unit: CanonicalUnit): "tag" | "rating" | "measure" {
  if (!id.startsWith("log.")) return "measure";
  return unit === "score" ? "rating" : "tag";
}

/** True for columns counted as done or not on a day (a log tag, workouts of a kind). */
export function isEventColumn(id: string, unit: CanonicalUnit): boolean {
  return columnKind(id, unit) === "tag" || id === "workout.count" || id === "workout.min" || id === "workout.strength.min" || id === "workout.cardio.min";
}

// ───────────────────────────────────────────────────────────── values as the screens write them

/** A value: times of day on the 12-hour clock, amounts as the engine writes them. */
export function labValue(col: string, unit: CanonicalUnit, v: number): string {
  if (!Number.isFinite(v)) return "no value";
  if (unit === "clock") return formatClock(v);
  if (col === "steps" || col === "steps.nonworkout") return `${groupThousands(v)} steps`;
  if (unit === "mL") return `${groupThousands(v)} mL`;
  return formatValue(col, unit, v);
}

export function labDelta(col: string, unit: CanonicalUnit, d: number): string {
  if (col === "steps" || col === "steps.nonworkout") return `${d < 0 ? "−" : d > 0 ? "+" : ""}${groupThousands(Math.abs(d))} steps`;
  return formatDelta(col, unit, d);
}

export function labAmount(col: string, unit: CanonicalUnit, d: number): string {
  if (col === "steps" || col === "steps.nonworkout") return `${groupThousands(Math.abs(d))} steps`;
  return formatAmount(col, unit, d);
}

/** "8 Jun", or "8 Jun 2025" when not in `year`. */
export function labDate(day: number, year?: number): string {
  const c = civilFromDays(day);
  return c.year === year ? `${c.day} ${monthName(c.month)}` : `${c.day} ${monthName(c.month)} ${c.year}`;
}

export function windowWords(from: number, to: number): string {
  const y = civilFromDays(to).year;
  return `${labDate(from, civilFromDays(from).year === y ? y : undefined)} to ${labDate(to)}`;
}

export function weekdaysWords(days: number[]): string {
  const s = [...new Set(days)].sort((a, b) => a - b);
  if (s.length === 7) return "every day of the week";
  if (s.length === 2 && s[0] === 5 && s[1] === 6) return "Saturdays and Sundays";
  if (s.length === 5 && s.every((d, i) => d === i)) return "Mondays to Fridays";
  const names = s.map((d) => `${weekdayName(d)}s`);
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

const OP_WORDS: Record<CohortFilter["op"], string> = { "<": "under", "<=": "at most", ">": "over", ">=": "at least", "==": "exactly", "!=": "not", present: "recorded", missing: "not recorded" };
const CLOCK_OP_WORDS: Partial<Record<CohortFilter["op"], string>> = { "<": "before", "<=": "at or before", ">": "after", ">=": "at or after" };

/** A rule in words: "a strength workout", "a strength workout that ended after 8:00 pm", "time asleep under 6 h", "alcohol logged". */
export function ruleWords(f: CohortFilter, label: string, unit: CanonicalUnit): string {
  const l = lowerLabel(label.replace(/\s*\([^)]*\)\s*$/, ""));
  const v = f.value as number;
  if (f.op === "present") return `${l} recorded`;
  if (f.op === "missing") return `no ${l} recorded`;
  const zeroSplit = v === 0 && (f.op === ">" || f.op === "==" || f.op === "<=");
  const yes = f.op === ">";
  if (zeroSplit && f.column === "workout.strength.min") return yes ? "a strength workout" : "no strength workout";
  if (zeroSplit && f.column === "workout.cardio.min") return yes ? "a cardio workout" : "no cardio workout";
  if (zeroSplit && (f.column === "workout.count" || f.column === "workout.min")) return yes ? "a workout" : "no workout";
  if (zeroSplit && columnKind(f.column, unit) === "tag") return yes ? `${l} logged` : `no ${l} logged`;
  if (unit === "clock") {
    const what = f.column === "workout.strength.end" ? "a strength workout that ended" : f.column === "workout.end" ? "a workout that ended" : l;
    return `${what} ${CLOCK_OP_WORDS[f.op] ?? OP_WORDS[f.op]} ${formatClock(v)}`;
  }
  return `${l} ${OP_WORDS[f.op]} ${labValue(f.column, unit, v)}`;
}

const NAMES = /\b(mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)\b/g;

/** A label as it reads mid-sentence, weekday and month names kept capitalised: "late gym days", "Mondays", "since 1 Sep". */
export function lowerName(label: string): string {
  return lowerLabel(label).replace(NAMES, (w) => w[0]!.toUpperCase() + w.slice(1));
}

/**
 * When a measure is read for a group's day, before the group's name: "the night after", "on",
 * "the day after". After a set of nights (the night is that morning's row) a day's measure read the
 * same day is "after" them.
 */
export function readWhen(column: string, offset: number, afterNights = false): string {
  if (isNightly(column)) {
    // a night's measure beside nights: the same night, or nights later
    if (afterNights) return offset === 0 ? "on" : offset === 1 ? "the night after" : `${offset} nights after`;
    return offsetPhrase(column, offset);
  }
  // a day's measure beside nights: the night ended into that day's morning
  if (afterNights) return offset === 0 ? "after" : `${offset + 1} days after`;
  if (offset === 0) return "on";
  return offset === 1 ? "the day after" : `${offset} days after`;
}

/** "45 to 50 ms" when both ends share a unit, else "7 h 02 min to 7 h 27 min". */
export function rangeText(lo: string, hi: string): string {
  const a = /^([−+]?[\d.,]+) ([A-Za-z%°/]+(?: a minute)?)$/.exec(lo);
  const b = /^([−+]?[\d.,]+) ([A-Za-z%°/]+(?: a minute)?)$/.exec(hi);
  if (a && b && a[2] === b[2]) return `${a[1]} to ${hi}`;
  return `${lo} to ${hi}`;
}

/** A signed number with a true minus sign: "−0.50", "0.31". */
export function signedNum(x: number, digits = 2): string {
  const v = x.toFixed(digits);
  return /^-0(\.0+)?$/.test(v) ? v.slice(1) : v.replace("-", "−");
}

/**
 * When a measure is read for each of a group's days: "the night after", "the next day", "the same
 * day"; with `nights` (a group made of nights) "the same night", "the next night", "the day after".
 */
export function offsetPhrase(column: string, offset: number, nights = false): string {
  if (isNightly(column)) {
    if (nights) return offset === 0 ? "the same night" : offset === 1 ? "the next night" : `${offset} nights later`;
    return offset === 0 ? "the night before" : offset === 1 ? "the night after" : `the night ${offset} days after`;
  }
  if (nights) return offset === 0 ? "the day after" : `${offset + 1} days after`;
  return offset === 0 ? "the same day" : offset === 1 ? "the next day" : `${offset} days later`;
}

// ───────────────────────────────────────────────────────────── values as a person types them

export type ReadResult = { ok: true; value: number } | { ok: false; why: string };

/**
 * A time of day as minutes after midnight: "8 pm", "8:30pm", "20:00", "noon", "midnight". A
 * bedtime (`sleep.onset`) before noon is after midnight, so it reads past 1440.
 */
export function readClock(text: string, column?: string): ReadResult {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ").replace(/\./g, "");
  const why = "Type a time of day, such as 8 pm or 20:30.";
  let min: number | null = null;
  if (t === "noon" || t === "midday") min = 720;
  else if (t === "midnight") min = 0;
  else {
    const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(t);
    if (!m) return { ok: false, why };
    let h = Number(m[1]);
    const mi = m[2] ? Number(m[2]) : 0;
    const ap = m[3]?.[0];
    if (mi > 59) return { ok: false, why };
    if (ap) {
      if (h < 1 || h > 12) return { ok: false, why };
      h = (h % 12) + (ap === "p" ? 12 : 0);
    } else {
      if (h > 23) return { ok: false, why };
      // a bare hour without minutes is ambiguous ("8"): ask for am or pm
      if (!m[2] && h >= 1 && h <= 12) return { ok: false, why: `Say whether ${h} is am or pm, such as ${h} pm.` };
    }
    min = h * 60 + mi;
  }
  if (column === "sleep.onset" && min < 720) min += 1440;
  return { ok: true, value: min };
}

/** A duration as minutes: "6 h", "6h30", "6:30", "6.5 hours", "390 min", "45 minutes". */
export function readDuration(text: string): ReadResult {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ");
  const why = "Type a duration, such as 6 h 30 min or 45 min.";
  let m = /^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)\s*(?:(\d{1,2})\s*(m|min|mins|minute|minutes)?)?$/.exec(t);
  if (m) return { ok: true, value: Math.round(Number(m[1]) * 60 + (m[3] ? Number(m[3]) : 0)) };
  m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)$/.exec(t);
  if (m) return { ok: true, value: Math.round(Number(m[1])) };
  m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m && Number(m[2]) < 60) return { ok: true, value: Number(m[1]) * 60 + Number(m[2]) };
  m = /^(\d+(?:\.\d+)?)$/.exec(t);
  if (m) return { ok: false, why: `Say whether ${m[1]} is hours or minutes, such as ${m[1]} h or ${m[1]} min.` };
  return { ok: false, why };
}

/** Units a number may be typed in, with the factor to the column's canonical unit. */
const TYPED_UNITS: Partial<Record<CanonicalUnit, Record<string, number>>> = {
  kg: { kg: 1, kgs: 1, kilo: 1, kilos: 1, lb: 0.45359237, lbs: 0.45359237, pound: 0.45359237, pounds: 0.45359237 },
  m: { m: 1, metres: 1, meters: 1, km: 1000, kilometres: 1000, kilometers: 1000, mi: 1609.344, mile: 1609.344, miles: 1609.344 },
  kcal: { kcal: 1, cal: 1, calories: 1, kj: 1 / 4.184 },
  ms: { ms: 1, milliseconds: 1 },
  "count/min": { bpm: 1, "beats a minute": 1, "breaths a minute": 1, "/min": 1 },
  count: { steps: 1, step: 1, drinks: 1, drink: 1, cups: 1, cup: 1, flights: 1, workouts: 1, times: 1 },
  score: { "/10": 1, "out of 10": 1 },
  "%": { "%": 1, percent: 1 },
  degC: { "°c": 1, c: 1 },
  mL: { ml: 1, l: 1000, litres: 1000, liters: 1000 },
};

/** A number in a column's unit: "65 kg", "143 lb", "10k", "10,000 steps", "52 ms", "0.85". */
export function readNumber(text: string, unit: CanonicalUnit): ReadResult {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ");
  const m = /^([−-]?\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(.*)$/.exec(t);
  const why = `Type a number${unit === "none" || unit === "count" ? "" : ` in ${unit === "count/min" ? "beats a minute" : unit}`}, such as ${exampleOf(unit)}.`;
  if (!m) return { ok: false, why };
  let v = Number(m[1]!.replace(/,/g, "").replace("−", "-"));
  if (!Number.isFinite(v)) return { ok: false, why };
  if (m[2]) v *= 1000;
  const rest = m[3]!.trim();
  if (rest) {
    const f = TYPED_UNITS[unit]?.[rest];
    if (f === undefined) return { ok: false, why };
    v *= f;
  }
  if (unit === "none" && rest === "%") v /= 100;
  return { ok: true, value: v };
}

function exampleOf(unit: CanonicalUnit): string {
  switch (unit) {
    case "kg":
      return "65 kg";
    case "ms":
      return "50 ms";
    case "count/min":
      return "55";
    case "m":
      return "5 km";
    case "kcal":
      return "500 kcal";
    case "score":
      return "6";
    default:
      return "10";
  }
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A month's number (1 to 12) from its name or a three-letter abbreviation ("sep", "sept"), else 0. */
export function monthOf(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w.length < 3) return 0;
  const i = MONTHS.findIndex((m) => m === w || m.startsWith(w) || (w === "sept" && m === "september"));
  return i + 1;
}

/**
 * A date as a day number: "2026-09-01", "1 Sep 2026", "1 Sep", "Sep 1", "September 1st". Without
 * a year, the most recent such date on or before `through`.
 */
export function readDate(text: string, through: number): ReadResult {
  const t = text.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  const why = "Type a date, such as 1 Sep 2026.";
  let y: number | null = null;
  let mo = 0;
  let d = 0;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)(?: (\d{4}))?$/.exec(t))) [d, mo, y] = [Number(m[1]), monthOf(m[2]!), m[3] ? Number(m[3]) : null];
  else if ((m = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(t))) [mo, d, y] = [monthOf(m[1]!), Number(m[2]), m[3] ? Number(m[3]) : null];
  else return { ok: false, why };
  if (!mo || d < 1 || d > 31) return { ok: false, why };
  const year = y ?? civilFromDays(through).year;
  let day = daysFromCivil(year, mo, d);
  if (isoDate(day) !== `${year}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`) return { ok: false, why: "That date does not exist." };
  if (y === null && day > through) day = daysFromCivil(year - 1, mo, d);
  return { ok: true, value: day };
}

const WEEKDAY_WORDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** A weekday (0 Monday to 6 Sunday) from a name, plural or abbreviation, else −1. */
export function weekdayOfWord(word: string): number {
  const w = word.toLowerCase().replace(/s$/, "");
  if (w.length < 3) return -1;
  if (w === "tue" || w === "tues") return 1;
  if (w === "thu" || w === "thur" || w === "thurs") return 3;
  return WEEKDAY_WORDS.findIndex((d) => d === w || d.startsWith(w));
}

/** Weekdays from "weekends", "weekdays", "mon, wed and fri", "Saturday and Sunday". */
export function readWeekdays(text: string): { ok: true; value: number[] } | { ok: false; why: string } {
  const t = text.trim().toLowerCase();
  const why = "Type weekdays, such as Mon, Wed and Fri, or weekends.";
  if (/^weekends?$/.test(t)) return { ok: true, value: [5, 6] };
  if (/^(weekdays?|work ?days?|mon(day)?s? to fri(day)?s?)$/.test(t)) return { ok: true, value: [0, 1, 2, 3, 4] };
  const words = t.split(/[\s,]+|\band\b|\bor\b/).filter(Boolean);
  const out = new Set<number>();
  for (const w of words) {
    const d = weekdayOfWord(w);
    if (d < 0) return { ok: false, why };
    out.add(d);
  }
  return out.size ? { ok: true, value: [...out].sort((a, b) => a - b) } : { ok: false, why };
}

/** The value as a person would type it back, for a term's `text`. */
export function typedText(input: "clock" | "duration" | "number" | "date", column: string, unit: CanonicalUnit, v: number): string {
  if (input === "clock") return formatClock(v);
  if (input === "duration") {
    const m = Math.round(v);
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h === 0 ? `${r} min` : r === 0 ? `${h} h` : `${h} h ${r} min`;
  }
  if (input === "date") return labDate(v);
  if (column === "steps" || column === "steps.nonworkout") return `${groupThousands(v)}`;
  return unit === "none" || unit === "count" || unit === "score" ? String(v) : `${v} ${unit === "count/min" ? "bpm" : unit}`;
}

/** Which field edits a value of this column. */
export function inputOf(unit: CanonicalUnit): "clock" | "duration" | "number" {
  return unit === "clock" ? "clock" : unit === "min" ? "duration" : "number";
}

/** The day a clock column's time is read on, said plainly ("8:00 pm"). */
export function clockText(v: number): string {
  return formatClock(v);
}
