/**
 * "Show the query" (A74, A100; NOTES LC2): any checked query in plain English, in a readable
 * pseudo-SQL over the day table, and as its terms, each with the path `amend` edits, the field that
 * edits it and the value as you would type it. A parse passes hints (the question's own words, what
 * was guessed, other readings) by path; without them each term is named by what it is.
 */
import type { CohortFilter, DayGroup, RelateParams } from "../contracts/engine";
import type { LabColumn, LabTerm, MeridianQuery, QueryDescription, WorkbenchQuery } from "../contracts/lab";
import { isNightly } from "../engine/data";
import { lowerLabel } from "../util/format";
import { lowerName, readWhen } from "./words";
import { parseIsoDate } from "../util/tz";
import { isEventColumn, inputOf, labDate, labValue, offsetPhrase, ruleWords, typedText, weekdaysWords, windowWords } from "./words";
import type { LabSnap } from "./query";

/** What a parse knows about a term that the query alone does not. */
export interface TermHint {
  phrase?: string;
  guessed?: boolean;
  alternatives?: { meaning: string; value: unknown }[];
}

const STAT_WORDS: Record<string, string> = { mean: "the average", median: "the median", share_above: "how often it was above a value" };

function col(s: LabSnap, id: string): LabColumn {
  return (
    s.columns.get(id) ?? {
      id,
      label: id,
      unit: "none",
      family: "other" as LabColumn["family"],
      timing: isNightly(id) ? "night" : "day",
      days: 0,
      first: null,
      last: null,
      kind: "measure",
      words: [],
    }
  );
}

/** A column's name mid-sentence, without its parenthesised note: "overnight HRV", "alcohol". */
export function nameOf(c: LabColumn): string {
  return lowerLabel(c.label.replace(/\s*\([^)]*\)\s*$/, ""));
}

/**
 * When the measure is read, as it stands before a group's name: "the night after" (late gym days),
 * "on" (Mondays), "after" (short nights); empty for every day and for a span of dates ("since 1 Sep"),
 * whose name already says when.
 */
export function measureWhen(column: string, offset: number, g: DayGroup | undefined, first: DayGroup | undefined): string {
  const own = g?.otherwise ? first : g;
  if (!own || (!own.where.length && !own.weekdays)) return "";
  return readWhen(column, offset, afterNights(own));
}

/** What an "otherwise" group holds: "every other night in the window that is not one of the short nights". */
export function otherwiseWords(first: DayGroup): string {
  if (first.range && !first.where.length && !first.weekdays) return `every day in the window that is not from ${windowWords(parseIsoDate(first.range.from), parseIsoDate(first.range.to))}`;
  return `every other ${afterNights(first) ? "night" : "day"} in the window that is not one of the ${lowerName(first.label)}`;
}

/** True for a group's day defined by nights only (its rules all read night columns): a day's measure is read after them. */
export function afterNights(g: DayGroup | undefined): boolean {
  return !!g && g.where.length > 0 && !g.weekdays && g.where.every((f) => isNightly(f.column));
}

/** A rule a sharper rule in the same group already says ("a strength workout" beside "a strength workout that ended after 8:00 pm"). */
function implied(f: CohortFilter, where: CohortFilter[]): boolean {
  if (f.op !== ">" || f.value !== 0) return false;
  if (f.column === "workout.strength.min") return where.some((x) => x.column === "workout.strength.end");
  if (f.column === "workout.count" || f.column === "workout.min") return where.some((x) => x.column === "workout.end");
  return false;
}

/** A group in words: "late gym days (a strength workout that ended after 8:00 pm)", "every other day", "Mondays". */
export function groupWords(s: LabSnap, g: DayGroup): string {
  const label = lowerName(g.label);
  if (g.otherwise) return /^other (days|nights)$/i.test(g.label) ? `every other ${/nights/i.test(g.label) ? "night" : "day"}` : label;
  const parts = g.where.filter((f) => !implied(f, g.where)).map((f) => rule(s, f));
  if (g.weekdays && (g.where.length || g.range)) parts.push(`on ${weekdaysWords(g.weekdays)}`);
  if (g.range) parts.push(`from ${windowWords(parseIsoDate(g.range.from), parseIsoDate(g.range.to))}`);
  const unsaid = parts.filter((x) => !label.toLowerCase().includes(x.toLowerCase()));
  return unsaid.length ? `${label} (${unsaid.join(", ")})` : label;
}

