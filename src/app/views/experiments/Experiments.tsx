/**
 * Experiments (PLAN.md 10.6): trials of one routine against another on days drawn at random,
 * with the outcome and the difference that matters locked before the first day.
 *
 * This screen designs a trial, shows the ones that exist, takes the daily marks and lays out
 * what the core read from them. Nothing is worked out here: every number comes from
 * `core.experiments`.
 */
import { useMemo } from "preact/hooks";
import type { Experiment, ExperimentSummary } from "@/contracts/experiments";
import { Button, EmptyState, Icon, Skeleton } from "@/ui/kit";
import { core, useResource } from "../../core";
import { useDayColumns } from "../../tones";
import { Designer } from "./Designer";
import { EXAMPLE_QUESTIONS, findOutcome, groupTrials, outcomeGroups, plannedWords, progressWords, repeatGroups } from "./experiments-rules";
import { EX, designStarted, draft, exView, openReadout, openRepeats, openTrial, startDesign, today } from "./experiments-state";
import { StatusChip } from "./parts";
import { ReadoutView } from "./Readout";
import { Repeats } from "./Replication";
import { TodayTrial } from "./TodayTrial";
import { Trial } from "./Trial";
import "./experiments.css";

/** How many finished trials are looked at for repeats of the same outcome. */
const REPEAT_SEARCH = 24;

export function Experiments() {
  const v = exView.value;
  return (
    <div class="ex">
      {v.kind === "design" ? <Designer /> : v.kind === "trial" ? <Trial key={v.id} id={v.id} /> : v.kind === "readout" ? <ReadoutView key={v.id} id={v.id} /> : v.kind === "repeats" ? <Repeats key={v.ids.join("+")} ids={v.ids} /> : <Home />}
    </div>
  );
}

function Home() {
  const c = core.value;
  const date = today();
  const list = useResource<ExperimentSummary[]>(c ? `${EX}list:${date}` : null, () => c!.experiments.list());
  const groups = groupTrials(list.data ?? []);
  // A trial's summary does not say what its outcome is, so finished trials are read in full to find repeats of the same outcome.
  const finished = (list.data ?? []).filter((t) => t.status === "finished").map((t) => t.id);
  const searched = finished.slice(0, REPEAT_SEARCH);
  const full = useResource<Experiment[]>(c && searched.length >= 2 ? `${EX}finished:${searched.join("+")}` : null, () => Promise.all(searched.map((id) => c!.experiments.get(id))));
  const repeats = repeatGroups(full.data ?? []);
  const columns = useDayColumns();
  const outcomes = useMemo(() => outcomeGroups([...columns.values()]), [columns]);
  const started = designStarted(draft.value);

  return (
    <>
      <header class="ex-hero">
        <div class="ex-head-titles">
          <p class="eyebrow">Experiments</p>
          <h1 class="ex-title">Find out what a change does</h1>
          <p class="t-13 c-2 prose">Try one routine against another on days picked at random. What counts as a result, and how big a difference matters, is fixed before the first day.</p>
        </div>
        <Button variant="primary" icon={started ? "arrowRight" : "plus"} onClick={() => startDesign()}>
          {started ? "Continue your plan" : "Design a trial"}
        </Button>
      </header>

      <TodayTrial />

      {list.error ? (
        <EmptyState title="The trials could not be read" icon="warning">
          {list.error.message}
        </EmptyState>
      ) : !list.data ? (
        <Skeleton shape="text" lines={5} label="Loading your trials" />
      ) : groups.length ? (
        <div class="ex-groups">
          {groups.map((g) => (
            <section key={g.status} class="ex-group" aria-label={g.label}>
              <h2 class="ex-group-title">
                <span class="eyebrow">{g.label}</span>
                <span class="t-12 c-3 num">{g.trials.length}</span>
              </h2>
              <ul class="ex-trials">
                {g.trials.map((t) => (
                  <li key={t.id} class="ex-trial surface-glass lit">
                    <button type="button" class="ex-trial-open" onClick={() => openTrial(t.id)}>
                      <span class="ex-trial-q">{t.question}</span>
                      <span class="ex-trial-meta t-12 c-2 num">
                        <StatusChip status={t.status} />
                        <span>{progressWords(t, date)}</span>
                        <span class="c-3">{plannedWords(t)}</span>
                      </span>
                    </button>
                    {t.status === "scheduled" ? null : (
                      <Button variant="ghost" size="sm" iconRight="chevronRight" onClick={() => openReadout(t.id)}>
                        {t.status === "running" ? "Readout so far" : "Readout"}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {repeats.length ? (
            <section class="ex-group" aria-label="Repeated trials">
              <h2 class="ex-group-title">
                <span class="eyebrow">Run more than once</span>
                <span class="t-12 c-3 num">{repeats.length}</span>
              </h2>
              <ul class="ex-trials">
                {repeats.map((r) => (
                  <li key={r.column} class="ex-trial surface-glass lit">
                    <div class="ex-trial-open ex-trial-static">
                      <span class="ex-trial-q">{findOutcome(outcomes, r.column)?.label ?? r.column}</span>
                      <span class="ex-trial-meta t-12 c-2 num">
                        <Icon name="layers" size={16} />
                        {r.ids.length} finished trials with this outcome
                      </span>
                    </div>
                    <Button size="sm" icon="compare" onClick={() => openRepeats(r.ids)}>
                      Compare and combine
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : (
        <FirstTrial />
      )}
    </>
  );
}

/** Nothing has been tried yet: what a trial is, in three steps, and a few questions to start from. */
function FirstTrial() {
  const steps = [
    { icon: "target" as const, title: "Plan it", text: "A question, two routines, one outcome, and the smallest difference that would matter to you." },
    { icon: "calendar" as const, title: "Live it", text: "Each day gets one of the two routines at random. You do it and mark the day done or not done." },
    { icon: "evidence" as const, title: "Read it", text: "Better, worse, no difference that matters, or not enough to tell. The plan cannot be changed to fit the result." },
  ];
  return (
    <section class="ex-first surface-glass lit" aria-label="How a trial works">
      <ol class="ex-how">
        {steps.map((s, i) => (
          <li key={s.title}>
            <span class="ex-how-icon" aria-hidden="true">
              <Icon name={s.icon} size={20} />
            </span>
            <p class="t-13 w-600">
              <span class="c-3 num">{i + 1}</span> {s.title}
            </p>
            <p class="t-12 c-2 prose">{s.text}</p>
          </li>
        ))}
      </ol>
      <div class="ex-examples">
        <p class="t-12 c-3">No trial yet. Start from a question like one of these, or write your own:</p>
        <ul>
          {EXAMPLE_QUESTIONS.map((q) => (
            <li key={q}>
              <button type="button" class="ex-example" onClick={() => startDesign(q)}>
                <Icon name="spark" size={16} />
                <span>{q}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
