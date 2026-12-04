/**
 * One Timeline lane (PLAN.md 10.4): a label column with the lane's name, unit, evidence kind
 * and its move and remove buttons, and beside it the chart with a coverage ribbon under it.
 * The lane asks the core for the pyramid level that fits the window and draws exactly the
 * bins it gets back; the level in use is written in the chart's corner.
 */
import { useMemo } from "preact/hooks";
import type { BaselineBand, DayEvent, MetricInfo, SeriesSlice, SleepSession, TimeRange } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import { CoverageRibbon, Hypnogram, TimeChart, type ChartLink, type Layer } from "@/ui/charts";
import { unitLabel } from "@/ui/format";
import { FamilyDot, IconButton, MaturityGlyph, maturityInfo, Skeleton, toneStyle } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { core, useResource } from "../../core";
import { displayZone, viewSnapshot } from "../../selection";
import { BAND_LABEL, bandFits, bandKey, bandStep, fetchRange, hatchesGaps, laneFormat, laneSpec, minBinPx, nothingOnScreen, pickStep, STAGES_MAX_SPAN, type BandKey } from "./timeline-rules";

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

/** What one read of a lane brings back: its bins and, at day and week steps, the usual range for the same bins. */
interface LaneRead {
  series: SeriesSlice;
  band: BaselineBand | null;
  /** True when the band was asked for and the core could not give it. The lane is drawn without it. */
  bandFailed: boolean;
}

/** What the small triangles along the top of the first lane are. */
const EVENTS_TIP = "Each mark is something recorded in this window: a workout, a life event, travel, a change of device, an experiment or a heart notification. Point at a mark to read it.";

function LaneLabel(props: { name: string; detail?: string; tone?: Parameters<typeof toneStyle>[0]; maturity?: MetricInfo["maturity"]; band?: BandKey | null; marked?: boolean; common: LaneCommon }) {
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
      {props.band ? (
        <p class={"tl-label-band t-12 " + (props.band.drawn ? "c-2" : "c-3")} data-tip={props.band.tip} tabIndex={0}>
          <span class="tl-band-swatch" data-drawn={props.band.drawn ? "1" : "0"} aria-hidden="true" />
          <span>{props.band.label}</span>
        </p>
      ) : null}
      {props.marked ? (
        <p class="tl-label-band t-12 c-2" data-tip={EVENTS_TIP} tabIndex={0}>
          <span class="tl-mark-swatch" aria-hidden="true" />
          <span>Events</span>
        </p>
      ) : null}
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
  const banded = bandStep(step);
  // The bins and their usual range are read together, so the lane is drawn once and its scale does not jump when the band arrives.
  const res = useResource<LaneRead>(c ? `lane:${snapshot}:${m.id}:${step}:${ask.start}:${ask.end}` : null, async () => {
    const reading = c!.query.series({ metric: m.id, range: ask, step: step as 60 | 300 | 3600 | 86400 | 604800, snapshot: snapshot || undefined });
    if (banded === null) return { series: await reading, band: null, bandFailed: false };
    const [series, band] = await Promise.all([reading, c!.query.baselineBand({ metric: m.id, range: ask, step: banded, snapshot: snapshot || undefined }).catch(() => null)]);
    return { series, band, bandFailed: band === null };
  });
  const series = res.data && res.data.series.metric === m.id ? res.data.series : undefined;
  // While a new window loads, the earlier read stays on screen; its band is drawn only with the bins it was made for.
  const band = series && res.data && bandFits(res.data.band, series) ? res.data.band : null;
  const key = series ? bandKey(series.step, band, !!res.data?.bandFailed) : null;
  const tone = colorForMetric(m.id, m.family);
  const format = useMemo(() => laneFormat(m), [m.unit, m.displayUnits[0]]);
  const events = props.events;

  const layers = useMemo<Layer[]>(() => {
    if (!series) return [];
    const out: Layer[] = [{ kind: "span", range: common.weekSpan, label: common.weekLabel }];
    // Behind the data: the band is the first thing drawn after the week's backdrop.
    // The lane's label names the band, so the plot does not repeat the words on every lane.
    // A day's or a week's bin holds one value for the whole of it (a night's sleep onset, a day's steps). With only a
    // day or two on screen the chart draws that value flat across its day, and not as a slope between two noons.
    const whole = series.step >= 86400;
    if (band && key?.drawn) out.push({ kind: "band", lo: band.low, hi: band.high, t0: band.t0, step: band.step, starts: band.starts, color: tone, label: BAND_LABEL, named: false, whole: band.step >= 86400 });
    if (spec.draw === "bars") out.push({ kind: "bars", series, value: "sum", color: tone, label: m.label, whole });
    else out.push({ kind: "line", series, value: "mean", color: tone, envelope: spec.envelope, label: m.label, whole });
    if (events && events.length > 0) out.push({ kind: "events", events });
    return out;
  }, [series, band, key?.drawn, spec.draw, spec.envelope, tone, m.label, common.weekSpan.start, common.weekSpan.end, common.weekLabel, events]);

  return (
    <div class="tl-lane" data-lane={m.id} data-band={key ? (key.drawn ? "drawn" : "none") : undefined}>
      {/* Minutes are written on the axis as hours and minutes, and a distance as metres or kilometres, so those units are left to the axis. */}
      <LaneLabel name={m.label} detail={m.unit === "min" || m.unit === "m" ? undefined : unitLabel(m.unit) || undefined} tone={tone} maturity={m.maturity} band={key} marked={!!events && events.length > 0} common={common} />
      <div class="tl-track">
        {res.error ? (
          <p class="tl-problem t-12 c-2" role="status">
            {m.label} could not be loaded: {res.error.message}
          </p>
        ) : series ? (
          <>
            <div class="tl-plot">
              <TimeChart
                link={common.link}
                layers={layers}
                height={LANE_HEIGHT}
                gutter={LANE_GUTTER}
                xAxis={false}
                legend={false}
                hatchGaps={spec.draw !== "bars" && hatchesGaps(series.step, series.count)}
                yDomain={spec.draw === "bars" ? "zero" : "auto"}
                format={format}
                ground="bg1"
                ariaLabel={`${m.label} over time`}
                summary={`${maturityInfo[m.maturity].label}.${key?.drawn ? ` The shaded band is your usual range for each ${series.step === 604800 ? "week" : "day"}.` : ""}`}
                onRangeSettled={common.onSettled}
              />
              {nothingOnScreen(series, common.view.range) ? (
                // Over the plot itself: the chart keeps 10 px above its plot and 4 px below it.
                <p class="tl-nothing t-12 c-3" style={{ left: `${LANE_GUTTER}px`, height: `${LANE_HEIGHT - 14}px` }}>
                  <span>Nothing recorded in this stretch</span>
                </p>
              ) : null}
            </div>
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
