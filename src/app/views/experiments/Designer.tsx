/**
 * The trial designer (PLAN.md 10.6): one question per step, from what the person wants to find
 * out to locking the plan. The core checks the plan as it is typed and its sentences are shown
 * as it words them, on the step they belong to. Going back keeps everything.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { BREATHS_UNIT, formatDay } from "@/ui/format";
import { Button, Chip, EmptyState, Icon, Segmented, Skeleton } from "@/ui/kit";
import { core } from "../../core";
import { useDayColumns } from "../../tones";
import { announce } from "../../ui";
import {
  CONDITION_MAX,
  EXAMPLE_QUESTIONS,
  GLOSS,
  LOCKED_AFTER,
  MAX_DAYS,
  MAX_EXPLORATORY,
  MEASURED_AT_MAX,
  MIN_DAYS,
  OPEN_AFTER,
  QUESTION_MAX,
  STEPS,
  addDays,
  amountText,
  analysedWords,
  axisFor,
  betterChoices,
  calendarWeeks,
  filterOutcomes,
  findOutcome,
  fitWords,
  isRatingColumn,
  lengthWords,
  lockSummary,
  namedOutcome,
  outcomeGroups,
  precisionKey,
  precisionPicture,
  readAmount,
  readDate,
  stepBlockers,
  stepFilled,
  stepIndex,
  stepProblems,
  stepRefusal,
  stepSummary,
  unitWords,
  zoneBands,
  type Draft,
  type OutcomeChoice,
  type OutcomeGroup,
  type StepId,
  type WrittenUnit,
} from "./experiments-rules";
import {
  check,
  checking,
  designProblem,
  designStarted,
  draft,
  drawSchedule,
  furthest,
  goBack,
  goNext,
  goStep,
  loadPrecision,
  lockTrial,
  locking,
  openHome,
  patchDraft,
  precision,
  resetDesigner,
  schedule,
  step,
  today,
  touched,
} from "./experiments-state";
import { BackLink, Lines, Notice, Term } from "./parts";
import { Calendar, CalendarLegend, ConditionBadge, PrecisionBars, ZoneStrip } from "./plots";

function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

const text = (e: JSX.TargetedEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>): string => e.currentTarget.value;

type Outcome = { label: string; unit: WrittenUnit } | null;

export function Designer() {
  const d = draft.value;
  const at = step.value;
  const index = stepIndex(at);
  const info = STEPS[index]!;
  const res = check.value;
  const reached = furthest.value;
  const columns = useDayColumns();
  const groups = useMemo(() => outcomeGroups([...columns.values()]), [columns]);
  // The core names the outcome once it has checked the plan; until then the list's own name for the column stands in.
  const outcome: Outcome = namedOutcome(res?.outcome, d.column, groups, columns);
  const show = touched.value.has(at) || at === "lock";
  const refusal = show ? stepRefusal(res, at) : null;
  const problems = show ? stepProblems(res, at) : [];
  const failed = designProblem.value;

  // A new step: the keyboard goes to its first field, or to its heading when it has none, and the step is said aloud.
  const panel = useRef<HTMLFormElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const host = panel.current;
    if (!host) return;
    const field = host.querySelector<HTMLElement>("[data-first]");
    (field ?? host.querySelector<HTMLElement>(".ex-step-title"))?.focus({ preventScroll: first.current });
    if (!first.current) {
      announce(`Step ${index + 1} of ${STEPS.length}: ${info.title}`);
      // The new step starts at its top: after "Continue" at the foot of a long step, its heading may be above the window.
      const top = host.getBoundingClientRect().top;
      if (top < 0 || top > window.innerHeight * 0.6) host.scrollIntoView({ block: "start" });
    }
    first.current = false;
  }, [at]);

  const submit = (e: Event) => {
    e.preventDefault();
    if (at === "lock") void lockTrial();
    else void goNext();
  };

  return (
    <div class="ex-design">
      <header class="ex-head">
        <BackLink onClick={openHome}>All trials</BackLink>
        <div class="ex-head-row">
          <div class="ex-head-titles">
            <p class="eyebrow">New trial</p>
            <h1 class="ex-title">Design a trial</h1>
          </div>
          {designStarted(d) ? (
            <Button
              variant="ghost"
              size="sm"
              icon="undo"
              onClick={() => {
                resetDesigner();
                announce("The plan was cleared.");
              }}
            >
              Start over
            </Button>
          ) : null}
        </div>
      </header>

      <div class="ex-design-body">
        <nav class="ex-steps" aria-label="Steps of the plan">
          <ol>
            {STEPS.map((s, i) => {
              const summary = stepSummary(d, s.id, outcome);
              const open = i <= reached;
              const blocked = touched.value.has(s.id) && s.id !== "lock" && stepBlockers(res, s.id).length > 0;
              const done = open && i !== index && !blocked && stepFilled(d, s.id) && i < reached;
              return (
                <li key={s.id}>
                  <button type="button" class={cx("ex-stepbtn", i === index && "is-current", done && "is-done", blocked && "is-blocked")} aria-current={i === index ? "step" : undefined} disabled={!open} onClick={() => goStep(s.id)}>
                    <span class="ex-stepnum num" aria-hidden="true">
                      {blocked ? <Icon name="warning" size={16} /> : done ? <Icon name="check" size={16} /> : i + 1}
                    </span>
                    <span class="ex-steptext">
                      <span class="ex-steplabel">
                        <span class="visually-hidden">Step {i + 1}: </span>
                        {s.label}
                        {blocked ? <span class="visually-hidden">, needs a change</span> : done ? <span class="visually-hidden">, filled in</span> : null}
                      </span>
                      {summary && open && i !== index ? <span class="ex-stepsum">{summary}</span> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <form class="ex-step surface-glass lit" ref={panel} onSubmit={submit} noValidate>
          <header class="ex-step-head">
            <p class="eyebrow num">
              Step {index + 1} of {STEPS.length}
            </p>
            <h2 class="ex-step-title" tabIndex={-1}>
              {info.title}
            </h2>
            <p class="t-13 c-2 prose">{info.hint}</p>
          </header>

          <div class="ex-step-body">
            {at === "question" ? <QuestionStep d={d} refused={refusal !== null} /> : null}
            {at === "conditions" ? <ConditionsStep d={d} /> : null}
            {at === "outcome" ? <OutcomeStep d={d} groups={groups} outcome={outcome} /> : null}
            {at === "difference" ? <DifferenceStep d={d} outcome={outcome} /> : null}
            {at === "precision" ? <PrecisionStep d={d} outcome={outcome} /> : null}
            {at === "schedule" ? <ScheduleStep d={d} /> : null}
            {at === "lock" ? <LockStep d={d} outcome={outcome} /> : null}
          </div>

          {refusal || problems.length || failed ? (
            <div class="ex-problems" role="status">
              {refusal ? (
                <Notice tone="stop" title="Meridian will not run this one">
                  {refusal}
                </Notice>
              ) : null}
              {problems.map((p) => (
                <Notice key={p} tone="problem">
                  {p}
                </Notice>
              ))}
              {failed ? <Notice tone="problem">{failed}</Notice> : null}
            </div>
          ) : null}

          <footer class="ex-step-foot">
            {index > 0 ? (
              <Button variant="ghost" icon="chevronLeft" onClick={goBack}>
                Back
              </Button>
            ) : (
              <span />
            )}
            <span class="ex-step-wait t-12 c-3" role="status">
              {checking.value && show ? "Checking the plan…" : ""}
            </span>
            {at === "lock" ? (
              <Button variant="primary" type="submit" icon="lock" disabled={locking.value || (res !== null && !res.ok)}>
                {locking.value ? "Locking…" : "Lock and start"}
              </Button>
            ) : (
              <Button variant="primary" type="submit" iconRight="arrowRight">
                Continue
              </Button>
            )}
          </footer>
        </form>
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── the steps

function Field(props: { label: ComponentChildren; hint?: ComponentChildren; count?: string; class?: string; children: ComponentChildren }) {
  return (
    <label class={cx("ex-field", props.class)}>
      <span class="ex-label">
        <span class="t-12 w-600">{props.label}</span>
        {props.count ? <span class="t-11 c-3 num ex-count">{props.count}</span> : null}
      </span>
      {props.children}
      {props.hint ? <span class="t-12 c-3 prose">{props.hint}</span> : null}
    </label>
  );
}

function QuestionStep({ d, refused }: { d: Draft; refused: boolean }) {
  return (
    <>
      <Field label="Your question" count={`${d.question.length} of ${QUESTION_MAX}`}>
        <textarea
          class="ex-input ex-words"
          rows={2}
          maxLength={QUESTION_MAX}
          value={d.question}
          placeholder="Does … change my …?"
          data-first
          onInput={(e) => patchDraft({ question: text(e) })}
          onKeyDown={(e) => {
            // A question is one line: Return moves on instead of starting a new one.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </Field>
      <div class="ex-examples">
        <p class="t-12 c-3">Or start from one of these:</p>
        <ul>
          {EXAMPLE_QUESTIONS.map((q) => (
            <li key={q}>
              <button type="button" class="ex-example" onClick={() => patchDraft({ question: q }, { now: true })}>
                <Icon name="spark" size={16} />
                <span>{q}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {refused ? null : (
        <Notice tone="note" icon="shield">
          Trials are for everyday routines you can change from one day to the next: when you sleep, eat, walk, train, have caffeine, use screens or study. Medicines, supplements and doses are a question for your doctor or pharmacist, not for a trial here.
        </Notice>
      )}
    </>
  );
}

function ConditionsStep({ d }: { d: Draft }) {
  return (
    <>
      <div class="ex-conds">
        <Field
          label={
            <span class="ex-cond">
              <ConditionBadge c="a" size="sm" /> The change you want to try
            </span>
          }
          count={`${d.a.length} of ${CONDITION_MAX}`}
        >
          <input class="ex-input" type="text" maxLength={CONDITION_MAX} value={d.a} placeholder="10-minute walk after lunch" data-first onInput={(e) => patchDraft({ a: text(e) })} />
        </Field>
        <Field
          label={
            <span class="ex-cond">
              <ConditionBadge c="b" size="sm" /> What you compare it with
            </span>
          }
          count={`${d.b.length} of ${CONDITION_MAX}`}
        >
          <input class="ex-input" type="text" maxLength={CONDITION_MAX} value={d.b} placeholder="No walk" onInput={(e) => patchDraft({ b: text(e) })} />
        </Field>
      </div>
      <p class="t-12 c-3 prose">Keep each one short and concrete, so that at the end of a day you can say whether you did it. Each morning Meridian tells you which of the two the day has.</p>
    </>
  );
}

function OutcomeStep({ d, groups, outcome }: { d: Draft; groups: OutcomeGroup[]; outcome: Outcome }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => filterOutcomes(groups, query), [groups, query]);
  const rating = isRatingColumn(d.column);
  const watched = d.exploratory.map((column) => findOutcome(groups, column) ?? { column, label: column, unit: "none" as const });
  const choose = (c: OutcomeChoice) => {
    // A new outcome has its own scale: the difference typed for the old one no longer means anything.
    const changed = c.column !== d.column;
    patchDraft({ column: c.column, exploratory: d.exploratory.filter((x) => x !== c.column), ...(changed && findOutcome(groups, d.column)?.unit !== c.unit ? { difference: "" } : {}) }, { now: true });
  };
  return (
    <>
      <div class="ex-field">
        <span class="ex-label">
          <span class="t-12 w-600" id="ex-outcome-label">
            The outcome
          </span>
          {outcome ? <span class="t-12 c-2 ex-picked">{outcome.label}</span> : null}
        </span>
        <div class="ex-search">
          <Icon name="search" size={16} />
          <input class="ex-input" type="search" value={query} placeholder="Find a rating or a measure" aria-label="Find a rating or a measure" data-first onInput={(e) => setQuery(text(e))} />
        </div>
        <div class="ex-outcomes" role="radiogroup" aria-labelledby="ex-outcome-label">
          {shown.length ? (
            shown.map((g) => (
              <div key={g.id} class="ex-outcome-group">
                <p class="eyebrow">{g.label}</p>
                <div class="ex-outcome-list">
                  {g.choices.map((c) => (
                    <label key={c.column} class={cx("ex-outcome", c.column === d.column && "is-chosen")}>
                      <input type="radio" name="ex-outcome" checked={c.column === d.column} onChange={() => choose(c)} />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <p class="t-13 c-2 ex-outcome-none">Nothing is called that. Try another word.</p>
          )}
        </div>
      </div>

      {d.column ? (
        <>
          <div class="ex-field">
            <span class="ex-label">
              <span class="t-12 w-600">Which way is better?</span>
            </span>
            <Segmented<string> label="Which way is better" value={d.better ?? ""} options={betterChoices(outcome?.unit)} onChange={(v) => patchDraft({ better: v as Draft["better"] }, { now: true })} />
          </div>
          <Field
            label="When is it measured? (optional)"
            count={`${d.measuredAt.length} of ${MEASURED_AT_MAX}`}
            hint={rating ? "You give this rating yourself in the Log, once on each day of the trial. Naming the time keeps the days comparable." : "A few words in case the time of day matters, for example “on waking”."}
          >
            <input class="ex-input ex-input-short" type="text" maxLength={MEASURED_AT_MAX} value={d.measuredAt} placeholder={rating ? "3 pm" : "On waking"} onInput={(e) => patchDraft({ measuredAt: text(e) })} />
          </Field>
          <div class="ex-field">
            <span class="ex-label">
              <span class="t-12 w-600">
                <Term tip={GLOSS.exploratory}>Also watch (optional)</Term>
              </span>
              <span class="t-11 c-3 num ex-count">
                {d.exploratory.length} of {MAX_EXPLORATORY}
              </span>
            </span>
            {watched.length ? (
              <div class="ex-chips">
                {watched.map((w) => (
                  <Chip key={w.column} dot={false} onRemove={() => patchDraft({ exploratory: d.exploratory.filter((x) => x !== w.column) }, { now: true })}>
                    {w.label}
                  </Chip>
                ))}
              </div>
            ) : null}
            {d.exploratory.length < MAX_EXPLORATORY ? (
              <select
                class="ex-input ex-select"
                aria-label="Add a measure to watch"
                value=""
                onChange={(e) => {
                  const v = text(e);
                  if (v) patchDraft({ exploratory: [...d.exploratory, v] }, { now: true });
                  e.currentTarget.value = "";
                }}
              >
                <option value="">Add a measure to watch…</option>
                {groups.map((g) => (
                  <optgroup key={g.id} label={g.label}>
                    {g.choices
                      .filter((c) => c.column !== d.column && !d.exploratory.includes(c.column))
                      .map((c) => (
                        <option key={c.column} value={c.column}>
                          {c.label}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            ) : null}
            <span class="t-12 c-3 prose">These are reported apart from the outcome and never get a verdict.</span>
          </div>
        </>
      ) : null}
    </>
  );
}

/** A few sizes to pick from, in the outcome's unit. */
function quickAmounts(unit: WrittenUnit | undefined): number[] {
  // A breathing rate moves by fractions of a breath from night to night, a pulse by whole beats.
  if (unit === "score" || unit === BREATHS_UNIT) return [0.5, 1, 1.5, 2];
  if (unit === "min" || unit === "clock") return [10, 15, 30, 45];
  if (unit === "count/min") return [1, 2, 3, 5];
  return [];
}

