/**
 * Inventory (B2, B6): every metric the snapshot holds, by family, with its unit, the dates
 * it spans, how complete the last 90 days are, and where it comes from. The search matches
 * names, families, units and Apple's own record types. Selecting a metric opens its entry
 * in the dictionary beside the list.
 */
import { useMemo, useState } from "preact/hooks";
import type { MetricInfo, SourceInfo } from "@/contracts";
import { colorForMetric } from "@/design/tokens";
import { formatDay, formatPercent, metricUnitLabel } from "@/ui/format";
import { Button, EmptyState, FamilyDot, Field, Icon, MaturityBadge, MaturityGlyph, toneStyle } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { go } from "../../routes";
import { displayZone, propose } from "../../selection";
import { byPriority, daySpanWords, groupByFamily, matchMetric } from "./evidence-rules";
import { evidenceMetric, setEvidenceTab } from "./state";

/** Units that are not written after a value still have a name in the dictionary. */
const BARE_UNITS: Partial<Record<MetricInfo["unit"], string>> = { count: "a count", clock: "time of day", score: "your rating", none: "a ratio" };

const STEP_WORDS: Record<number, string> = { 60: "1 minute", 300: "5 minutes", 3600: "1 hour", 86400: "1 day", 604800: "1 week" };

/** How much of the last 90 days has a sample: a bar with its number, hatched where it is empty. */
export function CoverageBar(props: { value: number; tone: Parameters<typeof toneStyle>[0] }) {
  const pct = Math.max(0, Math.min(1, props.value));
  return (
    <span class="ev-cov" style={toneStyle(props.tone)}>
      <span class="ev-cov-track hatch" aria-hidden="true">
        <span style={{ width: `${Math.round(pct * 100)}%` }} />
      </span>
      <span class="t-12 num">{formatPercent(pct)}</span>
    </span>
  );
}

