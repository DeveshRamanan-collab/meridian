/**
 * What if? (PLAN.md 10.5): the rules for laying a plan's blocks on a week, for moving and
 * resizing them, and for saying a block in words.
 *
 * Plain TypeScript with no DOM. Nothing here adds up a plan: sleep opportunity, free time and
 * conflicts are the planner's own arithmetic (`planArithmetic`, the same function the core
 * runs), and history and forecasts come from the core.
 */
import type { BlockKind, IsoWeek, PlanBlock, PlanConflict, PlanMinute } from "@/contracts";
import { PLAN_MINUTE_MAX, PLAN_MINUTE_MIN, mondayOf, planDuration } from "@/planner/time";
import { formatClock, formatDay, formatWeek } from "@/ui/format";
import { isoDate, isoWeekOf } from "@/util/tz";

export const DAY_MIN = 1440;
/** Blocks sit on a 15-minute grid (PLAN.md 10.5). */
export const STEP = 15;
/** A buffer is at most this long (the planner's own limit). */
export const BUFFER_MAX = 240;
export const LABEL_MAX = 120;
export const TITLE_MAX = 120;

// ───────────────────────────────────────────────────────────── kinds

export interface KindInfo {
  kind: BlockKind;
  label: string;
  /** The design token the block is drawn in. */
  tone: string;
  /** A new block's start, in minutes from its day's midnight, and its length. */
  at: number;
  minutes: number;
  /** Classes and shifts are fixed: they start locked. */
  locked: boolean;
}

export const KINDS: readonly KindInfo[] = [
  { kind: "sleep", label: "Sleep", tone: "sleep", at: 23 * 60, minutes: 8 * 60, locked: false },
  { kind: "class", label: "Class", tone: "plan", at: 10 * 60, minutes: 60, locked: true },
  { kind: "shift", label: "Shift", tone: "plan", at: 9 * 60, minutes: 8 * 60, locked: true },
  { kind: "study", label: "Study", tone: "mind", at: 14 * 60, minutes: 90, locked: false },
  { kind: "meal", label: "Meal", tone: "fuel", at: 12 * 60 + 30, minutes: 30, locked: false },
  { kind: "workout", label: "Workout", tone: "move", at: 18 * 60, minutes: 60, locked: false },
  { kind: "commute", label: "Commute", tone: "env", at: 8 * 60, minutes: 30, locked: false },
  { kind: "commitment", label: "Commitment", tone: "neutral", at: 15 * 60, minutes: 60, locked: false },
  // Planned time off is "Leisure" here and in the planner's sums. "Free time" is the name of the hours nothing covers, which a leisure block takes from.
  { kind: "free", label: "Leisure", tone: "recover", at: 20 * 60, minutes: 120, locked: false },
];

const kindByName = new Map(KINDS.map((k) => [k.kind, k]));

export function kindOf(kind: BlockKind): KindInfo {
  return kindByName.get(kind)!;
}

/** A block's name: your label, or its kind. */
export function blockTitle(b: Pick<PlanBlock, "kind" | "label">): string {
  return b.label?.trim() || kindOf(b.kind).label;
}

// ───────────────────────────────────────────────────────────── the week on screen

/**
 * The calendar's columns: the Sunday before (its evening holds the start of Monday's night),
 * Monday to Sunday, and the Monday after (its morning holds the end of Sunday's night).
 */
export const COLUMNS: readonly number[] = [-1, 0, 1, 2, 3, 4, 5, 6, 7];

export function isEdgeColumn(day: number): boolean {
  return day < 0 || day > 6;
}

/** The ISO date of a column, or null for a week that cannot be read. */
export function columnDate(week: IsoWeek, day: number): string | null {
  const monday = mondayOf(week);
  return monday === null ? null : isoDate(monday + day);
}

/** The week after the one given. */
export function weekAfter(week: IsoWeek, by = 1): IsoWeek | null {
  const monday = mondayOf(week);
  return monday === null ? null : weekOfDay(monday + 7 * by);
}

/** The ISO week a day number falls in. */
export function weekOfDay(dayNumber: number): IsoWeek {
  const w = isoWeekOf(dayNumber);
  return `${w.isoYear}-W${String(w.week).padStart(2, "0")}` as IsoWeek;
}

