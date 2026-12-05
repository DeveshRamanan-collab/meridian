/**
 * The question workbench's offline grammar (A74; PLAN.md 24.10; NOTES LC2): a question in plain
 * English read into a Meridian query and its terms, with nothing run. The same text read by the
 * same grammar version on the same snapshot gives the same query.
 *
 * It reads a measure ("HRV", "deep sleep", "steps"), sets of days ("gym days", "short nights",
 * "weekends", "days over 10k steps", "late gym days"), when the measure is read ("next morning",
 * "the night after", "after"), a comparison ("vs", "versus", "compared with", "other days"), a
 * window ("last 3 months", "this year", "since September") and how to sum up ("median", "how often
 * … above"). "Does X go with Y" and "the link between X and Y" read as the relate tool.
 *
 * Choices it makes for you are marked as guesses with other readings: "late" is after 8:00 pm,
 * or the latest third of your own end times when fewer than 5 days in the window are that late;
 * "next morning" with no measure reads overnight HRV; a night's measure on a set of days is read
 * the night after each day (the night that starts that evening).
 */
import type { CohortFilter, DayGroup, RelateParams } from "../contracts/engine";
import type { LabPhrase, MeridianQuery, WorkbenchParse, WorkbenchQuery } from "../contracts/lab";
import type { IsoDate } from "../contracts/types";
import { isNightly } from "../engine/data";
import { formatClock as labClock, lowerLabel } from "../util/format";
import { quantile } from "../util/num";
import { civilFromDays, daysFromCivil, isoDate } from "../util/tz";
import { afterNights, describeQuery, nameOf, type TermHint } from "./describe";
import { checkQuery, WORKBENCH_DAYS, type LabSnap } from "./query";
import { isEventColumn, labDate, monthOf, normalise, readClock, readDate, readDuration, readNumber, ruleWords, windowWords } from "./words";

export const GRAMMAR_VERSION = "lab-grammar@1";
export const MAX_QUESTION_CHARS = 300;
/** "Late" by default: a workout that ended after 8:00 pm (NOTES LC2). */
export const LATE_MIN = 20 * 60;
/** Fewer late days than this in the window, and "late" falls back to the latest third of your own end times. */
const LATE_MIN_DAYS = 5;

type Item =
  | { kind: "sep"; start: number; end: number }
  | { kind: "other"; start: number; end: number }
  | { kind: "offset"; start: number; end: number; offset: number; generic: boolean; words: string }
  | { kind: "stat"; start: number; end: number; stat: "mean" | "median" | "often" }
  | { kind: "trend"; start: number; end: number }
  | { kind: "late"; start: number; end: number }
  | { kind: "phrase"; start: number; end: number; phrase: LabPhrase; words: string }
  | { kind: "column"; start: number; end: number; column: string; words: string }
  | { kind: "cond"; start: number; end: number; rule: CohortFilter; words: string };

