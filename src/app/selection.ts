/**
 * The shared selection (PLAN.md 9): one store that every panel reads, so a brush on a
 * chart, a click on the body, a picked day or a cohort is the same selection everywhere.
 *
 *  - One writer at a time, many readers. A view proposes a change with `propose`; the store
 *    applies it and remembers the previous selection as a breadcrumb. Panels never talk to
 *    each other.
 *  - Breadcrumbs: `crumbs` is the path from the week down to the current selection.
 *    `stepBack()` goes up one, `backToWeek()` returns to the whole week, and `goToCrumb(i)`
 *    jumps to any step. Stepping back can be undone with `stepForward()`.
 *  - Serialisable: a `Selection` is plain data (the contract type), so bookmarks, Canvas
 *    cards and Claude's "Go to" chips all carry the same shape.
 *
 * The week on screen is part of the selection: its first breadcrumb. Changing the week
 * resets the path.
 */
import { batch, computed, signal, type ReadonlySignal } from "@preact/signals";
import type { IsoWeek, Selection, SnapshotId, TimeRange, ViewId } from "@/contracts";
import { DEFAULT_ZONE, formatRange, formatWeek, isoWeekMonday } from "@/ui/format";
import { dayStartUtc, isoWeekOf, localDayOf } from "@/util/tz";
import { onVaultSwitch } from "./core";

export interface Crumb {
  label: string;
  selection: Selection;
}

export type Origin = Selection["origin"];

/** The week before any vault has said which weeks it has. */
export const NO_WEEK: IsoWeek = "1970-W01";

const zoneSignal = signal<string>(DEFAULT_ZONE);
const snapshotSignal = signal<SnapshotId>("");
const weekSignal = signal<IsoWeek>(NO_WEEK);
const weeksSignal = signal<IsoWeek[]>([]);
const crumbsSignal = signal<Crumb[]>([]);
const forwardSignal = signal<Crumb[]>([]);

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function parseWeek(week: IsoWeek): { year: number; week: number } {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  return m ? { year: Number(m[1]), week: Number(m[2]) } : { year: 1970, week: 1 };
}

/** The ISO week containing an instant, in the display zone. */
export function weekOf(t: number, zone = zoneSignal.peek()): IsoWeek {
  const { isoYear, week } = isoWeekOf(localDayOf(zone, t));
  return `${isoYear}-W${pad2(week)}`;
}

/** Monday 00:00 to the next Monday 00:00 in the display zone, as UTC seconds. */
export function weekRange(week: IsoWeek, zone = zoneSignal.peek()): TimeRange {
  const { year, week: wk } = parseWeek(week);
  const monday = isoWeekMonday(year, wk);
  return { start: dayStartUtc(zone, monday), end: dayStartUtc(zone, monday + 7) };
}

/** The week before or after, by calendar (not limited to weeks that have data). */
export function shiftWeek(week: IsoWeek, by: number, zone = zoneSignal.peek()): IsoWeek {
  const { year, week: wk } = parseWeek(week);
  const monday = isoWeekMonday(year, wk) + by * 7;
  const { isoYear, week: w } = isoWeekOf(monday);
  void zone;
  return `${isoYear}-W${pad2(w)}`;
}

function weekSelection(week: IsoWeek, view: ViewId): Selection {
  return {
    snapshot: snapshotSignal.peek(),
    ranges: [weekRange(week)],
    alignment: "clock",
    metrics: [],
    origin: { view, gesture: "link" },
  };
}

function describe(next: Selection, prev: Selection): string {
  if (next.entity && next.entity !== prev.entity) return next.entity.kind === "night" ? "Night" : next.entity.kind;
  if (next.region && next.region !== prev.region) return next.region;
  if (next.cohort && next.cohort !== prev.cohort) return "Cohort";
  const r = next.ranges[0];
  if (r) return formatRange(r, zoneSignal.peek());
  return "Selection";
}

// ───────────────────────────────────────────────────────────── reading

/** The week on screen. */
export const week: ReadonlySignal<IsoWeek> = weekSignal;

/** Weeks that have a briefing, oldest first. Empty until the core has answered. */
export const weeks: ReadonlySignal<IsoWeek[]> = weeksSignal;

/** The newest of those weeks. A week's label is written beside it, so a week of an earlier year says its year. */
export const latestWeek: ReadonlySignal<IsoWeek | undefined> = computed(() => weeksSignal.value[weeksSignal.value.length - 1]);

/** The path from the week to the current selection. Never empty once a week is set. */
export const crumbs: ReadonlySignal<Crumb[]> = crumbsSignal;

/** The selection every panel follows. */
export const selection: ReadonlySignal<Selection> = computed(() => {
  const list = crumbsSignal.value;
  return list[list.length - 1]?.selection ?? weekSelection(weekSignal.value, "app");
});

/** True when the selection is narrower than the whole week. */
export const isNarrowed: ReadonlySignal<boolean> = computed(() => crumbsSignal.value.length > 1);

export const canStepForward: ReadonlySignal<boolean> = computed(() => forwardSignal.value.length > 0);

export const displayZone: ReadonlySignal<string> = zoneSignal;

/** The snapshot the views read: HEAD, or an older one while the time machine is open. */
export const viewSnapshot: ReadonlySignal<SnapshotId> = snapshotSignal;

// ───────────────────────────────────────────────────────────── writing

/** Show a week. Resets the breadcrumb path to that week. */
export function setWeek(next: IsoWeek, view: ViewId = "app"): void {
  batch(() => {
    weekSignal.value = next;
    crumbsSignal.value = [{ label: formatWeek(next), selection: weekSelection(next, view) }];
    forwardSignal.value = [];
  });
}

