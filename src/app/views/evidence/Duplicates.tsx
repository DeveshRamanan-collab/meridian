/**
 * Duplicates (A83): how overlapping records from two sources became one total for a day.
 * The core replays the day (`query.resolution`): which sources were present in each bin,
 * which one won, and the totals. Choosing another source to go first replays the same day
 * with that order and shows the total it would give. Nothing is saved from here.
 */
import { effect } from "@preact/signals";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { IsoDate, MetricInfo, SourceId, SourceInfo } from "@/contracts";
import { colors, pixelRatio, withAlpha, canvasFont, colorForMetric } from "@/design/tokens";
import { formatClock, formatDay, formatValue, formatWeekday } from "@/ui/format";
import { EmptyState, Segmented, Skeleton, toneStyle } from "@/ui/kit";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate } from "@/util/tz";
import { core, useResource } from "../../core";
import { displayZone, viewSnapshot, week, weekRange } from "../../selection";
import { MetricSelect } from "./Coverage";
import { byPriority, overlapping, promote, sampleCountWords, totalsCountSamples } from "./evidence-rules";
import { evidenceMetric } from "./state";

type Resolution = Awaited<ReturnType<NonNullable<typeof core.value>["query"]["resolution"]>>;

const LANE = 18;
const GUTTER = 96;
const AXIS = 20;

