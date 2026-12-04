/**
 * What if?: the three answers to every edit, in three panels that cannot be confused
 * (PLAN.md 10.5): arithmetic that is exact, history that was observed, and a forecast only
 * where one has earned its place.
 *
 * The arithmetic follows a drag on every frame, from the planner's own function, and is read
 * from the core once the block lands. History and forecasts are read only for a landed plan.
 */
import { useState } from "preact/hooks";
import type { PlanArithmetic, PlanForecast, PlanHistory, PlanNightHistory, PlanOutcomeForecast } from "@/contracts";
import { planDuration } from "@/planner/time";
import { formatDay, formatWeekday } from "@/ui/format";
import { Button, Chip, Icon, IconButton, RollingNumber, Skeleton, type Tone } from "@/ui/kit";
import { core, useResource } from "../../core";
import { go } from "../../routes";
import { propose, viewSnapshot } from "../../selection";
import { againstWords, changeWords, changedNights, coverageWords, forecastMarks, forecastOrder, historySpan, nightBars, nightName, nightRange, qualityWords, type ForecastMark } from "./answer-rules";
import { KINDS, baseWords, planKey } from "./plan-rules";
import { arithmeticNow, choose, drag, plan, settledKey, type Plan } from "./plan-state";

export function Answers() {
  const p = plan.value;
  if (!p) return null;
  return (
    <div class="wi-answers">
      <Sums plan={p} />
      <History plan={p} />
      <Forecast plan={p} />
    </div>
  );
}

function queryOf(p: Plan, snapshot: string | undefined) {
  return { week: p.week, blocks: p.blocks, ...(p.baseBlocks.length ? { base: p.baseBlocks } : {}), zone: p.zone, ...(snapshot ? { snapshot } : {}) };
}

function AnswerHead(props: { name: string; tag: string; tip: string }) {
  return (
    <header class="wi-answer-head">
      <h2 class="wi-answer-name">{props.name}</h2>
      <span class="wi-answer-tag" data-tip={props.tip}>
        {props.tag}
      </span>
    </header>
  );
}

// ───────────────────────────────────────────────────────────── arithmetic