const SEPARATORS = ["vs", "versus", "compared to", "compared with", "against", "relative to"];
const OTHER = ["other days", "all other days", "every other day", "the other days", "other nights", "the rest", "the rest of the days", "everything else", "the others", "others", "normal days", "usual days", "other"];
const OFFSETS: [string, number, boolean][] = [
  ["next morning", 1, false],
  ["the next morning", 1, false],
  ["following morning", 1, false],
  ["morning after", 1, false],
  ["the morning after", 1, false],
  ["next night", 1, false],
  ["night after", 1, false],
  ["the night after", 1, false],
  ["that night", 1, false],
  ["next day", 1, false],
  ["the next day", 1, false],
  ["day after", 1, false],
  ["the day after", 1, false],
  ["following day", 1, false],
  ["the following day", 1, false],
  ["after", 1, true],
  ["following", 1, true],
  ["two days later", 2, false],
  ["2 days later", 2, false],
  ["two days after", 2, false],
  ["2 days after", 2, false],
  ["three days later", 3, false],
  ["3 days later", 3, false],
  ["same day", 0, false],
  ["the same day", 0, false],
  ["that day", 0, false],
  ["night before", 0, false],
  ["the night before", 0, false],
];
const STATS: [string, "mean" | "median" | "often"][] = [
  ["average", "mean"],
  ["avg", "mean"],
  ["mean", "mean"],
  ["median", "median"],
  ["typical", "median"],
  ["how often", "often"],
  ["share of days", "often"],
];
const TRENDS = ["trend", "trends", "trending", "over time", "change", "changed", "changing", "going up", "going down", "gone up", "gone down", "improved", "improving", "got worse", "getting worse"];
const LATE = ["late", "evening", "late evening", "after work"];
const COMPARATORS: [string, CohortFilter["op"]][] = [
  ["under", "<"],
  ["below", "<"],
  ["less than", "<"],
  ["fewer than", "<"],
  ["shorter than", "<"],
  ["lower than", "<"],
  ["over", ">"],
  ["above", ">"],
  ["more than", ">"],
  ["longer than", ">"],
  ["higher than", ">"],
  ["greater than", ">"],
  ["at least", ">="],
  ["at most", "<="],
  ["no more than", "<="],
  ["after", ">"],
  ["later than", ">"],
  ["before", "<"],
  ["earlier than", "<"],
];
const UNIT_WORDS = new Set(["h", "hr", "hrs", "hour", "hours", "min", "mins", "minute", "minutes", "am", "pm", "kg", "kgs", "lb", "lbs", "ms", "bpm", "steps", "km", "mi", "miles", "kcal", "k", "%", "percent", "drinks", "cups"]);
/** Little words between a measure and its comparator ("HRV was above 50", "time asleep of under 6 h"). */
const SKIP = new Set(["is", "was", "were", "be", "been", "my", "the", "a", "an", "of", "with", "had", "has", "i", "it", "its", "got", "get"]);
const STOPWORDS = new Set(
  "a an the my me i is was were be been am are do does did on of in at to for with and or by how what whats when which show tell give compare comparison versus vs than that this days day nights night my mine have has had get got about between some any much many there their it its from as per each every all during when versus doing look looks looking see".split(" "),
);
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

interface Entry {
  tokens: string[];
  make: (start: number, end: number, words: string) => Item;
  rank: number;
}

function entries(s: LabSnap, phrases: LabPhrase[]): Entry[] {
  const out: Entry[] = [];
  const add = (w: string, rank: number, make: Entry["make"]) => {
    const tokens = normalise(w).split(" ").filter(Boolean);
    if (tokens.length) out.push({ tokens, make, rank });
  };
  for (const w of SEPARATORS) add(w, 0, (start, end) => ({ kind: "sep", start, end }));
  for (const w of OTHER) add(w, 1, (start, end) => ({ kind: "other", start, end }));
  for (const [w, offset, generic] of OFFSETS) add(w, 2, (start, end, words) => ({ kind: "offset", start, end, offset, generic, words }));
  for (const [w, stat] of STATS) add(w, 3, (start, end) => ({ kind: "stat", start, end, stat }));
  for (const w of TRENDS) add(w, 4, (start, end) => ({ kind: "trend", start, end }));
  for (const w of LATE) add(w, 5, (start, end) => ({ kind: "late", start, end }));
  for (const p of phrases) for (const w of p.words) add(w, 6, (start, end, words) => ({ kind: "phrase", start, end, phrase: p, words }));
  for (const c of s.columns.values()) for (const w of c.words) add(w, 7, (start, end, words) => ({ kind: "column", start, end, column: c.id, words }));
  return out;
}

/** Longest match at each position; on a tie the lower rank wins (a phrase before a column). */
function scan(tokens: string[], dict: Entry[]): Item[] {
  const items: Item[] = [];
  let i = 0;
  while (i < tokens.length) {
    let best: Entry | null = null;
    for (const e of dict) {
      if (e.tokens.length > tokens.length - i) continue;
      let ok = true;
      for (let k = 0; k < e.tokens.length; k++) if (tokens[i + k] !== e.tokens[k]) ok = false;
      if (!ok) continue;
      if (!best || e.tokens.length > best.tokens.length || (e.tokens.length === best.tokens.length && e.rank < best.rank)) best = e;
    }
    if (best) {
      items.push(best.make(i, i + best.tokens.length, best.tokens.join(" ")));
      i += best.tokens.length;
    } else i++;
  }
  return items;
}

