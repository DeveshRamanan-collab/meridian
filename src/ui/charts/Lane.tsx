/**
 * The frame every chart in the kit is built on: a header (title, legend, the aggregation
 * note, the secondary controls), the stage with its two canvases, the readout card, the lens
 * toolbar and the "View as table" switch. `TimeChart`, `Hypnogram`, `CoverageRibbon` and
 * `TimeAxis` are this component with a different painter.
 *
 * Accessibility: the canvases sit in a focusable `role="img"` element that carries the label
 * and the text summary; arrow keys move the needle and what it lands on is announced through
 * a polite live region; the table is the same data as text.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { Maturity, TimeRange } from "@/contracts";
import { cssName } from "@/design/palette";
import type { Palette } from "@/design/tokens";
import { createLane, type Lane as LaneEngine, type LaneOptions, type LanePad } from "./engine";
import { fitLink, type ChartLink } from "./link";
import { MATURITY } from "./maturity";
import type { LegendItem } from "./paint";
import type { ColorKey, LanePainter, SwatchShape } from "./types";
import "./charts.css";

export interface LensAction {
  id: string;
  label: string;
}

export interface LaneProps {
  link: ChartLink;
  painter: LanePainter;
  /** Height of the canvases in CSS pixels. */
  height: number;
  pad: LanePad;
  ariaLabel: string;
  summary?: string;
  title?: string;
  unit?: string;
  legend?: LegendItem[];
  /** Small text at the right of the header: the aggregation in use. */
  note?: string;
  /** Where the readout card goes: beside the needle inside the plot, above a thin lane, or nowhere. */
  card?: "inside" | "above" | "none";
  ground?: keyof Palette;
  compact?: boolean;
  class?: string;
  /** The same data as a table. Given, the chart gets a "View as table" control. */
  renderTable?: () => ComponentChildren;
  table?: boolean;
  onTableChange?(on: boolean): void;
  lensActions?: LensAction[];
  onLensAction?(id: string, range: TimeRange): void;
  onRangeSettled?(range: TimeRange, widthPx: number): void;
  onPointClick?(t: number): void;
}

/** A small mark in a layer's colour whose shape says what kind of mark it stands for. */
export function Swatch(props: { color: ColorKey; shape: SwatchShape }) {
  return <span class="mc-swatch" data-shape={props.shape} style={`--tone: var(${cssName(props.color)})`} aria-hidden="true" />;
}

/** The glyph of an evidence kind (PLAN.md 11.5), drawn with CSS so it needs no font support. */
export function MaturityMark(props: { kind: Maturity }) {
  const info = MATURITY[props.kind];
  return <span class="mc-glyph" data-m={props.kind} role="img" aria-label={info.label} title={info.label} />;
}

function TableIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M2 6.5h12M2 9.75h12M6.25 6.5V13" />
    </svg>
  );
}

function FitIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M2.5 4v8M13.5 4v8M5 8h6M6.75 6 5 8l1.75 2M9.25 6 11 8l-1.75 2" />
    </svg>
  );
}

export function Lane(props: LaneProps) {
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const plot = useRef<HTMLDivElement>(null);
  const data = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const hatch = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const lensbar = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const engine = useRef<LaneEngine | null>(null);
  const summaryId = useId();
  const [ownTable, setOwnTable] = useState(false);
  const tableOn = !!props.renderTable && (props.table ?? ownTable);

  const options: LaneOptions = {
    link: props.link,
    painter: props.painter,
    pad: props.pad,
    ground: props.ground ?? "bg2",
    onRangeSettled: props.onRangeSettled,
    onPointClick: props.onPointClick,
  };
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (!root.current || !stage.current || !plot.current || !data.current || !overlay.current || !hatch.current) return;
    const lane = createLane(
      {
        root: root.current,
        stage: stage.current,
        plot: plot.current,
        data: data.current,
        overlay: overlay.current,
        hatch: hatch.current,
        card: card.current,
        lensbar: lensbar.current,
        live: live.current,
      },
      latest.current,
    );
    engine.current = lane;
    return () => {
      engine.current = null;
      lane.dispose();
    };
  }, []);

  useEffect(() => {
    engine.current?.update(latest.current);
  });

  const setTable = (on: boolean) => {
    if (props.table === undefined) setOwnTable(on);
    props.onTableChange?.(on);
  };
  const hasHead = !!(props.title || props.legend?.length || props.note || props.renderTable);
  const cardMode = props.card ?? "inside";

  return (
    <figure
      ref={root}
      class={"mc" + (props.compact ? " mc-compact" : "") + (tableOn ? " mc-tabled" : "") + (props.class ? ` ${props.class}` : "")}
      style={`--mc-gutter: ${props.pad.left}px`}
    >
      {hasHead ? (
        <figcaption class="mc-head">
          {props.title ? (
            <span class="mc-title">
              {props.title}
              {props.unit ? <span class="mc-unit"> {props.unit}</span> : null}
            </span>
          ) : null}
          {props.legend && props.legend.length > 0 ? (
            <ul class="mc-legend">
              {props.legend.map((item, i) => (
                <li key={i}>
                  <Swatch color={item.color} shape={item.shape} />
                  <span>{item.label}</span>
                  {item.maturity ? <MaturityMark kind={item.maturity} /> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <span class="mc-spacer" />
          {props.note ? <span class="mc-note">{props.note}</span> : null}
          {props.renderTable ? (
            <span class="mc-controls">
              <button type="button" class="mc-btn" aria-pressed={tableOn} aria-label="View as table" title="View as table" onClick={() => setTable(!tableOn)}>
                <TableIcon />
              </button>
              <button type="button" class="mc-btn" aria-label="Show the whole period" title="Show the whole period" onClick={() => fitLink(props.link)}>
                <FitIcon />
              </button>
            </span>
          ) : null}
        </figcaption>
      ) : null}

      <div ref={stage} class="mc-stage" style={{ height: `${props.height}px` }} hidden={tableOn}>
        <div ref={hatch} class="mc-hatch" aria-hidden="true" />
        <div ref={plot} class="mc-plot" role="img" tabIndex={0} aria-label={props.ariaLabel} aria-describedby={summaryId} aria-roledescription="chart">
          <canvas ref={data} class="mc-canvas" />
          <canvas ref={overlay} class="mc-canvas" />
        </div>
        {cardMode !== "none" ? <div ref={card} class={"mc-card surface-float" + (cardMode === "above" ? " mc-card-above" : "")} aria-hidden="true" /> : null}
        {props.lensActions && props.lensActions.length > 0 ? (
          <div ref={lensbar} class="mc-lensbar surface-float" role="toolbar" aria-label="Selected range">
            {props.lensActions.map((a) => (
              <button
                type="button"
                key={a.id}
                class="mc-lens-btn"
                onClick={() => {
                  const brush = props.link.brush.peek();
                  if (brush) props.onLensAction?.(a.id, brush);
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <p id={summaryId} class="visually-hidden">
        {props.summary ?? ""} Arrow keys move the time needle, Shift with an arrow key selects a range, plus and minus zoom, zero shows the whole period, Escape clears.
      </p>
      <p ref={live} class="visually-hidden" aria-live="polite" />
      {tableOn && props.renderTable ? props.renderTable() : null}
    </figure>
  );
}
