/**
 * Chart kit demo. Preview name: "charts". Everything shown is invented (demo-data.ts).
 *
 * Hooks for the screenshot tool:
 *   window.demo.scrubTo(0.4)      put the needle at 40% of the visible window
 *   window.demo.brush(0.3, 0.5)   select a range with the lens
 *   window.demo.zoom(2, 0.8)      zoom the linked lanes around 80% of the window
 *   window.demo.table(true)       switch the last chart to its table
 *   window.demo.perf()            scrub for 120 frames; resolves with draw times in ms
 */
import { signal } from "@preact/signals";
import type { Maturity, TimeRange } from "@/contracts";
import { DemoSection, mountDemo } from "@/ui/demo/mount";
import { formatClock, formatDuration, formatInt, formatValue } from "@/ui/format";
import { onFrame } from "@/ui/motion/frame";
import { CoverageRibbon, createChartLink, flushCharts, Hypnogram, MATURITY, MATURITY_ORDER, MaturityMark, showRange, Sparkline, TimeAxis, TimeChart, zoomLink, zoomLinkTo, type ColorKey, type Layer } from "./index";
import * as d from "./demo-data";
import "./demo-charts.css";

// ───────────────────────────────────────────────────────────── the linked lanes

const link = createChartLink({ range: { start: d.START, end: d.END }, zone: d.ZONE });
/** The level of the heart-rate pyramid in use: the owner picks it when the window settles. */
const heartStep = signal<3600 | 86400>(86400);

const heartLayers: Record<3600 | 86400, Layer[]> = {
  86400: [
    { kind: "band", lo: d.heartNormal.lo, hi: d.heartNormal.hi, t0: d.START, step: 86400, color: "heart" },
    { kind: "line", series: d.heartDaily, color: "heart", envelope: true, label: "Heart rate" },
    { kind: "rings", points: d.heartAnomalies, color: "watch" },
    { kind: "events", events: d.events },
  ],
  3600: [
    { kind: "band", lo: d.heartNormal.lo, hi: d.heartNormal.hi, t0: d.START, step: 86400, color: "heart" },
    { kind: "line", series: d.heartHourly, color: "heart", envelope: true, label: "Heart rate" },
    { kind: "events", events: d.events },
  ],
};
const hrvLayers: Layer[] = [{ kind: "line", series: d.hrv, color: "recover", envelope: true, label: "HRV" }];
const stepLayers: Layer[] = [{ kind: "bars", series: d.steps, color: "move", label: "Steps" }];
const lensActions = [
  { id: "compare", label: "Compare" },
  { id: "ask", label: "Ask" },
  { id: "tag", label: "Tag" },
  { id: "zoom", label: "Zoom to" },
  { id: "export", label: "Export" },
];

function settle(range: TimeRange, widthPx: number): void {
  const pxPerHour = widthPx / ((range.end - range.start) / 3600);
  heartStep.value = pxPerHour >= 3 ? 3600 : 86400;
}

function Lanes() {
  const step = heartStep.value;
  return (
    <div class="surface-flat cd-panel cd-lanes">
      <TimeChart
        link={link}
        layers={heartLayers[step]}
        title="Heart rate"
        height={156}
        xAxis={false}
        ariaLabel="Heart rate over the last 90 days"
        summary="Daily mean between 59 and 76 beats a minute, with a week of no data in mid October and three days above your normal in early November."
        lensActions={lensActions}
        onLensAction={(id, range) => {
          if (id === "zoom") {
            showRange(link, range);
            link.brush.value = null;
          }
        }}
        onRangeSettled={settle}
      />
      <TimeChart link={link} layers={hrvLayers} title="Heart rate variability" height={112} xAxis={false} ariaLabel="Heart rate variability over the last 90 days, a device estimate" />
      <Hypnogram link={link} sessions={d.sessions} height={116} />
      <TimeChart link={link} layers={stepLayers} title="Steps" height={112} xAxis={false} ariaLabel="Steps a day over the last 90 days" />
      <CoverageRibbon link={link} series={step === 3600 ? d.heartHourly : d.heartDaily} color="heart" title="Heart-rate coverage" />
      <TimeAxis link={link} />
    </div>
  );
}

// ───────────────────────────────────────────────────────────── forecast and plan

const forecastLink = createChartLink({ range: { start: d.FORECAST_START, end: d.FORECAST_END }, zone: d.ZONE });
const forecastLayers: Layer[] = [
  { kind: "band", lo: 405, hi: 452, color: "sleep" },
  { kind: "plan", blocks: d.planBlocks },
  { kind: "fan", t: d.asleepForecast.t, lo: d.asleepForecast.lo, hi: d.asleepForecast.hi, mid: d.asleepForecast.mid },
  { kind: "line", series: d.asleepDaily, color: "sleep", label: "Time asleep", countNoun: "night" },
];

