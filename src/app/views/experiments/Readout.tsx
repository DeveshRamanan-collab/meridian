/**
 * A trial's readout (PLAN.md 10.6, A63, A65, A68): the verdict said plainly, the difference with
 * its range drawn against the thresholds that were locked, every day's value by routine, the same
 * estimate with 0, 1 and 2 days left out after a switch, and the exploratory outcomes apart, with
 * no verdict. While days remain it is marked interim.
 *
 * Every number is the core's. A side of the range the trial has not bounded reads "not bounded"
 * and runs off the axis as an arrow.
 */
import { useEffect, useMemo, useState } from "preact/hooks";
import type { Experiment, ExperimentId, ExperimentSummary, Readout } from "@/contracts/experiments";
import { DataTable } from "@/ui/charts";
import { formatDay } from "@/ui/format";
import { Button, EmptyState, Icon, MaturityBadge, Skeleton } from "@/ui/kit";
import { core, useResource } from "../../core";
import { useDayColumns } from "../../tones";
import { announce } from "../../ui";
import {
  GLOSS,
  amountText,
  betterWords,
  bootstrapWords,
  carryoverRows,
  estimateWords,
  exploratoryRows,
  intervalMark,
  observationDots,
  observationTable,
  readoutAxis,
  readoutUnit,
  repeatsOf,
  valueAxis,
  verdictWords,
  zoneBands,
} from "./experiments-rules";
import { EX, designAgain, openHome, openRepeats, openTrial, today } from "./experiments-state";
import { AdherenceTable, BackLink, Lines, Term } from "./parts";
import { IntervalAxis, ObservationLegend, ObservationPlot, VerdictGlyph, type AxisRow } from "./plots";

/** How many finished trials are looked at for repeats of the same outcome. */
const REPEAT_SEARCH = 24;

