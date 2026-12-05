/**
 * The trade-off frontier (PLAN.md 21.5, A56): weeks that no other week beats on every priority
 * (sleep opportunity, workout hours, evening flexibility, study hours) at no more cost, where cost
 * is the smallest-change search's: real minutes moved plus 60 for each day changed (NOTES L9).
 *
 * The choices, day by day (a "day" is an evening and the night after it):
 * - lights-out on the night after it moves up to 90 minutes earlier or 60 later, in 15-minute
 *   steps (the wake time stays, so the next morning is untouched);
 * - each workout or study block that starts that day and is not locked or kept stays, moves to
 *   the closest open daytime slot (7 am to 6 pm) when it is in the evening, or is dropped when
 *   its kind is one of your priorities (so the frontier shows what dropping it costs).
 * A day's choices change only that day's evening, its night and its own blocks, so the measures
 * add up day by day. Each day's options are checked with the exact arithmetic (no new conflict or
 * broken rule); the days are then merged, keeping only the weeks no other beats (a Pareto merge).
 * A measure under a weekly maximum is merged by equality so the limit can be checked at the end.
 * Past 2,000 weeks after a merge, a well-spread subset is kept and the result says it is not
 * exhaustive. Every week returned is rebuilt and checked with the arithmetic, and its measures
 * must equal the merged sums.
 *
 * Plain TypeScript, no DOM.
 */
import type { BlockKind, PlanBlock, PlanConstraint, PlanEdit, PlanFrontier, PlanFrontierPoint, PlanMeasures, PlanPriority, PriorityKind } from "../contracts";
import { formatClock, weekdayName } from "../util/format";
import { weekdayOf } from "../util/tz";
import { blockName, checkBlocks, checkConstraints, planArithmetic } from "./arithmetic";
import { DAYTIME, EVENING, eveningOpen, newProblems, PENALTY_PER_DAY, problemKeys } from "./solver";
import { checkPriorities, PRIORITIES } from "./store";
import { dayIndex, elapsed, mondayOf, planChange, planClock, planDuration, planSpan } from "./time";

export const FRONTIER_EARLIER_MIN = 90;
export const FRONTIER_LATER_MIN = 60;
export const FRONTIER_MAX_POINTS = 200;
export const FRONTIER_MAX_SHOWN = 8;
/** Weeks kept after each day's merge before thinning to a well-spread subset. */
export const FRONTIER_MAX_STATES = 2000;
const STEP = 15;
/** A night keeps at least this long in bed. */
const MIN_NIGHT = 4 * 60;

export interface FrontierQuery {
  week: string;
  zone: string;
  blocks: PlanBlock[];
  priorities?: PlanPriority[];
  constraints?: PlanConstraint[];
  /** For tests: weeks kept after each merge before thinning (default `FRONTIER_MAX_STATES`). */
  maxStates?: number;
}

/** The order of every measure vector: the same as `PRIORITIES`. */
const KINDS: PriorityKind[] = PRIORITIES;
const WORD: Record<PriorityKind, string> = {
  sleep_opportunity: "sleep opportunity",
  workout_hours: "workouts",
  evening_flexibility: "evening time",
  study_hours: "study",
};
const KIND_OF_BLOCK: Partial<Record<BlockKind, PriorityKind>> = { workout: "workout_hours", study: "study_hours" };

type Mode = "max" | "eq" | "ignore";

/** One way to spend a day: what it does to the blocks, and what it changes. */
export interface DayOption {
  /** Changes to the measures, in `KINDS` order. */
  delta: number[];
  movedMin: number;
  changed: boolean;
  cost: number;
  edits: PlanEdit[];
  apply: (bs: PlanBlock[]) => PlanBlock[];
}

/** A day's raw choices before checking: one list per thing that can change, each choice a transform. */
export interface DayChoices {
  day: number;
  parts: { label: string; choices: { key: string; movedMin: number; edit: PlanEdit | null; apply: (bs: PlanBlock[]) => PlanBlock[] }[] }[];
}

const padOf = (b: PlanBlock): [number, number] => [b.start - (b.bufferBefore ?? 0), b.end + (b.bufferAfter ?? 0)];
const spanOf = (b: { start: number; end: number }) => planSpan(b.start, b.end);

