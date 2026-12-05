/**
 * What the Experiments screen is doing right now: which part of it is open, the plan being
 * designed and what the core said about it, and the writes a running trial takes (a day marked,
 * a day shown, a trial stopped). Signals, so every part of the screen shows the same thing, and
 * plain functions that run under Node on a mock core.
 *
 * Every answer comes from `core.experiments`. The plan is checked as it is typed, a short pause
 * after the last change and never in a loop; an answer that arrives for a plan that has since
 * changed is dropped.
 */
import { signal } from "@preact/signals";
import type { IsoDate, MeridianCore } from "@/contracts";
import type { Adherence, Experiment, ExperimentId, PrecisionPreview, ProtocolCheck, SchedulePreview } from "@/contracts/experiments";
import { core, invalidateResources, onVaultSwitch, toCoreError } from "../../core";
import { go } from "../../routes";
import { displayZone } from "../../selection";
import { announce } from "../../ui";
import {
  CHECK_DELAY_MS,
  REASON_MAX,
  STEPS,
  conditionWords,
  draftFromExperiment,
  emptyDraft,
  hashOfView,
  markedLine,
  precisionKey,
  protocolOf,
  stepAt,
  stepBlockers,
  stepIndex,
  todayOf,
  viewFromHash,
  type Draft,
  type ExView,
  type StepId,
} from "./experiments-rules";
import { formatDay } from "@/ui/format";

/** The clock the screen reads. A preview or a test replaces `now`. */
export const trialClock = { now: (): number => Math.floor(Date.now() / 1000) };

/** Today's date where the vault lives. */
export function today(): IsoDate {
  return todayOf(trialClock.now(), displayZone.peek());
}

/** Every cached read of this screen starts with this, so a write can drop them all at once. */
export const EX = "ex:";

// ───────────────────────────────────────────────────────────── which part of the screen is open

const hasDom = typeof window !== "undefined";

export const exView = signal<ExView>((hasDom ? viewFromHash(window.location.hash) : null) ?? { kind: "home" });

/** Opens a part of the screen, from this screen or from another one. The address follows, without adding a step to the history. */
export function show(v: ExView): void {
  exView.value = v;
  chosenDay.value = null;
  go("experiments");
  if (hasDom) window.history.replaceState(null, "", hashOfView(v));
}

export const openHome = (): void => show({ kind: "home" });
export const openTrial = (id: ExperimentId): void => show({ kind: "trial", id });
export const openReadout = (id: ExperimentId): void => show({ kind: "readout", id });
export const openRepeats = (ids: ExperimentId[]): void => show({ kind: "repeats", ids });

if (hasDom) {
  window.addEventListener("hashchange", () => {
    const v = viewFromHash(window.location.hash);
    if (v) exView.value = v;
  });
}

// ───────────────────────────────────────────────────────────── the plan being designed

export const draft = signal<Draft>(emptyDraft(today()));
export const step = signal<StepId>("question");
/** The furthest step reached, so the list of steps knows which ones can be gone back to. */
export const furthest = signal(0);
/** Steps the person has typed in or tried to leave: only these show their problems. */
export const touched = signal<ReadonlySet<StepId>>(new Set());
/** What the core last said about the plan, and whether a newer answer is on its way. */
export const check = signal<ProtocolCheck | null>(null);
export const checking = signal(false);
/** Why the last step taken did not go through (a failed read, a refused lock), in plain words. */
export const designProblem = signal<string | null>(null);
export const locking = signal(false);

export interface Loaded<T> {
  /** The plan this belongs to. */
  key: string;
  data: T | null;
  loading: boolean;
  problem: string | null;
}

export const precision = signal<Loaded<PrecisionPreview> | null>(null);
export const schedule = signal<Loaded<SchedulePreview> | null>(null);

/** The plan without its seed: what the core's check and the precision preview depend on. */
const planKey = precisionKey;

/** What the drawn schedule depends on: the dates, the balancing, the days left out and the seed. */
export function scheduleKey(d: Draft): string {
  return JSON.stringify([d.start, d.days, d.blocking, d.carryoverDays, d.seed]);
}

const designKey = (d: Draft): string => JSON.stringify([d.start, d.days, d.blocking, d.carryoverDays]);

let checkedKey: string | null = null;
let checkTimer: ReturnType<typeof setTimeout> | undefined;
let checkRun = 0;

function touch(id: StepId): void {
  if (touched.peek().has(id)) return;
  touched.value = new Set([...touched.peek(), id]);
}

/**
 * Changes the plan. The core is asked about it after a short pause, or at once for a choice made
 * with one click (`now`), where there is nothing more to wait for.
 */