export function ReadoutView({ id }: { id: ExperimentId }) {
  const c = core.value;
  const date = today();
  const trial = useResource<Experiment>(c ? `${EX}get:${date}:${id}` : null, () => c!.experiments.get(id));
  const readout = useResource<Readout>(c ? `${EX}readout:${date}:${id}` : null, () => c!.experiments.readout({ id }));
  const list = useResource<ExperimentSummary[]>(c ? `${EX}list:${date}` : null, () => c!.experiments.list());
  const searched = (list.data ?? [])
    .filter((t) => t.status === "finished")
    .map((t) => t.id)
    .slice(0, REPEAT_SEARCH);
  const full = useResource<Experiment[]>(c && searched.length >= 2 ? `${EX}finished:${searched.join("+")}` : null, () => Promise.all(searched.map((x) => c!.experiments.get(x))));
  const columns = useDayColumns();
  const [table, setTable] = useState(false);
  const e = trial.data;
  const r = readout.data;
  const labels = e?.protocol.conditions ?? null;

  // The result is said aloud when it arrives: the verdict, the difference and its range.
  const spoken = r && labels ? `${verdictWords(r.verdict, labels, r.interim).headline} The difference is ${estimateWords(r.primary, readoutUnit(r, columns)).difference}; the range the trial cannot rule out is ${estimateWords(r.primary, readoutUnit(r, columns)).interval}.` : null;
  useEffect(() => {
    if (spoken) announce(spoken);
  }, [spoken]);

  const dots = useMemo(() => {
    if (!r || !labels) return [];
    const unit = readoutUnit(r, columns);
    return observationDots(r, labels, valueAxis(r.observations, unit), date, unit);
  }, [r, labels, date, columns]);

  if (trial.error || (!e && !trial.loading)) {
    return (
      <>
        <BackLink onClick={openHome}>All trials</BackLink>
        <EmptyState title="This trial could not be opened" icon="warning">
          {trial.error?.message ?? "It is not in this vault."}
        </EmptyState>
      </>
    );
  }
  if (!e || !labels) {
    return (
      <>
        <BackLink onClick={openHome}>All trials</BackLink>
        <Skeleton shape="text" lines={6} label="Opening the readout" />
      </>
    );
  }

  const head = (
    <header class="ex-head">
      <BackLink onClick={() => openTrial(id)}>The trial and its days</BackLink>
      <div class="ex-head-row">
        <div class="ex-head-titles">
          <p class="ex-head-meta t-12 c-2">
            <span class="eyebrow">Readout</span>
            {r?.interim ? (
              <span class="ex-interim" data-tip={GLOSS.interim} tabIndex={0}>
                <Icon name="history" size={16} />
                Interim
              </span>
            ) : null}
            {r ? <MaturityBadge kind="experiment_result" short /> : null}
          </p>
          <h1 class="ex-title ex-own">{e.protocol.question}</h1>
        </div>
        <div class="ex-head-actions">
          {repeatsOf(id, full.data ?? []).length >= 2 ? (
            <Button icon="compare" onClick={() => openRepeats(repeatsOf(id, full.data ?? []))}>
              Compare with its repeat
            </Button>
          ) : null}
          {e.status === "finished" || e.status === "stopped" ? (
            <Button icon="refresh" onClick={() => designAgain(e)} data-tip="A new trial with the same question, routines and outcome, and a fresh draw of the days">
              Run it again
            </Button>
          ) : null}
        </div>
      </div>
    </header>
  );

  if (readout.error) {
    return (
      <>
        {head}
        <EmptyState title={e.status === "scheduled" ? "The trial has not started yet" : "Nothing to read yet"} icon="history">
          {readout.error.message}
        </EmptyState>
      </>
    );
  }
  if (!r) {
    return (
      <>
        {head}
        <Skeleton shape="chart" height={180} label="Reading the trial" />
      </>
    );
  }

  // A breathing rate is written in its own unit, not as a pulse: the day table says which family the outcome is in.
  const unit = readoutUnit(r, columns);
  const verdict = verdictWords(r.verdict, labels, r.interim);
  const words = estimateWords(r.primary, unit);
  const axis = readoutAxis(r);
  const zones = zoneBands(axis, r.meaningfulDifference, r.better);
  const boot = r.primary.bootstrap;
  const hasBoot = Number.isFinite(boot.low) && Number.isFinite(boot.high);
  const matters = amountText(r.meaningfulDifference, unit);
  const main: AxisRow[] = [
    { key: "main", name: <Term tip={GLOSS.interval}>What the trial cannot rule out</Term>, mark: intervalMark(r.primary, axis), value: words.interval, tone: "main", tip: `${words.difference}, range ${words.interval}` },
    {
      key: "check",
      name: <Term tip={GLOSS.bootstrap}>A second way, as a check</Term>,
      mark: hasBoot ? intervalMark({ difference: r.primary.difference, low: boot.low, high: boot.high }, axis) : null,
      value: bootstrapWords(r.primary, unit),
      tone: "check",
      tip: `Check: ${bootstrapWords(r.primary, unit)}`,
    },
  ];
  const carry = carryoverRows(r, e.protocol.design.carryoverDays, unit);
  const carryRows: AxisRow[] = carry.map((x) => ({
    key: String(x.days),
    name: x.label,
    note: x.locked ? "The rule you locked" : undefined,
    mark: x.estimate ? intervalMark(x.estimate, axis) : null,
    value: x.difference,
    detail: x.estimate ? (
      <>
        {x.interval}
        <br />
        {x.counted}
      </>
    ) : (
      "Not enough counted days of both routines"
    ),
    tone: "plain",
    strong: x.locked,
    tip: x.estimate ? `${x.label}: ${x.difference}, range ${x.interval}` : `${x.label}: too few days`,
  }));
  const explore = exploratoryRows(r, columns);
  const n = dots.length;
  const todayAt = r.interim ? dots.findIndex((d) => d.date === date) : -1;
  const first = r.observations[0]?.date;
  const last = r.observations[n - 1]?.date;

  return (
    <>
      {head}

      <section class={`ex-verdict ex-verdict-${verdict.glyph} surface-glass lit`} aria-labelledby="ex-verdict-title">
        <div class="ex-verdict-top">
          <VerdictGlyph glyph={verdict.glyph} />
          <div class="ex-verdict-words">
            <p class="eyebrow">
              {r.interim ? "Reading so far" : "Verdict"} · {verdict.name}
            </p>
            <h2 class="ex-verdict-head ex-own" id="ex-verdict-title">
              {verdict.headline}
            </h2>
          </div>
          <div class="ex-verdict-number">
            <p class="ex-big num">{words.difference}</p>
            <p class="t-12 c-2">{r.outcome.label}, A compared with B</p>
          </div>
        </div>

        <IntervalAxis axis={axis} unit={unit} zones={zones} rows={main} label="The difference and its range, against the thresholds you locked" />

        <p class="t-12 c-3 prose">
          The shaded stretches meet at {matters} either side of no difference: the smallest difference that matters, which you locked before the first day. {betterWords(r.better, unit)}.
        </p>

        <dl class="ex-facts">
          <div>
            <dt class="t-12 c-3">Days counted</dt>
            <dd class="t-15 num">{words.days}</dd>
          </div>
          <div>
            <dt class="t-12 c-3">
              <Term tip={GLOSS.blocks}>Weeks with both routines</Term>
            </dt>
            <dd class="t-15 num">{r.primary.blocks}</dd>
          </div>
          <div>
            <dt class="t-12 c-3">
              <Term tip={GLOSS.matters}>Smallest difference that matters</Term>
            </dt>
            <dd class="t-15 num">{matters}</dd>
          </div>
        </dl>
      </section>

      <div class="ex-cols ex-cols-even">
        <section class="ex-panel surface-glass lit" aria-labelledby="ex-words-title">
          <header class="ex-panel-head">
            <p class="eyebrow">In words</p>
            <h2 class="t-15 w-600" id="ex-words-title">
              What the trial says
            </h2>
          </header>
          <Lines lines={r.lines} />
        </section>

        <section class="ex-panel surface-glass lit" aria-labelledby="ex-radh-title">
          <header class="ex-panel-head">
            <p class="eyebrow">The days behind it</p>
            <h2 class="t-15 w-600" id="ex-radh-title">
              How the days of each routine went
            </h2>
          </header>
          <AdherenceTable summary={r.adherence} labels={labels} outcome={r.outcome.label} over={!r.interim} />
        </section>
      </div>

      <section class="ex-panel surface-glass lit" aria-labelledby="ex-obs-title">
        <header class="ex-panel-head ex-panel-head-row">
          <div>
            <p class="eyebrow">Every day</p>
            <h2 class="t-15 w-600" id="ex-obs-title">
              {r.outcome.label} on each day, by routine
            </h2>
          </div>
          <Button variant="ghost" size="sm" icon="table" aria-pressed={table} onClick={() => setTable(!table)}>
            {table ? "View as plot" : "View as table"}
          </Button>
        </header>
        {table ? (
          <DataTable data={observationTable(dots, labels, r.outcome.label)} caption={`${r.outcome.label} on each day of the trial`} height={320} />
        ) : (
          <>
            <ObservationPlot dots={dots} axis={valueAxis(r.observations, unit)} unit={unit} label={`${r.outcome.label} on each of the ${n} days, by routine. The table has the same days as text.`} startLabel={first ? formatDay(first) : ""} endLabel={last ? formatDay(last) : ""} today={todayAt >= 0 && n > 1 ? todayAt / (n - 1) : null} />
            <ObservationLegend labels={labels} leftOut={dots.some((d) => d.kind === "left_out")} missing={dots.some((d) => d.kind === "missing")} ahead={dots.some((d) => d.kind === "to_come")} notDone={dots.some((d) => d.notDone && d.y !== null)} />
          </>
        )}
      </section>

      <section class="ex-panel surface-glass lit" aria-labelledby="ex-carry-title">
        <header class="ex-panel-head">
          <p class="eyebrow">A check on the plan</p>
          <h2 class="t-15 w-600" id="ex-carry-title">
            <Term tip={GLOSS.carryover}>If yesterday’s routine spills into today</Term>
          </h2>
          <p class="t-12 c-3 prose">The same difference worked out three ways: leaving out no days, one day or two days after each switch. If the three agree, spill-over is not what drives the result.</p>
        </header>
        <IntervalAxis axis={axis} unit={unit} zones={zones} rows={carryRows} label="The difference with 0, 1 and 2 days left out after each switch" />
      </section>

      {explore.length ? (
        <section class="ex-panel ex-explore surface-glass lit" aria-labelledby="ex-explore-title">
          <header class="ex-panel-head">
            <p class="eyebrow">Exploratory · no verdict</p>
            <h2 class="t-15 w-600" id="ex-explore-title">
              Other measures you asked to watch
            </h2>
            <p class="t-12 c-3 prose">{GLOSS.exploratory}</p>
          </header>
          <div class="ex-explore-list">
            {explore.map((x) =>
              x.axis && x.estimate ? (
                <IntervalAxis
                  key={x.column}
                  class="ex-axis-own"
                  axis={x.axis}
                  unit={x.unit}
                  rows={[{ key: x.column, name: x.label, note: "A compared with B", mark: intervalMark(x.estimate, x.axis), value: x.difference, detail: x.interval, tone: "plain", tip: `${x.label}: ${x.difference}, range ${x.interval}` }]}
                  label={`${x.label}: the difference and its range`}
                />
              ) : (
                <p key={x.column} class="t-13 c-2">
                  <span class="w-600">{x.label}</span>: too few days with a value to compare.
                </p>
              ),
            )}
          </div>
        </section>
      ) : null}
    </>
  );
}