function rule(s: LabSnap, f: CohortFilter): string {
  const c = col(s, f.column);
  return ruleWords(f, c.label, c.unit);
}

// ───────────────────────────────────────────────────────────── pseudo-SQL

function sqlValue(c: LabColumn, v: number): string {
  return c.unit === "clock" ? `'${labValue(c.id, c.unit, v).replace(" ", " ")}'` : String(v);
}

function sqlRule(s: LabSnap, f: CohortFilter): string {
  if (f.op === "present") return `${f.column} IS NOT NULL`;
  if (f.op === "missing") return `${f.column} IS NULL`;
  const op = f.op === "==" ? "=" : f.op === "!=" ? "<>" : f.op;
  return `${f.column} ${op} ${sqlValue(col(s, f.column), f.value as number)}`;
}

function sqlGroup(s: LabSnap, g: DayGroup, first: DayGroup | null): string[] {
  const out: string[] = [];
  for (const f of g.where) out.push(sqlRule(s, f));
  if (g.weekdays) out.push(`weekday IN (${g.weekdays.join(", ")})`);
  if (g.range) out.push(`date BETWEEN '${g.range.from}' AND '${g.range.to}'`);
  if (g.otherwise && first) {
    const inner = sqlGroup(s, first, null);
    out.push(inner.length ? `NOT (${inner.join(" AND ")})` : "FALSE");
  }
  return out;
}

function sqlStat(q: WorkbenchQuery, c: LabColumn): string {
  const v = q.measure.offset ? `${q.measure.column} AT date + ${q.measure.offset}` : q.measure.column;
  if (q.measure.stat === "median") return `median(${v})`;
  if (q.measure.stat === "share_above") return `avg(CASE WHEN ${v} > ${sqlValue(c, q.measure.cut!)} THEN 1 ELSE 0 END)`;
  return `avg(${v})`;
}

function workbenchSql(s: LabSnap, q: WorkbenchQuery): string {
  const c = col(s, q.measure.column);
  const within = `date BETWEEN '${q.window.from}' AND '${q.window.to}'`;
  if (q.shape === "trend") {
    const lines = [`SELECT date, ${q.measure.column}`, "FROM days", `WHERE ${within}`, "ORDER BY date", `-- with a Theil–Sen trend line${q.groups.length ? "; the groups below are marked" : ""}`];
    q.groups.forEach((g, i) => lines.push(`-- ${g.label}: ${sqlGroup(s, g, i === 1 ? q.groups[0]! : null).join(" AND ") || "every day"}`));
    return lines.join("\n");
  }
  const selects = q.groups.map((g, i) => {
    const rules = sqlGroup(s, g, i === 1 ? q.groups[0]! : null);
    return [`SELECT '${g.label.replace(/'/g, "''")}' AS days_of, ${sqlStat(q, c)} AS value, count(*) AS days`, "FROM days", `WHERE ${[within, ...rules].join("\n  AND ")}`].join("\n");
  });
  let sql = selects.join("\nUNION ALL\n");
  if (q.matched) sql += "\n-- each day of the first group is matched with up to 3 days of the second: same weekday, close in date and in the measure the day before";
  return sql;
}

function relateSql(s: LabSnap, q: RelateParams): string {
  const within = q.from ? `x.date BETWEEN '${q.from}' AND '${q.to}'` : `x.date BETWEEN '${q.to}' - 364 AND '${q.to}'`;
  return [
    `SELECT lag, spearman(x.${q.x}, y.${q.y}) AS rho`,
    "FROM days x JOIN days y ON y.date = x.date + lag",
    `WHERE ${within}`,
    `FOR lag IN 0..${q.maxLag ?? 7}, and again with ${q.y} first for lag IN 1..${q.maxLag ?? 7}`,
    "-- weekday-adjusted ranks, allowing for day-to-day carry-over; Benjamini–Hochberg across every comparison",
  ].join("\n");
}

// ───────────────────────────────────────────────────────────── terms

