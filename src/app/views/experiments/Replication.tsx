/**
 * The original, its repeat and the two combined (PLAN.md 10.6, A69): finished trials of the same
 * outcome side by side on one axis, with the core's combined estimate and its sentences.
 */
import { useEffect } from "preact/hooks";
import type { Experiment, ExperimentId, Readout, Replication } from "@/contracts/experiments";
import { EmptyState, Skeleton } from "@/ui/kit";
import { core, useResource } from "../../core";
import { useDayColumns } from "../../tones";
import { announce } from "../../ui";
import { amountText, intervalMark, readoutUnit, replicationAxis, replicationRows, sharedThreshold, verdictName, zoneBands } from "./experiments-rules";
import { EX, openHome, openReadout } from "./experiments-state";
import { BackLink, Lines, Notice } from "./parts";
import { ConditionName, IntervalAxis, type AxisRow } from "./plots";

export function Repeats({ ids }: { ids: ExperimentId[] }) {
  const c = core.value;
  const key = ids.join("+");
  const rep = useResource<Replication>(c ? `${EX}rep:${key}` : null, () => c!.experiments.replication({ ids }));
  // The combined answer names the outcome only by its column, so each trial's own readout says what it is called, its unit and the threshold it locked.
  const readouts = useResource<Readout[]>(c ? `${EX}rep-readouts:${key}` : null, () => Promise.all(ids.map((id) => c!.experiments.readout({ id }))));
  const trials = useResource<Experiment[]>(c ? `${EX}rep-trials:${key}` : null, () => Promise.all(ids.map((id) => c!.experiments.get(id))));
  const columns = useDayColumns();

  const said = rep.data?.lines[0] ?? null;
  useEffect(() => {
    if (said) announce(said);
  }, [said]);

  const problem = rep.error ?? readouts.error ?? trials.error;
  if (problem) {
    return (
      <>
        <BackLink onClick={openHome}>All trials</BackLink>
        <EmptyState title="These trials could not be combined" icon="warning">
          {problem.message}
        </EmptyState>
      </>
    );
  }
  if (!rep.data || !readouts.data || !trials.data) {
    return (
      <>
        <BackLink onClick={openHome}>All trials</BackLink>
        <Skeleton shape="chart" height={180} label="Combining the trials" />
      </>
    );
  }

  const outcome = readouts.data[0]!.outcome;
  const unit = readoutUnit(readouts.data[0]!, columns);
  const threshold = sharedThreshold(readouts.data);
  const rows = replicationRows(rep.data, unit);
  const axis = replicationAxis(rep.data, threshold?.meaningful ?? null);
  const zones = threshold ? zoneBands(axis, threshold.meaningful, threshold.better) : undefined;
  const byId = new Map(trials.data.map((t) => [t.id, t]));
  const readById = new Map(readouts.data.map((r) => [r.id, r]));
  const axisRows: AxisRow[] = rows.map((r) => ({
    key: r.id ?? "combined",
    name: r.id ? (
      <button type="button" class="ex-link" onClick={() => openReadout(r.id!)} data-tip="Open this trial's readout">
        {r.role}
      </button>
    ) : (
      r.role
    ),
    note: r.when,
    mark: intervalMark(r.estimate, axis),
    value: r.difference,
    detail: r.interval,
    tone: r.combined ? "combined" : "plain",
    heft: r.combined ? undefined : r.heft,
    strong: r.combined,
    tip: `${r.role}: ${r.difference}, range ${r.interval}`,
  }));
  const first = trials.data[0]!;

  return (
    <>
      <header class="ex-head">
        <BackLink onClick={openHome}>All trials</BackLink>
        <div class="ex-head-row">
          <div class="ex-head-titles">
            <p class="eyebrow">Run more than once</p>
            <h1 class="ex-title">
              {outcome.label}: {rows.length - 1} trials and both together
            </h1>
            <p class="t-13 c-2 prose">Each trial on its own, then the two combined into one estimate. A trial that pinned the difference down more tightly counts for more, and is drawn heavier.</p>
          </div>
        </div>
      </header>

      <section class="ex-panel surface-glass lit" aria-labelledby="ex-rep-title">
        <header class="ex-panel-head">
          <p class="eyebrow">Side by side</p>
          <h2 class="t-15 w-600" id="ex-rep-title">
            The difference in each trial, and combined
          </h2>
        </header>
        <IntervalAxis axis={axis} unit={unit} zones={zones} rows={axisRows} label="Each trial's difference and its range, and the combined estimate, on one axis" />
        {threshold ? (
          <p class="t-12 c-3 prose">The shaded stretches meet at {amountText(threshold.meaningful, unit)} either side of no difference, the smallest difference that matters in every one of these trials.</p>
        ) : (
          <Notice tone="note">These trials locked different thresholds for the smallest difference that matters, so none is drawn here. Each trial’s own readout shows its own.</Notice>
        )}
        <Lines lines={rep.data.lines} />
      </section>

      <section class="ex-panel surface-glass lit" aria-labelledby="ex-rep-trials">
        <header class="ex-panel-head">
          <p class="eyebrow">The trials</p>
          <h2 class="t-15 w-600" id="ex-rep-trials">
            What each one asked and found
          </h2>
        </header>
        <ul class="ex-rep-list">
          {rows
            .filter((r) => r.id)
            .map((r) => {
              const t = byId.get(r.id!);
              const read = readById.get(r.id!);
              return (
                <li key={r.id!} class="ex-rep-item">
                  <div class="ex-rep-text">
                    <p class="t-12 c-3 num">
                      {r.role} · {r.when}
                    </p>
                    <p class="t-13 w-600 ex-own">{t?.protocol.question}</p>
                    <p class="t-12 c-2">
                      {read ? `${verdictName(read.verdict)}: ${r.difference}, range ${r.interval}` : `${r.difference}, range ${r.interval}`}
                    </p>
                  </div>
                  <button type="button" class="ex-link" onClick={() => openReadout(r.id!)}>
                    Open its readout
                  </button>
                </li>
              );
            })}
        </ul>
        <div class="ex-rep-conds">
          <ConditionName c="a" label={first.protocol.conditions[0]} size="sm" />
          <ConditionName c="b" label={first.protocol.conditions[1]} size="sm" />
          <span class="t-12 c-3">The routines of the original. A difference above zero means A had the higher {outcome.label.toLowerCase()}.</span>
        </div>
      </section>
    </>
  );
}
