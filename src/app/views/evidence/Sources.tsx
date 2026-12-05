/**
 * Sources: the devices and apps the records came from, in the order they win when two of
 * them recorded the same minute. A source's name is text from the export and is shown as
 * text.
 */
import { useState } from "preact/hooks";
import type { MetricInfo, SourceInfo } from "@/contracts";
import { formatDay, formatInt } from "@/ui/format";
import { Chip, Field, Icon, type IconName } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { displayZone } from "../../selection";
import { byPriority, daySpanWords, hasDatedRecords, nameParts, ordinal } from "./evidence-rules";
import { evidenceMetric, setEvidenceTab } from "./state";

/** A name from the export, as text, with the places a line may break (`nameParts`). */
function softBreaks(name: string) {
  return nameParts(name).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
}

const categoryWords: Record<SourceInfo["category"], { label: string; icon: IconName }> = {
  watch: { label: "Watch", icon: "device" },
  phone: { label: "Phone", icon: "device" },
  scale: { label: "Scale", icon: "target" },
  cuff: { label: "Blood pressure cuff", icon: "heart" },
  app: { label: "App", icon: "layers" },
  other: { label: "Other", icon: "folder" },
};

/** How many metric names a source card lists before "and N more". */
const FEEDS_SHOWN = 8;

export function Sources(props: { metrics: MetricInfo[]; sources: SourceInfo[] }) {
  const zone = displayZone.value;
  const [open, setOpen] = useState<string | null>(null);
  const ordered = byPriority(props.sources);
  const day = (t: number) => formatDay(isoDate(localDayOf(zone, t)), { year: true, weekday: false });
  return (
    <div class="ev-sources">
      <p class="t-13 c-2 prose">When two sources recorded the same thing at the same time, the one higher in this list wins and the other is kept but not counted. The order can be changed in Settings.</p>
      <ol class="ev-source-list">
        {ordered.map((s, i) => {
          const cat = categoryWords[s.category];
          const feeds = props.metrics.filter((m) => m.sources.includes(s.id));
          return (
            <li key={s.id} class="ev-source surface-glass lit">
              <header class="ev-source-head">
                <span class="ev-source-rank num" aria-hidden="true">
                  {i + 1}
                </span>
                <div>
                  <h2 class="t-15 w-600">{s.label}</h2>
                  <p class="t-12 c-3">
                    {softBreaks(s.name)}
                    {s.device && s.device !== s.label ? " · " : ""}
                    {s.device && s.device !== s.label ? softBreaks(s.device) : ""}
                  </p>
                </div>
                <Chip icon={cat.icon} dot={false}>
                  {cat.label}
                </Chip>
              </header>
              <dl class="ev-fields">
                <Field label="When records overlap">{i === 0 ? "First choice" : `${ordinal(i)[0]!.toUpperCase()}${ordinal(i).slice(1)} choice`}</Field>
                <Field label="Records">
                  <span class="num">{formatInt(s.recordCount)}</span>
                </Field>
                <Field label="Recorded">{hasDatedRecords(s) ? daySpanWords(day(s.first), day(s.last)) : "No records. It is named only on other entries, such as workouts."}</Field>
                <Field label={`Feeds ${feeds.length} ${feeds.length === 1 ? "metric" : "metrics"}`}>
                  <ul class="ev-feeds">
                    {(open === s.id ? feeds : feeds.slice(0, FEEDS_SHOWN)).map((m) => (
                      <li key={m.id}>
                        <button
                          type="button"
                          class="ev-feed t-12"
                          onClick={() => {
                            evidenceMetric.value = m.id;
                            setEvidenceTab("inventory");
                          }}
                        >
                          {m.label}
                        </button>
                      </li>
                    ))}
                    {feeds.length > FEEDS_SHOWN ? (
                      <li>
                        <button type="button" class="ev-feed ev-feed-more t-12" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
                          {open === s.id ? "Show fewer" : `and ${feeds.length - FEEDS_SHOWN} more`}
                        </button>
                      </li>
                    ) : null}
                  </ul>
                </Field>
              </dl>
            </li>
          );
        })}
      </ol>
      {ordered.length === 0 ? (
        <p class="t-13 c-2" role="status">
          <Icon name="info" size={16} /> This snapshot names no sources.
        </p>
      ) : null}
    </div>
  );
}