export function measuresOf(week: string, zone: string, blocks: PlanBlock[]): PlanMeasures {
  const a = planArithmetic({ week, zone, blocks });
  return { sleep_opportunity: a.sleepOpportunityMin, workout_hours: a.totals.workout, evening_flexibility: eveningOpen(blocks).reduce((s, v) => s + v, 0), study_hours: a.totals.study };
}

/** The open daytime slot on the block's own day closest to where it is now, or null. */
function closestDaytime(b: PlanBlock, blocks: PlanBlock[]): PlanBlock | null {
  const d = dayIndex(b.start);
  const len = b.end - b.start;
  let best: PlanBlock | null = null;
  for (let s = d * 1440 + DAYTIME[0] + (b.bufferBefore ?? 0); s + len + (b.bufferAfter ?? 0) <= d * 1440 + DAYTIME[1]; s += STEP) {
    const c = { ...b, start: s, end: s + len };
    const [a, z] = padOf(c);
    if (blocks.some((o) => o.id !== b.id && o.kind !== "free" && padOf(o)[0] < z && a < padOf(o)[1])) continue;
    if (!best || Math.abs(s - b.start) < Math.abs(best.start - b.start) || (Math.abs(s - b.start) === Math.abs(best.start - b.start) && s > best.start)) best = c;
  }
  return best;
}

const inEvening = (b: PlanBlock, d: number) => {
  const [a, z] = padOf(b);
  return z > d * 1440 + EVENING[0] && a < d * 1440 + EVENING[1];
};

/**
 * Every day's raw choices (days −1 to 6: day −1 is the Sunday before, whose only choice is the
 * night ending Monday). Exported so tests can enumerate whole weeks by brute force.
 */
export function frontierChoices(q: FrontierQuery, active: Set<PriorityKind>): DayChoices[] {
  const monday = mondayOf(q.week)!;
  const keep = new Set((q.constraints ?? []).flatMap((c) => (c.type === "keep" ? [c.blockId] : [])));
  const movable = (b: PlanBlock) => !b.locked && !keep.has(b.id);
  const out: DayChoices[] = [];
  for (let d = -1; d <= 6; d++) {
    const parts: DayChoices["parts"] = [];
    const wake = d + 1;
    const night =
      wake <= 6
        ? q.blocks.filter((x) => x.kind === "sleep" && dayIndex(x.end - 1) === wake).sort((u, v) => elapsed(q.zone, monday, v.start, v.end) - elapsed(q.zone, monday, u.start, u.end) || u.start - v.start)[0]
        : undefined;
    if (night && movable(night)) {
      const choices: DayChoices["parts"][number]["choices"] = [{ key: "0", movedMin: 0, edit: null, apply: (bs) => bs }];
      for (let shift = -FRONTIER_EARLIER_MIN; shift <= FRONTIER_LATER_MIN; shift += STEP) {
        if (shift === 0) continue;
        const start = night.start + shift;
        if (night.end - start < MIN_NIGHT) continue;
        const moved = Math.abs(elapsed(q.zone, monday, night.start, start));
        const to = { start, end: night.end };
        choices.push({
          key: String(shift),
          movedMin: moved,
          edit: { blockId: night.id, change: shift < 0 ? "lengthened" : "shortened", from: { start: night.start, end: night.end }, to, movedMin: moved, text: `Lights-out before ${weekdayName(weekdayOf(monday + wake))}: ${planClock(night.start)} → ${planClock(start)}.` },
          apply: (bs) => bs.map((x) => (x.id === night.id ? { ...x, start } : x)),
        });
      }
      parts.push({ label: night.id, choices });
    }
    if (d >= 0) {
      for (const b of q.blocks.filter((x) => (x.kind === "workout" || x.kind === "study") && dayIndex(x.start) === d && movable(x)).sort((u, v) => u.start - v.start)) {
        const choices: DayChoices["parts"][number]["choices"] = [{ key: "keep", movedMin: 0, edit: null, apply: (bs) => bs }];
        if (inEvening(b, d)) {
          const place = closestDaytime(b, q.blocks);
          if (place) {
            const moved = Math.abs(elapsed(q.zone, monday, b.start, place.start));
            choices.push({
              key: "move",
              movedMin: moved,
              edit: { blockId: b.id, change: "moved", from: { start: b.start, end: b.end }, to: { start: place.start, end: place.end }, movedMin: moved, text: `${blockName(b)}: ${spanOf(b)} → ${spanOf(place)}.` },
              apply: (bs) => bs.map((x) => (x.id === b.id ? { ...x, start: place.start, end: place.end } : x)),
            });
          }
        }
        if (active.has(KIND_OF_BLOCK[b.kind]!)) {
          const len = elapsed(q.zone, monday, b.start, b.end);
          choices.push({
            key: "drop",
            movedMin: len,
            edit: { blockId: b.id, change: "removed", from: { start: b.start, end: b.end }, to: null, movedMin: len, text: `${blockName(b)} (${spanOf(b)}) dropped.` },
            apply: (bs) => bs.filter((x) => x.id !== b.id),
          });
        }
        parts.push({ label: b.id, choices });
      }
    }
    out.push({ day: d, parts });
  }
  return out;
}

