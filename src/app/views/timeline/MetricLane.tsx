/**
 * One Timeline lane (PLAN.md 10.4): a label column with the lane's name, unit, evidence kind
 * and its move and remove buttons, and beside it the chart with a coverage ribbon under it.
 * The lane asks the core for the pyramid level that fits the window and draws exactly the
 * bins it gets back; the level in use is written in the chart's corner.
 */
import { useMemo } from "preact/hooks";
import type { DayEvent, MetricInfo, SeriesSlice, SleepSession, TimeRange } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import { CoverageRibbon, Hypnogram, TimeChart, type ChartLink, type Layer } from "@/ui/charts";
import { unitLabel } from "@/ui/format";
import { FamilyDot, IconButton, MaturityGlyph, maturityInfo, Skeleton, toneStyle } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { core, useResource } from "../../core";
import { displayZone, viewSnapshot } from "../../selection";
import { fetchRange, isSparse, laneSpec, minBinPx, pickStep, STAGES_MAX_SPAN } from "./timeline-rules";

/** Space kept for the value axis, so every lane and the shared time axis line up. */
export const LANE_GUTTER = 52;
const LANE_HEIGHT = 124;

export interface LaneCommon {
  link: ChartLink;
  /** The settled window and a lane's plot width; until a lane has reported, a first guess. */
  view: { range: TimeRange; width: number };
  extent: TimeRange;
  /** Position among the lanes, for the move buttons. */
  index: number;
  count: number;
  onMove(by: -1 | 1): void;
  onRemove(): void;
  onSettled(range: TimeRange, width: number): void;
  /** The week in the top bar, drawn as a faint backdrop. */
  weekSpan: TimeRange;
  weekLabel: string;
}

function LaneLabel(props: { name: string; detail?: string; tone?: Parameters<typeof toneStyle>[0]; maturity?: MetricInfo["maturity"]; common: LaneCommon }) {
  const { common } = props;
  return (
    <div class="tl-label" style={toneStyle(props.tone)}>
      <p class="tl-label-name t-13 w-600">
        {props.tone ? <FamilyDot tone={props.tone} /> : null}
        <span>{props.name}</span>
      </p>
      <p class="tl-label-detail t-12 c-3">
        {props.detail ? <span>{props.detail}</span> : null}
        {props.maturity ? (
          <span class="tl-label-kind">
            <MaturityGlyph kind={props.maturity} />
            <span>{maturityInfo[props.maturity].short}</span>
          </span>
        ) : null}
      </p>
      <p class="tl-label-tools">
        <IconButton size="sm" icon="chevronUp" label={`Move ${props.name} up`} disabled={common.index === 0} onClick={() => common.onMove(-1)} />
        <IconButton size="sm" icon="chevronDown" label={`Move ${props.name} down`} disabled={common.index === common.count - 1} onClick={() => common.onMove(1)} />
        <IconButton size="sm" icon="close" label={`Remove the ${props.name} lane`} onClick={common.onRemove} />
      </p>
    </div>
  );
}

export function MetricLane(props: { metric: MetricInfo; common: LaneCommon; events?: DayEvent[] }) {
  const { metric: m, common } = props;
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const spec = laneSpec(m);
  const span = common.view.range.end - common.view.range.start;
  const step = pickStep(span, common.view.width, m.resolutions, minBinPx(spec));
  const ask = fetchRange(common.view.range, step, common.extent);
  const res = useResource<SeriesSlice>(c ? `series:${snapshot}:${m.id}:${step}:${ask.start}:${ask.end}` : null, () => c!.query.series({ metric: m.id, range: ask, step: step as 60 | 300 | 3600 | 86400 | 604800, snapshot: snapshot || undefined }));
  const series = res.data && res.data.metric === m.id ? res.data : undefined;
  const tone = colorForMetric(m.id, m.family);
  const events = props.events;

  const layers = useMemo<Layer[]>(() => {
    if (!series) return [];
    const out: Layer[] = [{ kind: "span", range: common.weekSpan, label: common.weekLabel }];
    if (spec.draw === "bars") out.push({ kind: "bars", series, value: "sum", color: tone, label: m.label });
    else out.push({ kind: "line", series, value: "mean", color: tone, envelope: spec.envelope, label: m.label });
    if (events && events.length > 0) out.push({ kind: "events", events });
    return out;
  }, [series, spec.draw, spec.envelope, tone, m.label, common.weekSpan.start, common.weekSpan.end, common.weekLabel, events]);

  return (
    <div class="tl-lane" data-lane={m.id}>
      {/* Minutes are written on the axis as hours and minutes, and a distance as metres or kilometres, so those units are left to the axis. */}
      <LaneLabel name={m.label} detail={m.unit === "min" || m.unit === "m" ? undefined : unitLabel(m.unit) || undefined} tone={tone} maturity={m.maturity} common={common} />
      <div class="tl-track">
        {res.error ? (
          <p class="tl-problem t-12 c-2" role="status">
            {m.label} could not be loaded: {res.error.message}
          </p>
        ) : series ? (
          <>
            <TimeChart
              link={common.link}
              layers={layers}
              height={LANE_HEIGHT}
              gutter={LANE_GUTTER}
              xAxis={false}
              legend={false}
              hatchGaps={spec.draw !== "bars" && !isSparse(series.count)}
              yDomain={spec.draw === "bars" ? "zero" : "auto"}
              ground="bg1"
              ariaLabel={`${m.label} over time`}
              summary={`${maturityInfo[m.maturity].label}.`}
              onRangeSettled={common.onSettled}
            />
            <CoverageRibbon bare link={common.link} series={series} color={tone} gutter={LANE_GUTTER} height={5} ground="bg1" ariaLabel={`How completely ${m.label} was recorded: the fraction of each bin that has samples`} />
          </>
        ) : (
          <Skeleton shape="block" height={LANE_HEIGHT + 34} label={`Loading ${m.label}`} />
        )}
      </div>
    </div>
  );
}

/** The Sleep lens's own lane: each night's stages. Drawn night by night only up to about four months. */
export function StagesLane(props: { common: LaneCommon }) {
  const { common } = props;
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const span = common.view.range.end - common.view.range.start;
  const near = span <= STAGES_MAX_SPAN;
  const ask = fetchRange(common.view.range, 86400, common.extent);
  const from = isoDate(localDayOf(zone, ask.start));
  const to = isoDate(localDayOf(zone, ask.end));
  const res = useResource<SleepSession[]>(c && near ? `sleepSessions:${snapshot}:${from}:${to}` : null, () => c!.query.sleepSessions({ from, to, includeNaps: true, snapshot: snapshot || undefined }));
  return (
    <div class="tl-lane" data-lane="sleep.stages">
      <LaneLabel name="Sleep stages" detail="each night" tone="sleep" maturity="device_estimate" common={common} />
      <div class="tl-track">
        {!near ? (
          <p class="tl-problem t-12 c-3">Stages are drawn night by night. Zoom in to four months or less to see them.</p>
        ) : res.error ? (
          <p class="tl-problem t-12 c-2" role="status">
            Sleep stages could not be loaded: {res.error.message}
          </p>
        ) : res.data ? (
          <Hypnogram link={common.link} sessions={res.data} height={LANE_HEIGHT} gutter={LANE_GUTTER} xAxis={false} ground="bg1" ariaLabel="Sleep stages, night by night" />
        ) : (
          <Skeleton shape="block" height={LANE_HEIGHT + 34} label="Loading sleep stages" />
        )}
      </div>
    </div>
  );
}