// ───────────────────────────────────────────────────────────── one chart per evidence kind

const monthLink = createChartLink({ range: { start: d.MONTH_START, end: d.END }, zone: d.ZONE });
const kindColor: Record<Maturity, ColorKey> = {
  recorded_event: "heart",
  device_estimate: "sleep",
  exact_arithmetic: "move",
  calculated: "body",
  association: "breath",
  experiment_result: "recover",
  forecast: "forecast",
};
const kindLayers = Object.fromEntries(
  MATURITY_ORDER.map((m) => [m, [{ kind: "line", series: d.monthSeries(m), color: kindColor[m], label: m === "experiment_result" ? "Magnesium trial" : MATURITY[m].label, envelope: m === "forecast" } satisfies Layer]]),
) as Record<Maturity, Layer[]>;

// ───────────────────────────────────────────────────────────── sparklines

const sparks: { label: string; value: string; color: ColorKey; values: Float64Array; band?: { lo: number; hi: number } }[] = [
  { label: "Resting heart rate", value: formatValue(54, "count/min"), color: "heart", values: d.sparkValues("s1", 55, 3), band: { lo: 52, hi: 57 } },
  { label: "HRV", value: formatValue(47, "ms"), color: "recover", values: d.sparkValues("s2", 46, 6, [9, 10]) },
  { label: "Time asleep", value: formatDuration(432), color: "sleep", values: d.sparkValues("s3", 430, 28), band: { lo: 405, hi: 452 } },
  { label: "Steps", value: formatInt(8240), color: "move", values: d.sparkValues("s4", 7800, 1900, [20]) },
  { label: "Weight", value: formatValue(71.4, "kg"), color: "body", values: d.sparkValues("s5", 71.6, 0.5, [3, 4, 5, 6, 14, 15, 22]) },
  { label: "Bedtime", value: formatClock(1375), color: "mind", values: d.sparkValues("s6", 1380, 22, [26, 27]) },
];

// ───────────────────────────────────────────────────────────── card sizes and the table

const weekSeries = d.lastDays(d.hrv, 7);
const weekLink = createChartLink({ range: { start: weekSeries.t0, end: weekSeries.t0 + 7 * 86400 }, zone: d.ZONE });
const weekLayers: Layer[] = [
  { kind: "span", range: { start: weekSeries.t0 + 4 * 86400, end: weekSeries.t0 + 7 * 86400 }, label: "these days" },
  { kind: "rule", value: 49, color: "recover", label: "your usual" },
  { kind: "line", series: weekSeries, color: "recover", label: "HRV" },
];

const drawerSeries = d.lastDays(d.heartDaily, 21);
const drawerLink = createChartLink({ range: { start: drawerSeries.t0, end: drawerSeries.t0 + 21 * 86400 }, zone: d.ZONE });
const drawerLayers: Layer[] = [
  { kind: "band", lo: 60.5, hi: 67, color: "heart" },
  { kind: "line", series: drawerSeries, color: "heart", envelope: true, label: "Heart rate" },
];

const lastNight = [d.sessions[d.sessions.length - 1]!];

const tableSeries = d.lastDays(d.steps, 14);
const tableLink = createChartLink({ range: { start: tableSeries.t0, end: tableSeries.t0 + 14 * 86400 }, zone: d.ZONE });
const tableLayers: Layer[] = [{ kind: "bars", series: tableSeries, color: "move", label: "Steps" }];
const tableOn = signal(true);

function TableChart() {
  return (
    <div class="surface-flat cd-panel">
      <TimeChart link={tableLink} layers={tableLayers} title="Steps" height={150} ariaLabel="Steps a day over the last two weeks" table={tableOn.value} onTableChange={(on) => (tableOn.value = on)} />
    </div>
  );
}

// ───────────────────────────────────────────────────────────── hooks

function stats(samples: number[]): { meanMs: number; worstMs: number } {
  const total = samples.reduce((a, b) => a + b, 0);
  return { meanMs: +(total / Math.max(1, samples.length)).toFixed(3), worstMs: +Math.max(0, ...samples).toFixed(3) };
}