function workbenchTerms(s: LabSnap, q: WorkbenchQuery, hints: Map<string, TermHint>): LabTerm[] {
  const out: LabTerm[] = [];
  const term = (t: Omit<LabTerm, "guessed" | "alternatives" | "phrase"> & { phrase: string }) => {
    const h = hints.get(t.path);
    out.push({ ...t, phrase: h?.phrase ?? t.phrase, guessed: h?.guessed ?? false, alternatives: h?.alternatives ?? [] });
  };
  const m = col(s, q.measure.column);
  term({ phrase: "measure", meaning: `${m.label}${m.timing === "night" ? ", for the night that ended that morning" : ""}`, path: "/measure/column", text: null, input: "column", unit: null });
  // when the measure is read matters only beside days picked by a rule or a weekday
  if (q.shape !== "trend" && q.groups.some((g) => !g.otherwise && (g.where.length || g.weekdays))) {
    const offsets = [0, 1, 2].filter((k) => k !== q.measure.offset);
    const nights = afterNights(q.groups[0]);
    term({
      phrase: "when",
      meaning: `${nameOf(m)} is read ${offsetPhrase(m.id, q.measure.offset, nights)} each ${nights ? "night" : "day"}`,
      path: "/measure/offset",
      text: offsetPhrase(m.id, q.measure.offset, nights),
      input: "choice",
      unit: null,
    });
    if (!hints.get("/measure/offset")?.alternatives) out.at(-1)!.alternatives = offsets.map((k) => ({ meaning: `Read ${offsetPhrase(m.id, k, nights)}`, value: k }));
    term({ phrase: "summed up by", meaning: `${STAT_WORDS[q.measure.stat]} of the days`, path: "/measure/stat", text: q.measure.stat, input: "choice", unit: null });
    if (!hints.get("/measure/stat")?.alternatives)
      out.at(-1)!.alternatives = (["mean", "median"] as const).filter((x) => x !== q.measure.stat).map((x) => ({ meaning: x === "mean" ? "The average of the days" : "The median of the days", value: x }));
    if (q.measure.stat === "share_above") {
      const input = inputOf(m.unit);
      term({ phrase: "above", meaning: `days with ${nameOf(m)} above ${labValue(m.id, m.unit, q.measure.cut!)}`, path: "/measure/cut", text: typedText(input, m.id, m.unit, q.measure.cut!), input, unit: input === "clock" ? null : m.unit });
    }
  }
  q.groups.forEach((g, i) => {
    const base = `/groups/${i}`;
    if (g.otherwise) {
      term({ phrase: g.label, meaning: otherwiseWords(q.groups[0]!), path: `${base}/otherwise`, text: null, input: "choice", unit: null });
      return;
    }
    g.where.forEach((f, j) => {
      const c = col(s, f.column);
      const path = `${base}/where/${j}`;
      if (f.op === "present" || f.op === "missing" || (f.value === 0 && isEventColumn(c.id, c.unit))) {
        term({ phrase: c.label, meaning: rule(s, f), path: `${path}/column`, text: null, input: "column", unit: null });
      } else {
        const input = inputOf(c.unit);
        term({ phrase: c.label, meaning: rule(s, f), path: `${path}/value`, text: typedText(input, c.id, c.unit, f.value as number), input, unit: input === "clock" ? null : c.unit });
      }
    });
    if (g.weekdays) term({ phrase: weekdaysWords(g.weekdays), meaning: `only ${weekdaysWords(g.weekdays)}`, path: `${base}/weekdays`, text: weekdaysWords(g.weekdays), input: "weekdays", unit: null });
    if (g.range) {
      const which = i === 0 ? "the first group" : "the second group";
      term({ phrase: "from", meaning: `${which} starts on ${labDate(parseIsoDate(g.range.from))}`, path: `${base}/range/from`, text: labDate(parseIsoDate(g.range.from)), input: "date", unit: null });
      term({ phrase: "to", meaning: `${which} ends on ${labDate(parseIsoDate(g.range.to))}`, path: `${base}/range/to`, text: labDate(parseIsoDate(g.range.to)), input: "date", unit: null });
    }
  });
  const from = parseIsoDate(q.window.from);
  const to = parseIsoDate(q.window.to);
  term({ phrase: "from", meaning: `the window starts on ${labDate(from)}`, path: "/window/from", text: labDate(from), input: "date", unit: null });
  term({ phrase: "to", meaning: `the window ends on ${labDate(to)}`, path: "/window/to", text: labDate(to), input: "date", unit: null });
  if (q.shape === "compare") {
    term({
      phrase: "compared with",
      meaning: q.matched ? "each day of the first group is compared with up to three similar days of the second" : "the first group is compared with every day of the second",
      path: "/matched",
      text: q.matched ? "similar days" : "all of them",
      input: "choice",
      unit: null,
    });
    out.at(-1)!.alternatives = [q.matched ? { meaning: "Compare with every day of the second group", value: false } : { meaning: "Compare each day with similar days (same weekday, close in date)", value: true }];
  }
  return out;
}