function DifferenceStep({ d, outcome }: { d: Draft; outcome: Outcome }) {
  const unit = outcome?.unit;
  const m = readAmount(d.difference);
  const valid = Number.isFinite(m) && m > 0;
  const axis = valid ? { ...axisFor([-2 * m, 2 * m], { pad: 0.1 }), ticks: [-2 * m, -m, 0, m, 2 * m] } : null;
  return (
    <>
      <Field label={outcome ? `A difference in ${outcome.label.toLowerCase()} of at least` : "A difference of at least"}>
        <span class="ex-amount">
          <input class="ex-input ex-input-number num" type="text" inputMode="decimal" value={d.difference} placeholder="1" data-first onInput={(e) => patchDraft({ difference: text(e) })} />
          {unit ? <span class="t-13 c-2">{unitWords(unit)}</span> : null}
        </span>
      </Field>
      {unit && quickAmounts(unit).length ? (
        <div class="ex-chips" role="group" aria-label="Sizes to pick from">
          {quickAmounts(unit).map((v) => (
            <Chip key={v} dot={false} selected={valid && m === v} onClick={() => patchDraft({ difference: String(v) }, { now: true })}>
              {amountText(v, unit)}
            </Chip>
          ))}
        </div>
      ) : null}
      {axis && unit ? (
        <div class="ex-figure">
          <p class="t-12 c-2 prose">
            How the result will be read: a difference beyond {amountText(m, unit)} either way counts as better or worse; anything smaller counts as too small to matter.
            {d.better ? "" : " Which side is better follows what you chose for the outcome."}
          </p>
          <ZoneStrip axis={axis} unit={unit} zones={zoneBands(axis, m, d.better ?? "higher")} label={`Worse, too small to matter and better, divided at ${amountText(m, unit)} either side of no difference`} />
        </div>
      ) : (
        <p class="t-12 c-3 prose">A smaller number asks more of the trial: it needs more days to tell a small difference from none. The next step shows how long.</p>
      )}
    </>
  );
}

