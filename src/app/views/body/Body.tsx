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
 * Soreness pins are not here yet: the log contract now has them, the screen does not.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DayTable, MetricId, MetricInfo, MetricState, SourceInfo } from "@/contracts";
import { colorForMetric, type FamilyColor } from "@/design/tokens";
import { Atlas, LAYER_NAMES, RegionList, isRegionId, regionById, regions, type AtlasHandle, type RegionId, type RegionValue } from "@/ui/atlas";
import { Sparkline } from "@/ui/charts";
import { formatDay, formatDelta, formatValue, formatWeek } from "@/ui/format";
import { Button, Chip, Delta, EmptyState, Icon, MaturityGlyph, Skeleton } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { core, invalidateResources, useResource } from "../../core";
import { useHotkeys } from "../../hotkeys";
import { go } from "../../routes";
import { crumbs, displayZone, propose, refine, selection, setWeek, stepBack, viewSnapshot, week, weekRange, weeks } from "../../selection";
import { openEvidence } from "../../ui";
import { directionOf, hasSummary, metricsForHints, readRegion } from "./region-state";
import "./body.css";

const VIEW = "body";
/** Days of daily values behind each small line: the week and the four before it. */
const TREND_DAYS = 35;
/** Weeks offered in the strip under the body. */
const STRIP_WEEKS = 12;

interface Model {
  values: Record<RegionId, RegionValue>;
  metricsOf: Record<RegionId, MetricId[]>;
  states: Map<MetricId, MetricState>;
  info: Map<MetricId, MetricInfo>;
}

/** Every metric some region shows, once: what the screen asks the core about. */
function regionMetrics(metrics: MetricInfo[] | undefined): MetricId[] {
  const ids = (metrics ?? []).map((m) => m.id);
  return [...new Set(regions.flatMap((r) => metricsForHints(ids, r.metricHints)))];
}

function useModel(metrics: MetricInfo[] | undefined, list: MetricState[] | undefined): Model {
  return useMemo(() => {
    const info = new Map((metrics ?? []).map((m) => [m.id, m]));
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
    return { values, metricsOf, states, info };
  }, [metrics, list]);
}

// ───────────────────────────────────────────────────────────── the panel