/** A value after a comparator: "6 hours", "6 h 30", "10k steps", "8 pm", "11:30pm", "50". Returns the tokens used. */
function valueAt(tokens: string[], i: number): { text: string; used: number; unitWord: string | null } | null {
  const first = tokens[i];
  if (!first || !/^(\d|noon|midnight)/.test(first)) return null;
  let used = 1;
  let text = first;
  let unitWord: string | null = null;
  const next = tokens[i + 1];
  if (next && UNIT_WORDS.has(next)) {
    text += ` ${next}`;
    unitWord = next;
    used++;
    // "6 h 30" or "6 hours 30 minutes"
    const n2 = tokens[i + 2];
    if (/^(h|hr|hrs|hour|hours)$/.test(next) && n2 && /^\d{1,2}$/.test(n2)) {
      text += ` ${n2}`;
      used++;
      const u2 = tokens[i + 3];
      if (u2 && /^(m|min|mins|minute|minutes)$/.test(u2)) {
        text += ` ${u2}`;
        used++;
      }
    }
  } else if (/^\d+(?:\.\d+)?(am|pm|h|hrs?|hours?|min|mins|k|kg|lbs?|ms|bpm)$/.test(first)) {
    unitWord = first.replace(/^[\d.:]+/, "");
  }
  return { text, used, unitWord };
}