function PrecisionStep({ d, outcome }: { d: Draft; outcome: Outcome }) {
  useEffect(() => void loadPrecision(), []);
  const p = precision.value;
  const current = p && p.key === precisionKey(d) && !p.loading ? p : null;
  const m = readAmount(d.difference);
  if (!current) {
    return (
      <div class="ex-wait">
        <Skeleton shape="bars" height={132} label="Simulating trials of a few lengths" />
        <p class="t-12 c-3">Simulating trials of a few lengths from your past values…</p>
      </div>
    );
  }
  if (current.problem || !current.data) return <Notice tone="problem">{`The preview could not be worked out. ${current.problem ?? ""}`}</Notice>;
  const data = current.data;
  const picture = outcome ? precisionPicture(data, m, outcome.unit, d.days) : null;
  if (!picture) {
    return (
      <>
        <EmptyState title="Not enough history for a preview yet" icon="info" compact>
          {data.lines.join(" ")}
        </EmptyState>
        <p class="t-13 c-2 prose">You can still run the trial. Its readout will show how sharp the answer turned out, and it will say so plainly if the trial was too short to tell.</p>
      </>
    );
  }
  const fit = outcome ? fitWords(data, outcome.label) : null;
  return (
    <>
      <PrecisionBars picture={picture} glossDetect={GLOSS.detect} onChoose={(days) => patchDraft({ days }, { now: true })} />
      <p class="t-12 c-3 prose">
        Each bar is the range a trial of that length would usually leave around “no difference”. A bar that fits inside the shaded band could tell a difference of {picture.matters} from none. Pick a row to use that length; your plan has {lengthWords(d.days)}.
      </p>
      <Lines lines={data.lines} />
      {fit ? <p class="t-12 c-3 prose">{fit}</p> : null}
    </>
  );
}