/**
 * The week a plan opens on: the one after the newest week on record, or the one after the
 * week today falls in when nothing is imported.
 */
export function openingWeek(newest: IsoWeek | null, todayDayNumber: number): IsoWeek {
  return (newest && weekAfter(newest)) || weekAfter(weekOfDay(todayDayNumber))!;
}

// ───────────────────────────────────────────────────────────── blocks as pieces of columns

export interface Piece {
  blockId: string;
  /** −1 to 7: the column this piece is drawn in. */
  day: number;
  /** Minutes from that day's midnight, 0 to 1440. */
  from: number;
  to: number;
  /** "block" is the block itself; a buffer is the time it needs before or after. */
  part: "block" | "before" | "after";
  /** This piece holds the block's own start or end, where an edge can be dragged. */
  hasStart: boolean;
  hasEnd: boolean;
}

function piecesOfSpan(blockId: string, start: number, end: number, part: Piece["part"], own: { start: number; end: number }): Piece[] {
  const out: Piece[] = [];
  const lo = Math.max(start, PLAN_MINUTE_MIN);
  const hi = Math.min(end, PLAN_MINUTE_MAX);
  for (let day = Math.floor(lo / DAY_MIN); day * DAY_MIN < hi; day++) {
    const from = Math.max(lo, day * DAY_MIN);
    const to = Math.min(hi, (day + 1) * DAY_MIN);
    if (to <= from) continue;
    out.push({ blockId, day, from: from - day * DAY_MIN, to: to - day * DAY_MIN, part, hasStart: part === "block" && from === own.start, hasEnd: part === "block" && to === own.end });
  }
  return out;
}

/** A block cut at each midnight, with its buffers as their own pieces. */
export function piecesOf(b: PlanBlock): Piece[] {
  const own = { start: b.start, end: b.end };
  return [
    ...(b.bufferBefore ? piecesOfSpan(b.id, b.start - b.bufferBefore, b.start, "before", own) : []),
    ...piecesOfSpan(b.id, b.start, b.end, "block", own),
    ...(b.bufferAfter ? piecesOfSpan(b.id, b.end, b.end + b.bufferAfter, "after", own) : []),
  ];
}

/** A piece with its place across the column: blocks that overlap sit side by side. */
export interface Placed extends Piece {
  lane: number;
  lanes: number;
}

/**
 * Every block's pieces by column. Blocks that overlap in a column share its width; a buffer takes
 * its own block's place, so a buffer that runs into another block is drawn over it.
 */
export function placeBlocks(blocks: readonly PlanBlock[]): Map<number, Placed[]> {
  const byDay = new Map<number, Piece[]>();
  for (const b of blocks) for (const p of piecesOf(b)) (byDay.get(p.day) ?? byDay.set(p.day, []).get(p.day)!).push(p);
  const out = new Map<number, Placed[]>();
  for (const [day, pieces] of byDay) {
    const own = pieces.filter((p) => p.part === "block").sort((a, b) => a.from - b.from || a.to - b.to || (a.blockId < b.blockId ? -1 : 1));
    const place = new Map<string, { lane: number; lanes: number }>();
    let cluster: Piece[] = [];
    let clusterEnd = -1;
    let laneEnds: number[] = [];
    const close = () => {
      for (const p of cluster) place.get(p.blockId)!.lanes = laneEnds.length;
      cluster = [];
      laneEnds = [];
    };
    for (const p of own) {
      if (cluster.length && p.from >= clusterEnd) close();
      let lane = laneEnds.findIndex((end) => end <= p.from);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = p.to;
      place.set(p.blockId, { lane, lanes: 1 });
      cluster.push(p);
      clusterEnd = Math.max(clusterEnd, p.to);
    }
    close();
    out.set(
      day,
      pieces.map((p) => ({ ...p, ...(place.get(p.blockId) ?? { lane: 0, lanes: 1 }) })),
    );
  }
  return out;
}