function MetricRow(props: { info: MetricInfo; state: MetricState | undefined; trend: Float64Array | undefined; trendLoading: boolean }) {
  const { info } = props;
  const state = hasSummary(props.state) ? props.state : undefined;
  const color = colorForMetric(info.id, info.family);
  const shown = state ? formatValue(state.value, info.unit) : "";
  const direction = state ? directionOf(state) : undefined;
  const open = () => {
    if (state?.factId) openEvidence({ fact: state.factId, claim: state.label });
    else {
      propose({ metrics: [info.id] }, { view: VIEW, gesture: "link" }, info.label);
      go("timeline");
    }
  };
  return (
    <li class="body-metric">
      <button type="button" class="body-metric-open" onClick={open} aria-label={state?.factId ? `${state.label}. Open the evidence.` : `${info.label}. Open in Timeline.`}>
        <span class="body-metric-name t-13 w-500">
          {info.label} <MaturityGlyph kind={info.maturity} />
        </span>
        {state ? (
          <span class="body-metric-value">
            <span class="t-20 w-600 num">{shown}</span>
            {direction ? (
              <Delta direction={direction} meaning={state.verdict === "better" ? "good" : state.verdict === "worse" ? "watch" : "neutral"}>
                {direction === "flat" ? "your normal" : formatDelta(state.deviation, info.unit, { sign: true })}
              </Delta>
            ) : null}
          </span>
        ) : (
          <span class="t-12 c-3">No summary for this week</span>
        )}
      </button>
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

function RegionPanel(props: { region: RegionId; model: Model; sources: SourceInfo[] | undefined; days: { from: string; to: string } }) {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const r = regionById[props.region];
  const mine = props.model.metricsOf[props.region];
  const value = props.model.values[props.region];
  const table = useResource<DayTable>(c && mine.length ? `days:${snapshot}:${mine.join(",")}:${props.days.from}:${props.days.to}` : null, () =>
    c!.query.days({ from: props.days.from, to: props.days.to, columns: mine, snapshot: snapshot || undefined }),
  );
  const supplied = useMemo(() => {
    const ids = new Set(mine.flatMap((m) => props.model.info.get(m)?.sources ?? []));
    return (props.sources ?? []).filter((s) => ids.has(s.id));
  }, [mine, props.model.info, props.sources]);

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
        <>
          <ul class="body-metrics" aria-label="Measured here">
            {mine.map((m) => {
              const info = props.model.info.get(m);
              return info ? <MetricRow key={m} info={info} state={props.model.states.get(m)} trend={table.data?.columns[m]} trendLoading={table.loading} /> : null;
            })}
          </ul>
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

  const metrics = useResource<MetricInfo[]>(c ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  const asked = useMemo(() => regionMetrics(metrics.data), [metrics.data]);
  const states = useResource<MetricState[]>(c && asked.length ? `metricStates:${snapshot}:${w}:${asked.length}` : null, () => c!.evidence.metricStates({ week: w, metrics: asked, snapshot: snapshot || undefined }));
  const sources = useResource<SourceInfo[]>(c ? `sources:${snapshot}` : null, () => c!.query.sources());
  const model = useModel(metrics.data, states.data);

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

  useHotkeys(
    () => [
      { combo: "r", label: "Reset the body view", group: "View", run: () => atlas.current?.resetView() },
      { combo: "f", label: "Turn the body to the front or the back", group: "View", run: () => flip() },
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
  const failed = metrics.error ?? states.error;
  if (failed && !metrics.data) {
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
  const loading = (metrics.loading && !metrics.data) || (states.loading && !states.data);
  const measured = regions.filter((r) => model.values[r.id].deviation !== null).length;

  return (
    <div class="body">
      <div class="body-stage surface-glass">
        <div class="body-stage-head">
          <div>
            <p class="eyebrow">{formatWeek(w, { dates: true })}</p>
            <p class="t-13 c-2" role="status">
              {loading ? "Loading this week" : measured ? `${measured} of ${regions.length} regions have measurements. Colour strength shows how far this week sits from your normal; hatching means nothing was measured there, or too little to say.` : "Nothing is measured yet. Import an export to light up the body."}
            </p>
          </div>
          <div class="body-view-buttons" hidden={!turnable}>
            <Button size="sm" variant="ghost" onClick={flip} data-tip="Front or back" data-tip-key="F">
              Turn around
            </Button>
            <Button size="sm" variant="ghost" icon="fit" onClick={() => atlas.current?.resetView()} data-tip="Reset the view" data-tip-key="R">
              Reset
            </Button>
          </div>
        </div>

        <div class="body-canvas">
          <Atlas
            values={model.values}
            selected={selected}
            onSelect={select}
            onHover={setHovered}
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
              <button key={wk} type="button" class={"body-week t-11 num" + (wk === w ? " is-on" : "")} aria-current={wk === w ? "true" : undefined} aria-label={formatWeek(wk, { dates: true })} data-tip={formatWeek(wk, { dates: true })} onClick={() => setWeek(wk, VIEW)}>
                {wk.slice(6)}
              </button>
            ))}
          </nav>
        ) : null}
      </div>

      <div class="body-side">
        {selected ? <RegionPanel region={selected} model={model} sources={sources.data} days={days} /> : null}
        <section class="body-list surface-glass" aria-label="All regions">
          {selected ? null : (
            <header class="body-panel-head">
              <p class="eyebrow">Nothing selected</p>
              <p class="t-13 c-2">Pick a region on the body or from this list.{turnable ? " Drag to turn the body, and scroll or pinch to zoom." : ""}</p>
            </header>
          )}
          <RegionList values={model.values} selected={selected} onSelect={select} onHover={(id) => atlas.current?.hover(id)} highlighted={hovered} label="Regions" />
        </section>
      </div>
    </div>
  );
}
