/**
 * Preview states of the Experiments screen for the screenshot tool (`window.demo.experiment`,
 * `.trial`, `.readout`, `.replication`). Not part of the app: only `demo.tsx` loads this file.
 *
 * Every question, routine, rating and mark here is invented. The designer runs on the preview's
 * own mock core. A trial with days behind it needs a clock that can be moved, which the mock does
 * not have, so those states swap in the core from `demo-trials.ts`: the same mock, with its
 * experiments on a movable clock. The ratings are written with `logs.add` and the marks with
 * `experiments.mark`; every number then shown is worked out by the experiments service.
 */
import type { Adherence, ConditionKey, Experiment, ExperimentId } from "@/contracts/experiments";
import { createRng } from "@/util/random";
import { core, invalidateResources, setCore } from "./core";
import { liveThrough, mockWithMovableTrials, tamperWithRecord, type DayPlan, type LivedTrial, type TimeMachine } from "./demo-trials";
import { STEPS, type Draft, type StepId } from "./views/experiments/experiments-rules";
import { askStop, chosenDay, drawSchedule, goNext, loadPrecision, markDay, openHome, openReadout, openRepeats, openTrial, patchDraft, patchStopReason, resetDesigner, runCheck, startDesign } from "./views/experiments/experiments-state";

/** Long enough for the screen to read what was just written and draw it. */
const settle = (ms = 450) => new Promise<void>((r) => setTimeout(r, ms));

// ───────────────────────────────────────────────────────────── the designer

/** A plan about an outcome the invented vault has a history of, so the precision preview has something to show. */
const FOG: Record<StepId, Partial<Draft>> = {
  question: { question: "Does a 10-minute walk after lunch clear my afternoon fog?" },
  conditions: { a: "10-minute walk after lunch", b: "No walk" },
  outcome: { column: "log.fog", measuredAt: "3 pm", better: "lower", exploratory: ["sleep.asleep", "hr.resting"] },
  difference: { difference: "1" },
  precision: {},
  schedule: { days: 42 },
  lock: {},
};

export type DesignVariant = "filled" | "empty" | "refused" | "problem" | "nohistory";

/**
 * The designer at a step. `filled` has an invented plan filled in up to that step; `empty` is a
 * new plan; `refused` asks about a medicine, which the core turns down; `problem` gives the same
 * routine twice; `nohistory` picks an outcome the vault has never recorded.
 */
async function experiment(step: StepId = "question", variant: DesignVariant = "filled"): Promise<void> {
  resetDesigner();
  startDesign();
  if (variant === "empty") return settle(200);
  if (variant === "refused") {
    patchDraft({ question: "Does 0.5 mg of melatonin help me fall asleep sooner?" }, { now: true });
    await goNext();
    return settle(200);
  }
  for (const s of STEPS) {
    const fill = { ...FOG[s.id] };
    if (variant === "problem" && s.id === "conditions") Object.assign(fill, { a: "Walk after lunch", b: "walk after lunch " });
    if (variant === "nohistory" && s.id === "outcome") Object.assign(fill, { column: "log.focus", better: "higher", exploratory: [] });
    patchDraft(fill, { now: true });
    if (s.id === step) break;
    if (!(await goNext())) break;
  }
  await runCheck();
  if (step === "precision") await loadPrecision();
  if (step === "schedule" || step === "lock") await drawSchedule();
  return settle(250);
}

// ───────────────────────────────────────────────────────────── trials with days behind them

let machine: TimeMachine | null = null;

/** The preview's core with experiments on a movable clock, made once per page. */
function timeMachine(): TimeMachine {
  if (!machine || core.peek() !== machine.core) {
    machine = mockWithMovableTrials();
    setCore(machine.core);
  }
  return machine;
}

interface Story {
  seed: string;
  /** How much higher the invented person rates focus on a walk day. */
  effect: number;
  /** How much the rating wanders from day to day. */
  noise: number;
  /** Days before the preview's present on which the trial began; negative starts later. */
  ago: number;
  days: number;
  carry: number;
  matters?: number;
  exploratory?: string[];
  /** The walk is skipped, and the rating forgotten, on the busiest days. */
  loseBusy?: boolean;
}

const WALK = {
  question: "Does a 10-minute walk after lunch help my afternoon focus?",
  conditions: ["10-minute walk after lunch", "No walk"] as [string, string],
  outcome: { column: "log.focus", measuredAt: "3 pm" },
  better: "higher" as const,
};

/** An invented six weeks: focus near 5, a little higher at weekends, with a few days unmarked, a few not done and a few with no rating. */
function walkTrial(o: Story): LivedTrial {
  const rng = createRng(`demo|${o.seed}`);
  return {
    protocol: { ...WALK, meaningfulDifference: o.matters ?? 1, design: { days: o.days, blocking: "weekday", carryoverDays: o.carry }, seed: o.seed, ...(o.exploratory ? { exploratory: o.exploratory } : {}) },
    startedDaysAgo: o.ago,
    day: ({ index, condition, steps }: { index: number; condition: ConditionKey; steps: number }): DayPlan => {
      const rating = Math.max(0, Math.min(10, Math.round(5 + (index % 7 >= 5 ? 0.5 : 0) + o.noise * rng.normal() + (condition === "a" ? o.effect : 0))));
      const busy = !!o.loseBusy && condition === "a" && steps > 11000;
      const adherence: Adherence | null = busy || index % 11 === 5 ? "not_done" : index % 9 === 8 ? null : "done";
      return { rating: index % 13 === 7 || (busy && index % 2 === 0) ? null : rating, adherence };
    },
  };
}

