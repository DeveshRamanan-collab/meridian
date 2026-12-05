/**
 * Timeline (PLAN.md 10.4): "show me everything over time". Lanes for any metric on one
 * shared axis that zooms from the whole history down to five-minute bins. Every lane shows
 * the same window, needle and selected range; the level of detail in use is written in each
 * lane's corner, and a ribbon under each lane shows how completely it was recorded.
 *
 * A lens (Sleep, Heart, Movement, and so on) is a set of lanes; "Mine" is your own. Lanes
 * can be added, removed and reordered in any lens, and the arrangement is remembered.
 *
 * The screen follows the shared selection: metrics chosen elsewhere lead the lanes, a range
 * chosen elsewhere is zoomed to, and a range brushed here can be made the selection.
 */
import { useEffect, useMemo } from "preact/hooks";
import type { DayEvent, DayEventKind, MetricInfo, TimeRange, VaultInfo } from "@/contracts";
import { showRange, TimeAxis, zoomLinkTo, type ChartLink } from "@/ui/charts";
import { formatDay, formatRange, formatWeek } from "@/ui/format";
import { Button, EmptyState, IconButton, Segmented, Skeleton } from "@/ui/kit";
import { dayStartUtc, isoDate, localDayOf } from "@/util/tz";
import { askAbout } from "../../ask/state";
import { core, useResource } from "../../core";
import { bindKeys } from "../../hotkeys";
import { openImport } from "../../import/state";
import { displayZone, isNarrowed, NO_WEEK, propose, selection, setWeek, viewSnapshot, week, weekOf, weekRange } from "../../selection";
import { announce } from "../../ui";
import { groupByFamily } from "../evidence/evidence-rules";
import { LANE_GUTTER, MetricLane, StagesLane, type LaneCommon } from "./MetricLane";
import { arrange, arranged, lens, setLens, settled, timelineLink } from "./state";
import { activeSpan, addLane, aroundRange, fetchRange, hasSleep, knownLanes, laneMetrics, LENSES, lensLanes, moveLane, openingRange, raiseLanes, removeLane, spanRange, SPANS, spanWords, STAGES_LANE, wantedLanes, windowClock, windowTitle, type LensId, type SpanId } from "./timeline-rules";
import "./timeline.css";

/** Events worth a marker on the top lane. Sleep and check-ins are lanes of their own, so they are left out. */
const MARKED: DayEventKind[] = ["workout", "life_event", "travel", "device_change", "experiment", "hr_notification", "irregular_rhythm"];
/** Markers are drawn only when the window is short enough to tell them apart. */
const MARKERS_MAX_SPAN = 62 * 86400;

/** A chosen range in full, clock times included, for a question about it. The title above the lanes is `windowTitle`. */
function windowWords(range: TimeRange, zone: string): string {
  const span = range.end - range.start;
  const last = Math.max(range.start, range.end - 1);
  const from = isoDate(localDayOf(zone, range.start));
  const to = isoDate(localDayOf(zone, last));
  if (span < 36 * 3600) return `${formatRange(range, zone)}, ${to.slice(0, 4)}`;
  return `${formatDay(from, { weekday: false, year: from.slice(0, 4) !== to.slice(0, 4) })} to ${formatDay(to, { weekday: false, year: true })}`;
}

/**
 * What can be done with the range chosen on the lanes. It lives in the bar above the lanes,
 * so there is one set of buttons however many lanes carry the lens, and it reads the range
 * itself so that dragging redraws only this.
 */
function ChosenRange(props: { link: ChartLink; zone: string; onZoom(r: TimeRange): void; onFocus(r: TimeRange): void; onAsk(r: TimeRange): void }) {
  const brush = props.link.brush.value;
  if (!brush || !(brush.end > brush.start)) return null;
  return (
    <div class="tl-chosen" role="group" aria-label="Chosen range">
      <span class="t-12 w-600 num">{formatRange(brush, props.zone)}</span>
      <Button size="sm" icon="fit" onClick={() => props.onZoom(brush)}>
        Zoom to
      </Button>
      <Button size="sm" icon="target" onClick={() => props.onFocus(brush)}>
        Focus every screen
      </Button>
      <Button size="sm" icon="ask" onClick={() => props.onAsk(brush)}>
        Ask about this
      </Button>
      <IconButton size="sm" icon="close" label="Clear the chosen range" onClick={() => (props.link.brush.value = null)} />
    </div>
  );
}