/** Every combination of a day's parts' choices (or of a whole week's, for brute force). */
export function* combinations<T>(lists: T[][]): Generator<T[]> {
  const idx = lists.map(() => 0);
  if (lists.some((l) => l.length === 0)) return;
  for (;;) {
    yield idx.map((k, i) => lists[i]![k]!);
    let i = lists.length - 1;
    while (i >= 0 && ++idx[i]! === lists[i]!.length) idx[i--] = 0;
    if (i < 0) return;
  }
}

/** A weekly-total rule's problem key: checked on the whole week, not day by day. */
const isTotalKey = (k: string, cs: PlanConstraint[]) => k.startsWith("v:") && cs[Number(k.split(":")[1])]?.type === "weeklyTotal";

interface State {
  v: number[];
  movedMin: number;
  days: number;
  cost: number;
  picks: number[];
}

/** Whether `a` is at least as good as `b` everywhere (so `b` adds nothing). */
function covers(a: State, b: State, modes: Mode[]): boolean {
  if (a.cost > b.cost) return false;
  for (let k = 0; k < modes.length; k++) {
    const m = modes[k]!;
    if (m === "max" ? a.v[k]! < b.v[k]! : m === "eq" ? a.v[k] !== b.v[k] : false) return false;
  }
  return true;
}

/** The states no other covers; identical ones keep the first. */
export function paretoFilter<S extends State>(xs: S[], modes: Mode[]): S[] {
  const sum = (s: State) => s.v.reduce((t, x, k) => t + (modes[k] === "max" ? x : 0), 0);
  const order = xs.map((s, i) => ({ s, i, sum: sum(s) })).sort((a, b) => a.s.cost - b.s.cost || b.sum - a.sum || a.i - b.i);
  const kept: S[] = [];
  for (const { s } of order) if (!kept.some((k) => covers(k, s, modes))) kept.push(s);
  return kept;
}

/** Farthest-point sampling: `n` of `xs`, starting from `first`, each next the farthest from those chosen. */
function spread<S extends State>(xs: S[], n: number, modes: Mode[], first: S[]): S[] {
  if (xs.length <= n) return xs;
  const dims = modes.map((m, k) => (m === "ignore" ? -1 : k)).filter((k) => k >= 0);
  const lo = dims.map((k) => Math.min(...xs.map((s) => s.v[k]!)));
  const hi = dims.map((k) => Math.max(...xs.map((s) => s.v[k]!)));
  const cLo = Math.min(...xs.map((s) => s.cost));
  const cHi = Math.max(...xs.map((s) => s.cost));
  const coords = xs.map((s) => [...dims.map((k, j) => (hi[j]! > lo[j]! ? (s.v[k]! - lo[j]!) / (hi[j]! - lo[j]!) : 0)), cHi > cLo ? (s.cost - cLo) / (cHi - cLo) : 0]);
  const dist = new Float64Array(xs.length).fill(Infinity);
  const chosen: number[] = [];
  const take = (i: number) => {
    chosen.push(i);
    dist[i] = -1;
    for (let j = 0; j < xs.length; j++) {
      if (dist[j]! < 0) continue;
      let d2 = 0;
      for (let t = 0; t < coords[i]!.length; t++) d2 += (coords[i]![t]! - coords[j]![t]!) ** 2;
      if (d2 < dist[j]!) dist[j] = d2;
    }
  };
  for (const f of first) {
    const i = xs.indexOf(f);
    if (i >= 0 && dist[i]! >= 0 && chosen.length < n) take(i);
  }
  while (chosen.length < n) {
    let best = -1;
    for (let j = 0; j < xs.length; j++) if (dist[j]! >= 0 && (best < 0 || dist[j]! > dist[best]!)) best = j;
    if (best < 0) break;
    take(best);
  }
  return chosen.map((i) => xs[i]!);
}