/** Where two blocks, or a buffer and a block, run into each other, as pieces of columns. */
export function conflictPieces(conflicts: readonly PlanConflict[]): Map<number, { from: number; to: number; kind: PlanConflict["kind"]; locked: boolean }[]> {
  const out = new Map<number, { from: number; to: number; kind: PlanConflict["kind"]; locked: boolean }[]>();
  for (const c of conflicts) {
    for (const p of piecesOfSpan("", c.from, c.to, "block", { start: c.from, end: c.to })) {
      const list = out.get(p.day) ?? out.set(p.day, []).get(p.day)!;
      if (!list.some((x) => x.from === p.from && x.to === p.to)) list.push({ from: p.from, to: p.to, kind: c.kind, locked: c.locked });
    }
  }
  return out;
}

/** The ids of blocks in any conflict. */
export function conflicted(conflicts: readonly PlanConflict[]): Set<string> {
  return new Set(conflicts.flatMap((c) => [c.a, c.b]));
}

/** Blocks of the plan it started from that have since moved, changed length or gone: drawn as outlines where they were. */
export function ghostsOf(blocks: readonly PlanBlock[], base: readonly PlanBlock[]): PlanBlock[] {
  const now = new Map(blocks.map((b) => [b.id, b]));
  return base.filter((b) => {
    const n = now.get(b.id);
    return !n || n.start !== b.start || n.end !== b.end;
  });
}

// ───────────────────────────────────────────────────────────── moving and resizing

export function snap(m: number, step = STEP): number {
  return Math.round(m / step) * step;
}

/** The edges of every other block, buffers included, for a dragged edge to catch on. */
export function edgesOf(blocks: readonly PlanBlock[], exceptId: string): number[] {
  const out = new Set<number>();
  for (const b of blocks) {
    if (b.id === exceptId) continue;
    out.add(b.start - (b.bufferBefore ?? 0));
    out.add(b.start);
    out.add(b.end);
    out.add(b.end + (b.bufferAfter ?? 0));
  }
  return [...out];
}

/**
 * Where a dragged edge lands: on another block's edge when the pointer is within `within`
 * minutes of one, otherwise on the 15-minute grid.
 */
export function snapEdge(raw: number, edges: readonly number[], within = 7): number {
  let best: number | null = null;
  for (const e of edges) if (Math.abs(e - raw) <= within && (best === null || Math.abs(e - raw) < Math.abs(best - raw))) best = e;
  return best ?? snap(raw);
}

/** A block moved by whole minutes, kept inside the plan's range with its length unchanged. */
export function moveBlock(b: PlanBlock, by: number): PlanBlock {
  const length = b.end - b.start;
  const start = Math.min(Math.max(b.start + by, PLAN_MINUTE_MIN), PLAN_MINUTE_MAX - length);
  return start === b.start ? b : { ...b, start, end: start + length };
}

/** A block with one edge put at a minute: never shorter than one step, never outside the plan's range. */
export function resizeBlock(b: PlanBlock, edge: "start" | "end", to: number): PlanBlock {
  if (edge === "start") {
    const start = Math.min(Math.max(Math.round(to), PLAN_MINUTE_MIN), b.end - STEP);
    return start === b.start ? b : { ...b, start };
  }
  const end = Math.max(Math.min(Math.round(to), PLAN_MINUTE_MAX), b.start + STEP);
  return end === b.end ? b : { ...b, end };
}

/** What a drag is doing to a block. */
export type Grip = "move" | "start" | "end";

/**
 * A block after a drag of `by` minutes from where it was when the drag began. A move keeps the
 * block's own offset from the grid (a class at 10:50 stays on :50 or catches another block's
 * edge); an edge lands on the grid or on another block's edge.
 */
export function dragged(original: PlanBlock, grip: Grip, by: number, edges: readonly number[]): PlanBlock {
  if (original.locked) return original;
  if (grip === "move") {
    const length = original.end - original.start;
    const rawStart = original.start + by;
    // Either end may catch an edge; the closer catch wins.
    const startCatch = snapEdge(rawStart, edges, 7);
    const endCatch = snapEdge(rawStart + length, edges, 7) - length;
    const gridStart = original.start + snap(by);
    const caught = [startCatch, endCatch].filter((s) => s !== snap(rawStart) && s !== snap(rawStart + length) - length);
    const start = caught.length ? caught.reduce((a, c) => (Math.abs(c - rawStart) < Math.abs(a - rawStart) ? c : a)) : gridStart;
    return moveBlock(original, start - original.start);
  }
  const raw = (grip === "start" ? original.start : original.end) + by;
  return resizeBlock(original, grip, snapEdge(raw, edges));
}