/** Reads the comparator conditions ("under 6 hours", "over 10k steps", "after 11 pm") into rules on the column before or after them. */
function conditions(tokens: string[], items: Item[], s: LabSnap): Item[] {
  const used = new Set<number>();
  for (const it of items) for (let k = it.start; k < it.end; k++) used.add(k);
  const out = [...items];
  for (let i = 0; i < tokens.length; i++) {
    for (const [w, op] of COMPARATORS) {
      const ct = w.split(" ");
      if (ct.some((t, k) => tokens[i + k] !== t)) continue;
      const v = valueAt(tokens, i + ct.length);
      if (!v) continue;
      // the column: one named just before (skipping little words), or the unit word after the value
      let column: string | null = null;
      let colItem: Item | null = null;
      for (let k = i - 1, skipped = 0; k >= 0 && skipped <= 3; k--) {
        const hit = out.find((it) => it.kind === "column" && it.end === k + 1);
        if (hit && hit.kind === "column") {
          column = hit.column;
          colItem = hit;
          break;
        }
        if (!SKIP.has(tokens[k]!)) break;
        skipped++;
      }
      if (!column && v.unitWord === "steps" && s.columns.has("steps")) column = "steps";
      const sleepy = /^(nights?|slept|sleep)$/.test(tokens[i - 1] ?? "");
      const readFor = (id: string) => {
        const c = s.columns.get(id)!;
        // "after" and "before" are comparators only for times of day
        if ((w === "after" || w === "before" || w === "later than" || w === "earlier than") && c.unit !== "clock") return null;
        const r = c.unit === "clock" ? readClock(v.text, id) : c.unit === "min" ? readDuration(v.text) : readNumber(v.text, c.unit);
        return r.ok ? r.value : null;
      };
      let value = column ? readFor(column) : null;
      if (value === null && sleepy && s.columns.has("sleep.asleep")) {
        column = "sleep.asleep";
        colItem = null;
        value = readFor(column);
      }
      if (!column || value === null) continue;
      const read = { value };
      // the comparator, the value and the column named for it are one condition
      const start = colItem ? colItem.start : i;
      const end = i + ct.length + v.used;
      for (let k = out.length - 1; k >= 0; k--) {
        const it = out[k]!;
        if (it.start < end && it.end > start) out.splice(k, 1);
      }
      out.push({ kind: "cond", start, end, rule: { column, op, value: read.value }, words: tokens.slice(start, end).join(" ") });
      i = end - 1;
      break;
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

interface Side {
  items: Item[];
}

interface Built {
  group: DayGroup;
  /** Paths (relative to the group) to the question's words. */
  hints: [string, TermHint][];
  late: { where: number; column: string } | null;
  nightlyOnly: boolean;
}

function upperFirst(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

/** The side's sets of days as one group (all of their rules hold), or null when it names none. */
function sideGroup(side: Side, s: LabSnap): Built | null {
  const where: CohortFilter[] = [];
  let weekdays: number[] | undefined;
  const labels: string[] = [];
  const hints: [string, TermHint][] = [];
  let late: Built["late"] = null;
  let lateItem: Item | null = null;
  const items = side.items;
  for (let k = 0; k < items.length; k++) {
    const it = items[k]!;
    if (it.kind === "late") {
      lateItem = it;
      continue;
    }
    if (it.kind === "phrase") {
      const p = it.phrase;
      if (p.weekdays) {
        weekdays = [...new Set([...(weekdays ?? []), ...p.weekdays])].sort((a, b) => a - b);
        hints.push(["/weekdays", { phrase: it.words }]);
        labels.push(labels.length ? `on ${p.words[0]}` : upperFirst(p.words[0]!));
      }
      for (const f of p.where) {
        hints.push([`/where/${where.length}/${f.op === "present" || f.op === "missing" || f.value === 0 ? "column" : "value"}`, { phrase: it.words }]);
        where.push({ ...f });
      }
      if (!p.weekdays) {
        let label = p.words[0]!;
        const workout = p.where.find((f) => f.column === "workout.strength.min" || f.column === "workout.count" || f.column === "workout.cardio.min");
        if (lateItem && workout && workout.op === ">") {
          const endCol = workout.column === "workout.strength.min" ? "workout.strength.end" : "workout.end";
          if (s.columns.has(endCol)) {
            late = { where: where.length, column: endCol };
            hints.push([`/where/${where.length}/value`, { phrase: "late" }]);
            where.push({ column: endCol, op: ">", value: LATE_MIN });
            label = `late ${label}`;
          }
          lateItem = null;
        }
        labels.push(labels.length ? `and ${label}` : upperFirst(label));
      }
    } else if (it.kind === "cond") {
      hints.push([`/where/${where.length}/value`, { phrase: it.words }]);
      where.push(it.rule);
      const c = s.columns.get(it.rule.column)!;
      const words = ruleWords(it.rule, c.label, c.unit);
      labels.push(labels.length ? `and ${words}` : upperFirst(isNightly(it.rule.column) ? `nights with ${words}` : `days with ${words}`));
    } else if (it.kind === "column" && (it as { event?: boolean }).event) {
      const c = s.columns.get(it.column)!;
      hints.push([`/where/${where.length}/column`, { phrase: it.words }]);
      where.push({ column: it.column, op: ">", value: 0 });
      labels.push(labels.length ? `and ${it.words}` : upperFirst(`${nameOf(c)} days`));
    }
  }
  // "late" on its own: days with a workout that ended late
  if (lateItem && !late && s.columns.has("workout.end")) {
    late = { where: where.length, column: "workout.end" };
    hints.push([`/where/${where.length}/value`, { phrase: "late" }]);
    where.push({ column: "workout.end", op: ">", value: LATE_MIN });
    labels.push(labels.length ? "and late workouts" : "Late workout days");
  }
  if (!where.length && !weekdays) return null;
  const label = labels.join(" ").slice(0, 80);
  const group: DayGroup = { label, where };
  if (weekdays) group.weekdays = weekdays;
  return { group, hints, late, nightlyOnly: where.length > 0 && where.every((f) => isNightly(f.column)) };
}

/** The window phrase, if any, removed from the text. */
function windowOf(t: string, through: number, firstDay: number): { text: string; window: { from: number; to: number } | null; since: number | null; words: string | null } {
  // "the last 3 weeks", "past month", "over the last week" ("last year" alone is the calendar year, below)
  let m = /\b(?:in |over |during |for )?(?:the )?(?:last|past|previous) (?:(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) )?(day|week|month|year)s?\b/.exec(t);
  if (m && !m[1] && m[2] === "year" && /\blast year\b/.test(m[0]) && !/\bthe last year\b/.test(m[0])) m = null;
  if (m) {
    const n = !m[1] ? 1 : /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1]]!;
    const per = m[2] === "day" ? 1 : m[2] === "week" ? 7 : m[2] === "month" ? 30.44 : 365;
    const days = Math.max(1, Math.min(3650, Math.round(n * per)));
    return { text: t.replace(m[0], " "), window: { from: Math.max(firstDay, through - days + 1), to: through }, since: null, words: m[0].trim() };
  }
  const y = civilFromDays(through).year;
  if ((m = /\bthis year\b/.exec(t))) return { text: t.replace(m[0], " "), window: { from: Math.max(firstDay, daysFromCivil(y, 1, 1)), to: through }, since: null, words: m[0] };
  if ((m = /\blast year\b/.exec(t))) return { text: t.replace(m[0], " "), window: { from: Math.max(firstDay, daysFromCivil(y - 1, 1, 1)), to: Math.min(through, daysFromCivil(y - 1, 12, 31)) }, since: null, words: m[0] };
  if ((m = /\bin (20\d\d)\b/.exec(t))) {
    const yy = Number(m[1]);
    return { text: t.replace(m[0], " "), window: { from: Math.max(firstDay, daysFromCivil(yy, 1, 1)), to: Math.min(through, daysFromCivil(yy, 12, 31)) }, since: null, words: m[0] };
  }
  if ((m = /\bsince (?:the )?(?:start of |beginning of )?(\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)? [a-z]+(?: \d{4})?|[a-z]+(?: \d{1,2}(?:st|nd|rd|th)?)?(?: \d{4})?)\b/.exec(t))) {
    const what = m[1]!;
    let day: number | null = null;
    const r = readDate(what, through);
    if (r.ok) day = r.value;
    else {
      const mm = /^([a-z]+)(?: (\d{4}))?$/.exec(what);
      const mo = mm ? monthOf(mm[1]!) : 0;
      if (mo) {
        const yy = mm![2] ? Number(mm![2]) : y;
        day = daysFromCivil(yy, mo, 1);
        if (!mm![2] && day > through) day = daysFromCivil(yy - 1, mo, 1);
      }
    }
    if (day !== null && day <= through) return { text: t.replace(m[0], " "), window: null, since: Math.max(firstDay, day), words: m[0] };
  }
  if ((m = /\b(?:from|between) (.+?) (?:to|and|until|till) (.+?)$/.exec(t))) {
    const a = readDate(m[1]!, through);
    const b = readDate(m[2]!, through);
    if (a.ok && b.ok && a.value <= b.value) return { text: t.replace(m[0], " "), window: { from: Math.max(firstDay, a.value), to: Math.min(through, b.value) }, since: null, words: m[0] };
  }
  return { text: t, window: null, since: null, words: null };
}

/** "Does X go with Y", "the link between X and Y": the two columns, or null. */
function relateOf(t: string, dict: Entry[]): { x: string; y: string; words: [string, string] } | null {
  const verbs = "go with|goes with|go together with|track with|tracks with|related to|relate to|linked to|link to|linked with|affect|affects|influence|influences|impact|impacts|correlate with|correlated with|correlates with|connected to|connected with|tied to|predict|predicts|matter for|matters for|go along with";
  let m = new RegExp(`^(?:does|do|is|are|did|how (?:does|do|is)|can) (.+?) (?:${verbs}) (.+?)$`).exec(t);
  if (!m) m = /\b(?:relationship|link|connection|correlation|association) between (.+?) and (.+?)$/.exec(t);
  if (!m) return null;
  const colIn = (side: string): { id: string; words: string } | null => {
    const tokens = side.split(" ").filter(Boolean);
    const items = scan(tokens, dict);
    for (const it of items) {
      if (it.kind === "column") return { id: it.column, words: it.words };
      if (it.kind === "phrase" && it.phrase.where.length === 1) return { id: it.phrase.where[0]!.column, words: it.words };
    }
    return null;
  };
  const x = colIn(m[1]!);
  const y = colIn(m[2]!);
  if (!x || !y || x.id === y.id) return null;
  return { x: x.id, y: y.id, words: [x.words, y.words] };
}

const GUESS_MEASURES = ["hrv.night", "sleep.asleep", "hr.resting", "sleep.deep", "resp.night"];

/**
 * Reads a question. `s` gives the snapshot's columns and values (for the latest-third fallback);
 * `phrases` are the named sets of days the vocabulary offers.
 */
export function parseQuestion(text: string, s: LabSnap, phrases: LabPhrase[]): WorkbenchParse {
  const lines: string[] = [];
  const raw = typeof text === "string" ? text : "";
  const clipped = raw.slice(0, MAX_QUESTION_CHARS);
  if (raw.length > MAX_QUESTION_CHARS) lines.push(`Only the first ${MAX_QUESTION_CHARS} characters were read.`);
  const base = { text: clipped, via: "grammar" as const, grammar: GRAMMAR_VERSION };
  const none = (why: string, ignored: string[] = []): WorkbenchParse => ({ ...base, query: null, description: null, ignored, lines: [...lines, why], alternatives: [] });
  let t = normalise(clipped.replace(/(\d),(\d{3})/g, "$1$2"));
  if (!t) return none('Type a question about your days, such as "sleep on gym days versus other days".');
  const dict = entries(s, phrases);

  // does X go with Y
  const rel = relateOf(t.replace(/\?/g, ""), dict);
  if (rel) {
    const params: RelateParams = { x: rel.x, y: rel.y, maxLag: 7, to: isoDate(s.through) as IsoDate };
    const query = checkQuery({ version: 1, tool: "relate", params }, s);
    const hints = new Map<string, TermHint>([
      ["/x", { phrase: rel.words[0] }],
      ["/y", { phrase: rel.words[1] }],
    ]);
    if (/\b(affect|affects|influence|influences|impact|impacts|predict|predicts|matter)/.test(t)) lines.push("Meridian can show whether the two go together and in which order, not whether one causes the other.");
    return { ...base, query, description: describeQuery(s, query, hints), ignored: [], lines, alternatives: [] };
  }

  const w = windowOf(t, s.through, s.firstDay);
  t = w.text.replace(/\s+/g, " ").trim();
  const tokens = t.split(" ").filter(Boolean);
  const items = conditions(tokens, scan(tokens, dict), s);
  const consumed = new Set<number>();
  for (const it of items) for (let k = it.start; k < it.end; k++) consumed.add(k);
  const ignored = tokens.filter((tok, k) => !consumed.has(k) && !STOPWORDS.has(tok) && !/^\d+$/.test(tok));

  // sides around "vs"
  const sides: Side[] = [{ items: [] }];
  for (const it of items) {
    if (it.kind === "sep") {
      if (sides.length < 2) sides.push({ items: [] });
    } else sides.at(-1)!.items.push(it);
  }
  const all = items.filter((it) => it.kind !== "sep");
  const stat = all.find((it): it is Extract<Item, { kind: "stat" }> => it.kind === "stat")?.stat ?? null;
  const trendAsked = all.some((it) => it.kind === "trend");
  const offsetItem = all.find((it): it is Extract<Item, { kind: "offset" }> => it.kind === "offset") ?? null;

  // the measure: the first column that is not a set of days; tags and workouts next to a measure are sets of days
  const columns = all.filter((it): it is Extract<Item, { kind: "column" }> => it.kind === "column");
  const isEvent = (id: string) => isEventColumn(id, s.columns.get(id)!.unit);
  let measureItem = columns.find((c) => !isEvent(c.column)) ?? null;
  const hasSets = all.some((it) => it.kind === "phrase" || it.kind === "cond" || it.kind === "late");
  if (!measureItem && columns.length && (hasSets || columns.length > 1)) measureItem = hasSets ? columns[0]! : columns[0]!;
  if (!measureItem && columns.length === 1 && !hasSets) measureItem = columns[0]!;
  for (const c of columns) if (c !== measureItem) (c as { event?: boolean }).event = true;

  // "how often was my HRV above 60": the condition's column is the measure
  if (!measureItem && stat === "often") {
    const cond = all.find((it): it is Extract<Item, { kind: "cond" }> => it.kind === "cond" && (it.rule.op === ">" || it.rule.op === ">="));
    if (cond) measureItem = { kind: "column", start: cond.start, end: cond.end, column: cond.rule.column, words: cond.words.replace(/ (above|over|more than|at least|higher than|greater than) .*$/, "") };
  }
  let measure = measureItem?.column ?? null;
  let measureGuessed = false;
  const hints = new Map<string, TermHint>();
  if (!measure) {
    const pick = GUESS_MEASURES.filter((id) => s.columns.has(id));
    measure = pick[0] ?? null;
    if (!measure) return none("Nothing in the question matched something Meridian records. Try naming a measure, such as sleep, HRV or steps, and the days to look at, such as gym days or weekends.", ignored);
    measureGuessed = true;
    hints.set("/measure/column", {
      phrase: offsetItem && !offsetItem.generic ? offsetItem.words : "(not said)",
      guessed: true,
      alternatives: pick.slice(1).map((id) => ({ meaning: s.columns.get(id)!.label, value: id })),
    });
    lines.push(`You didn't say what to measure, so this reads ${nameOf(s.columns.get(measure)!)}; pick another measure if you meant something else.`);
  } else hints.set("/measure/column", { phrase: measureItem!.words });
  const m = s.columns.get(measure)!;

  // the sets of days on each side
  const built = sides.map((side) => sideGroup(side, s));
  const otherSide = sides.findIndex((side) => side.items.some((it) => it.kind === "other"));
  const groups: DayGroup[] = [];
  const groupHints: [number, [string, TermHint][]][] = [];
  const lates: { group: number; where: number; column: string }[] = [];
  for (const b of built) {
    if (!b) continue;
    if (groups.length === 2) break;
    groupHints.push([groups.length, b.hints]);
    if (b.late) lates.push({ group: groups.length, ...b.late });
    groups.push(b.group);
  }

  let window = w.window ?? { from: Math.max(s.firstDay, s.through - WORKBENCH_DAYS + 1), to: s.through };
  let shape: WorkbenchQuery["shape"];
  let otherwiseImplied = false;
  if (w.since !== null && !groups.length) {
    // "since September": the days since against the days before, as long a stretch before as since (at least 90 days)
    const before = Math.max(90, s.through - w.since + 1);
    window = { from: Math.max(s.firstDay, w.since - before), to: s.through };
    const yr = civilFromDays(s.through).year;
    groups.push({ label: `Since ${labDate(w.since, yr)}`, where: [], range: { from: isoDate(w.since) as IsoDate, to: isoDate(s.through) as IsoDate } });
    groups.push({ label: `Before ${labDate(w.since, yr)}`, where: [], otherwise: true });
    hints.set("/groups/0/range/from", { phrase: w.words! });
    shape = "compare";
  } else {
    if (w.since !== null) window = { from: w.since, to: s.through };
    if (groups.length === 2) shape = "compare";
    else if (groups.length === 1 && (otherSide >= 0 || sides.length === 2 || (offsetItem !== null && !trendAsked))) {
      // "X vs other days", "late gym days vs next morning", "deep sleep after drinking": against every other day
      groups.push({ label: afterNights(groups[0]) ? "Other nights" : "Other days", where: [], otherwise: true });
      otherwiseImplied = otherSide < 0;
      hints.set("/groups/1/otherwise", { phrase: otherSide >= 0 ? "other days" : "(not said)", guessed: otherSide < 0 });
      shape = "compare";
    } else if (groups.length === 1 && !trendAsked) shape = "summary";
    // a trend line needs four weeks; a shorter window is summed up instead ("HRV in the last 5 days")
    else if (!groups.length && !trendAsked && window.to - window.from + 1 < 28) shape = "summary";
    else shape = "trend";
  }
  if (shape === "trend" && window.to - window.from + 1 < 28) {
    window = { from: Math.max(s.firstDay, window.to - 27), to: window.to };
    lines.push(`A trend line needs at least four weeks, so the window is ${windowWords(window.from, window.to)}.`);
  }
  if (w.words && w.window) hints.set("/window/from", { phrase: w.words });
  for (const [gi, hs] of groupHints) for (const [path, h] of hs) hints.set(`/groups/${gi}${path}`, h);

  // when the measure is read
  let offset = 0;
  if (shape !== "trend") {
    const dayGroups = groups.filter((g) => !g.otherwise && !g.range);
    const nightlyRules = dayGroups.length > 0 && dayGroups.every((g) => g.where.length > 0 && g.where.every((f) => isNightly(f.column)) && !g.weekdays);
    if (offsetItem) {
      offset = offsetItem.offset;
      // "fog after short nights": the short night is already that morning's row
      if (offsetItem.generic && nightlyRules && !isNightly(measure)) offset = 0;
      hints.set("/measure/offset", { phrase: offsetItem.words });
    } else if (isNightly(measure) && dayGroups.length && !nightlyRules) {
      offset = 1;
      hints.set("/measure/offset", { phrase: "(not said)", guessed: true, alternatives: [{ meaning: "Read the night before (the night that ended that morning)", value: 0 }] });
      lines.push(`${m.label} is read for the night after each day, the night that starts that evening.`);
    }
  }

  // how to sum up
  let measureOut: WorkbenchQuery["measure"] = { column: measure, offset, stat: stat === "median" ? "median" : "mean" };
  if (stat === "often") {
    // "how often was my HRV above 60": the cut is the measure's own condition
    const ci = groups.findIndex((g) => g.where.some((f) => f.column === measure && (f.op === ">" || f.op === ">=")));
    if (ci >= 0) {
      const f = groups[ci]!.where.find((x) => x.column === measure)!;
      measureOut = { column: measure, offset, stat: "share_above", cut: f.value as number };
      groups[ci]!.where = groups[ci]!.where.filter((x) => x !== f);
      if (!groups[ci]!.where.length && !groups[ci]!.weekdays && !groups[ci]!.range) {
        groups[ci] = { label: "Every day", where: [] };
      }
    } else lines.push(`"How often" needs a value to be above, such as "how often was my HRV above 60"; this shows the average instead.`);
  }
  if (shape === "summary" && !groups.length) groups.push({ label: "Every day", where: [] });

  // "late" falls back to the latest third of your own end times when too few days are that late
  let lateFallback: { group: number; where: number; column: string; from: number } | null = null;
  for (const l of lates) {
    const end = s.data.series(l.column);
    const vals: number[] = [];
    let late = 0;
    for (let d = window.from; d <= window.to; d++) {
      const v = end(d);
      if (!Number.isFinite(v)) continue;
      vals.push(v);
      if (v > LATE_MIN) late++;
    }
    const path = `/groups/${l.group}/where/${l.where}/value`;
    const what = l.column === "workout.strength.end" ? "strength workouts" : "workouts";
    const alts = [LATE_MIN - 60, LATE_MIN, LATE_MIN + 60].map((v) => ({ meaning: `After ${labClock(v)}`, value: v }));
    if (late < LATE_MIN_DAYS && vals.length >= 3) {
      const cut = Math.floor(quantile(vals, 2 / 3) / 5) * 5;
      const n = vals.filter((v) => v > cut).length;
      if (cut < LATE_MIN && n >= 1) {
        groups[l.group]!.where[l.where] = { column: l.column, op: ">", value: cut };
        hints.set(path, { phrase: "late", guessed: true, alternatives: alts.filter((a) => a.value !== cut) });
        lateFallback = { ...l, from: LATE_MIN };
        lines.push(
          `${late === 0 ? "None" : `Only ${late}`} of your ${what} in the window ended after ${labClock(LATE_MIN)}, so "late" was taken as after ${labClock(cut)}, the latest third of them.`,
        );
        continue;
      }
    }
    hints.set(path, { phrase: "late", guessed: true, alternatives: alts.filter((a) => a.value !== LATE_MIN) });
  }

  const params: WorkbenchQuery = { shape, measure: measureOut, groups, window: { from: isoDate(window.from) as IsoDate, to: isoDate(window.to) as IsoDate }, matched: false };
  let query: MeridianQuery;
  try {
    query = checkQuery({ version: 1, tool: "workbench", params }, s);
  } catch (e) {
    return none((e as { message?: string }).message ?? "The question could not be read.", ignored);
  }
  if (ignored.length) lines.push(`Not understood, so left out: ${ignored.map((x) => `"${x}"`).join(", ")}.`);
  if (otherwiseImplied && shape === "compare") lines.push(`${groups[0]!.label} are compared with every other ${afterNights(groups[0]) ? "night" : "day"} in the window.`);

  // other readings worth offering, at most 3
  const alternatives: WorkbenchParse["alternatives"] = [];
  const variant = (label: string, change: (p: WorkbenchQuery) => void) => {
    if (alternatives.length >= 3) return;
    const p = structuredClone(params);
    change(p);
    try {
      alternatives.push({ label, query: checkQuery({ version: 1, tool: "workbench", params: p }, s) });
    } catch {
      // a reading that does not check is not offered
    }
  };
  if (measureGuessed) for (const id of GUESS_MEASURES.filter((x) => x !== measure && s.columns.has(x)).slice(0, 2)) variant(`${s.columns.get(id)!.label} instead of ${nameOf(m)}`, (p) => (p.measure.column = id));
  if (lateFallback) variant(`Late as after ${labClock(LATE_MIN)}`, (p) => (p.groups[lateFallback!.group]!.where[lateFallback!.where]!.value = LATE_MIN));
  if (shape === "summary" && groups[0]!.where.length + (groups[0]!.weekdays ? 1 : 0) > 0)
    variant(`Compare ${lowerLabel(groups[0]!.label)} with other days`, (p) => {
      p.shape = "compare";
      p.groups.push({ label: afterNights(p.groups[0]) ? "Other nights" : "Other days", where: [], otherwise: true });
    });
  if (shape === "compare") variant("Compare each day with similar days", (p) => (p.matched = true));
  if (w.words && w.window && !lines.some((l) => l.startsWith("A trend line needs"))) lines.push(`The window is ${windowWords(window.from, window.to)}.`);
  return { ...base, query, description: describeQuery(s, query, hints), ignored, lines, alternatives };
}