/** Previous (`-1`) or next (`+1`) week. Stays within the weeks that have data when they are known. */
export function stepWeek(by: -1 | 1): void {
  const list = weeksSignal.peek();
  const current = weekSignal.peek();
  if (list.length > 0) {
    const i = list.indexOf(current);
    const next = i < 0 ? list[list.length - 1] : list[Math.min(list.length - 1, Math.max(0, i + by))];
    if (next && next !== current) setWeek(next);
    return;
  }
  setWeek(shiftWeek(current, by));
}

/** True when there is an earlier (`-1`) or later (`+1`) week to step to. */
export function canStepWeek(by: -1 | 1): boolean {
  const list = weeksSignal.value;
  if (list.length === 0) return true;
  const i = list.indexOf(weekSignal.value);
  return by < 0 ? i > 0 : i >= 0 && i < list.length - 1;
}

export function setWeeks(list: IsoWeek[]): void {
  weeksSignal.value = list.slice().sort();
}

export function setDisplayZone(zone: string): void {
  if (zone === zoneSignal.peek()) return;
  zoneSignal.value = zone;
  setWeek(weekSignal.peek());
}

/**
 * A different vault is on screen. Its weeks, snapshots and time zone are its own, so the
 * path, the week and the snapshot go back to where they start; the app sets them again from
 * what the new vault answers.
 */
export function forgetSelection(): void {
  batch(() => {
    snapshotSignal.value = "";
    weeksSignal.value = [];
    weekSignal.value = NO_WEEK;
    crumbsSignal.value = [];
    forwardSignal.value = [];
  });
}

onVaultSwitch(forgetSelection);

/** Point every view at a snapshot (HEAD after an import, or an older one in the time machine). */
export function setViewSnapshot(id: SnapshotId): void {
  if (id === snapshotSignal.peek()) return;
  batch(() => {
    snapshotSignal.value = id;
    crumbsSignal.value = crumbsSignal.peek().map((c) => ({ ...c, selection: { ...c.selection, snapshot: id } }));
  });
}

/**
 * Narrow or change the selection. `patch` is merged over the current selection, the result
 * becomes a new breadcrumb, and every subscribed panel follows. Give a `label` when the
 * caller knows a better name than the range ("Workout: Bouldering", "Left forearm").
 */
export function propose(patch: Partial<Omit<Selection, "snapshot" | "origin">>, origin: Origin, label?: string): void {
  const prev = selection.peek();
  const next: Selection = { ...prev, ...patch, snapshot: snapshotSignal.peek(), origin };
  batch(() => {
    crumbsSignal.value = [...crumbsSignal.peek(), { label: label ?? describe(next, prev), selection: next }];
    forwardSignal.value = [];
  });
}

/**
 * Replace the current step instead of adding one: for continuous gestures (dragging a
 * brush handle, moving the needle), which would otherwise leave a crumb per frame.
 */
export function refine(patch: Partial<Omit<Selection, "snapshot" | "origin">>, origin: Origin, label?: string): void {
  const list = crumbsSignal.peek();
  if (list.length <= 1) {
    propose(patch, origin, label);
    return;
  }
  const prev = list[list.length - 1]!;
  const next: Selection = { ...prev.selection, ...patch, snapshot: snapshotSignal.peek(), origin };
  crumbsSignal.value = [...list.slice(0, -1), { label: label ?? describe(next, list[list.length - 2]!.selection), selection: next }];
}

/** Moves the time needle without leaving a breadcrumb. */
export function setFocus(t: number | undefined): void {
  const list = crumbsSignal.peek();
  const last = list[list.length - 1];
  if (!last || last.selection.focus === t) return;
  crumbsSignal.value = [...list.slice(0, -1), { ...last, selection: { ...last.selection, focus: t } }];
}

/** Up one breadcrumb. Returns false at the week. */
export function stepBack(): boolean {
  const list = crumbsSignal.peek();
  if (list.length <= 1) return false;
  batch(() => {
    forwardSignal.value = [list[list.length - 1]!, ...forwardSignal.peek()];
    crumbsSignal.value = list.slice(0, -1);
  });
  return true;
}

export function stepForward(): boolean {
  const fwd = forwardSignal.peek();
  const next = fwd[0];
  if (!next) return false;
  batch(() => {
    crumbsSignal.value = [...crumbsSignal.peek(), next];
    forwardSignal.value = fwd.slice(1);
  });
  return true;
}

/** Jump to breadcrumb `index` (0 is the week). */
export function goToCrumb(index: number): void {
  const list = crumbsSignal.peek();
  if (index < 0 || index >= list.length - 1) return;
  batch(() => {
    // Same order as stepping back one crumb at a time: the nearest step is first.
    forwardSignal.value = [...list.slice(index + 1), ...forwardSignal.peek()].slice(0, 50);
    crumbsSignal.value = list.slice(0, index + 1);
  });
}

/** Back to the whole week. */
export function backToWeek(): void {
  goToCrumb(0);
}

/** Apply a selection that came from outside a gesture: a bookmark, a Canvas card, a "Go to" chip from Claude. */
export function applySelection(sel: Selection, label: string, view: ViewId): void {
  const r = sel.ranges[0];
  batch(() => {
    if (r) {
      const w = weekOf(r.start);
      if (w !== weekSignal.peek()) setWeek(w, view);
    }
    propose({ ...sel }, { view, gesture: "link" }, label);
  });
}

/** JSON for a bookmark or a Canvas card. */
export function serializeSelection(sel: Selection = selection.peek()): string {
  return JSON.stringify(sel);
}