function ScheduleStep({ d }: { d: Draft }) {
  useEffect(() => void drawSchedule(), []);
  const s = schedule.value;
  const data = s?.data ?? null;
  const weeks = useMemo(() => (data ? calendarWeeks(data.assignments, null) : []), [data]);
  const setDays = (n: number) => patchDraft({ days: Math.min(MAX_DAYS, Math.max(MIN_DAYS, n)) }, { now: true });
  const end = addDays(d.start, Math.max(1, d.days) - 1);
  return (
    <>
      <div class="ex-sched-controls">
        <Field label="First day">
          <input
            class="ex-input ex-input-date"
            type="date"
            min={today()}
            value={d.start}
            data-first
            onInput={(e) => {
              const v = readDate(text(e));
              if (v) patchDraft({ start: v }, { now: true });
            }}
          />
        </Field>
        <div class="ex-field">
          <span class="ex-label">
            <span class="t-12 w-600" id="ex-days-label">
              Length in days
            </span>
          </span>
          <span class="ex-stepper">
            <button type="button" class="ex-stepper-btn" aria-label="One week shorter" data-tip="One week shorter" disabled={d.days <= MIN_DAYS} onClick={() => setDays(d.days - 7)}>
              <Icon name="minus" size={16} />
            </button>
            <input
              class="ex-input ex-input-days num"
              type="number"
              inputMode="numeric"
              min={MIN_DAYS}
              max={MAX_DAYS}
              step={1}
              value={d.days}
              aria-labelledby="ex-days-label"
              onInput={(e) => {
                const n = Number(text(e));
                if (Number.isInteger(n) && n > 0) patchDraft({ days: n });
              }}
            />
            <button type="button" class="ex-stepper-btn" aria-label="One week longer" data-tip="One week longer" disabled={d.days >= MAX_DAYS} onClick={() => setDays(d.days + 7)}>
              <Icon name="plus" size={16} />
            </button>
          </span>
          <span class="t-12 c-3 num">
            {lengthWords(d.days)}, to {formatDay(end)}
          </span>
        </div>
        <div class="ex-field">
          <span class="ex-label">
            <span class="t-12 w-600">
              <Term tip={GLOSS.blocking}>Keep in balance</Term>
            </span>
          </span>
          <Segmented<Draft["blocking"]>
            label="Keep in balance"
            size="sm"
            value={d.blocking}
            options={[
              { value: "weekday", label: "Each weekday", tip: "Every weekday gets A and B equally often." },
              { value: "none", label: "The whole trial", tip: "A and B get the same number of days over the whole trial, on any weekday." },
            ]}
            onChange={(v) => patchDraft({ blocking: v }, { now: true })}
          />
        </div>
        <div class="ex-field">
          <span class="ex-label">
            <span class="t-12 w-600">
              <Term tip={GLOSS.carryover}>Leave out after a switch</Term>
            </span>
          </span>
          <Segmented<string>
            label="Days left out after a switch"
            size="sm"
            value={String(d.carryoverDays)}
            options={[
              { value: "0", label: "No days" },
              { value: "1", label: "1 day" },
              { value: "2", label: "2 days" },
            ]}
            onChange={(v) => patchDraft({ carryoverDays: Number(v) }, { now: true })}
          />
        </div>
      </div>

      {data ? (
        <div class="ex-sched">
          <Calendar weeks={weeks} labels={[d.a, d.b]} caption="Which routine each day of the trial gets" balance={data.balance} busy={!!s?.loading} />
          <div class="ex-sched-side">
            <CalendarLegend labels={[d.a, d.b]} carryover={data.assignments.some((a) => !a.analysed)} balance={data.balance[0] ?? null} />
            <p class="t-13 c-2 prose" role="status">
              {analysedWords(data, d.carryoverDays)}
            </p>
            {/* The core's own sentence when fewer than half the days would count (NOTES T13). */}
            {data.warning ? (
              <Notice tone="warn" live>
                {data.warning}
              </Notice>
            ) : null}
            <div class="ex-draw">
              <Button icon="refresh" size="sm" disabled={!!s?.loading} onClick={() => void drawSchedule(core.peek(), true)}>
                Draw again
              </Button>
              <span class="t-12 c-3">
                <Term tip={GLOSS.seed}>
                  Draw <span class="mono">{data.seed}</span>
                </Term>
              </span>
            </div>
            <p class="t-12 c-3 prose">Drawing again gives a different order with the same balance. The draw on screen when you lock is the one the trial keeps.</p>
          </div>
        </div>
      ) : s?.problem ? (
        <p class="t-13 c-2 prose">The days are drawn once the plan above has no problems left.</p>
      ) : (
        <div class="ex-wait">
          <Skeleton shape="block" height={220} label="Drawing the days" />
        </div>
      )}
    </>
  );
}

