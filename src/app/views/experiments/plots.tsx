/**
 * The Experiments screen's drawings: the letter of a routine, the calendar of days, an estimate
 * with its range on an axis, the bars of the precision preview, every day's value by routine, and
 * the mark of a verdict.
 *
 * Nothing is worked out here. Each drawing is given places between 0 and 1 by
 * `experiments-rules` and puts them on the page as percentages, so every drawing follows the
 * width it is given, down to a phone. Colour never stands alone: A is a round teal mark and B a
 * square amber one, each with its letter, and a state (left out, no value, not bounded) has its
 * own shape and its words in a tooltip.
 */
import type { ComponentChildren, JSX } from "preact";
import type { CanonicalUnit } from "@/contracts";
import type { ConditionKey } from "@/contracts/experiments";
import { Icon } from "@/ui/kit";
import {
  CONDITION_LETTER,
  WEEKDAY_LONG,
  WEEKDAY_NAMES,
  balanceWords,
  dayWords,
  place,
  tickText,
  type Axis,
  type CalendarDay,
  type CalendarWeek,
  type Dot,
  type IntervalMark,
  type PrecisionPicture,
  type VerdictWords,
  type ZoneBand,
} from "./experiments-rules";

const pct = (fraction: number): string => `${Math.round(fraction * 100000) / 1000}%`;

function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

// ───────────────────────────────────────────────────────────── a routine's letter

/** The letter of a routine in its shape and colour: A round and teal, B square and amber. */
export function ConditionBadge(props: { c: ConditionKey; size?: "sm" | "md" | "lg"; class?: string }) {
  return (
    <span class={cx("ex-badge", `ex-badge-${props.c}`, props.size && props.size !== "md" && `ex-badge-${props.size}`, props.class)} aria-hidden="true">
      {CONDITION_LETTER[props.c]}
    </span>
  );
}

/** A routine by its letter and its words. The words are the person's own, so they go in as text. */
export function ConditionName(props: { c: ConditionKey; label: string; size?: "sm" | "md" | "lg"; class?: string }) {
  return (
    <span class={cx("ex-cond", props.class)}>
      <ConditionBadge c={props.c} size={props.size} />
      <span class="visually-hidden">{CONDITION_LETTER[props.c]}: </span>
      <span class="ex-cond-label">{props.label}</span>
    </span>
  );
}

// ───────────────────────────────────────────────────────────── the mark of a verdict

/** A tick for better, a cross for worse, an equals sign for no difference that matters, a question mark for a trial that could not tell. */
export function VerdictGlyph(props: { glyph: VerdictWords["glyph"]; size?: number }) {
  const size = props.size ?? 44;
  const path: Record<VerdictWords["glyph"], JSX.Element> = {
    better: <path d="M7.5 12.6l3 3 6-7" />,
    worse: <path d="M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6" />,
    same: <path d="M7.6 9.8h8.8M7.6 14.2h8.8" />,
    unclear: (
      <>
        <path d="M9.3 9.6a2.8 2.8 0 1 1 4.3 2.3c-.9.6-1.5 1.1-1.5 2.2" />
        <circle cx="12.1" cy="16.9" r="0.9" fill="currentColor" stroke="none" />
      </>
    ),
  };
  return (
    <span class={cx("ex-glyph", `ex-glyph-${props.glyph}`)} style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">
      <svg viewBox="0 0 24 24" width={size * 0.72} height={size * 0.72} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        {path[props.glyph]}
      </svg>
    </span>
  );
}

// ───────────────────────────────────────────────────────────── the calendar of days

export interface CalendarProps {
  weeks: CalendarWeek[];
  labels: [string, string];
  /** A name for the table, read before its cells. */
  caption: string;
  /** Show each day's mark (done, not done, not marked). */
  marks?: boolean;
  /** With `onChoose`, each day is a button; the chosen one is pressed. */
  chosen?: string | null;
  onChoose?(day: CalendarDay): void;
  /** Per weekday, how many days each routine got: drawn under the columns. */
  balance?: { weekday: number; a: number; b: number }[];
  /** The days are being drawn again. */
  busy?: boolean;
  /** The trial was stopped on this date: later days never happened and are drawn faint. */
  after?: string | null;
}