function Sums(props: { plan: Plan }) {
  const p = props.plan;
  const c = core.value;
  const live = arithmeticNow.value;
  const dragging = drag.value !== null;
  const key = settledKey.value;
  // Once a block has landed, the numbers shown are the core's own (the same sum, worked out there).
  const landed = useResource<PlanArithmetic>(c && key ? `plan-sums:${key}:${planKey(p.baseBlocks)}` : null, () => c!.planner.arithmetic({ week: p.week, blocks: p.blocks, ...(p.baseBlocks.length ? { base: p.baseBlocks } : {}), constraints: p.constraints, zone: p.zone }));
  const sums = dragging || !landed.data || landed.stale ? live : landed.data;

  return (
    <section class="wi-answer surface-glass lit" data-answer="sums" aria-label="Arithmetic, exact">
      <AnswerHead name="Arithmetic" tag="Exact" tip="Sums of the blocks on the calendar. Nothing here is an estimate." />
      {!sums ? (
        <p class="t-13 c-2 prose">These blocks cannot be added up.</p>
      ) : (
        <>
          {sums.conflicts.length || sums.violations.length ? (
            <ul class="wi-clashes" aria-label="Conflicts">
              {sums.conflicts.map((k) => (
                <li key={`${k.a}:${k.b}:${k.from}`}>
                  <Icon name="warning" size={16} />
                  <span class="t-12">{k.text}</span>
                  <Button size="sm" variant="ghost" onClick={() => choose(k.locked && p.blocks.find((b) => b.id === k.a)?.locked ? k.b : k.a)}>
                    Show
                  </Button>
                </li>
              ))}
              {sums.violations.map((v, i) => (
                <li key={`rule:${i}`}>
                  <Icon name="warning" size={16} />
                  <span class="t-12">{v.text}</span>
                </li>
              ))}
            </ul>
          ) : null}

          <dl class="wi-figures">
            <Figure label="Sleep opportunity" value={planDuration(sums.sleepOpportunityMin)} change={changeWords(sums.sleepChangeMin)} tip="Time in bed across the week's seven nights, each counted on the morning it ends" />
            <Figure label="Free time" value={planDuration(sums.freeMin)} change={changeWords(sums.baseFreeMin === null ? null : sums.freeMin - sums.baseFreeMin)} tip="Time inside the week that no block or buffer covers" />
          </dl>

          <div class="wi-nights" role="list" aria-label="Time in bed, night by night">
            {nightBars(sums).map((n) => (
              <div key={n.date} class="wi-night-row" role="listitem" data-way={n.way ?? undefined}>
                <span class="wi-night-day">{formatWeekday(n.date)}</span>
                <span class="wi-night-bar" aria-hidden="true">
                  <span class="wi-night-fill" style={{ width: `${n.share * 100}%` }} />
                  {n.baseShare !== null && n.way ? <span class="wi-night-base" style={{ left: `${n.baseShare * 100}%` }} /> : null}
                </span>
                <span class="wi-night-value num">{n.value}</span>
                <span class="wi-night-change num">{n.change ?? ""}</span>
              </div>
            ))}
          </div>
          <p class="t-11 c-3">Each night is counted on the morning it ends. {againstWords(p.base, p.baseBlocks.length > 0)}</p>

          <Totals sums={sums} />

          <details class="wi-more">
            <summary>How it adds up</summary>
            <ul class="wi-lines">
              {sums.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

function Figure(props: { label: string; value: string; change: string | null; tip: string }) {
  return (
    <div class="wi-figure" data-tip={props.tip}>
      <dt class="t-12 c-2">{props.label}</dt>
      <dd>
        <RollingNumber value={props.value} class="wi-figure-value num" countUp={false} />
        <span class="wi-figure-change num" data-changed={props.change ? "" : undefined}>
          {props.change ?? "no change"}
        </span>
      </dd>
    </div>
  );
}

function Totals(props: { sums: PlanArithmetic }) {
  const kinds = KINDS.filter((k) => k.kind !== "sleep" && props.sums.totals[k.kind] > 0);
  if (kinds.length === 0) return null;
  return (
    <ul class="wi-totals" aria-label="Time planned, by kind">
      {kinds.map((k) => (
        <li key={k.kind}>
          <Chip tone={k.tone as Tone}>
            {k.label} <span class="num c-2">{planDuration(props.sums.totals[k.kind])}</span>
          </Chip>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────────────────────────────────────────── history

function Waiting(props: { lines?: number }) {
  return <Skeleton shape="text" lines={props.lines ?? 3} label="Reading your record" />;
}

function History(props: { plan: Plan }) {
  const p = props.plan;
  const c = core.value;
  const key = settledKey.value;
  const snapshot = viewSnapshot.value;
  const dragging = drag.value !== null;
  const read = useResource<PlanHistory>(c && key ? `plan-history:${snapshot}:${key}:${planKey(p.baseBlocks)}` : null, () => c!.planner.history(queryOf(p, snapshot)));
  const h = read.data;
  const nights = h ? changedNights(h) : [];

  return (
    <section class="wi-answer surface-glass lit" data-answer="history" data-stale={dragging || read.stale ? "" : undefined} aria-label="History, observed" aria-busy={read.loading}>
      <AnswerHead name="History" tag="Observed" tip="Nights you have already recorded that were most like the planned ones, and what followed them. Nothing here is predicted." />
      {dragging ? <p class="wi-hold t-12 c-3">Read again when the block lands.</p> : null}
      {read.error ? (
        <p class="t-13 c-2 prose" role="alert">
          Recorded nights could not be read. {read.error.message}
        </p>
      ) : !h ? (
        <Waiting />
      ) : (
        <>
          {h.outsideExperience ? (
            <p class="wi-outside">
              <Chip tone="watch" icon="warning">
                Outside your experience
              </Chip>
            </p>
          ) : null}
          {h.lines.map((line, i) => (
            <p key={i} class="t-13 prose">
              {line}
            </p>
          ))}
          {nights.length === 0 && h.lines.length === 0 ? <p class="t-13 c-2 prose">No night differs from {baseWords(p.base)} yet. Move a night and the recorded nights most like it are listed here, with what followed them.</p> : null}
          {nights.length ? (
            <div class="wi-night-list">
              {nights.map((n, i) => (
                <NightHistory key={n.date} night={n} zone={h.zone} open={i === 0} />
              ))}
            </div>
          ) : null}
          <p class="t-11 c-3">{historySpan(h)}</p>
        </>
      )}
    </section>
  );
}

function NightHistory(props: { night: PlanNightHistory; zone: string; open: boolean }) {
  const n = props.night;
  const [all, setAll] = useState(false);
  const quality = qualityWords(n.quality);
  const listed = all ? n.analogues : n.analogues.slice(0, 2);
  const onTimeline = (date: string) => {
    propose({ ranges: [nightRange(date, props.zone)] }, { view: "whatif", gesture: "link" }, `Night to ${formatDay(date)}`);
    go("timeline");
  };
  return (
    <details class="wi-night" open={props.open}>
      <summary>
        <span class="wi-night-name">{nightName(n.date)}</span>
        {n.outsideExperience ? (
          <Chip tone="watch">No close night</Chip>
        ) : quality ? (
          <span class="wi-quality" data-tip={quality.tip}>
            <span class="wi-quality-steps" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <i key={i} data-on={i < quality.steps ? "" : undefined} />
              ))}
            </span>
            <span class="t-11 c-2 num">{quality.label}</span>
          </span>
        ) : null}
      </summary>
      <div class="wi-night-body">
        <p class="t-12 c-2">{n.text}</p>
        {n.outlook.length ? (
          <>
            <p class="eyebrow">What followed</p>
            <ul class="wi-lines">
              {n.outlook.map((o) => (
                <li key={o.outcome}>{o.text}</li>
              ))}
            </ul>
          </>
        ) : null}
        {listed.length ? (
          <>
            <p class="eyebrow">The nights</p>
            <ul class="wi-analogues">
              {listed.map((a) => (
                <li key={a.date}>
                  <span class="t-12">{a.text}</span>
                  <IconButton size="sm" icon="timeline" label={`Open the night to ${formatDay(a.date, { year: true })} on the Timeline`} tip="Open this night on the Timeline" onClick={() => onTimeline(a.date)} />
                </li>
              ))}
            </ul>
            {n.analogues.length > 2 ? (
              <Button size="sm" variant="ghost" onClick={() => setAll(!all)} aria-expanded={all}>
                {all ? "Show the closest two" : `Show all ${n.analogues.length} nights`}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
    </details>
  );
}

// ───────────────────────────────────────────────────────────── forecast

function Forecast(props: { plan: Plan }) {
  const p = props.plan;
  const c = core.value;
  const key = settledKey.value;
  const snapshot = viewSnapshot.value;
  const dragging = drag.value !== null;
  const read = useResource<PlanForecast>(c && key ? `plan-forecast:${snapshot}:${key}:${planKey(p.baseBlocks)}` : null, () => c!.planner.forecast(queryOf(p, snapshot)));
  const f = read.data;
  const { shown, withheld } = forecastOrder(f?.outcomes ?? []);

  return (
    <section class="wi-answer surface-glass lit" data-answer="forecast" data-stale={dragging || read.stale ? "" : undefined} aria-label="Forecast, only where earned" aria-busy={read.loading}>
      <AnswerHead name="Forecast" tag="Only where earned" tip="An interval for an outcome is shown only when its forecast beat a simple baseline in testing on your own past weeks. Otherwise this panel says what to log." />
      {dragging ? <p class="wi-hold t-12 c-3">Read again when the block lands.</p> : null}
      {read.error ? (
        <p class="t-13 c-2 prose" role="alert">
          Forecasts could not be read. {read.error.message}
        </p>
      ) : !f ? (
        <Waiting lines={4} />
      ) : (
        <>
          {/* The core's summary repeats each outcome's own sentence; those are shown with their outcome below. */}
          {f.lines
            .filter((line) => !f.outcomes.some((o) => o.text === line))
            .map((line, i) => (
              <p key={i} class="t-13 prose">
                {line}
              </p>
            ))}
          {shown.map((o) => (
            <Earned key={o.outcome} outcome={o} level={f.level} />
          ))}
          {withheld.length ? (
            <div class="wi-withheld">
              <p class="eyebrow">No forecast</p>
              {withheld.map((o) => (
                <article key={o.outcome} class="wi-outcome" data-earned="no">
                  <h3 class="t-13 w-600">{o.label}</h3>
                  {o.whatToLog ? (
                    <p class="wi-tolog t-12">
                      <Icon name="log" size={16} />
                      <span>{o.whatToLog}</span>
                    </p>
                  ) : null}
                  <details class="wi-more">
                    <summary>Why not</summary>
                    <p class="t-12 c-2">{o.text}</p>
                  </details>
                </article>
              ))}
            </div>
          ) : null}
          <details class="wi-more">
            <summary>How a forecast is made and tested</summary>
            <p class="t-12 c-2">The forecast: {f.model}.</p>
            <p class="t-12 c-2">What it must beat: {f.baselineModel}.</p>
          </details>
        </>
      )}
    </section>
  );
}

const CHART_W = 280;
const CHART_H = 76;
const PAD_Y = 8;

function Earned(props: { outcome: PlanOutcomeForecast; level: number }) {
  const o = props.outcome;
  const marks = forecastMarks(o, props.level);
  const coverage = coverageWords(o, props.level);
  // A forecast that earned its place can still have no night to estimate (no sleep planned, or every night outside your experience): then the core's sentence stands alone.
  const drawn = marks.some((m) => m.estimate !== null);
  return (
    <article class="wi-outcome" data-earned="yes">
      <header class="wi-outcome-head">
        <h3 class="t-13 w-600">{o.label}</h3>
        {drawn ? (
          <span class="wi-earned">
            <i aria-hidden="true" /> estimate and interval
            {marks.some((m) => m.base !== null) ? (
              <>
                <i aria-hidden="true" data-base="" /> the plan it is compared with
              </>
            ) : null}
          </span>
        ) : null}
      </header>
      {drawn ? <ForecastChart label={o.label} marks={marks} /> : null}
      <p class="t-12 prose">{o.text}</p>
      {coverage ? <p class="t-11 c-3">{coverage}</p> : null}
      <details class="wi-more">
        <summary>Each night</summary>
        <ul class="wi-lines">
          {marks.map((m) => (
            <li key={m.date}>{m.words}</li>
          ))}
        </ul>
      </details>
    </article>
  );
}

function ForecastChart(props: { label: string; marks: ForecastMark[] }) {
  const { marks } = props;
  const colW = CHART_W / Math.max(marks.length, 1);
  const y = (share: number) => PAD_Y + (1 - share) * (CHART_H - 2 * PAD_Y);
  return (
    <>
      <svg class="wi-fc" viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label={`${props.label}, night by night: ${marks.map((m) => m.words).join(" ")}`}>
        {marks.map((m, i) => {
          const x = colW * (i + 0.5);
          return (
            <g key={m.date} data-tip={m.words}>
              <rect class="wi-fc-col" x={colW * i + 2} y={0} width={colW - 4} height={CHART_H} rx={6} />
              {m.estimate === null ? (
                <line class="wi-fc-none" x1={x - 7} x2={x + 7} y1={CHART_H / 2} y2={CHART_H / 2} />
              ) : (
                <>
                  {m.low !== null && m.high !== null ? <line class="wi-fc-interval" x1={x} x2={x} y1={y(m.high)} y2={y(m.low)} /> : null}
                  {m.base !== null ? <line class="wi-fc-base" x1={x - 9} x2={x + 9} y1={y(m.base)} y2={y(m.base)} /> : null}
                  <circle class="wi-fc-dot" cx={x} cy={y(m.estimate)} r={3.5} />
                </>
              )}
            </g>
          );
        })}
      </svg>
      <div class="wi-fc-days t-11 c-3" aria-hidden="true">
        {marks.map((m) => (
          <span key={m.date}>{formatWeekday(m.date)}</span>
        ))}
      </div>
    </>
  );
}