function LockStep({ d, outcome }: { d: Draft; outcome: Outcome }) {
  const rows = lockSummary(d, outcome);
  return (
    <>
      <dl class="ex-summary">
        {rows.map((r) => (
          <div key={r.label} class="ex-summary-row">
            <dt class="t-12 c-3">{r.label}</dt>
            <dd class={cx("t-13", r.own && "ex-own")}>{r.value || "Not filled in"}</dd>
          </div>
        ))}
      </dl>
      <div class="ex-lock-lists">
        <section>
          <h3 class="t-13 w-600">
            <Icon name="lock" size={16} /> Fixed once you lock
          </h3>
          <ul class="ex-ticks">
            {LOCKED_AFTER.map((line) => (
              <li key={line} class="t-13 c-2">
                {line}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3 class="t-13 w-600">
            <Icon name="check" size={16} /> Still open afterwards
          </h3>
          <ul class="ex-ticks">
            {OPEN_AFTER.map((line) => (
              <li key={line} class="t-13 c-2">
                {line}
              </li>
            ))}
          </ul>
        </section>
      </div>
      <p class="t-12 c-3 prose">
        <Term tip={GLOSS.fingerprint}>Locking also writes a fingerprint of the plan into the trial’s record, so a later change to it would show.</Term>
      </p>
    </>
  );
}

export type { StepId };