const asMeasures = (v: number[]): PlanMeasures => Object.fromEntries(KINDS.map((k, i) => [k, v[i]!])) as PlanMeasures;

/** The trade-off frontier for a plan. Throws a plain `Error` for bad input. */
export function frontier(q: FrontierQuery): PlanFrontier {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const cs = q.constraints ?? [];
  const problem = checkBlocks(q.blocks) ?? checkConstraints(cs) ?? (q.priorities === undefined ? null : checkPriorities(q.priorities));
  if (problem) throw new Error(problem);
  const priorities: PlanPriority[] = q.priorities?.length ? q.priorities.map((p) => ({ kind: p.kind, weight: p.weight })) : KINDS.map((kind) => ({ kind, weight: 1 }));
  const weight = (k: PriorityKind) => priorities.find((p) => p.kind === k)?.weight ?? 0;
  const active = new Set(KINDS.filter((k) => weight(k) > 0));
  if (!active.size) throw new Error("At least one priority needs a weight above 0.");
  // a measure under a weekly maximum (or limited while not a priority) is merged by equality
  const limited = (k: PriorityKind) => cs.some((c) => c.type === "weeklyTotal" && c.kind === (k === "sleep_opportunity" ? "sleep" : k === "workout_hours" ? "workout" : k === "study_hours" ? "study" : null) && (c.max !== undefined || !active.has(k)));
  const modes: Mode[] = KINDS.map((k) => (limited(k) ? "eq" : active.has(k) ? "max" : "ignore"));

  const start = planArithmetic({ week: q.week, zone: q.zone, blocks: q.blocks, constraints: cs });
  const before = problemKeys(start, cs);
  const baseV = KINDS.map((k) => measuresOf(q.week, q.zone, q.blocks)[k]);

  // each day's options, checked with the arithmetic and pruned to those no other option of the day beats
  const days = frontierChoices(q, active).map((day) => {
    const options: DayOption[] = [];
    for (const combo of combinations(day.parts.map((p) => p.choices))) {
      const blocks = combo.reduce((bs, c) => c.apply(bs), q.blocks);
      const a = planArithmetic({ week: q.week, zone: q.zone, blocks, base: q.blocks, constraints: cs });
      if (newProblems(a, before, cs).some((k) => !isTotalKey(k, cs))) continue;
      const m = [a.sleepOpportunityMin, a.totals.workout, eveningOpen(blocks).reduce((s, v) => s + v, 0), a.totals.study];
      const movedMin = combo.reduce((s, c) => s + c.movedMin, 0);
      const changed = combo.some((c) => c.edit !== null);
      options.push({ delta: m.map((x, k) => x - baseV[k]!), movedMin, changed, cost: movedMin + (changed ? PENALTY_PER_DAY : 0), edits: combo.flatMap((c) => (c.edit ? [c.edit] : [])), apply: (bs) => combo.reduce((x, c) => c.apply(x), bs) });
    }
    const asStates = options.map((o, i) => ({ v: o.delta, movedMin: o.movedMin, days: o.changed ? 1 : 0, cost: o.cost, picks: [i] }));
    const keepIdx = paretoFilter(asStates, modes).map((s) => s.picks[0]!);
    return { day: day.day, options: keepIdx.map((i) => options[i]!), raw: options.length };
  });
  const combinationCount = days.reduce((p, d) => p * Math.max(1, d.raw), 1);

  // merge the days
  let states: State[] = [{ v: [0, 0, 0, 0], movedMin: 0, days: 0, cost: 0, picks: [] }];
  let exhaustive = true;
  for (const d of days) {
    if (d.options.length <= 1) {
      states = states.map((s) => ({ ...s, picks: [...s.picks, 0] }));
      continue;
    }
    const next: State[] = [];
    for (const s of states) {
      d.options.forEach((o, i) => {
        next.push({ v: s.v.map((x, k) => x + o.delta[k]!), movedMin: s.movedMin + o.movedMin, days: s.days + (o.changed ? 1 : 0), cost: s.cost + o.cost, picks: [...s.picks, i] });
      });
    }
    states = paretoFilter(next, modes);
    const cap = q.maxStates ?? FRONTIER_MAX_STATES;
    if (states.length > cap) {
      exhaustive = false;
      const zero = states.find((s) => s.cost === 0)!;
      states = spread(states, cap, modes, [zero]);
    }
  }

  // rebuild each week, check it whole, and keep it only if the sums hold
  const score = (v: number[]) => KINDS.reduce((t, k, i) => t + (weight(k) * v[i]!) / 60, 0);
  const built: (State & { point: PlanFrontierPoint })[] = [];
  for (const s of states) {
    const picked = s.picks.map((k, i) => days[i]!.options[k]);
    const blocks = picked.reduce((bs, o) => (o ? o.apply(bs) : bs), q.blocks);
    const a = planArithmetic({ week: q.week, zone: q.zone, blocks, base: q.blocks, constraints: cs });
    if (newProblems(a, before, cs).length) continue; // a weekly total over its limit, or under a minimum the plan kept
    const m = measuresOf(q.week, q.zone, blocks);
    const v = KINDS.map((k) => m[k]);
    if (v.some((x, k) => x !== baseV[k]! + s.v[k]!)) throw new Error("The frontier's sums do not match the arithmetic; days are not independent here.");
    const edits = picked.flatMap((o) => o?.edits ?? []);
    const change = asMeasures(s.v);
    const said = KINDS.filter((k) => s.v[KINDS.indexOf(k)] !== 0).map((k) => `${WORD[k]} ${planChange(change[k])}`).join(", ") || "no priority changes";
    const text = s.days === 0 ? "The plan as it is." : `${said[0]!.toUpperCase()}${said.slice(1)}; ${s.days} ${s.days === 1 ? "day" : "days"} changed, ${planDuration(s.movedMin)} moved.`;
    built.push({ ...s, point: { id: "", blocks, edits, measures: m, change, movedMin: s.movedMin, daysChanged: s.days, cost: s.cost, score: Math.round(score(s.v) * 100) / 100, text } });
  }
  // the limits hold now, so every measure you rank is compared as more-is-better again
  const finalModes = KINDS.map((k): Mode => (active.has(k) ? "max" : "ignore"));
  const frontierStates = paretoFilter(built, finalModes);
  const found = frontierStates.length;
  const current = frontierStates.find((s) => s.cost === 0)!;
  const best = [...frontierStates].sort((a, b) => b.point.score - a.point.score || a.cost - b.cost)[0]!;
  const listed = spread(frontierStates, FRONTIER_MAX_POINTS, finalModes, [current, best]);
  const ordered = [current, ...listed.filter((s) => s !== current).sort((a, b) => b.point.score - a.point.score || a.cost - b.cost)];
  ordered.forEach((s, i) => (s.point.id = i === 0 ? "current" : `w${i}`));
  const shown = spread(ordered, FRONTIER_MAX_SHOWN, finalModes, [current, best]);
  const shownIds = ordered.filter((s) => shown.includes(s)).map((s) => s.point.id);

  const lines = [
    `${found} ${found === 1 ? "week is" : "weeks are"} on the frontier: no other week the planner can make is better on every priority (${KINDS.filter((k) => active.has(k)).map((k) => WORD[k]).join(", ")}) for no more change.`,
    `Choices: lights-out up to ${planDuration(FRONTIER_EARLIER_MIN)} earlier or ${planDuration(FRONTIER_LATER_MIN)} later, evening workouts and study moved into the same day's daytime (${formatClock(DAYTIME[0])} to ${formatClock(DAYTIME[1])}), or dropped; locked and kept blocks never change.`,
    exhaustive ? `Every one of the ${combinationCount.toLocaleString("en-US")} weeks these choices make was weighed.` : `The choices make ${combinationCount.toLocaleString("en-US")} weeks; a well-spread set of the best was kept at each step, so a few frontier weeks may be missing.`,
  ];
  if (found > ordered.length) lines.push(`${ordered.length} of them are listed, spread across the frontier.`);
  return { week: q.week, zone: q.zone, priorities, measures: asMeasures(baseV), points: ordered.map((s) => s.point), found, shown: shownIds, exhaustive, combinations: combinationCount, lines };
}