export function patchDraft(patch: Partial<Draft>, opts: { now?: boolean } = {}): void {
  draft.value = { ...draft.peek(), ...patch };
  designProblem.value = null;
  touch(step.peek());
  queueCheck(opts.now ? 0 : CHECK_DELAY_MS);
}

function queueCheck(delay: number): void {
  clearTimeout(checkTimer);
  checkTimer = undefined;
  checking.value = true;
  if (delay <= 0) void runCheck();
  else
    checkTimer = setTimeout(() => {
      checkTimer = undefined;
      void runCheck();
    }, delay);
}

/** Asks the core about the plan as it stands. Resolves to its answer, or null when there is none for this plan. */
export async function runCheck(c: MeridianCore | null = core.peek()): Promise<ProtocolCheck | null> {
  clearTimeout(checkTimer);
  checkTimer = undefined;
  const mine = ++checkRun;
  if (!c) {
    checking.value = false;
    return null;
  }
  const key = planKey(draft.peek());
  checking.value = true;
  try {
    const res = await c.experiments.check(protocolOf({ ...draft.peek(), seed: null }));
    // A newer check has started, or the vault changed: this answer is about a plan that is gone.
    if (mine !== checkRun || core.peek() !== c) return null;
    check.value = res;
    checkedKey = key;
    checking.value = false;
    void refreshPreviews(c);
    return res;
  } catch (e) {
    if (mine === checkRun && core.peek() === c) {
      checking.value = false;
      designProblem.value = `The plan could not be checked. ${toCoreError(e).message}`;
    }
    return null;
  }
}

/** The core's answer for the plan on screen: the one already here when it is current, a fresh one otherwise. */
export async function currentCheck(c: MeridianCore | null = core.peek()): Promise<ProtocolCheck | null> {
  if (checkTimer === undefined && !checking.peek() && checkedKey === planKey(draft.peek()) && check.peek()) return check.peek();
  return runCheck(c);
}

/** After a check: the step on screen may show a preview that the change has made out of date. */
async function refreshPreviews(c: MeridianCore): Promise<void> {
  const at = step.peek();
  if (at === "precision") await loadPrecision(c);
  else if (at === "schedule" || at === "lock") await drawSchedule(c);
}

function enter(next: StepId, c: MeridianCore | null): void {
  step.value = next;
  furthest.value = Math.max(furthest.peek(), stepIndex(next));
  designProblem.value = null;
  if (c) void refreshPreviews(c);
}

/**
 * Moves to the next step when the core has nothing against this one. Otherwise the step stays,
 * its problems show, and the first is announced. Resolves true when it moved.
 */
export async function goNext(c: MeridianCore | null = core.peek()): Promise<boolean> {
  const at = step.peek();
  touch(at);
  if (!c || at === "lock") return false;
  const res = await currentCheck(c);
  if (!res || step.peek() !== at) return false;
  const blockers = stepBlockers(res, at);
  if (blockers.length) {
    announce(blockers[0]!);
    return false;
  }
  enter(stepAt(stepIndex(at) + 1), c);
  return true;
}

export function goBack(): void {
  const i = stepIndex(step.peek());
  if (i > 0) enter(stepAt(i - 1), core.peek());
}

/** Goes to a step that has been reached before. */
export function goStep(id: StepId): boolean {
  if (stepIndex(id) > furthest.peek()) return false;
  enter(id, core.peek());
  return true;
}

/** Counts the plans the designer has held, so an answer about an earlier plan is not put on a new one. */
let designRun = 0;
let precisionFlight: { key: string; promise: Promise<PrecisionPreview | null> } | null = null;
let scheduleFlight: { key: string; promise: Promise<SchedulePreview | null> } | null = null;

/**
 * The precision preview for the plan on screen. Asked once per plan: a second ask while the first
 * is on its way waits for the same answer. The answer for a plan that changed meanwhile is dropped.
 */
export function loadPrecision(c: MeridianCore | null = core.peek()): Promise<PrecisionPreview | null> {
  if (!c) return Promise.resolve(null);
  const d = draft.peek();
  const key = precisionKey(d);
  const had = precision.peek();
  if (had && had.key === key && had.data && !had.loading) return Promise.resolve(had.data);
  if (precisionFlight && precisionFlight.key === key) return precisionFlight.promise;
  const run = designRun;
  precision.value = { key, data: had?.data ?? null, loading: true, problem: null };
  const mine: NonNullable<typeof precisionFlight> = { key, promise: Promise.resolve(null) };
  precisionFlight = mine;
  mine.promise = (async () => {
    try {
      // Always without the seed, so the same plan gives the same preview whether or not a schedule has been drawn.
      const data = await c.experiments.precision(protocolOf({ ...d, seed: null }));
      if (core.peek() !== c || run !== designRun || precisionKey(draft.peek()) !== key) return null;
      precision.value = { key, data, loading: false, problem: null };
      return data;
    } catch (e) {
      if (core.peek() === c && run === designRun && precisionKey(draft.peek()) === key) precision.value = { key, data: null, loading: false, problem: toCoreError(e).message };
      return null;
    } finally {
      if (precisionFlight === mine) precisionFlight = null;
    }
  })();
  return mine.promise;
}