function AddLane(props: { metrics: MetricInfo[]; shown: string[]; stages: boolean; onAdd(id: string): void }) {
  const groups = useMemo(() => groupByFamily(laneMetrics(props.metrics).filter((m) => m.first != null && !props.shown.includes(m.id))), [props.metrics, props.shown]);
  if (groups.length === 0 && !props.stages) return null;
  return (
    <label class="tl-add">
      <span class="visually-hidden">Add a lane</span>
      <select
        value=""
        onChange={(e) => {
          const el = e.target as HTMLSelectElement;
          if (el.value) props.onAdd(el.value);
          el.value = "";
        }}
      >
        <option value="">Add a lane…</option>
        {props.stages ? <option value={STAGES_LANE}>Sleep stages, night by night</option> : null}
        {groups.map((g) => (
          <optgroup key={g.family} label={g.label}>
            {g.metrics.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

export function Timeline() {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const w = week.value;
  const sel = selection.value;
  const narrowed = isNarrowed.value;
  const lensId = lens.value;
  const kept = arranged.value[lensId];

  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  const hasData = !!vault.data?.head;
  const metricsRes = useResource<MetricInfo[]>(c && hasData ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  const metrics = metricsRes.data;
  const shownSnapshot = vault.data?.snapshots.find((s) => s.id === snapshot) ?? vault.data?.snapshots.find((s) => s.id === vault.data?.head);

  // From the first local day with a record to the end of the last one.
  const extent = useMemo<TimeRange | null>(() => {
    if (!shownSnapshot || !(shownSnapshot.lastRecord > shownSnapshot.firstRecord)) return null;
    return { start: dayStartUtc(zone, localDayOf(zone, shownSnapshot.firstRecord)), end: dayStartUtc(zone, localDayOf(zone, shownSnapshot.lastRecord) + 1) };
  }, [shownSnapshot?.firstRecord, shownSnapshot?.lastRecord, zone]);
  const weekSpan = useMemo(() => weekRange(w, zone), [w, zone]);
  // The window opens on the week in the top bar, so it waits until the vault has said which week that is.
  // Opening before that started at the first records and glided across the whole history to the week.
  const weekKnown = w !== NO_WEEK;
  const link = useMemo(() => (extent && weekKnown ? timelineLink(zone, extent, openingRange(weekSpan, extent)) : null), [extent, zone, weekKnown]);

  const lanes = useMemo(() => (metrics ? knownLanes(kept ?? lensLanes(lensId, metrics), metrics) : []), [kept, lensId, metrics]);
  const byId = useMemo(() => new Map((metrics ?? []).map((m) => [m.id, m])), [metrics]);

  // Metrics chosen elsewhere (a card's "Timeline" link, the Evidence inventory) lead the lanes.
  const wanted = sel.metrics.join(" ");
  useEffect(() => {
    if (!metrics || !wanted) return;
    const ids = wantedLanes(wanted.split(" "), metrics);
    if (ids.length === 0 || ids.every((id, i) => lanes[i] === id)) return;
    arrange(lensId, raiseLanes(lanes, ids));
  }, [wanted, metrics]);

  // A range chosen elsewhere is zoomed to and shown as the lens; a new week that is out of sight is brought in.
  const chosen = narrowed ? sel.ranges[0] : undefined;
  useEffect(() => {
    if (!link || !extent) return;
    const win = link.range.peek();
    if (chosen) {
      if (sel.origin.view !== "timeline") showRange(link, aroundRange(chosen, extent));
      link.brush.value = { ...chosen };
    } else if (weekSpan.end <= win.start || weekSpan.start >= win.end) showRange(link, openingRange(weekSpan, extent));
  }, [link, chosen?.start, chosen?.end, weekSpan.start, weekSpan.end]);

  // ⌘= and ⌘- zoom around the needle, ⌘0 shows everything (PLAN.md 10.4).
  useEffect(() => {
    if (!link) return;
    return bindKeys([
      { combo: ["mod+=", "mod+shift+plus"], label: "Zoom in on the Timeline", group: "Time", run: () => zoomLinkTo(link, 1.6, link.focus.peek() ?? undefined) },
      { combo: "mod+-", label: "Zoom out on the Timeline", group: "Time", run: () => zoomLinkTo(link, 1 / 1.6, link.focus.peek() ?? undefined) },
      { combo: "mod+0", label: "Show the whole history", group: "Time", run: () => showRange(link, link.extent.peek()) },
    ]);
  }, [link]);

  const view = settled.value ?? (link ? { range: link.range.peek(), width: 900 } : null);
  const markersNear = !!view && view.range.end - view.range.start <= MARKERS_MAX_SPAN;
  const markerAsk = view && extent ? fetchRange(view.range, 86400, extent) : null;
  const events = useResource<DayEvent[]>(c && hasData && markersNear && markerAsk ? `events:${snapshot}:${markerAsk.start}:${markerAsk.end}` : null, () => c!.query.events({ range: markerAsk!, kinds: MARKED, snapshot: snapshot || undefined }));

  if (!c || (vault.loading && !vault.data) || (hasData && !!extent && !weekKnown)) {
    return (
      <div class="tl">
        <Skeleton shape="text" lines={2} label="Loading the Timeline" />
        <Skeleton shape="block" height={480} />
      </div>
    );
  }
  if (!hasData || !extent || !link || !view) {
    return (
      <div class="tl tl-empty">
        <EmptyState
          icon="import"
          title="Nothing over time yet"
          action={
            <Button variant="primary" icon="import" onClick={openImport}>
              Import a Health export
            </Button>
          }
        >
          The Timeline draws every metric in your export on one axis, from the whole history down to a few minutes. It fills in after your first import.
        </EmptyState>
      </div>
    );
  }

  const setLanes = (next: string[]) => arrange(lensId, next);
  const onSettled = (range: TimeRange, width: number) => {
    const cur = settled.peek();
    if (cur && Math.abs(cur.width - width) < 0.5 && Math.abs(cur.range.start - range.start) < 1e-3 && Math.abs(cur.range.end - range.end) < 1e-3) return;
    settled.value = { range: { ...range }, width };
  };
  const zoomTo = (range: TimeRange) => {
    showRange(link, range);
    link.brush.value = null;
  };
  const focusOn = (range: TimeRange) => {
    // A range in another week takes the top bar to that week first, so the path reads week, then range.
    const wk = weekOf(range.start, zone);
    if (wk !== week.peek()) setWeek(wk, "timeline");
    propose({ ranges: [{ ...range }] }, { view: "timeline", gesture: "brush" });
    announce(`Every screen now follows ${formatRange(range, zone)}.`);
  };
  const askOn = (range: TimeRange) => {
    const names = lanes.flatMap((l) => (byId.get(l) ? [byId.get(l)!.label] : [])).slice(0, 4);
    askAbout(`What stands out between ${windowWords(range, zone)}${names.length ? ` in ${names.join(", ")}` : ""}?`);
  };
  // A preset keeps the needle where it is; without a needle it keeps the week in the top bar whole
  // and in view. Either way it shows whole days, as the display zone cuts them.
  const toPreset = (id: SpanId): TimeRange => {
    const win = link.range.peek();
    const needle = link.focus.peek();
    const weekSeen = weekSpan.end > win.start && weekSpan.start < win.end;
    const anchor = needle ?? (weekSeen ? (weekSpan.start + weekSpan.end) / 2 : undefined);
    return spanRange(id, win, extent, anchor, { keep: needle == null && weekSeen ? weekSpan : undefined, days: { dayOf: (t) => localDayOf(zone, t), startOf: (d) => dayStartUtc(zone, d) } });
  };
  const span = view.range.end - view.range.start;
  const preset = activeSpan(view.range, extent);
  const clock = windowClock(view.range, zone);
  const weekLabel = formatWeek(w);
  const weekInView = weekSpan.end > view.range.start && weekSpan.start < view.range.end;
  const markerLane = lanes.find((l) => l !== STAGES_LANE);

  return (
    <div class="tl">
      <header class="tl-hero">
        <div class="tl-hero-text">
          <p class="eyebrow">Timeline</p>
          <h1 class="tl-title">{windowTitle(view.range, zone)}</h1>
          <p class="t-13 c-2" role="status">
            {spanWords(span)} on screen{clock ? `, ${clock}` : ""}.{weekInView ? ` The lighter column is ${weekLabel.toLowerCase()}, the week in the top bar.` : ""}
          </p>
        </div>
        <div class="tl-scroll">
          <Segmented<LensId> label="Lens" size="sm" value={lensId} onChange={setLens} options={LENSES.map((l) => ({ value: l.id, label: l.label }))} />
        </div>
      </header>

      <div class="tl-bar">
        <div class="tl-scroll">
          <Segmented<SpanId | ""> label="How much time to show" size="sm" value={preset ?? ""} onChange={(id) => id && showRange(link, toPreset(id))} options={SPANS.map((s) => ({ value: s.id, label: s.label }))} />
        </div>
        <span class="tl-zoom">
          <IconButton size="sm" icon="minus" label="Zoom out" keys="⌘-" onClick={() => zoomLinkTo(link, 1 / 1.6, link.focus.peek() ?? undefined)} />
          <IconButton size="sm" icon="plus" label="Zoom in" keys="⌘=" onClick={() => zoomLinkTo(link, 1.6, link.focus.peek() ?? undefined)} />
        </span>
        <ChosenRange link={link} zone={zone} onZoom={zoomTo} onFocus={focusOn} onAsk={askOn} />
        <span class="tl-bar-gap" />
        {kept ? (
          <Button size="sm" variant="ghost" icon="undo" onClick={() => arrange(lensId, null)}>
            Reset lanes
          </Button>
        ) : null}
        {metrics ? <AddLane metrics={metrics} shown={lanes} stages={!lanes.includes(STAGES_LANE) && hasSleep(metrics)} onAdd={(id) => setLanes(addLane(lanes, id))} /> : null}
      </div>

      <section class="tl-lanes surface-glass lit" aria-label="Lanes">
        {metricsRes.error ? (
          <p class="t-13 c-2" role="status">
            The list of metrics could not be loaded: {metricsRes.error.message}
          </p>
        ) : !metrics ? (
          <Skeleton shape="block" height={420} label="Loading the lanes" />
        ) : lanes.length === 0 ? (
          <EmptyState compact icon="timeline" hatch={false} title="No lanes here yet">
            {lensId === "mine" ? "Add a lane to start, or pick another lens above." : "This snapshot has nothing recorded for this lens. Add any lane, or pick another lens."}
          </EmptyState>
        ) : (
          <>
            {lanes.map((id, index) => {
              const common: LaneCommon = {
                link,
                view,
                extent,
                index,
                count: lanes.length,
                onMove: (by) => setLanes(moveLane(lanes, id, by)),
                onRemove: () => setLanes(removeLane(lanes, id)),
                onSettled,
                weekSpan,
                weekLabel,
              };
              if (id === STAGES_LANE) return <StagesLane key={id} common={common} />;
              const m = byId.get(id);
              return m ? <MetricLane key={id} metric={m} common={common} events={id === markerLane && markersNear ? events.data : undefined} /> : null;
            })}
            <div class="tl-lane tl-axis">
              <div />
              <TimeAxis link={link} gutter={LANE_GUTTER} ground="bg1" />
            </div>
          </>
        )}
      </section>

      <p class="tl-help t-12 c-3 prose">
        Pinch or use the buttons to zoom, swipe sideways to move, and hold Shift while dragging to choose a range. Each lane says in its corner how its values were grouped. While a lane shows days or weeks, the shaded band behind it is your usual range for each one, worked out from the days or weeks before it; point at “Usual range” under the lane's name for how. The thin bar under a lane shows how much of each stretch was recorded: the fainter it is, the less. A hatched stretch means nothing was recorded there.
      </p>
    </div>
  );
}