/** Apple's name for a type is one long word. It may break before a capital, so a narrow panel does not cut a word in two. */
function atCapitals(type: string) {
  return type.split(/(?=[A-Z][a-z])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
}

function Detail(props: { m: MetricInfo; sources: SourceInfo[] }) {
  const { m } = props;
  const zone = displayZone.value;
  const tone = colorForMetric(m.id, m.family);
  const day = (t: number | null) => (t == null ? null : formatDay(isoDate(localDayOf(zone, t)), { year: true, weekday: false }));
  const from = day(m.first);
  const to = day(m.last);
  const mine = byPriority(props.sources.filter((s) => m.sources.includes(s.id)));
  const unit = metricUnitLabel(m.unit, m.family) || BARE_UNITS[m.unit];
  return (
    <aside class="ev-detail surface-glass lit" aria-label={`${m.label}: dictionary entry`} style={toneStyle(tone)}>
      <header class="ev-detail-head">
        <FamilyDot tone={tone} />
        <h2 class="t-20 w-600">{m.label}</h2>
        <MaturityBadge kind={m.maturity} />
      </header>
      {m.accuracyNote ? <p class="t-13 c-2 prose">{m.accuracyNote}</p> : null}
      <dl class="ev-fields">
        <Field label="Unit">{unit || "no unit"}</Field>
        <Field label="Recorded">{from && to ? daySpanWords(from, to) : "No records in this snapshot"}</Field>
        <Field label="Last 90 days">
          <CoverageBar value={m.coverage90} tone={tone} />
          <span class="t-12 c-3"> of days have a sample</span>
        </Field>
        <Field label="Comes from">
          {mine.length === 0 ? (
            "What you enter in the app"
          ) : (
            <ul class="ev-inline">
              {mine.map((s, i) => (
                <li key={s.id}>
                  {s.label}
                  {mine.length > 1 && i === 0 ? <span class="c-3"> (wins when they overlap)</span> : null}
                </li>
              ))}
            </ul>
          )}
        </Field>
        {m.better ? <Field label="Better when">{m.better === "higher" ? "Higher" : "Lower"}</Field> : null}
        <Field label="Detail down to">{m.resolutions.length ? (STEP_WORDS[Math.min(...m.resolutions)] ?? `${Math.min(...m.resolutions)} seconds`) : "1 day"}</Field>
        {m.appleTypes.length ? (
          <Field label={m.appleTypes.length === 1 ? "Apple's record type" : "Apple's record types"} mono>
            <ul class="ev-types t-12">
              {m.appleTypes.map((t) => (
                <li key={t}>{atCapitals(t)}</li>
              ))}
            </ul>
          </Field>
        ) : null}
        <Field label="Meridian's name" mono>
          {m.id}
        </Field>
      </dl>
      <div class="ev-detail-actions">
        <Button size="sm" icon="calendar" onClick={() => setEvidenceTab("coverage")}>
          See coverage
        </Button>
        {mine.length > 1 ? (
          <Button size="sm" icon="layers" onClick={() => setEvidenceTab("duplicates")}>
            How overlaps were resolved
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          iconRight="arrowRight"
          onClick={() => {
            propose({ metrics: [m.id] }, { view: "evidence", gesture: "link" }, m.label);
            go("timeline");
          }}
        >
          Timeline
        </Button>
      </div>
    </aside>
  );
}

export function Inventory(props: { metrics: MetricInfo[]; sources: SourceInfo[] }) {
  const { metrics } = props;
  const [query, setQuery] = useState("");
  const zone = displayZone.value;
  const shown = useMemo(() => metrics.filter((m) => matchMetric(m, query)), [metrics, query]);
  const groups = useMemo(() => groupByFamily(shown), [shown]);
  const selectedId = evidenceMetric.value;
  const selected = metrics.find((m) => m.id === selectedId) ?? shown[0] ?? null;
  const span = (m: MetricInfo) => (m.first == null || m.last == null ? "no records" : daySpanWords(formatDay(isoDate(localDayOf(zone, m.first)), { year: true, weekday: false }), formatDay(isoDate(localDayOf(zone, m.last)), { year: true, weekday: false })));

  return (
    <div class="ev-inv">
      <div class="ev-inv-list">
        <div class="ev-search surface-glass">
          <Icon name="search" size={16} />
          <input type="search" class="t-13" value={query} placeholder="Find a metric by name, family or Apple's record type" aria-label="Find a metric" onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
          <span class="t-12 c-3 num" role="status">
            {shown.length === metrics.length ? `${metrics.length} metrics` : `${shown.length} of ${metrics.length} metrics`}
          </span>
        </div>
        {groups.length === 0 ? (
          <EmptyState compact icon="search" hatch={false} title="No metric matches">
            Try part of a name, such as "heart", or one of Apple's record types.
          </EmptyState>
        ) : null}
        {groups.map((g) => (
          <section key={g.family} class="ev-family" aria-label={g.label}>
            <h2 class="eyebrow">
              {g.label} <span class="count num">{g.metrics.length}</span>
            </h2>
            <ul class="ev-rows surface-glass lit">
              {g.metrics.map((m) => {
                const tone = colorForMetric(m.id, m.family);
                const on = selected?.id === m.id;
                return (
                  <li key={m.id}>
                    <button type="button" class={"ev-row" + (on ? " is-on" : "")} aria-pressed={on} style={toneStyle(tone)} onClick={() => (evidenceMetric.value = m.id)}>
                      <FamilyDot tone={tone} />
                      <span class="ev-row-name t-13 w-500">{m.label}</span>
                      <span class="ev-row-kind">
                        <MaturityGlyph kind={m.maturity} />
                      </span>
                      <span class="ev-row-unit t-12 c-3">{metricUnitLabel(m.unit, m.family)}</span>
                      <span class="ev-row-span t-12 c-3 num">{span(m)}</span>
                      <CoverageBar value={m.coverage90} tone={tone} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {selected ? <Detail m={selected} sources={props.sources} /> : null}
    </div>
  );
}