/**
 * The schedule the plan's seed gives. The first draw takes a seed from the core and keeps it with
 * the plan, so the schedule that is locked is the one that was shown; `again` asks for a new seed.
 */
export function drawSchedule(c: MeridianCore | null = core.peek(), again = false): Promise<SchedulePreview | null> {
  if (!c) return Promise.resolve(null);
  const before = draft.peek();
  const d = again ? { ...before, seed: null } : before;
  const key = scheduleKey(d);
  const had = schedule.peek();
  if (!again && d.seed && had && had.key === key && had.data && !had.loading) return Promise.resolve(had.data);
  const run = designRun;
  // The same draw is already on its way: wait for it, so one plan never gets two seeds.
  if (!again && scheduleFlight && scheduleFlight.key === key) return scheduleFlight.promise;
  schedule.value = { key, data: had?.data ?? null, loading: true, problem: null };
  const mine: NonNullable<typeof scheduleFlight> = { key, promise: Promise.resolve(null) };
  scheduleFlight = mine;
  mine.promise = (async () => {
    try {
      const data = await c.experiments.schedule(protocolOf(d));
      // The dates or the balancing changed while the core was drawing: this schedule is for a plan that is gone.
      if (core.peek() !== c || run !== designRun || designKey(draft.peek()) !== designKey(before) || scheduleFlight !== mine) return null;
      draft.value = { ...draft.peek(), seed: data.seed };
      schedule.value = { key: scheduleKey(draft.peek()), data, loading: false, problem: null };
      if (again) announce("A new schedule was drawn.");
      return data;
    } catch (e) {
      if (core.peek() === c && run === designRun && designKey(draft.peek()) === designKey(before)) schedule.value = { key, data: null, loading: false, problem: toCoreError(e).message };
      return null;
    } finally {
      if (scheduleFlight === mine) scheduleFlight = null;
    }
  })();
  return mine.promise;
}

/** Starts the designer, on the plan already there if one is half made. A question passed in (from an observation) fills an empty plan. */
export function startDesign(question?: string): void {
  if (question && !draft.peek().question.trim()) {
    draft.value = { ...draft.peek(), question };
    queueCheck(0);
  }
  show({ kind: "design" });
}

/** A new plan from an earlier trial: the same question, routines and outcome, new dates and a new draw. */
export function designAgain(e: Pick<Experiment, "protocol">): void {
  resetDesigner();
  draft.value = draftFromExperiment(e, today());
  furthest.value = stepIndex("schedule");
  queueCheck(0);
  show({ kind: "design" });
}

/** An empty plan again. */
export function resetDesigner(): void {
  clearTimeout(checkTimer);
  checkTimer = undefined;
  checkRun++;
  checkedKey = null;
  draft.value = emptyDraft(today());
  step.value = "question";
  furthest.value = 0;
  touched.value = new Set();
  check.value = null;
  checking.value = false;
  designProblem.value = null;
  locking.value = false;
  precision.value = null;
  schedule.value = null;
  precisionFlight = null;
  scheduleFlight = null;
  designRun++;
}

/** Whether anything has been written into the plan. */
export function designStarted(d: Draft = draft.peek()): boolean {
  return !!(d.question.trim() || d.a.trim() || d.b.trim() || d.column);
}

/**
 * Locks the plan as it stands, with the schedule that was shown. Resolves to the trial, or null
 * when the core would not lock it; then `designProblem` or the step's problems say why.
 */
export async function lockTrial(c: MeridianCore | null = core.peek()): Promise<Experiment | null> {
  if (!c || locking.peek()) return null;
  for (const s of STEPS) touch(s.id);
  locking.value = true;
  designProblem.value = null;
  try {
    const res = await currentCheck(c);
    if (!res) return null;
    if (!res.ok) {
      announce(res.refused ?? res.problems[0] ?? "The plan is not complete.");
      return null;
    }
    // The seed of the schedule on screen goes with the plan; without one the core is asked to draw first.
    if (!draft.peek().seed && !(await drawSchedule(c))) {
      designProblem.value = `Not locked. ${schedule.peek()?.problem ?? "The schedule could not be drawn."}`;
      return null;
    }
    const e = await c.experiments.lock(protocolOf(draft.peek()));
    if (core.peek() !== c) return null;
    invalidateResources(EX);
    announce(`Locked. The trial starts on ${formatDay(e.protocol.design.start)}.`);
    resetDesigner();
    show({ kind: "trial", id: e.id });
    return e;
  } catch (e) {
    if (core.peek() === c) designProblem.value = `Not locked. ${toCoreError(e).message}`;
    return null;
  } finally {
    locking.value = false;
  }
}