const STORIES = {
  /** Finished, whole range beyond the threshold. */
  better: { seed: "walk-1", effect: 1.9, noise: 1.1, ago: 45, days: 42, carry: 0, exploratory: ["sleep.asleep", "hr.resting"] },
  /** Finished, whole range beyond the threshold on the other side. */
  worse: { seed: "walk-2", effect: -3, noise: 1.1, ago: 45, days: 42, carry: 0 },
  /** Finished, whole range inside the thresholds. */
  none: { seed: "walk-3", effect: 0, noise: 0.7, ago: 60, days: 56, carry: 0, matters: 1.5 },
  /** Finished, range across a threshold. */
  inconclusive: { seed: "walk-4", effect: 0.6, noise: 1.5, ago: 30, days: 28, carry: 1 },
  /** Running, with days to go, and one routine losing its busiest days. */
  interim: { seed: "walk-5", effect: 1.6, noise: 1.2, ago: 30, days: 42, carry: 0, loseBusy: true },
  /** Running, a week in: the range is not bounded yet. */
  early: { seed: "walk-6", effect: 1.5, noise: 1.2, ago: 6, days: 28, carry: 0 },
  /** Running, two days in: nothing to read yet. */
  notyet: { seed: "walk-7", effect: 1.5, noise: 1.2, ago: 2, days: 28, carry: 1 },
  /** Running, twelve days in, with a day left out after each switch. */
  running: { seed: "walk-10", effect: 1.4, noise: 1.2, ago: 12, days: 42, carry: 1 },
  /** The original and its repeat, one after the other. */
  original: { seed: "walk-1", effect: 1.9, noise: 1.1, ago: 120, days: 42, carry: 0 },
  repeat: { seed: "walk-8", effect: 1.4, noise: 1.3, ago: 60, days: 42, carry: 0 },
} satisfies Record<string, Story>;

export type StoryName = keyof typeof STORIES;

const live = (m: TimeMachine, name: StoryName): Promise<Experiment> => liveThrough(m, walkTrial(STORIES[name]));

/** A trial locked today whose first day is still to come. */
const scheduled = (m: TimeMachine): Promise<Experiment> =>
  liveThrough(m, {
    protocol: { question: "Do I fall asleep sooner with no screens after 10 pm?", conditions: ["No screens after 10 pm", "Screens as usual"], outcome: { column: "sleep.onset" }, better: "lower", meaningfulDifference: 15, design: { days: 28, blocking: "weekday", carryoverDays: 1 }, seed: "screens-1" },
    startedDaysAgo: -3,
    day: () => ({ rating: null, adherence: null }),
  });

/** A trial that ran sixteen days and was then stopped, with the reason written down. */
async function stopped(m: TimeMachine): Promise<Experiment> {
  const e = await liveThrough(m, {
    protocol: { question: "Does a workout before breakfast change my resting heart rate?", conditions: ["Workout before breakfast", "Workout after work"], outcome: { column: "hr.resting", measuredAt: "On waking" }, better: "lower", meaningfulDifference: 2, design: { days: 28, blocking: "weekday", carryoverDays: 1 }, seed: "workout-1" },
    startedDaysAgo: 16,
    day: ({ index }) => ({ rating: null, adherence: index % 5 === 3 ? "not_done" : "done" }),
  });
  return m.core.experiments.stop({ id: e.id, reason: "A week away from home broke the routine." });
}

export type TrialState = "running" | "marked" | "day" | "scheduled" | "stopped" | "finished" | "stopping" | "broken" | "list";

/**
 * A trial's page in a state: running, running with today marked, running with a past day picked,
 * not started, stopped with a reason, finished, the confirming step before stopping, a record
 * that was changed behind the core's back, or the list with a trial of every status.
 */
async function trial(state: TrialState = "running"): Promise<ExperimentId | null> {
  const m = timeMachine();
  if (state === "list") {
    await live(m, "original");
    await live(m, "repeat");
    await live(m, "running");
    await scheduled(m);
    await stopped(m);
    invalidateResources();
    openHome();
    await settle(700);
    return null;
  }
  const e = state === "scheduled" ? await scheduled(m) : state === "stopped" ? await stopped(m) : state === "finished" || state === "broken" ? await live(m, "better") : await live(m, "running");
  if (state === "broken") await tamperWithRecord(m, e.id);
  // The trials were written straight through the core, not through the screen, so what the screen had read is out of date.
  invalidateResources();
  openTrial(e.id);
  await settle();
  // The running trial began `ago` days back, so today is the day at that place.
  const today = e.assignments[STORIES.running.ago];
  if (state === "marked" && today) await markDay({ id: e.id, date: today.date, adherence: "done" });
  if (state === "day") chosenDay.value = e.assignments[9]!.date;
  if (state === "stopping") {
    askStop(e.id);
    patchStopReason("A week away from home broke the routine.");
  }
  await settle();
  return e.id;
}

export type ReadoutKind = "better" | "worse" | "none" | "inconclusive" | "interim" | "early" | "notyet";

/** A trial's readout with each verdict, while days remain, with a range that is not bounded yet, and before there is anything to read. */
async function readout(kind: ReadoutKind = "better"): Promise<ExperimentId> {
  const m = timeMachine();
  const e = await live(m, kind);
  invalidateResources();
  openReadout(e.id);
  await settle(700);
  return e.id;
}

/** The original, its repeat and the two combined. */
async function replication(): Promise<ExperimentId[]> {
  const m = timeMachine();
  const first = await live(m, "original");
  const second = await live(m, "repeat");
  invalidateResources();
  openRepeats([first.id, second.id]);
  await settle(700);
  return [first.id, second.id];
}

export const experimentsDemo = { experiment, trial, readout, replication };