function relateTerms(s: LabSnap, q: RelateParams, hints: Map<string, TermHint>): LabTerm[] {
  const out: LabTerm[] = [];
  const term = (t: Omit<LabTerm, "guessed" | "alternatives">) => {
    const h = hints.get(t.path);
    out.push({ ...t, phrase: h?.phrase ?? t.phrase, guessed: h?.guessed ?? false, alternatives: h?.alternatives ?? [] });
  };
  const x = col(s, q.x);
  const y = col(s, q.y);
  term({ phrase: "first measure", meaning: x.label, path: "/x", text: null, input: "column", unit: null });
  term({ phrase: "second measure", meaning: y.label, path: "/y", text: null, input: "column", unit: null });
  term({ phrase: "lags", meaning: `each compared with the other 0 to ${q.maxLag ?? 7} days later`, path: "/maxLag", text: String(q.maxLag ?? 7), input: "number", unit: "none" });
  if (q.from) term({ phrase: "from", meaning: `from ${labDate(parseIsoDate(q.from))}`, path: "/from", text: labDate(parseIsoDate(q.from)), input: "date", unit: null });
  term({ phrase: "to", meaning: `to ${labDate(parseIsoDate(q.to!))}`, path: "/to", text: labDate(parseIsoDate(q.to!)), input: "date", unit: null });
  return out;
}

// ───────────────────────────────────────────────────────────── English

function workbenchEnglish(s: LabSnap, q: WorkbenchQuery): string {
  const m = col(s, q.measure.column);
  const window = `from ${windowWords(parseIsoDate(q.window.from), parseIsoDate(q.window.to))}`;
  if (q.shape === "trend") {
    const marked = q.groups.filter((g) => !g.otherwise).map((g) => groupWords(s, g));
    return `${m.label} ${window}, with its trend line${marked.length ? `, and ${marked.join(" and ")} marked` : ""}.`;
  }
  const when = measureWhen(m.id, q.measure.offset, q.groups[0], q.groups[0]);
  const what =
    q.measure.stat === "share_above"
      ? `How often ${nameOf(m)} was above ${labValue(m.id, m.unit, q.measure.cut!)}`
      : `${q.measure.stat === "median" ? "The median" : "The average"} ${nameOf(m)}`;
  const g0 = q.groups[0]!;
  const first = `${when ? `${when} ` : ""}${groupWords(s, g0)}`;
  if (q.shape === "summary") {
    if (!g0.where.length && !g0.weekdays && !g0.range) return `${what}, ${window}.`;
    return `${what} ${first}, ${window}.`;
  }
  let out = `${what} ${first} compared with ${groupWords(s, q.groups[1]!)}, ${window}.`;
  if (q.matched) out += " Each day of the first group is compared with up to three similar days of the second: the same weekday, close in date and alike the day before.";
  return out;
}

function relateEnglish(s: LabSnap, q: RelateParams): string {
  const x = col(s, q.x);
  const y = col(s, q.y);
  const window = q.from ? `from ${windowWords(parseIsoDate(q.from), parseIsoDate(q.to!))}` : `in the year to ${labDate(parseIsoDate(q.to!))}`;
  return `Does ${nameOf(x)} go with ${nameOf(y)}? Each is compared with the other on the same day and up to ${q.maxLag ?? 7} days later, ${window}, and a link is kept only when it clears the check for false discoveries and similar days show it too.`;
}

export function describeQuery(s: LabSnap, q: MeridianQuery, hints: Map<string, TermHint> = new Map()): QueryDescription {
  if (q.tool === "workbench") {
    const p = q.params as WorkbenchQuery;
    return { english: workbenchEnglish(s, p), pseudo: workbenchSql(s, p), terms: workbenchTerms(s, p, hints) };
  }
  const p = q.params as RelateParams;
  return { english: relateEnglish(s, p), pseudo: relateSql(s, p), terms: relateTerms(s, p, hints) };
}