/** What a day cell draws. It is hidden from screen readers, which get the day in words instead (the date and letter alone say too little). */
function DayFace(props: { d: CalendarDay; marks?: boolean; words: string }) {
  const { d } = props;
  return (
    <>
      <span class="ex-day-face" aria-hidden="true">
        <DayDrawn d={d} marks={props.marks} />
      </span>
      <span class="visually-hidden">{props.words}</span>
    </>
  );
}

function DayDrawn(props: { d: CalendarDay; marks?: boolean }) {
  const { d } = props;
  return (
    <>
      <span class="ex-day-date num">
        {d.month ? <span class="ex-day-month">{d.month} </span> : null}
        {d.dayOfMonth}
      </span>
      <span class="ex-day-letter">{CONDITION_LETTER[d.condition]}</span>
      {props.marks && d.adherence ? (
        <span class={cx("ex-day-mark", `ex-day-mark-${d.adherence}`)}>
          <Icon name={d.adherence === "done" ? "check" : "close"} size={16} />
        </span>
      ) : props.marks && d.started && !d.today ? (
        <span class="ex-day-mark ex-day-mark-none" />
      ) : null}
    </>
  );
}

/**
 * The trial's days as a table of weeks, Monday first. A day left out after a switch is drawn
 * apart: no fill, a dashed edge and a hatch, with its letter still there.
 */
