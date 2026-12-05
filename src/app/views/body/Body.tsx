/**
 * Body (PLAN.md 10.3): the Atlas as a way into the evidence. Each region is coloured by how
 * far its key measure sits from your usual value this week; clicking one sets the shared
 * selection's region, and the panel lists what was measured there.
 *
 * The screen asks the core for each metric's state this week (`evidence.metricStates`) and
 * computes nothing: `region-state.ts` only picks which state a region shows. Whether a
 * difference is better or worse is shown only when the core says so; otherwise a region is
 * described as above or below your normal.
 *
 * Soreness pins (A3) are log entries placed on the body. "Log soreness" turns a click into a
 * pin; the form beside the body gives it a strength, a kind and a few words. The body draws
 * the newest entry at each spot for the week on screen (the newest week runs on to today),
 * or for the last 14 days while pins are being placed, so a pin saved about now stays in
 * view. A region's panel lists what was logged there. How soreness relates to sessions, and how long it lasted, is the core's
 * to work out and is not shown yet.
 */
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type { DayColumnInfo, DayTable, LogEntry, MetricId, MetricInfo, MetricState, SourceInfo } from "@/contracts";
import { colorForMetric, type FamilyColor } from "@/design/tokens";
import { Atlas, LAYER_NAMES, RegionList, isRegionId, regionById, regions, surfacePointOf, wholeBody, type AtlasHandle, type RegionId, type RegionValue } from "@/ui/atlas";
import { Sparkline } from "@/ui/charts";
import { formatDay, formatInt, formatWeek } from "@/ui/format";
import { Button, Chip, Delta, EmptyState, Icon, MaturityGlyph, Skeleton } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { core, invalidateResources, useResource } from "../../core";
import { useHotkeys } from "../../hotkeys";
import { overlayOpen } from "../../overlays";
import { go } from "../../routes";
import { NO_WEEK, crumbs, displayZone, latestWeek, propose, refine, selection, setWeek, stepBack, viewSnapshot, week, weekRange, weeks } from "../../selection";
import { openEvidence } from "../../ui";
import { RECENT_DAYS, recentRange } from "../log/log-rules";
import { logClock } from "../log/log-state";
import { bodyMeasures, changeWords, directionOf, hasSummary, metricsForHints, panelRows, readRegion, weekValueWords, type Measure } from "./region-state";
import { PinForm, SoreList } from "./Soreness";
import { DRAFT_PIN, atlasPins, pinCountWords, pinSpan, soreAt, soreEntries, spotsIn, type SoreEntry } from "./soreness-rules";
import { cancelPin, logAgainAt, pinChosen, pinDraft, pinMode, placePin } from "./soreness-state";
import { Trends } from "./Trends";
import "./body.css";

const VIEW = "body";
/** Days of daily values behind each small line: the week and the four before it. */
const TREND_DAYS = 35;
/** Weeks offered in the strip under the body. */
const STRIP_WEEKS = 12;

interface Model {
  values: Record<RegionId, RegionValue>;
  metricsOf: Record<RegionId, MetricId[]>;
  /** Measures of the body as a whole, such as weight: shown while no region is selected. */
  whole: MetricId[];
  states: Map<MetricId, MetricState>;
  info: Map<MetricId, Measure>;
}

/** Every metric some region shows, once: what the screen asks the core about. */
function regionMetrics(measures: Measure[] | undefined): MetricId[] {
  const ids = (measures ?? []).map((m) => m.id);
  return [...new Set([...regions.flatMap((r) => metricsForHints(ids, r.metricHints)), ...metricsForHints(ids, wholeBody.metricHints)])];
}

