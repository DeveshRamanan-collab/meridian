/**
 * Coverage (A81): when a metric was and was not recorded, hour by hour. The map ends on the
 * last day of the week in the top bar, so stepping weeks there moves it. A source can be
 * looked at on its own, which is how a watch left on the charger shows up while the phone
 * kept counting.
 */
import { useMemo, useState } from "preact/hooks";
import type { CoverageMap, MetricId, MetricInfo, SourceInfo } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import { formatDay, formatPercent } from "@/ui/format";
import { Button, Segmented, Skeleton } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { core, useResource } from "../../core";
import { displayZone, viewSnapshot, week, weekRange } from "../../selection";
import { CoverageGrid } from "./CoverageGrid";
import { byPriority, coverageFrom, daysOf, groupByFamily } from "./evidence-rules";
import { evidenceMetric, setEvidenceTab } from "./state";

type Span = "28" | "91" | "182";
const SPAN_WORDS: Record<Span, string> = { "28": "4 weeks", "91": "13 weeks", "182": "26 weeks" };

/** A metric chooser grouped by family: a native menu, so it is searchable by typing and works everywhere. */
export function MetricSelect(props: { metrics: MetricInfo[]; value: MetricId; onChange(id: MetricId): void; label: string }) {
  const groups = useMemo(() => groupByFamily(props.metrics), [props.metrics]);
  return (
    <label class="ev-select">
      <span class="t-12 c-3">{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange((e.target as HTMLSelectElement).value)}>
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

export function Coverage(props: { metrics: MetricInfo[]; sources: SourceInfo[] }) {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const w = week.value;
  const [span, setSpan] = useState<Span>("28");
  const [only, setOnly] = useState<string>("all");
  const metric = props.metrics.find((m) => m.id === evidenceMetric.value) ?? props.metrics[0];
  const to = useMemo(() => isoDate(localDayOf(zone, weekRange(w, zone).end - 1)), [w, zone]);
  const from = coverageFrom(to, Number(span));
  const map = useResource<CoverageMap>(c && metric ? `coverage:${snapshot}:${metric.id}:${from}:${to}` : null, () => c!.query.coverage({ metric: metric!.id, from, to, bySource: true, snapshot: snapshot || undefined }));

  if (!metric) return null;
  const tone = colorForMetric(metric.id, metric.family);
  const mine = byPriority(props.sources.filter((s) => metric.sources.includes(s.id)));
  const source = mine.find((s) => s.id === only);
  const data = map.data && map.data.metric === metric.id ? map.data : undefined;
  const hours = data ? (source ? (data.bySource?.[source.id] ?? new Uint16Array(data.hours.length)) : data.hours) : undefined;
  const parts = data && !source && mine.length > 1 ? mine.flatMap((s) => (data.bySource?.[s.id] ? [{ label: s.label, hours: data.bySource[s.id]! }] : [])) : undefined;

  return (
    <div class="ev-cover">
      <div class="ev-controls">
        <MetricSelect metrics={props.metrics} value={metric.id} onChange={(id) => ((evidenceMetric.value = id), setOnly("all"))} label="Metric" />
        <Segmented<Span> label="How far back" size="sm" value={span} onChange={setSpan} options={(Object.keys(SPAN_WORDS) as Span[]).map((v) => ({ value: v, label: SPAN_WORDS[v] }))} />
        {mine.length > 1 ? <Segmented<string> label="Which source" size="sm" value={source ? source.id : "all"} onChange={setOnly} options={[{ value: "all", label: "All sources" }, ...mine.map((s) => ({ value: s.id, label: s.label }))]} /> : null}
      </div>
      <section class="ev-cover-map surface-glass lit" aria-label={`Coverage of ${metric.label}`}>
        <header class="ev-cover-head">
          <div>
            <h2 class="t-15 w-600">
              {metric.label}
              {source ? <span class="c-3"> from {source.label}</span> : null}
            </h2>
            <p class="t-12 c-3">
              Each column is a day, each row an hour. {formatDay(from, { year: true, weekday: false })} to {formatDay(to, { year: true, weekday: false })}.
            </p>
          </div>
          <p class="t-12 c-2">
            <span class="num w-600">{formatPercent(metric.coverage90)}</span> of the last 90 days have a sample
          </p>
        </header>
        {map.error ? (
          <p class="t-13 c-2" role="status">
            The coverage map could not be loaded: {map.error.message}
          </p>
        ) : hours && data ? (
          <CoverageGrid hours={hours} days={daysOf(data)} color={tone} label={metric.label} parts={parts} />
        ) : (
          <Skeleton shape="block" height={262} label={`Loading the coverage of ${metric.label}`} />
        )}
      </section>
      <p class="t-12 c-3 prose">
        A hatched hour means nothing was recorded, which is different from a low value. Briefings leave thinly recorded nights and days out of their figures and say so.
        {mine.length > 1 ? (
          <>
            {" "}
            <Button size="sm" variant="ghost" icon="layers" onClick={() => setEvidenceTab("duplicates")}>
              How overlapping sources were resolved
            </Button>
          </>
        ) : null}
      </p>
    </div>
  );
}