// ───────────────────────────────────────────────────────────── a running trial

/** The day picked on a trial's calendar. */
export const chosenDay = signal<IsoDate | null>(null);
/** The trial and day being marked right now, as "id:date". */
export const marking = signal<string | null>(null);
/** Why the last mark or stop did not go through, in plain words. */
export const trialProblem = signal<string | null>(null);

/**
 * Records whether a day's routine was followed. A later mark replaces an earlier one and the core
 * keeps both in the trial's record. Resolves to the trial as it now stands, or null when nothing
 * was written.
 */
export async function markDay(q: { id: ExperimentId; date: IsoDate; adherence: Adherence }, c: MeridianCore | null = core.peek()): Promise<Experiment | null> {
  if (!c || marking.peek()) return null;
  marking.value = `${q.id}:${q.date}`;
  trialProblem.value = null;
  try {
    const e = await c.experiments.mark(q);
    if (core.peek() !== c) return null;
    invalidateResources(EX);
    const day = e.assignments.find((a) => a.date === q.date);
    announce(day ? markedLine(q.date, q.adherence, e.protocol.conditions, day.condition) : "Marked.");
    return e;
  } catch (e) {
    if (core.peek() === c) trialProblem.value = `Not marked. ${toCoreError(e).message}`;
    return null;
  } finally {
    marking.value = null;
  }
}

const shownHere = new Set<string>();

/**
 * Records that a day's routine was shown to the person. Asked at most once per trial and day in
 * a visit; the core keeps one record per day however often it is asked. Resolves true when the
 * core was asked.
 */
export async function noteShown(q: { id: ExperimentId; date: IsoDate }, c: MeridianCore | null = core.peek()): Promise<boolean> {
  const key = `${q.id}:${q.date}`;
  if (!c || shownHere.has(key)) return false;
  shownHere.add(key);
  try {
    await c.experiments.shown(q);
    // The record grew by one line, so its check is asked again when it is next looked at.
    if (core.peek() === c) invalidateResources(`${EX}audit:`);
    return true;
  } catch {
    shownHere.delete(key);
    return false;
  }
}

/** The confirming step before a trial is stopped: which trial, the reason typed so far, and whether it is being written. */
export const stopping = signal<{ id: ExperimentId; reason: string; busy: boolean } | null>(null);

export function askStop(id: ExperimentId): void {
  stopping.value = { id, reason: "", busy: false };
  trialProblem.value = null;
}

export function cancelStop(): void {
  if (!stopping.peek()?.busy) stopping.value = null;
}

export function patchStopReason(reason: string): void {
  const s = stopping.peek();
  if (s && !s.busy) stopping.value = { ...s, reason: reason.slice(0, REASON_MAX) };
}

/** Stops the trial that the confirming step is about. The stop is written into the trial's record; nothing is removed. */
export async function confirmStop(c: MeridianCore | null = core.peek()): Promise<Experiment | null> {
  const s = stopping.peek();
  if (!c || !s || s.busy) return null;
  stopping.value = { ...s, busy: true };
  trialProblem.value = null;
  try {
    const reason = s.reason.trim();
    const e = await c.experiments.stop(reason ? { id: s.id, reason } : { id: s.id });
    if (core.peek() !== c) return null;
    invalidateResources(EX);
    stopping.value = null;
    announce("The trial is stopped. It stays on record, with its days so far.");
    return e;
  } catch (e) {
    if (core.peek() === c) {
      trialProblem.value = `Not stopped. ${toCoreError(e).message}`;
      stopping.value = { ...s, busy: false };
    }
    return null;
  }
}

/** What is said aloud when today's routine comes on screen. */
export function todayLine(labels: [string, string], condition: "a" | "b", date: IsoDate): string {
  return `${formatDay(date)}: ${conditionWords(labels, condition)}.`;
}

/** Everything above belongs to one vault. */
export function resetExperiments(): void {
  resetDesigner();
  exView.value = { kind: "home" };
  chosenDay.value = null;
  marking.value = null;
  trialProblem.value = null;
  stopping.value = null;
  shownHere.clear();
}

onVaultSwitch(resetExperiments);
