/**
 * One trial: today's routine, the calendar of its days with how each went, how the days of each
 * routine went so far, stopping it, and the check that its record has not been changed.
 */
import { useEffect, useMemo, useRef } from "preact/hooks";
import type { AuditCheck, Experiment, ExperimentId } from "@/contracts/experiments";
import { formatDay, formatInstant } from "@/ui/format";
import { Button, EmptyState, Icon, Skeleton } from "@/ui/kit";
import { core, invalidateResources, useResource } from "../../core";
import { useHotkeys } from "../../hotkeys";
import { overlayOpen } from "../../overlays";
import { displayZone } from "../../selection";
import { useDayColumns } from "../../tones";
import { announce } from "../../ui";
import {
  GLOSS,
  REASON_MAX,
  auditWords,
  calendarWeeks,
  conditionLabel,
  draftFromExperiment,
  findOutcome,
  lockSummary,
  outcomeGroups,
  plannedWords,
  progressWords,
  shortHash,
  spanWords,
  summaryOf,
  todayOf,
} from "./experiments-rules";
import { EX, askStop, cancelStop, chosenDay, confirmStop, designAgain, markDay, marking, openHome, openReadout, patchStopReason, stopping, today, trialProblem } from "./experiments-state";
import { AdherenceTable, BackLink, Notice, StatusChip, Term } from "./parts";
import { Calendar, CalendarLegend, ConditionName } from "./plots";
import { TodayTrial } from "./TodayTrial";