/** One lane per source across the day: faint where it had records, solid where it won. */
function DayLanes(props: { bins: Resolution["bins"]; sources: SourceInfo[]; dayStart: number; dayEnd: number; tone: Parameters<typeof toneStyle>[0] & string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const { bins, sources } = props;
  // The width of one bin in seconds: the smallest gap between two bins of the replay.
  const step = useMemo(() => {
    let s = Infinity;
    for (let i = 1; i < bins.length; i++) {
      const d = bins[i]!.start - bins[i - 1]!.start;
      if (d > 0 && d < s) s = d;
    }
    return Number.isFinite(s) ? s : 60;
  }, [bins]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = sources.length * (LANE + 6) + AXIS;
  useEffect(() => {
    const cv = canvas.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx || width <= GUTTER + 40) return;
    return effect(() => {
      const dpr = pixelRatio.value;
      const palette = colors.value;
      cv.width = Math.round(width * dpr);
      cv.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const plotW = width - GUTTER;
      const k = plotW / (props.dayEnd - props.dayStart);
      const x = (t: number) => GUTTER + (t - props.dayStart) * k;
      const w = Math.max(1, step * k);
      const tint = palette[props.tone as keyof typeof palette] as string;
      ctx.font = canvasFont(12);
      ctx.textBaseline = "middle";
      sources.forEach((s, row) => {
        const y = row * (LANE + 6);
        ctx.fillStyle = palette.bg3;
        ctx.beginPath();
        ctx.roundRect(GUTTER, y, plotW, LANE, 4);
        ctx.fill();
        ctx.fillStyle = palette.text2;
        ctx.textAlign = "left";
        ctx.fillText(s.label.length > 13 ? s.label.slice(0, 12) + "…" : s.label, 0, y + LANE / 2);
        for (const b of bins) {
          if (!b.present.includes(s.id)) continue;
          const won = b.winner === s.id;
          ctx.fillStyle = won ? tint : withAlpha(palette.text3, 0.45);
          // A source that was present but lost is drawn as a thin stroke along the bottom of its lane.
          if (won) ctx.fillRect(x(b.start), y + 2, w + 0.3, LANE - 4);
          else ctx.fillRect(x(b.start), y + LANE - 5, w + 0.3, 3);
        }
      });
      const axisY = sources.length * (LANE + 6);
      ctx.fillStyle = palette.text3;
      ctx.font = canvasFont(11);
      ctx.textBaseline = "top";
      for (const hr of [0, 6, 12, 18]) {
        const px = GUTTER + (hr / 24) * plotW;
        ctx.fillStyle = palette.lineStrong;
        ctx.fillRect(px, axisY - 4, 1, 6);
        ctx.fillStyle = palette.text3;
        ctx.textAlign = "left";
        ctx.fillText(formatClock(hr * 60, { compact: true }), px + 4, axisY + 4);
      }
    });
  }, [bins, sources, width, height, step, props.dayStart, props.dayEnd, props.tone]);

  return (
    <div class="ev-lanes" ref={wrap}>
      <canvas ref={canvas} style={{ width: "100%", height: `${height}px` }} role="img" aria-label={`Across the day, one row for each of ${sources.map((s) => s.label).join(" and ")}: solid where that source was counted, a thin line where it had records that were not counted.`} />
      <p class="ev-lanes-legend t-12 c-3" aria-hidden="true">
        <span class="ev-key ev-key-won" style={toneStyle(props.tone)} /> counted
        <span class="ev-key ev-key-lost" /> recorded, not counted
      </p>
    </div>
  );
}

export function Duplicates(props: { metrics: MetricInfo[]; sources: SourceInfo[] }) {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const w = week.value;
  const candidates = useMemo(() => overlapping(props.metrics), [props.metrics]);
  const metric = candidates.find((m) => m.id === evidenceMetric.value) ?? candidates[0];
  const days = useMemo(() => {
    const first = localDayOf(zone, weekRange(w, zone).start);
    return Array.from({ length: 7 }, (_, i) => isoDate(first + i));
  }, [w, zone]);
  const [picked, setPicked] = useState<IsoDate | null>(null);
  const date = picked && days.includes(picked) ? picked : days[2]!;
  const mine = useMemo(() => byPriority(props.sources.filter((s) => metric?.sources.includes(s.id))), [props.sources, metric?.id]);
  const savedOrder = useMemo(() => byPriority(props.sources).map((s) => s.id), [props.sources]);
  const [first, setFirst] = useState<SourceId | null>(null);
  const replayFirst = first && mine.some((s) => s.id === first) && first !== mine[0]?.id ? first : null;

  const saved = useResource<Resolution>(c && metric ? `resolution:${snapshot}:${metric.id}:${date}` : null, () => c!.query.resolution({ metric: metric!.id, date, snapshot: snapshot || undefined }));
  const replay = useResource<Resolution>(c && metric && replayFirst ? `resolution:${snapshot}:${metric.id}:${date}:${replayFirst}` : null, () => c!.query.resolution({ metric: metric!.id, date, priority: promote(savedOrder, replayFirst!), snapshot: snapshot || undefined }));

  if (!metric) {
    return (
      <EmptyState icon="layers" hatch={false} title="No metric has two sources">
        Duplicates only arise when two devices or apps record the same thing. In this snapshot every metric has one source.
      </EmptyState>
    );
  }
  const tone = colorForMetric(metric.id, metric.family);
  const shown = replayFirst ? replay.data : saved.data;
  const loading = replayFirst ? replay.loading : saved.loading;
  const error = (replayFirst ? replay.error : undefined) ?? saved.error;
  const dayStart = dayStartUtc(zone, parseIsoDate(date));
  const dayEnd = dayStartUtc(zone, parseIsoDate(date) + 1);
  // For a metric that does not add up over a day, the core's totals count samples: "29 samples", never "29 min" of sleep or "1,412 bpm".
  const counted = totalsCountSamples(metric);
  const value = (v: number) => (counted ? sampleCountWords(v) : formatValue(v, metric.unit));
  const order = replayFirst ? byPriority(mine).sort((a, b) => (a.id === replayFirst ? -1 : b.id === replayFirst ? 1 : 0)) : mine;

  return (
    <div class="ev-dup">
      <div class="ev-controls">
        <MetricSelect metrics={candidates} value={metric.id} onChange={(id) => ((evidenceMetric.value = id), setFirst(null))} label="Metric with two sources" />
        <Segmented<IsoDate> label="Day" size="sm" value={date} onChange={setPicked} options={days.map((d) => ({ value: d, label: `${formatWeekday(d)} ${Number(d.slice(8))}`, tip: formatDay(d, { long: true }) }))} />
      </div>

      <section class="ev-dup-card surface-glass lit" style={toneStyle(tone)} aria-label={`${metric.label} on ${formatDay(date, { long: true })}`} aria-busy={loading}>
        {error ? (
          <p class="t-13 c-2" role="status">
            This day could not be replayed: {error.message}
          </p>
        ) : !shown ? (
          <Skeleton shape="block" height={220} label="Replaying the day" />
        ) : (
          <>
            <header class="ev-dup-head">
              <div>
                <p class="eyebrow">
                  {metric.label} · {formatDay(date, { weekday: true })}
                </p>
                <p class="ev-dup-total num">{value(shown.resolvedTotal)}</p>
                <p class="t-12 c-3">{replayFirst ? `if ${order[0]!.label} went first. Saved total: ${saved.data ? value(saved.data.resolvedTotal) : "…"}. Nothing is changed.` : counted ? "counted that day after overlaps were resolved" : "the day's value after overlaps were resolved"}</p>
              </div>
              <ul class="ev-dup-alone">
                {order.map((s) => (
                  <li key={s.id}>
                    <span class="t-12 c-3">{s.label} alone</span>
                    <span class="t-13 num">{shown.totalsBySource[s.id] != null ? value(shown.totalsBySource[s.id]!) : "no records"}</span>
                  </li>
                ))}
              </ul>
            </header>
            <DayLanes bins={shown.bins} sources={order} dayStart={dayStart} dayEnd={dayEnd} tone={tone} />
            <p class="t-13 c-2 prose">{shown.rule}</p>
          </>
        )}
      </section>

      <div class="ev-replay">
        <Segmented<SourceId> label="Replay the day with this source first" size="sm" value={replayFirst ?? mine[0]!.id} onChange={(id) => setFirst(id)} options={mine.map((s, i) => ({ value: s.id, label: i === 0 ? `${s.label} first (saved)` : `${s.label} first` }))} />
        <p class="t-12 c-3">A replay shows what the total would be with another order. It never changes your data; the saved order is set in Settings.</p>
      </div>
    </div>
  );
}
