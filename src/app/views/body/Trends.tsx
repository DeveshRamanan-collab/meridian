/**
 * Body, the trends under the body: one chart for each measure of what is selected (of the
 * whole body while nothing is: weight and the rest), with the trend over the last months and
 * what the core carries on into the coming weeks.
 *
 * Every number is the core's (`forecasts.trends`, NOTES K5): the days, the two ends of the
 * fitted line, whether there is a trend at all, the values carried on and the band around
 * them, and the sentences under each chart. This file asks, lays out and draws.
 */
import { useMemo } from "preact/hooks";
import type { MetricId, MetricTrend, TrendsAnswer } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import { DURATION_LADDER } from "@/ui/charts/scale";
import { formatDay, formatNumber } from "@/ui/format";
import { Button, Icon, MaturityGlyph, Segmented, Skeleton } from "@/ui/kit";
import { isoDate } from "@/util/tz";
import { core, useResource } from "../../core";
import { go } from "../../routes";
import { propose, viewSnapshot } from "../../selection";
import type { Measure } from "./region-state";
import { TREND_HEIGHT, TrendChart } from "./Trend";
import { SPANS, headingOf, headingWords, longerSpan, scaleWords, spanOf, trendView, valueWords, type SpanId, type TrendWords } from "./trend-rules";
import { trendSpan, trendsAll, trendsOpen } from "./trend-state";

const VIEW = "body";

const HEADING_ICON = { rising: "arrowUp", falling: "arrowDown", level: "arrowRight" } as const;

/** Units whose scale is written in its own way (a time, a length of time, a share), not as a plain number with more decimals. */
const OWN_SCALE: ReadonlySet<string> = new Set(["min", "clock", "s", "%", "none"]);

function TrendCell(props: { info: Measure; trend: MetricTrend | undefined; loading: boolean; span: SpanId }) {
  const { info, trend } = props;
  const longer = trend ? longerSpan(trend, props.span) : null;
  const view = useMemo(() => (trend ? trendView(trend) : null), [trend]);
  const words = useMemo<TrendWords>(
    () => ({
      value: (v) => valueWords(v, info.unit, info.family),
      tick: (v) => scaleWords(v, info.unit, info.family),
      date: (day, against) => formatDay(isoDate(day), { weekday: false, year: against !== undefined && isoDate(day).slice(0, 4) !== isoDate(against).slice(0, 4) }),
      ladder: info.unit === "min" ? DURATION_LADDER : undefined,
      finer: OWN_SCALE.has(info.unit) ? undefined : [(v) => formatNumber(v, 1), (v) => formatNumber(v, 2)],
    }),
    [info.unit, info.family],
  );
  const heading = trend ? headingOf(trend) : null;
  const open = () => {
    propose({ metrics: [info.id] }, { view: VIEW, gesture: "link" }, info.label);
    go("timeline");
  };
  return (
    <li class="body-trend-cell">
      <figure class="body-trend">
        <header class="body-trend-head">
          <h3 class="body-trend-title t-13 w-500">
            {info.lane ? (
              <button type="button" class="body-trend-name" onClick={open} data-tip="Open in Timeline">
                {info.label}
              </button>
            ) : (
              <span>{info.label}</span>
            )}
            <MaturityGlyph kind={info.maturity} />
          </h3>
          {heading ? (
            <span class="body-trend-heading t-12" data-heading={heading}>
              {heading !== "unclear" ? <Icon name={HEADING_ICON[heading]} size={16} /> : null}
              {headingWords(heading, info.unit)}
            </span>
          ) : null}
        </header>
        {view && view.days.length ? (
          <TrendChart view={view} tone={colorForMetric(info.id, info.family)} words={words} />
        ) : trend || !props.loading ? (
          <div class="body-trend-none t-12 c-3">No days with a value in this span</div>
        ) : (
          <Skeleton shape="block" height={TREND_HEIGHT} label={`Loading the trend of ${info.label}`} />
        )}
        <figcaption class="body-trend-words t-12 c-2">
          {trend ? trend.lines.map((l) => <p key={l}>{l}</p>) : null}
          {trend && !trend.fit && trend.points.length > 1 ? <p class="c-3">The thin line only joins the days that were recorded. It is not a trend.</p> : null}
          {longer ? (
            <p>
              <button type="button" class="body-trend-longer" onClick={() => (trendSpan.value = longer.id)}>
                Look over {longer.label}
              </button>
            </p>
          ) : null}
        </figcaption>
      </figure>
    </li>
  );
}