export function Trial({ id }: { id: ExperimentId }) {
  const c = core.value;
  const date = today();
  const zone = displayZone.value;
  const trial = useResource<Experiment>(c ? `${EX}get:${date}:${id}` : null, () => c!.experiments.get(id));
  const audit = useResource<AuditCheck>(c ? `${EX}audit:${id}` : null, () => c!.experiments.audit(id));
  const columns = useDayColumns();
  const outcomes = useMemo(() => outcomeGroups([...columns.values()]), [columns]);
  const e = trial.data;
  // Only a running trial has a today; a stopped trial's days after the stop never happened.
  const weeks = useMemo(() => (e ? calendarWeeks(e.assignments, date).map((w) => ({ days: w.days.map((d) => (d && e.status !== "running" ? { ...d, today: false } : d)) })) : []), [e, date]);
  const stoppedOn = e?.stopped ? todayOf(e.stopped.at, zone) : null;
  const stop = stopping.value?.id === id ? stopping.value : null;

  // Escape leaves the confirming step without stopping anything.
  useHotkeys(() => [{ combo: "Escape", label: "Keep the trial running", group: "General", inFields: true, when: () => stopping.peek() !== null && !overlayOpen(), run: cancelStop }], []);

  // "Check again" re-reads the record; what it finds is said aloud once it is back.
  const rechecked = useRef(false);
  useEffect(() => {
    if (!rechecked.current || !audit.data || audit.loading) return;
    rechecked.current = false;
    announce(audit.data.line);
  }, [audit.data, audit.loading]);

  if (trial.error) {
    return (
      <>
        <BackLink onClick={openHome}>All trials</BackLink>
        <EmptyState title="This trial could not be opened" icon="warning">
          {trial.error.message}
        </EmptyState>
      </>
    );
  }
  if (!e) {
    return (
      <>
        <BackLink onClick={openHome}>All trials</BackLink>
        <Skeleton shape="text" lines={6} label="Opening the trial" />
      </>
    );
  }

  const p = e.protocol;
  const labels = p.conditions;
  const summary = summaryOf(e);
  const outcome = findOutcome(outcomes, p.outcome.column);
  const outcomeName = outcome?.label ?? p.outcome.column;
  const plan = lockSummary({ ...draftFromExperiment(e, date), start: p.design.start }, outcome).filter((r) => r.label !== "Question");
  const day = weeks.flatMap((w) => w.days).find((d) => d !== null && d.date === chosenDay.value) ?? null;
  const over = e.status === "finished" || e.status === "stopped";
  /** The first day is still to come. */
  const ahead = e.status === "scheduled";
  const check = audit.data ? auditWords(audit.data) : null;
  const busy = marking.value !== null;
  const problem = trialProblem.value;

  return (
    <>
      <header class="ex-head">
        <BackLink onClick={openHome}>All trials</BackLink>
        <div class="ex-head-row">
          <div class="ex-head-titles">
            <p class="ex-head-meta t-12 c-2 num">
              <StatusChip status={e.status} />
              <span>{progressWords(summary, date, stoppedOn)}</span>
              <span class="c-3">{plannedWords(summary)}</span>
            </p>
            <h1 class="ex-title ex-own">{p.question}</h1>
          </div>
          <div class="ex-head-actions">
            {ahead ? null : (
              <Button variant={over ? "primary" : "secondary"} icon="evidence" onClick={() => openReadout(id)}>
                {e.status === "running" ? "Readout so far" : "Readout"}
              </Button>
            )}
            {over ? (
              <Button icon="refresh" onClick={() => designAgain(e)} data-tip="A new trial with the same question, routines and outcome, and a fresh draw of the days">
                Run it again
              </Button>
            ) : (
              <Button variant="ghost" icon={ahead ? "close" : "pause"} onClick={() => askStop(id)} disabled={!!stop}>
                {ahead ? "Call it off" : "Stop the trial"}
              </Button>
            )}
          </div>
        </div>
      </header>

      {stop ? <StopStep reason={stop.reason} busy={stop.busy} ahead={ahead} /> : null}

      {e.stopped ? (
        <Notice tone="note" icon="pause" title={`Stopped on ${formatInstant(e.stopped.at, zone)}`}>
          {e.stopped.reason ? (
            <>
              Your reason: <span class="ex-own">“{e.stopped.reason}”</span> The days up to then stay on record and can still be read.
            </>
          ) : (
            "No reason was written down. The days up to then stay on record and can still be read."
          )}
        </Notice>
      ) : null}

      {e.status === "scheduled" ? (
        <Notice tone="note" icon="calendar">
          The first day is {formatDay(p.design.start, { long: true })}. On each day of the trial this page shows which routine the day has.
        </Notice>
      ) : null}

      {problem ? (
        <Notice tone="problem" live>
          {problem}
        </Notice>
      ) : null}

      <TodayTrial only={id} link={false} />

      <div class="ex-cols">
        <section class="ex-panel surface-glass lit" aria-labelledby="ex-days-title">
          <header class="ex-panel-head">
            <p class="eyebrow">The days</p>
            <h2 class="t-15 w-600" id="ex-days-title">
              {ahead ? "Which routine each day will have" : "Which routine each day has, and how it went"}
            </h2>
          </header>
          <Calendar weeks={weeks} labels={labels} caption="The days of the trial" marks={!ahead} chosen={chosenDay.value} after={stoppedOn} onChoose={(d) => (chosenDay.value = chosenDay.peek() === d.date ? null : d.date)} />
          <CalendarLegend labels={labels} marks={!ahead} today={e.status === "running"} carryover={e.assignments.some((a) => !a.analysed)} />
          {day ? (
            <div class="ex-dayline" role="group" aria-label={`Mark ${formatDay(day.date)}`}>
              <div class="ex-dayline-text">
                <p class="t-13 w-600 num">{formatDay(day.date, { long: true })}</p>
                <ConditionName c={day.condition} label={conditionLabel(labels, day.condition)} size="sm" />
                {!day.analysed ? <p class="t-12 c-3">Left out of the comparison, because it follows a switch. It can still be marked.</p> : null}
              </div>
              {stoppedOn && day.date > stoppedOn ? (
                <p class="t-12 c-3">The trial was stopped before this day.</p>
              ) : day.started ? (
                <div class="ex-marks">
                  <button type="button" class="ex-markbtn ex-markbtn-done" aria-pressed={day.adherence === "done"} disabled={busy} onClick={() => void markDay({ id, date: day.date, adherence: "done" })}>
                    <Icon name="check" size={16} />
                    Done
                  </button>
                  <button type="button" class="ex-markbtn ex-markbtn-notdone" aria-pressed={day.adherence === "not_done"} disabled={busy} onClick={() => void markDay({ id, date: day.date, adherence: "not_done" })}>
                    <Icon name="close" size={16} />
                    Not done
                  </button>
                </div>
              ) : (
                <p class="t-12 c-3">This day has not started, so it cannot be marked yet.</p>
              )}
            </div>
          ) : (
            <p class="t-12 c-3">{ahead ? "Once a day has started you can mark it done or not done here." : "Pick a day to mark it done or not done. A later mark replaces an earlier one, and the record keeps both."}</p>
          )}
        </section>

        <div class="ex-side">
          <section class="ex-panel surface-glass lit" aria-labelledby="ex-adh-title">
            <header class="ex-panel-head">
              <p class="eyebrow">{over ? "Over the trial" : "So far"}</p>
              <h2 class="t-15 w-600" id="ex-adh-title">
                How the days of each routine went
              </h2>
            </header>
            <AdherenceTable summary={e.adherence} labels={labels} outcome={outcomeName} over={over} />
          </section>

          <section class="ex-panel surface-glass lit" aria-labelledby="ex-plan-title">
            <header class="ex-panel-head">
              <p class="eyebrow">Locked {formatInstant(e.lockedAt, zone)}</p>
              <h2 class="t-15 w-600" id="ex-plan-title">
                <Icon name="lock" size={16} /> The plan
              </h2>
            </header>
            <dl class="ex-summary">
              {plan.map((r) => (
                <div key={r.label} class="ex-summary-row">
                  <dt class="t-12 c-3">{r.label}</dt>
                  <dd class={`t-13${r.own ? " ex-own" : ""}`}>{r.value}</dd>
                </div>
              ))}
              {p.exploratory.length ? (
                <div class="ex-summary-row">
                  <dt class="t-12 c-3">Also watched</dt>
                  <dd class="t-13">{p.exploratory.map((x) => findOutcome(outcomes, x)?.label ?? x).join(", ")}</dd>
                </div>
              ) : null}
            </dl>
          </section>

          <section class={`ex-panel ex-record surface-glass lit${check && !check.intact ? " is-broken" : ""}`} aria-labelledby="ex-record-title">
            <header class="ex-panel-head">
              <p class="eyebrow">The record</p>
              <h2 class="t-15 w-600" id="ex-record-title">
                {check ? (
                  <>
                    <Icon name={check.intact ? "shield" : "warning"} size={16} /> {check.title}
                  </>
                ) : (
                  "Checking the record"
                )}
              </h2>
            </header>
            {audit.error ? (
              <p class="t-13 c-2 prose">The record could not be checked. {audit.error.message}</p>
            ) : check ? (
              <p class="t-13 c-2 prose" role="status">
                {check.line}
              </p>
            ) : (
              <Skeleton shape="text" lines={2} label="Checking the record" />
            )}
            <div class="ex-record-foot">
              <span class="t-12 c-3">
                <Term tip={GLOSS.fingerprint}>
                  Plan fingerprint <span class="mono">{shortHash(e.protocolHash)}</span>
                </Term>
              </span>
              <Button
                variant="ghost"
                size="sm"
                icon="refresh"
                onClick={() => {
                  rechecked.current = true;
                  invalidateResources(`${EX}audit:`);
                }}
              >
                Check again
              </Button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

/** The confirming step before a trial is stopped: what stopping means, an optional reason, and the two ways out. */
function StopStep({ reason, busy, ahead }: { reason: string; busy: boolean; ahead: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <form
      class="ex-stop surface-glass"
      aria-labelledby="ex-stop-title"
      onSubmit={(e) => {
        e.preventDefault();
        void confirmStop();
      }}
    >
      <h2 class="t-15 w-600" id="ex-stop-title">
        {ahead ? "Call this trial off?" : "Stop this trial?"}
      </h2>
      <p class="t-13 c-2 prose">
        {ahead
          ? "Calling it off is written into the trial’s record and cannot be undone. No day has started, so there will be nothing to read. To try it later, run the plan again as a new trial."
          : "Stopping is written into the trial’s record and cannot be undone. The days so far stay, and so does the readout. To carry on later, run the plan again as a new trial."}
      </p>
      <label class="ex-field">
        <span class="ex-label">
          <span class="t-12 w-600">{ahead ? "Why are you calling it off? (optional)" : "Why are you stopping? (optional)"}</span>
          <span class="t-11 c-3 num ex-count">
            {reason.length} of {REASON_MAX}
          </span>
        </span>
        <input ref={field} class="ex-input" type="text" maxLength={REASON_MAX} value={reason} placeholder="A week away from home" disabled={busy} onInput={(e) => patchStopReason(e.currentTarget.value)} />
      </label>
      <div class="ex-stop-actions">
        <Button variant="danger" type="submit" icon={ahead ? "close" : "pause"} disabled={busy}>
          {busy ? "Stopping…" : ahead ? "Call it off" : "Stop the trial"}
        </Button>
        <Button variant="ghost" onClick={cancelStop} disabled={busy} keys="Esc">
          {ahead ? "Keep it" : "Keep it running"}
        </Button>
      </div>
    </form>
  );
}