// ───────────────────────────────────────────────────────────── making blocks

/** An id the planner accepts that no block in the plan has yet. */
export function newBlockId(blocks: readonly PlanBlock[], kind: BlockKind): string {
  const taken = new Set(blocks.map((b) => b.id));
  for (let n = 1; ; n++) {
    const id = `you-${kind}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** A new block of a kind on a plan day (0 = Monday), at the kind's usual time or at `at`. */
export function newBlock(blocks: readonly PlanBlock[], kind: BlockKind, day: number, at?: number): PlanBlock {
  const k = kindOf(kind);
  const start = day * DAY_MIN + snap(at ?? k.at);
  const fitted = moveBlock({ id: newBlockId(blocks, kind), kind, start, end: start + k.minutes, locked: false, source: "you" }, 0);
  return { ...fitted, locked: k.locked };
}

/** A copy of a block, on the same day a step later, or where `at` says. */
export function duplicateOf(blocks: readonly PlanBlock[], b: PlanBlock, start = b.start + DAY_MIN): PlanBlock {
  const copy: PlanBlock = { ...b, id: newBlockId(blocks, b.kind), source: "you", start, end: start + (b.end - b.start) };
  return moveBlock(copy, 0);
}

export function replaceBlock(blocks: readonly PlanBlock[], next: PlanBlock): PlanBlock[] {
  return blocks.map((b) => (b.id === next.id ? next : b));
}

/** Whether two plans hold the same blocks, in any order. */
export function samePlan(a: readonly PlanBlock[], b: readonly PlanBlock[]): boolean {
  if (a.length !== b.length) return false;
  const key = (x: PlanBlock) => [x.id, x.kind, x.start, x.end, x.locked, x.bufferBefore ?? 0, x.bufferAfter ?? 0, x.label ?? "", x.activity ?? ""].join("|");
  const seen = new Set(a.map(key));
  return b.every((x) => seen.has(key(x)));
}

/**
 * A plan as one string: what history and forecasts are read under. Labels are left out, because
 * no answer depends on what a block is called.
 */
export function planKey(blocks: readonly PlanBlock[]): string {
  return [...blocks]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((b) => [b.id, b.kind, b.start, b.end, b.locked ? 1 : 0, b.bufferBefore ?? 0, b.bufferAfter ?? 0, b.activity ?? ""].join(":"))
    .join(";");
}

/** The plan's blocks in the order the keyboard walks them: by start, then by end. */
export function inOrder(blocks: readonly PlanBlock[]): PlanBlock[] {
  return [...blocks].sort((a, b) => a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : 1));
}

/** The block the keyboard goes to next (`by` 1) or before (−1); stops at the ends. */
export function neighbour(blocks: readonly PlanBlock[], id: string | null, by: 1 | -1): PlanBlock | null {
  const list = inOrder(blocks);
  if (list.length === 0) return null;
  const i = list.findIndex((b) => b.id === id);
  if (i < 0) return by > 0 ? list[0]! : list[list.length - 1]!;
  return list[Math.min(Math.max(i + by, 0), list.length - 1)]!;
}

/** A buffer as the planner takes it: whole minutes from 0 to 240. */
export function bufferOf(text: string | number): number {
  const n = typeof text === "number" ? text : Number(text.trim());
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(Math.round(n), 0), BUFFER_MAX);
}

/** A block with a buffer set; 0 takes the buffer away. */
export function withBuffer(b: PlanBlock, side: "before" | "after", minutes: number): PlanBlock {
  const next: PlanBlock = { ...b };
  const key = side === "before" ? "bufferBefore" : "bufferAfter";
  const m = bufferOf(minutes);
  if (m > 0) next[key] = m;
  else delete next[key];
  return next;
}

/** A block with your name for it; an empty name goes back to the kind's. */
export function withLabel(b: PlanBlock, text: string): PlanBlock {
  const next: PlanBlock = { ...b };
  const label = text.slice(0, LABEL_MAX);
  if (label.trim()) next.label = label;
  else delete next.label;
  return next;
}

// ───────────────────────────────────────────────────────────── words

/** A scenario's name until you give it one. */
export function defaultTitle(week: IsoWeek): string {
  return `Plan for ${formatWeek(week).toLowerCase()}`;
}

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function dayName(day: number): string {
  return DAY_NAMES[((day % 7) + 7) % 7]!;
}

/** "Tue 6:00 pm" for a plan minute. */
export function minuteWords(m: PlanMinute): string {
  const day = Math.floor(m / DAY_MIN);
  return `${dayName(day)} ${formatClock(m - day * DAY_MIN)}`;
}

/** "Mon 11:00 pm to Tue 7:00 am", or "Tue 6:00 pm to 7:00 pm" within one day. */
export function spanWords(b: Pick<PlanBlock, "start" | "end">): string {
  const a = Math.floor(b.start / DAY_MIN);
  // A block that ends at midnight ends on the day it started.
  const z = Math.floor((b.end - 1) / DAY_MIN);
  const endClock = formatClock(b.end - Math.floor(b.end / DAY_MIN) * DAY_MIN);
  return a === z ? `${minuteWords(b.start)} to ${endClock}` : `${minuteWords(b.start)} to ${dayName(Math.floor(b.end / DAY_MIN))} ${endClock}`;
}

/** One line for a screen reader and the inspector: "Sleep, Mon 11:00 pm to Tue 7:00 am, 8 h 00 min, locked". */
export function blockLine(b: PlanBlock): string {
  const buffers = [b.bufferBefore ? `${b.bufferBefore} min before` : null, b.bufferAfter ? `${b.bufferAfter} min after` : null].filter(Boolean).join(" and ");
  return [blockTitle(b), spanWords(b), planDuration(b.end - b.start), buffers ? `needs ${buffers}` : null, b.locked ? "locked" : null].filter(Boolean).join(", ");
}

/** A column's heading: "Mon 30 Nov". */
export function columnWords(week: IsoWeek, day: number): string {
  const date = columnDate(week, day);
  return date ? formatDay(date) : dayName(day);
}

const LEFT_OUT: Record<string, string> = { travel: "for travel", "exam tag": "for an exam tag", "fewer than four nights recorded": "for having fewer than four nights recorded" };

/** The weeks the usual week left out and why, in one sentence, or null when none were. The reasons are the core's. */
export function leftOutWords(excluded: readonly { reason: string }[]): string | null {
  if (excluded.length === 0) return null;
  const counts = new Map<string, number>();
  for (const x of excluded) counts.set(x.reason, (counts.get(x.reason) ?? 0) + 1);
  const why = (reason: string) => LEFT_OUT[reason] ?? `(${reason})`;
  const head = `${excluded.length} ${excluded.length === 1 ? "week was" : "weeks were"} left out`;
  if (counts.size === 1) return `${head} ${why(excluded[0]!.reason)}.`;
  return `${head}: ${[...counts].map(([reason, n]) => `${n} ${why(reason)}`).join(", ")}.`;
}

/** How many of the weeks left out were left out for a mark the person can ask to ignore: travel or an exam tag (PLAN.md 21.2). */
export function markedWeeks(excluded: readonly { reason: string }[]): number {
  return excluded.filter((x) => x.reason === "travel" || x.reason === "exam tag").length;
}

/** True when the usual week is empty because every recent week counted as travel, which is what a wrong time zone in Settings looks like. */
export function looksLikeWrongZone(u: { fromWeeks: readonly unknown[]; excluded: readonly { reason: string }[] }): boolean {
  return u.fromWeeks.length === 0 && u.excluded.length >= 8 && u.excluded.every((x) => x.reason === "travel");
}

/** Where a plan started, in words. */
export function baseWords(base: string): string {
  return base === "usual" ? "your usual week" : base === "calendar" ? "a calendar" : base === "empty" ? "an empty week" : "a saved scenario";
}
