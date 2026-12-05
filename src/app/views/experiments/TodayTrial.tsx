/**
 * Today's routine for each running trial, with the two buttons that say how the day went. Small
 * and self-contained, so another screen (the Week) can mount it as it is: it asks the core what
 * today has, records once that it was shown, and writes the mark.
 *
 * It draws nothing when no running trial has a day today.
 */
import { useEffect } from "preact/hooks";
import type { Experiment, ExperimentId, TodayAssignment } from "@/contracts/experiments";
import { formatDay } from "@/ui/format";
import { Button, Icon } from "@/ui/kit";
import { core, useResource } from "../../core";
import { EX, markDay, marking, noteShown, openTrial, today, trialProblem } from "./experiments-state";
import { Notice } from "./parts";
import { ConditionBadge } from "./plots";
// Its own styles come with it, so it looks the same wherever it is mounted.
import "./experiments.css";

export interface TodayTrialProps {
  /** Show only this trial's day. */
  only?: ExperimentId;
  /** Offer a way to the trial's own page (off on that page itself). */
  link?: boolean;
}

export function TodayTrial(props: TodayTrialProps) {
  const c = core.value;
  const date = today();
  const res = useResource<TodayAssignment[]>(c ? `${EX}today:${date}` : null, () => c!.experiments.today({ date }));
  const list = (res.data ?? []).filter((t) => !props.only || t.id === props.only);
  if (!list.length) return null;
  return (
    <div class="ex-today-list">
      {list.map((t) => (
        <TodayCard key={t.id} t={t} link={props.link ?? true} />
      ))}
    </div>
  );
}

function TodayCard({ t, link }: { t: TodayAssignment; link: boolean }) {
  const c = core.value;
  const trial = useResource<Experiment>(c ? `${EX}get:${today()}:${t.id}` : null, () => c!.experiments.get(t.id));
  // The routine is on screen: the trial's record notes that it was shown, once for the day.
  useEffect(() => void noteShown({ id: t.id, date: t.date }), [t.id, t.date]);
  const mark = trial.data?.assignments.find((a) => a.date === t.date)?.adherence ?? null;
  const busy = marking.value === `${t.id}:${t.date}`;
  const problem = trialProblem.value;
  return (
    <section class={`ex-today ex-today-${t.condition} surface-glass lit`} aria-label={`Today's routine: ${t.label}`}>
      <div class="ex-today-main">
        <ConditionBadge c={t.condition} size="lg" />
        <div class="ex-today-text">
          <p class="eyebrow">Today’s routine · {formatDay(t.date)}</p>
          <p class="ex-today-label">{t.label}</p>
          <p class="t-12 c-2 ex-today-q">{t.question}</p>
        </div>
      </div>
      <div class="ex-today-side">
        <div class="ex-marks" role="group" aria-label="How did today go?">
          <button type="button" class="ex-markbtn ex-markbtn-done" aria-pressed={mark === "done"} disabled={busy} onClick={() => void markDay({ id: t.id, date: t.date, adherence: "done" })}>
            <Icon name="check" size={16} />
            Done
          </button>
          <button type="button" class="ex-markbtn ex-markbtn-notdone" aria-pressed={mark === "not_done"} disabled={busy} onClick={() => void markDay({ id: t.id, date: t.date, adherence: "not_done" })}>
            <Icon name="close" size={16} />
            Not done
          </button>
        </div>
        <p class="t-12 c-3 ex-today-state" role="status">
          {mark === "done" ? "Marked done. You can change it." : mark === "not_done" ? "Marked not done. You can change it." : "Mark it once you know how the day went."}
        </p>
        {link ? (
          <Button variant="ghost" size="sm" iconRight="chevronRight" onClick={() => openTrial(t.id)}>
            Open the trial
          </Button>
        ) : null}
      </div>
      {problem && link ? (
        <Notice tone="problem" live class="ex-today-problem">
          {problem}
        </Notice>
      ) : null}
    </section>
  );
}