const demo = {
  scrubTo(fraction: number) {
    const r = link.range.peek();
    const t = r.start + fraction * (r.end - r.start);
    const step = heartStep.peek();
    link.focus.value = d.START + (Math.floor((t - d.START) / step) + 0.5) * step;
  },
  brush(a: number, b: number) {
    const r = link.range.peek();
    link.brush.value = { start: r.start + a * (r.end - r.start), end: r.start + b * (r.end - r.start) };
  },
  /** `at` is where in the window to zoom, from 0 (left) to 1 (right). */
  zoom(factor: number, at = 0.5) {
    const r = link.range.peek();
    zoomLinkTo(link, factor, r.start + at * (r.end - r.start));
  },
  table(on: boolean) {
    tableOn.value = !!on;
  },
  /** Scrubs the needle across the five linked lanes for 120 frames, then pinches for 60. */
  perf(frames = 120) {
    return new Promise((resolve) => {
      const r = { ...link.range.peek() };
      const scrub: number[] = [];
      const zoom: number[] = [];
      const gaps: number[] = [];
      let i = 0;
      flushCharts();
      const stop = onFrame((dt) => {
        if (i > 0 && i <= frames) gaps.push(dt);
        const t0 = performance.now();
        if (i < frames) link.focus.value = r.start + ((i + 0.5) / frames) * (r.end - r.start);
        else zoomLink(link, i < frames + 30 ? 1.03 : 1 / 1.03, (r.start + r.end) / 2);
        flushCharts();
        (i < frames ? scrub : zoom).push(performance.now() - t0);
        if (++i < frames + 60) return;
        stop();
        link.focus.value = null;
        link.range.value = r;
        const out = { frames, scrub: stats(scrub), zoom: stats(zoom), frameInterval: stats(gaps) };
        console.log(`perf ${JSON.stringify(out)}`);
        resolve(out);
      });
    });
  },
};
(window as unknown as { demo: typeof demo }).demo = demo;

mountDemo("Chart kit", () => (
  <>
    <DemoSection
      title="Linked lanes"
      note="Ninety invented days. Move over any lane and the needle moves on all of them; Shift-drag selects a range; pinch zooms and two fingers pan. The hatch marks a week the watch was off."
      wide
    >
      <Lanes />
    </DemoSection>

    <DemoSection title="Forecast and plan" note="A forecast is a fan, never a line. Planned things are dashed outlines, never filled. The band is your normal." wide>
      <div class="surface-flat cd-panel">
        <TimeChart link={forecastLink} layers={forecastLayers} title="Time asleep" height={176} ariaLabel="Time asleep for the last three weeks with a forecast for the next seven nights" />
      </div>
    </DemoSection>

    <DemoSection title="One line style per evidence kind" note="The seven kinds of PLAN.md 11.5, same data in each, so the difference never rests on colour." wide>
      <div class="cd-kinds">
        {MATURITY_ORDER.map((m) => (
          <div class="surface-flat cd-kind" key={m}>
            <p class="cd-kind-name">
              <MaturityMark kind={m} />
              <span>{MATURITY[m].label}</span>
            </p>
            <TimeChart link={monthLink} layers={kindLayers[m]} compact height={96} yDomain={[50, 100]} ariaLabel={`${MATURITY[m].label}: ${MATURITY[m].line}`} />
            <p class="cd-kind-line">{MATURITY[m].line}</p>
          </div>
        ))}
      </div>
    </DemoSection>

    <DemoSection title="Sparklines" note="No axes, no interaction. Missing days are gaps, the last value has a dot, the band is your normal." wide>
      <div class="cd-sparks">
        {sparks.map((s) => (
          <div class="surface-flat cd-spark" key={s.label}>
            <p class="cd-spark-label">{s.label}</p>
            <p class="cd-spark-value">{s.value}</p>
            <Sparkline values={s.values} color={s.color} band={s.band} width={132} height={34} ariaLabel={`${s.label}, last four weeks`} />
          </div>
        ))}
      </div>
    </DemoSection>

    <DemoSection title="At card sizes" note="A 380 px Week card with a dashed rule for the usual value and a backdrop for the days in question, a 420 px evidence-drawer chart with its baseline band, and one night on its own axis.">
      <div class="surface-flat cd-panel cd-card380">
        <div class="cd-card-head">
          <div>
            <p class="eyebrow">Recovery</p>
            <p class="cd-card-value">{formatValue(47, "ms")}</p>
          </div>
          <Sparkline values={d.sparkValues("s2", 46, 6, [9, 10])} color="recover" width={120} height={36} ariaLabel="HRV, last four weeks" />
        </div>
        <TimeChart link={weekLink} layers={weekLayers} height={124} gutter={34} title="HRV this week" note={false} ariaLabel="Heart rate variability this week, against your usual value" />
      </div>
      <div class="surface-flat cd-panel cd-card420">
        <TimeChart link={drawerLink} layers={drawerLayers} height={170} gutter={36} title="Heart rate" ariaLabel="Heart rate over the last three weeks against your normal" />
      </div>
      <div class="surface-flat cd-panel cd-card420">
        <Hypnogram sessions={lastNight} variant="night" title="Last night" />
      </div>
    </DemoSection>

    <DemoSection title="View as table" note="Every chart has this switch (it fades in near the chart). The table is built from the same layers." wide>
      <TableChart />
    </DemoSection>
  </>
));