/**
 * `metrics` are drawn at once. `more` are the measures the side panel folds away (no summary
 * this week): they are asked for and drawn only once "Show more" is pressed, so a region with
 * many measures does not open as a wall of charts.
 */
export function Trends(props: { metrics: MetricId[]; more: MetricId[]; label: string; info: Map<MetricId, Measure>; to: string }) {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const span = spanOf(trendSpan.value);
  const open = trendsOpen.value;
  const all = trendsAll.value;
  const mine = useMemo(() => props.metrics.filter((m) => props.info.has(m)), [props.metrics, props.info]);
  const rest = useMemo(() => props.more.filter((m) => props.info.has(m)), [props.more, props.info]);
  const ask = (metrics: MetricId[]) => c!.forecasts.trends({ metrics, to: props.to, spanDays: span.days, horizonDays: span.ahead, snapshot: snapshot || undefined });
  const keyOf = (metrics: MetricId[]) => `trends:${snapshot}:${metrics.join(",")}:${props.to}:${span.days}`;
  const read = useResource<TrendsAnswer>(c && open && mine.length ? keyOf(mine) : null, () => ask(mine));
  const readRest = useResource<TrendsAnswer>(c && open && all && rest.length ? keyOf(rest) : null, () => ask(rest));
  const by = useMemo(() => new Map([...(read.data?.items ?? []), ...(readRest.data?.items ?? [])].map((t) => [t.metric, t])), [read.data, readRest.data]);
  const error = read.error ?? (all ? readRest.error : null);
  return (
    <section class="body-trends surface-glass" aria-label={`Trends, ${props.label}`} data-open={open ? "" : undefined}>
      <header class="body-trends-head">
        <div>
          <p class="eyebrow">Trends</p>
          <h2 class="t-15 w-600">{props.label}</h2>
        </div>
        <div class="body-trends-tools">
          {open && mine.length + rest.length ? <Segmented label="Trend over" size="sm" value={span.id} options={SPANS.map((s) => ({ value: s.id, label: s.label }))} onChange={(id) => (trendSpan.value = id)} /> : null}
          <Button size="sm" variant="ghost" icon={open ? "chevronUp" : "chevronDown"} aria-expanded={open} onClick={() => (trendsOpen.value = !open)}>
            {open ? "Hide" : "Show"}
          </Button>
        </div>
      </header>
      {!open ? null : mine.length + rest.length === 0 ? (
        <p class="t-13 c-2">Nothing is measured here, so there is no trend to draw.</p>
      ) : (
        <>
          <ul class="body-trend-grid" aria-busy={read.loading && !read.data} data-stale={read.stale || (all && readRest.stale) ? "" : undefined}>
            {mine.map((m) => (
              <TrendCell key={m} info={props.info.get(m)!} trend={by.get(m)} loading={read.loading} span={span.id} />
            ))}
            {all ? rest.map((m) => <TrendCell key={m} info={props.info.get(m)!} trend={by.get(m)} loading={readRest.loading} span={span.id} />) : null}
          </ul>
          {rest.length ? (
            <div class="body-trends-more">
              <Button size="sm" variant="ghost" icon={all ? "chevronUp" : "chevronDown"} aria-expanded={all} onClick={() => (trendsAll.value = !all)}>
                {all ? "Show fewer" : `Show ${rest.length} more`}
              </Button>
              {all ? null : <span class="t-12 c-3">{rest.length === 1 ? "A measure" : "Measures"} with no summary for this week</span>}
            </div>
          ) : null}
          {error ? (
            <p class="t-12 c-3" role="status">
              The trends could not be worked out: {error.message}
            </p>
          ) : (
            <p class="body-trends-note t-11 c-3">
              Each dot is a day with a value. The line through them is the trend over the span, drawn in colour when it is clear and in grey when it could as easily be flat. The dotted part and its band are what carrying on as it is would look like: they know nothing of changes you make.
            </p>
          )}
        </>
      )}
    </section>
  );
}