function useModel(measures: Measure[] | undefined, list: MetricState[] | undefined): Model {
  return useMemo(() => {
    const info = new Map((measures ?? []).map((m) => [m.id, m]));
    const ids = [...info.keys()];
    const states = new Map((list ?? []).map((s) => [s.metric, s]));
    const values = {} as Record<RegionId, RegionValue>;
    const metricsOf = {} as Record<RegionId, MetricId[]>;
    for (const r of regions) {
      const mine = metricsForHints(ids, r.metricHints);
      const reading = readRegion(mine, states, (m) => info.get(m)?.coverage90);
      const tinted = reading.key ?? mine[0];
      const colorKey: FamilyColor = tinted ? colorForMetric(tinted, info.get(tinted)?.family ?? "other") : "neutral";
      metricsOf[r.id] = mine;
      values[r.id] = { deviation: reading.deviation, coverage: reading.coverage, verdict: reading.verdict, label: reading.label, colorKey };
    }
    return { values, metricsOf, whole: metricsForHints(ids, wholeBody.metricHints), states, info };
  }, [measures, list]);
}

// ───────────────────────────────────────────────────────────── the panel

function MetricRow(props: { info: Measure; state: MetricState | undefined; trend: Float64Array | undefined; trendLoading: boolean }) {
  const { info } = props;
  const state = hasSummary(props.state) ? props.state : undefined;
  const color = colorForMetric(info.id, info.family);
  const shown = state ? weekValueWords(state.value, info.unit, info.family) : "";
  const change = state && state.deviation !== null ? changeWords(state.deviation, info.unit, { value: state.value, baseline: state.baseline, family: info.family }) : null;
  // A change that rounds to nothing even with more decimals reads as level, not as an arrow beside a zero.
  const direction = state ? (change === null && directionOf(state) !== undefined ? "flat" : directionOf(state)) : undefined;
  // A row leads to the week's evidence when the core has a fact for it, else to its lane on the Timeline. A column the Timeline has no lane for leads nowhere, and is not a button.
  const leads = state?.factId ? "evidence" : info.lane ? "timeline" : null;
  const open = () => {
    if (state?.factId) openEvidence({ fact: state.factId, claim: state.label });
    else {
      propose({ metrics: [info.id] }, { view: VIEW, gesture: "link" }, info.label);
      go("timeline");
    }
  };
  // The button is named by what it shows, so it can be asked for by the words on screen; the core's whole sentence is its description.
  const said = `body-metric-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const words = (
    <>
      <span class="body-metric-name t-13 w-500">
        {info.label} <MaturityGlyph kind={info.maturity} />
      </span>
      {state ? (
        <span class="body-metric-value">
          <span class="t-20 w-600 num">{shown}</span>
          {direction ? (
            <Delta direction={direction} meaning={state.verdict === "better" ? "good" : state.verdict === "worse" ? "watch" : "neutral"}>
              {direction === "flat" ? (state.deviation === 0 ? "your normal" : "about your normal") : (change ?? "about your normal")}
            </Delta>
          ) : null}
        </span>
      ) : (
        <span class="t-12 c-3">No summary for this week</span>
      )}
    </>
  );
  return (
    <li class="body-metric">
      {leads ? (
        <button type="button" class="body-metric-open" onClick={open} aria-describedby={state?.factId ? said : undefined}>
          {words}
          <span class="visually-hidden">. {leads === "evidence" ? "Open the evidence." : "Open in Timeline."}</span>
        </button>
      ) : (
        <div class="body-metric-plain">{words}</div>
      )}
      {state?.factId ? (
        <span id={said} class="visually-hidden">
          {state.label}
        </span>
      ) : null}
      <span class="body-metric-trend">
        {props.trend ? (
          <Sparkline values={props.trend} color={color} width={132} height={36} ariaLabel={`${info.label}, day by day over the last ${TREND_DAYS} days`} ground="bg1" />
        ) : props.trendLoading ? (
          <Skeleton shape="block" width={132} height={36} label={`Loading ${info.label}`} />
        ) : null}
      </span>
    </li>
  );
}

/** The metrics of a region, or of the whole body: each with its week, its small line of days, and who supplied them. */
function Measured(props: { metrics: MetricId[]; label: string; model: Model; sources: SourceInfo[] | undefined; days: { from: string; to: string } }) {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const mine = props.metrics;
  const table = useResource<DayTable>(c && mine.length ? `days:${snapshot}:${mine.join(",")}:${props.days.from}:${props.days.to}` : null, () =>
    c!.query.days({ from: props.days.from, to: props.days.to, columns: mine, snapshot: snapshot || undefined }),
  );
  const supplied = useMemo(() => {
    const ids = new Set(mine.flatMap((m) => props.model.info.get(m)?.sources ?? []));
    return (props.sources ?? []).filter((s) => ids.has(s.id));
  }, [mine, props.model.info, props.sources]);

  const rows = useMemo(() => panelRows(mine, props.model.states), [mine, props.model.states]);
  const row = (m: MetricId) => {
    const info = props.model.info.get(m);
    return info ? <MetricRow key={m} info={info} state={props.model.states.get(m)} trend={table.data?.columns[m]} trendLoading={table.loading} /> : null;
  };

  return (
    <>
      <ul class="body-metrics" aria-label={props.label}>
        {rows.shown.map(row)}
      </ul>
      {rows.folded.length ? (
        <details class="body-more">
          <summary>{formatInt(rows.folded.length)} more without a summary this week</summary>
          <ul class="body-metrics" aria-label={`${props.label}, without a summary this week`}>
            {rows.folded.map(row)}
          </ul>
        </details>
      ) : null}
      <p class="t-11 c-3">
        Small lines show one value per day, {formatDay(props.days.from)} to {formatDay(props.days.to)}. A break is a day with no recording.
      </p>
      {table.error ? (
        <p class="t-12 c-3" role="status">
          The daily values could not be loaded: {table.error.message}
        </p>
      ) : null}
      {supplied.length ? (
        <div class="body-sources">
          <p class="eyebrow">Supplied by</p>
          <div class="body-chips">
            {supplied.map((s) => (
              <Chip key={s.id} dot={false}>
                {s.label}
              </Chip>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

function RegionPanel(props: { region: RegionId; model: Model; sources: SourceInfo[] | undefined; days: { from: string; to: string }; sore: SoreEntry[]; zone: string }) {
  const r = regionById[props.region];
  const mine = props.model.metricsOf[props.region];
  const value = props.model.values[props.region];

  return (
    <section class="body-panel surface-glass" aria-label={r.label}>
      <header class="body-panel-head">
        <p class="eyebrow">Selected region</p>
        <h2 class="t-20 w-600">{r.label}</h2>
        <p class="t-13 c-2">{value.deviation === null ? "Nothing is measured here yet." : value.label ? sentenceCase(value.label) + "." : null}</p>
        {value.deviation !== null && value.coverage < 0.5 ? (
          <Chip tone="watch" tip="Less than half of the expected days have recordings, so this comparison is uncertain">
            Insufficient coverage
          </Chip>
        ) : null}
      </header>

      {mine.length ? (
        <Measured metrics={mine} label="Measured here" model={props.model} sources={props.sources} days={props.days} />
      ) : (
        <div class="body-needs">
          <p class="eyebrow">What could be measured here</p>
          <ul>
            {r.evidence.map((e) => (
              <li key={e} class="t-13 c-2">
                <Icon name="plus" size={16} />
                {e}
              </li>
            ))}
          </ul>
        </div>
      )}
      <SoreList region={props.region} entries={props.sore} zone={props.zone} />
    </section>
  );
}

/**
 * While no region is selected the side shows what is measured of the body as a whole (weight,
 * body composition, body temperature: PLAN.md 10.3), which has no place on the body itself.
 */
function WholePanel(props: { model: Model; sources: SourceInfo[] | undefined; days: { from: string; to: string }; turnable: boolean }) {
  return (
    <section class="body-panel surface-glass" aria-label={wholeBody.label}>
      <header class="body-panel-head">
        <p class="eyebrow">Nothing selected</p>
        <h2 class="t-20 w-600">{wholeBody.label}</h2>
        <p class="t-13 c-2">
          Measured of the body as a whole. For the rest, pick a region on the body or from the list.
          {props.turnable ? " Drag to turn the body, and scroll or pinch to zoom." : ""}
        </p>
      </header>
      <Measured metrics={props.model.whole} label="Measured of the whole body" model={props.model} sources={props.sources} days={props.days} />
    </section>
  );
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ───────────────────────────────────────────────────────────── the screen

export function Body() {
  const c = core.value;
  const w = week.value;
  const zone = displayZone.value;
  const snapshot = viewSnapshot.value;
  const sel = selection.value;
  const selected = sel.region && isRegionId(sel.region) ? sel.region : null;

  // What is listed comes from the day table's columns; the recorded metrics say who supplied them.
  const metrics = useResource<MetricInfo[]>(c ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  const columns = useResource<DayColumnInfo[]>(c ? `daycolumns:${snapshot}` : null, () => c!.query.dayColumns(snapshot || undefined));
  const measures = useMemo(() => (metrics.data && columns.data ? bodyMeasures(columns.data, metrics.data) : undefined), [metrics.data, columns.data]);
  const asked = useMemo(() => regionMetrics(measures), [measures]);
  const states = useResource<MetricState[]>(c && asked.length ? `metricStates:${snapshot}:${w}:${asked.length}` : null, () => c!.evidence.metricStates({ week: w, metrics: asked, snapshot: snapshot || undefined }));
  const sources = useResource<SourceInfo[]>(c ? `sources:${snapshot}` : null, () => c!.query.sources());
  const model = useModel(measures, states.data);

  // Soreness pins: every soreness entry in the log, read once; the rules pick what to draw.
  const pinning = pinMode.value;
  const draft = pinDraft.value;
  const chosen = pinChosen.value;
  const logged = useResource<LogEntry[]>(c ? "soreness:all" : null, () => c!.logs.list({ range: { start: 0, end: logClock.now() + 2 * 86400 }, kinds: ["soreness"] }));
  const sore = useMemo(() => soreEntries(logged.data ?? []), [logged.data]);
  // While pins are being placed the body shows the last two weeks up to today, so a pin about now is in view whatever the week on screen.
  const recent = pinning || draft !== null;
  const today = localDayOf(zone, logClock.now());
  const known = weeks.value;
  const newest = known.length > 0 && known[known.length - 1] === w;
  const span = useMemo(() => pinSpan({ placing: recent, week: w === NO_WEEK ? null : weekRange(w, zone), newest, recent: recentRange(logClock.now(), zone) }), [recent, newest, today, w, zone]);
  const spots = useMemo(() => spotsIn(sore, span.range), [sore, span]);
  const pins = useMemo(() => atlasPins(spots, surfacePointOf, sore.find((e) => e.id === chosen) ?? null, draft), [spots, sore, chosen, draft]);

  const [layer, setLayer] = useState(0);
  const [hovered, setHovered] = useState<RegionId | null>(null);
  const [turnable, setTurnable] = useState(false);
  const weekStrip = useRef<HTMLElement>(null);
  const atlas = useRef<AtlasHandle | null>(null);

  const days = useMemo(() => {
    const end = localDayOf(zone, weekRange(w, zone).end - 1);
    return { from: isoDate(end - TREND_DAYS + 1), to: isoDate(end) };
  }, [w, zone]);

  const select = (id: RegionId | null) => {
    const list = crumbs.peek();
    const mineOnTop = list.length > 1 && list[list.length - 1]!.selection.origin.view === VIEW && !!list[list.length - 1]!.selection.region;
    if (id) {
      // Moving from one region to another replaces the step, so the trail does not fill with body parts.
      (mineOnTop ? refine : propose)({ region: id }, { view: VIEW, gesture: "click" }, regionById[id].label);
    } else if (mineOnTop) {
      stepBack();
    } else if (selection.peek().region) {
      propose({ region: undefined }, { view: VIEW, gesture: "click" }, "Whole body");
    }
  };

  const showRegion = (id: RegionId) => {
    if (selection.peek().region !== id) select(id);
  };

  /** A click on the body in pin mode: start a pin there, or move the one being filled in. */
  const pinAt = (region: RegionId, point?: [number, number, number]) => {
    placePin(region, point);
    showRegion(region);
  };

  /** A click on a pin. With the form open it moves the form's pin to that spot; in pin mode it logs that spot again; otherwise it shows the entry. */
  const pickPin = (id: string) => {
    const e = id === DRAFT_PIN ? undefined : sore.find((x) => x.id === id);
    if (!e) return;
    if (pinDraft.peek()) placePin(e.pin.region, e.pin.point);
    else if (pinMode.peek()) logAgainAt(e);
    else pinChosen.value = id;
    showRegion(e.pin.region);
  };

  /** Enter on a region or Escape, from the body's own keys. While pins are placed they mean the pin, not the selection. */
  const chooseOnBody = (id: RegionId | null) => {
    if (pinMode.peek() || pinDraft.peek()) {
      if (id) pinAt(id);
      else leavePins();
      return;
    }
    if (!id) pinChosen.value = null;
    select(id);
  };

  /** Escape, one step at a time: the form first, then pin mode. */
  const leavePins = () => {
    if (pinDraft.peek()) cancelPin();
    else pinMode.value = false;
  };

  useHotkeys(
    () => [
      { combo: "r", label: "Reset the body view", group: "View", run: () => atlas.current?.resetView() },
      { combo: "f", label: "Turn the body to the front or the back", group: "View", run: () => flip() },
      { combo: "s", label: "Log soreness: place pins on the body", group: "View", run: () => (pinMode.value = !pinMode.peek()) },
      { combo: "Escape", label: "Close the soreness form, then stop placing pins", group: "View", hidden: true, inFields: true, when: () => (pinMode.value || pinDraft.value !== null) && !overlayOpen(), run: leavePins },
    ],
    [],
  );
  const facing = useRef<0 | 180>(0);
  const flip = () => {
    facing.current = facing.current === 0 ? 180 : 0;
    atlas.current?.rotateTo(facing.current);
  };

  const strip = useMemo(() => {
    const all = weeks.value;
    const at = all.indexOf(w);
    if (at < 0) return all.slice(-STRIP_WEEKS);
    const start = Math.max(0, Math.min(at - Math.floor(STRIP_WEEKS / 2), all.length - STRIP_WEEKS));
    return all.slice(start, start + STRIP_WEEKS);
  }, [weeks.value, w]);

  // Keep the week on screen in view when the strip is wider than its box (phones).
  useEffect(() => {
    const nav = weekStrip.current;
    const on = nav?.querySelector<HTMLElement>(".is-on");
    if (nav && on) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
  }, [w, strip.length]);

  if (!c) return null;
  const failed = metrics.error ?? columns.error ?? states.error;
  // A vault with nothing imported is not a failure: the body shows with nothing measured, and soreness can still be logged on it.
  const nothingImported = failed?.code === "no_snapshot";
  if (failed && !measures && !nothingImported) {
    return (
      <div class="body-empty">
        <EmptyState
          title="The body view could not be loaded"
          icon="body"
          action={
            <Button variant="secondary" onClick={() => invalidateResources()}>
              Try again
            </Button>
          }
        >
          {failed.message}
        </EmptyState>
      </div>
    );
  }
  const loading = !nothingImported && (((metrics.loading || columns.loading) && !measures) || (states.loading && !states.data));
  const measured = regions.filter((r) => model.values[r.id].deviation !== null).length;
  const pinCount = pinCountWords(spots.length, span.kind, RECENT_DAYS);
  const lastHere = draft ? (soreAt(sore, draft.region).find((e) => e.id !== draft.editing) ?? null) : null;
  // The whole-body measures take the top of the side while nothing is selected, except while pins are placed: then the side is about the pins.
  const whole = !selected && !pinning && model.whole.length > 0;
  // The trends under the body are of what is selected, in the side panel's order; of the whole body while nothing is.
  const trended = selected ? panelRows(model.metricsOf[selected], model.states) : { shown: model.whole, folded: [] };

  return (
    <div class="body">
      <div class="body-stage surface-glass">
        <div class="body-stage-head">
          <div>
            <p class="eyebrow">{w === NO_WEEK ? "No weeks yet" : formatWeek(w, { dates: true, beside: latestWeek.value })}</p>
            <p class="t-13 c-2" role="status">
              {recent
                ? `Click the body where it is sore. ${pinCount}.`
                : loading
                  ? "Loading this week"
                  : (measured ? `${measured} of ${regions.length} regions have measurements. Colour strength shows how far this week sits from your normal; hatching means nothing was measured there, or too little to say.` : "Nothing is measured yet. Import an export to light up the body.") + (spots.length ? ` ${pinCount}.` : "")}
            </p>
          </div>
          <div class="body-view-buttons">
            <Button size="sm" variant="ghost" icon="target" aria-pressed={pinning} onClick={() => (pinMode.value = !pinning)} data-tip={pinning ? "Stop placing pins" : "Place a pin where it is sore"} data-tip-key="S">
              Log soreness
            </Button>
            {turnable ? (
              <>
                <Button size="sm" variant="ghost" onClick={flip} data-tip="Front or back" data-tip-key="F">
                  Turn around
                </Button>
                <Button size="sm" variant="ghost" icon="fit" onClick={() => atlas.current?.resetView()} data-tip="Reset the view" data-tip-key="R">
                  Reset
                </Button>
              </>
            ) : null}
          </div>
        </div>

        <div class="body-canvas">
          <Atlas
            values={model.values}
            selected={selected}
            onSelect={chooseOnBody}
            onHover={setHovered}
            pins={pins}
            pinMode={recent}
            onPin={pinAt}
            onPinSelect={pickPin}
            layer={layer}
            onLayerChange={(l) => setLayer(Math.round(l))}
            handle={(api) => (atlas.current = api)}
            onReady={(view) => setTurnable(view === "3d")}
          />
          <div class="body-layers" role="radiogroup" aria-label="Layer">
            {LAYER_NAMES.map((name, i) => (
              <button key={name} type="button" role="radio" aria-checked={layer === i} class={"body-layer t-12" + (layer === i ? " is-on" : "")} onClick={() => setLayer(i)}>
                <span class="body-layer-dot" aria-hidden="true" />
                {name}
              </button>
            ))}
          </div>
        </div>

        {strip.length > 1 ? (
          <nav class="body-weeks" aria-label="Week" ref={weekStrip}>
            {strip.map((wk) => (
              <button key={wk} type="button" class={"body-week t-11 num" + (wk === w ? " is-on" : "")} aria-current={wk === w ? "true" : undefined} aria-label={formatWeek(wk, { dates: true, beside: latestWeek.value })} data-tip={formatWeek(wk, { dates: true, beside: latestWeek.value })} onClick={() => setWeek(wk, VIEW)}>
                {wk.slice(6)}
              </button>
            ))}
          </nav>
        ) : null}
      </div>

      {nothingImported ? null : <Trends metrics={trended.shown} more={trended.folded} label={selected ? regionById[selected].label : wholeBody.label} info={model.info} to={days.to} />}

      <div class="body-side">
        {draft ? (
          <PinForm zone={zone} last={lastHere} />
        ) : (
          <>
            {selected ? <RegionPanel region={selected} model={model} sources={sources.data} days={days} sore={soreAt(sore, selected)} zone={zone} /> : whole ? <WholePanel model={model} sources={sources.data} days={days} turnable={turnable} /> : null}
            <section class="body-list surface-glass" aria-label="All regions">
              {selected || whole ? null : (
                <header class="body-panel-head">
                  <p class="eyebrow">{pinning ? "Placing soreness pins" : "Nothing selected"}</p>
                  <p class="t-13 c-2">
                    {pinning ? "Click the body where it is sore, or pick a region from this list to mark the region as a whole." : "Pick a region on the body or from this list."}
                    {turnable ? " Drag to turn the body, and scroll or pinch to zoom." : ""}
                  </p>
                </header>
              )}
              <RegionList
                values={model.values}
                selected={selected}
                onSelect={(id) => {
                  // While pins are placed, a region picked here gets a pin for the region as a whole: the way to log without pointing.
                  if (pinMode.peek()) {
                    if (id) pinAt(id);
                    return;
                  }
                  if (!id) pinChosen.value = null;
                  select(id);
                }}
                onHover={(id) => atlas.current?.hover(id)}
                highlighted={hovered}
                label="Regions"
              />
            </section>
          </>
        )}
      </div>
    </div>
  );
}
