/**
 * "View as table" (PLAN.md 11.3 and 27): the rows a chart draws, as a real table with a
 * caption, column headers and row headers, scrollable inside its own box and reachable by
 * keyboard. `ChartTable` builds the rows from the same layers a `TimeChart` is given.
 */
import { useState } from "preact/hooks";
import { formatInt } from "@/ui/format";
import type { ChartLink } from "./link";
import { MaturityMark } from "./Lane";
import { NO_DATA, tableFromLayers, type TableData, type TableOptions } from "./table";
import type { Layer } from "./types";
import "./charts.css";

export interface DataTableProps {
  data: TableData;
  caption: string;
  /** Rows shown before "Show all rows" is offered. */
  maxRows?: number;
  /** Height of the scrolling box in CSS pixels. */
  height?: number;
  class?: string;
}

export function DataTable(props: DataTableProps) {
  const [all, setAll] = useState(false);
  const { data } = props;
  const limit = props.maxRows ?? 120;
  const rows = all ? data.rows : data.rows.slice(0, limit);
  return (
    <div class={"mc-table-box" + (props.class ? ` ${props.class}` : "")}>
      <div class="mc-table-wrap" tabIndex={0} role="region" aria-label={props.caption} style={props.height ? `--mc-table-height: ${props.height}px` : undefined}>
        <table class="mc-table">
          <caption class="visually-hidden">{props.caption}</caption>
          <thead>
            <tr>
              {data.columns.map((c, i) => (
                <th scope="col" key={i}>
                  {c.label}
                  {c.maturity ? <MaturityMark kind={c.maturity} /> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, i) =>
                  i === 0 ? (
                    <th scope="row" key={i}>
                      {cell}
                    </th>
                  ) : (
                    <td key={i} class={cell === NO_DATA ? "is-empty" : undefined}>
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            ))}
            {data.rows.length === 0 ? (
              <tr>
                <td colSpan={data.columns.length} class="is-empty">
                  Nothing in this period
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {data.rows.length > limit || data.spans.length > 0 ? (
        <div class="mc-table-foot">
          {data.rows.length > limit ? (
            <>
              <span>
                Showing {formatInt(rows.length)} of {formatInt(data.rows.length)} rows
              </span>
              <button type="button" class="mc-table-more" onClick={() => setAll(!all)}>
                {all ? "Show fewer" : "Show all rows"}
              </button>
            </>
          ) : null}
          {data.spans.map((s, i) => (
            <span key={i}>
              {s.kind}: {s.label ? `${s.label}, ` : ""}
              {s.when}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export interface ChartTableProps extends TableOptions {
  layers: Layer[];
  /** Given, the table follows the link's visible window. */
  link?: ChartLink;
  caption: string;
  maxRows?: number;
  height?: number;
  class?: string;
}

export function ChartTable(props: ChartTableProps) {
  const range = props.range ?? props.link?.range.value;
  const data = tableFromLayers(props.layers, { zone: props.zone ?? props.link?.zone, unit: props.unit, format: props.format, range });
  return <DataTable data={data} caption={props.caption} maxRows={props.maxRows} height={props.height} class={props.class} />;
}