export function Calendar(props: CalendarProps) {
  const { weeks, labels } = props;
  return (
    <div class={cx("ex-cal-box", props.busy && "is-busy")}>
      <table class="ex-cal">
        <caption class="visually-hidden">{props.caption}</caption>
        <thead>
          <tr>
            {WEEKDAY_NAMES.map((w, i) => (
              <th scope="col" key={w}>
                <abbr title={WEEKDAY_LONG[i]}>{w}</abbr>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, r) => (
            <tr key={r}>
              {week.days.map((d, i) => {
                if (!d) return <td key={i} class="ex-cal-gap" />;
                const gone = !!props.after && d.date > props.after;
                const words = `${dayWords(d, labels, { marks: props.marks && !gone })}${gone ? ", after the trial was stopped" : ""}`;
                const cls = cx("ex-day", `ex-day-${d.condition}`, !d.analysed && "is-out", d.today && "is-today", gone && "is-gone", props.chosen === d.date && "is-chosen");
                return (
                  <td key={i}>
                    {props.onChoose ? (
                      <button type="button" class={cls} aria-pressed={props.chosen === d.date} data-tip={words} onClick={() => props.onChoose!(d)}>
                        <DayFace d={d} marks={props.marks && !gone} words={words} />
                      </button>
                    ) : (
                      <span class={cls} data-tip={words}>
                        <DayFace d={d} marks={props.marks} words={words} />
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {props.balance?.length ? (
          <tfoot>
            <tr>
              {WEEKDAY_NAMES.map((w, i) => {
                const row = props.balance!.find((b) => b.weekday === i);
                return (
                  <td key={w} class="ex-cal-balance num" data-tip={row ? balanceWords(row) : undefined}>
                    {row ? (
                      <>
                        <span class="ex-balance-a">{row.a}</span>
                        <span class="ex-balance-sep" aria-hidden="true">
                          ·
                        </span>
                        <span class="ex-balance-b">{row.b}</span>
                        <span class="visually-hidden">{balanceWords(row)}</span>
                      </>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

/** What the calendar's marks mean, in words beside each mark. */
/**
 * `balance` is one weekday's counts from the row under the calendar, so the key shows the very
 * pair the person sees there and not an invented one.
 */
export function CalendarLegend(props: { labels: [string, string]; marks?: boolean; today?: boolean; carryover?: boolean; balance?: { a: number; b: number } | null }) {
  return (
    <ul class="ex-legend">
      <li>
        <ConditionName c="a" label={props.labels[0] || "The change"} size="sm" />
      </li>
      <li>
        <ConditionName c="b" label={props.labels[1] || "The comparison"} size="sm" />
      </li>
      {props.carryover ? (
        <li>
          <span class="ex-key ex-key-out" aria-hidden="true" />
          Left out: the day after a switch
        </li>
      ) : null}
      {props.marks ? (
        <>
          <li>
            <span class="ex-key ex-key-done" aria-hidden="true">
              <Icon name="check" size={16} />
            </span>
            Done
          </li>
          <li>
            <span class="ex-key ex-key-notdone" aria-hidden="true">
              <Icon name="close" size={16} />
            </span>
            Not done
          </li>
          <li>
            <span class="ex-key ex-key-none" aria-hidden="true" />
            Not marked
          </li>
        </>
      ) : null}
      {props.today ? (
        <li>
          <span class="ex-key ex-key-today" aria-hidden="true" />
          Today
        </li>
      ) : null}
      {props.balance ? (
        <li>
          <span class="ex-key-count num" aria-hidden="true">
            <span class="ex-balance-a">{props.balance.a}</span>
            <span class="ex-balance-sep">·</span>
            <span class="ex-balance-b">{props.balance.b}</span>
          </span>
          Under each weekday: its days with A and with B
        </li>
      ) : null}
    </ul>
  );
}

// ───────────────────────────────────────────────────────────── an estimate on an axis

/** The stretches of an axis the locked thresholds make, each named where there is room. */
function Zones(props: { zones: ZoneBand[]; named?: boolean }) {
  return (
    <>
      {props.zones.map((z) => (
        <span key={z.kind} class={cx("ex-zone", `ex-zone-${z.kind}`)} style={{ left: pct(z.from), width: pct(Math.max(0, z.to - z.from)) }}>
          {props.named ? (
            <span class="ex-zone-name">
              <span class="ex-zone-long">{z.label}</span>
              <span class="ex-zone-short" aria-hidden="true">
                {z.kind === "small" ? "Too small" : z.label}
              </span>
            </span>
          ) : null}
        </span>
      ))}
    </>
  );
}

export interface AxisRow {
  key: string;
  /** What the row is, on its left: a name and a line under it. */
  name: ComponentChildren;
  note?: ComponentChildren;
  /** The estimate and its range, as places on the axis; null when the core gave no estimate. */
  mark: IntervalMark | null;
  /** The numbers in words, on the row's right. */
  value?: ComponentChildren;
  detail?: ComponentChildren;
  /** How the row is drawn: the main estimate, a check on it, one of several alike, or several combined. */
  tone?: "main" | "check" | "plain" | "combined";
  /** How heavy the bar is, from 0 to 1 (a trial's weight against the heaviest). */
  heft?: number;
  /** The row in words, for its tooltip. */
  tip?: string;
  /** The row the others are read against. */
  strong?: boolean;
}

export interface IntervalAxisProps {
  axis: Axis;
  unit: CanonicalUnit;
  rows: AxisRow[];
  zones?: ZoneBand[];
  /** A name for the drawing as a whole. */
  label: string;
  class?: string;
}

/**
 * Estimates on one axis: each row a dot at the difference and a bar over its range, against the
 * stretches the locked thresholds make. A side the trial has not bounded runs to the edge and
 * ends in an arrow, never at a number.
 */
export function IntervalAxis(props: IntervalAxisProps) {
  const { axis, zones } = props;
  const zero = axis.min < 0 && axis.max > 0 ? place(0, axis) : null;
  return (
    <div class={cx("ex-axis", props.class)} role="group" aria-label={props.label}>
      {zones ? (
        <div class="ex-axis-head" aria-hidden="true">
          <Zones zones={zones} named />
        </div>
      ) : null}
      {props.rows.map((r) => (
        <div key={r.key} class={cx("ex-axis-row", `ex-axis-${r.tone ?? "plain"}`, r.strong && "is-strong")}>
          <div class="ex-axis-name">
            <span class="ex-axis-title">{r.name}</span>
            {r.note ? <span class="ex-axis-note">{r.note}</span> : null}
          </div>
          <div class="ex-axis-value">
            {r.value ? <span class="ex-axis-number num">{r.value}</span> : null}
            {r.detail ? <span class="ex-axis-detail num">{r.detail}</span> : null}
          </div>
          <div class={cx("ex-track", !r.mark && "is-empty hatch")} data-tip={r.tip} aria-hidden="true">
            {zones ? <Zones zones={zones} /> : null}
            {zero !== null ? <span class="ex-track-zero" style={{ left: pct(zero) }} /> : null}
            {r.mark ? (
              <>
                <span
                  class={cx("ex-bar", r.mark.openLow && "is-open-low", r.mark.openHigh && "is-open-high")}
                  style={{ left: pct(r.mark.from), width: pct(Math.max(0, r.mark.to - r.mark.from)), ...(r.heft !== undefined ? { "--ex-heft": String(Math.max(0.25, r.heft)) } : {}) } as JSX.CSSProperties}
                />
                <span class="ex-point" style={{ left: pct(r.mark.at) }} />
              </>
            ) : null}
          </div>
        </div>
      ))}
      <div class="ex-axis-ticks num" aria-hidden="true">
        {axis.ticks.map((t) => (
          <span key={t} class={cx("ex-tick", t === 0 && "is-zero")} style={{ left: pct(place(t, axis)) }}>
            {tickText(t, props.unit)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The thresholds alone: what will count as worse, too small to matter and better, before there is any result. */
export function ZoneStrip(props: { axis: Axis; unit: CanonicalUnit; zones: ZoneBand[]; label: string }) {
  return (
    <div class="ex-axis ex-axis-bare" role="img" aria-label={props.label}>
      <div class="ex-axis-head">
        <Zones zones={props.zones} named />
      </div>
      <div class="ex-axis-ticks num">
        {props.axis.ticks.map((t) => (
          <span key={t} class={cx("ex-tick", t === 0 && "is-zero")} style={{ left: pct(place(t, props.axis)) }}>
            {tickText(t, props.unit)}
          </span>
        ))}
      </div>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── the precision preview

/**
 * One bar per trial length, as wide as the range such a trial would usually leave, centred on
 * "no difference", over a band that is the difference that matters to either side. Each row is a
 * choice: picking it sets the plan's length.
 */
export function PrecisionBars(props: { picture: PrecisionPicture; onChoose(days: number): void; glossDetect: string }) {
  const { picture } = props;
  return (
    <div class="ex-prec" role="radiogroup" aria-label="Length of the trial">
      <div class="ex-prec-head t-11 c-3" aria-hidden="true">
        <span>Length</span>
        <span class="ex-prec-scale">
          <span class="ex-prec-band-name" style={{ left: pct(picture.bandFrom), width: pct(picture.bandTo - picture.bandFrom) }}>
            Within {picture.matters}
          </span>
        </span>
        <span>Usual range</span>
        <span data-tip={props.glossDetect}>Could tell</span>
      </div>
      {picture.rows.map((r) => (
        <button
          key={r.days}
          type="button"
          role="radio"
          aria-checked={r.chosen}
          class={cx("ex-prec-row", r.chosen && "is-chosen")}
          aria-label={`${r.label}: the result's range would usually be ${r.width} wide, and ${r.detect} of simulated trials could tell a difference of ${picture.matters}`}
          onClick={() => props.onChoose(r.days)}
        >
          <span class="ex-prec-length">
            <span class="ex-prec-radio" aria-hidden="true" />
            {r.label}
          </span>
          <span class="ex-prec-track" aria-hidden="true">
            <span class="ex-prec-band" style={{ left: pct(picture.bandFrom), width: pct(picture.bandTo - picture.bandFrom) }} />
            <span class="ex-prec-zero" />
            <span class={cx("ex-prec-bar", r.open && "is-open")} style={{ left: pct(r.from), width: pct(r.to - r.from) }} />
          </span>
          <span class="ex-prec-width num" aria-hidden="true">
            <span class="ex-only-narrow c-3">Range </span>
            {r.width}
          </span>
          <span class="ex-prec-detect num" aria-hidden="true">
            {r.detect}
            <span class="ex-only-narrow"> could tell</span>
          </span>
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── every day's value

/**
 * Every day of the trial at its value, by routine. A day left out after a switch is hollow; a day
 * with no value keeps its place in a lane under the plot; a day still to come is a faint tick.
 */
export function ObservationPlot(props: { dots: Dot[]; axis: Axis; unit: CanonicalUnit; label: string; startLabel: string; endLabel: string; today?: number | null }) {
  const { dots, axis } = props;
  const n = dots.length;
  const weeks: number[] = [];
  // A faint line between one week of the trial and the next, half-way between its last day and the next first day.
  for (let i = 7; i < n; i += 7) weeks.push((i - 0.5) / (n - 1));
  return (
    <div class="ex-obs" role="img" aria-label={props.label}>
      <div class="ex-obs-y num" aria-hidden="true">
        {axis.ticks.map((t) => (
          <span key={t} style={{ bottom: pct(place(t, axis)) }}>
            {tickText(t, props.unit, false)}
          </span>
        ))}
      </div>
      <div class="ex-obs-plot">
        {axis.ticks.map((t) => (
          <span key={t} class="ex-obs-grid" style={{ bottom: pct(place(t, axis)) }} />
        ))}
        {weeks.map((x) => (
          <span key={x} class="ex-obs-week" style={{ left: pct(x) }} />
        ))}
        {props.today != null ? <span class="ex-obs-today" style={{ left: pct(props.today) }} /> : null}
        {dots.map((d) =>
          d.y === null ? null : <span key={d.date} class={cx("ex-dot", `ex-dot-${d.condition}`, d.kind === "left_out" && "is-out", d.notDone && "is-notdone")} style={{ left: pct(d.x), bottom: pct(d.y) }} data-tip={d.words} />,
        )}
      </div>
      <div class="ex-obs-lane-name t-11 c-3" aria-hidden="true">
        No value
      </div>
      <div class="ex-obs-lane hatch">
        {dots.map((d) => (d.y !== null ? null : <span key={d.date} class={cx("ex-miss", `ex-miss-${d.condition}`, d.kind === "to_come" && "is-ahead")} style={{ left: pct(d.x) }} data-tip={d.words} />))}
      </div>
      <div class="ex-obs-x t-11 c-3 num" aria-hidden="true">
        <span>{props.startLabel}</span>
        <span>{props.endLabel}</span>
      </div>
    </div>
  );
}

/** What the plot's marks mean. */
export function ObservationLegend(props: { labels: [string, string]; leftOut: boolean; missing: boolean; ahead: boolean; notDone: boolean }) {
  return (
    <ul class="ex-legend">
      <li>
        <span class="ex-dot ex-dot-a ex-dot-key" aria-hidden="true" />
        <span class="visually-hidden">A: </span>
        <span class="ex-cond-label">{props.labels[0]}</span>
      </li>
      <li>
        <span class="ex-dot ex-dot-b ex-dot-key" aria-hidden="true" />
        <span class="visually-hidden">B: </span>
        <span class="ex-cond-label">{props.labels[1]}</span>
      </li>
      {props.leftOut ? (
        <li>
          <span class="ex-dot ex-dot-a ex-dot-key is-out" aria-hidden="true" />
          Left out: the day after a switch
        </li>
      ) : null}
      {props.notDone ? (
        <li>
          <span class="ex-dot ex-dot-a ex-dot-key is-notdone" aria-hidden="true" />
          Marked not done
        </li>
      ) : null}
      {props.missing ? (
        <li>
          <span class="ex-miss ex-miss-key" aria-hidden="true" />
          No value recorded
        </li>
      ) : null}
      {props.ahead ? (
        <li>
          <span class="ex-miss ex-miss-key is-ahead" aria-hidden="true" />
          Still to come
        </li>
      ) : null}
    </ul>
  );
}

// ───────────────────────────────────────────────────────────── how the days went

/** One routine's days so far as a bar in three parts: done, not done, not marked. The counts are the core's; the bar only shows their shares. */
export function AdherenceBar(props: { done: number; notDone: number; unknown: number; label: string }) {
  const total = props.done + props.notDone + props.unknown;
  if (total <= 0) return <span class="ex-adh-bar is-empty hatch" role="img" aria-label={props.label} />;
  return (
    <span class="ex-adh-bar" role="img" aria-label={props.label}>
      {props.done ? <span class="ex-adh-done" style={{ flexGrow: props.done }} /> : null}
      {props.notDone ? <span class="ex-adh-notdone" style={{ flexGrow: props.notDone }} /> : null}
      {props.unknown ? <span class="ex-adh-unknown hatch" style={{ flexGrow: props.unknown }} /> : null}
    </span>
  );
}
