/**
 * What if?: the week as a calendar of blocks that can be dragged (PLAN.md 10.5).
 *
 * Nine columns: Monday to Sunday, with the Sunday before and the Monday after beside them, so
 * the bedtime of Monday's night and the wake time of Sunday's night can be reached. A block that
 * crosses midnight is drawn as a piece in each day; only its first piece takes the keyboard.
 * Every position comes from `plan-rules.ts`; the sums in the headings are the planner's.
 *
 * A change the planner proposed (the card under the calendar) is outlined where its blocks would
 * be. The outlines are only a picture of it: the plan's own blocks stay where they are until the
 * change is taken.
 */
import { useLayoutEffect, useRef } from "preact/hooks";
import type { JSX } from "preact";
import type { PlanBlock } from "@/contracts";
import { planChange, planDuration } from "@/planner/time";
import { formatClock, formatClockSpan, formatDay, formatWeekday } from "@/ui/format";
import { Icon, toneStyle, type Tone } from "@/ui/kit";
import { droppedIds, proposedBlocks } from "./change-rules";
import { proposal } from "./change-state";
import { COLUMNS, DAY_MIN, blockLine, blockTitle, columnDate, conflictPieces, conflicted, ghostsOf, inOrder, isEdgeColumn, kindOf, placeBlocks, snap, type Grip, type Placed } from "./plan-rules";
import { addBlock, arithmeticNow, armedKind, beginDrag, choose, chosen, drag, endDrag, liveBlocks, moveDrag, plan } from "./plan-state";

const HOUR_MARKS = [0, 3, 6, 9, 12, 15, 18, 21];
/** A press becomes a drag once the pointer has moved this far, so a click only chooses. */
const DRAG_AFTER_PX = 4;

function pct(minutes: number): string {
  return `${(minutes / DAY_MIN) * 100}%`;
}

/** How much a piece has room to say: its name only, its times too, or its length as well. */
function sizeOf(p: Placed): "xs" | "sm" | "md" | "lg" {
  const m = p.to - p.from;
  return m < 40 ? "xs" : m < 85 ? "sm" : m < 150 ? "md" : "lg";
}

const DASH = "\u2013";

/** Whether a piece is tall enough for its times on two lines above its length: three hours, at the calendar's smallest hour. */
function twoLines(p: Placed): boolean {
  return p.to - p.from >= 180;
}

/** The piece of each block that carries its times: the longest one that is not in a narrow edge column. */
function longestPieces(placed: Map<number, Placed[]>): Map<string, Placed> {
  const out = new Map<string, Placed>();
  for (const pieces of placed.values()) {
    for (const p of pieces) {
      if (p.part !== "block" || isEdgeColumn(p.day)) continue;
      const best = out.get(p.blockId);
      if (!best || p.to - p.from > best.to - best.from) out.set(p.blockId, p);
    }
  }
  return out;
}

export function Calendar() {
  const p = plan.value;
  const blocks = liveBlocks.value;
  const sums = arithmeticNow.value;
  const picked = chosen.value;
  const dragging = drag.value;
  const grid = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // A block that moves to another day is drawn by a new element: keep the keyboard on it.
  const pickedBlock = picked ? blocks.find((b) => b.id === picked) : undefined;
  useLayoutEffect(() => {
    if (!picked || !grid.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && !root.current?.contains(active)) return;
    const el = grid.current.querySelector<HTMLElement>(`[data-block="${CSS.escape(picked)}"][data-start]`);
    if (el && el !== active) el.focus({ preventScroll: true });
  }, [picked, pickedBlock?.start, pickedBlock?.end]);

  if (!p) return null;

  const byId = new Map(blocks.map((b) => [b.id, b]));
  const placed = placeBlocks(blocks);
  const longest = longestPieces(placed);
  const clashes = conflictPieces(sums?.conflicts ?? []);
  const inClash = conflicted(sums?.conflicts ?? []);
  const ghosts = placeBlocks(ghostsOf(blocks, p.baseBlocks));
  // A proposed change, never while a block is in the hand: the outlines would be for a plan that is moving.
  const offered = dragging ? null : proposal.value;
  const offeredBlocks = offered ? proposedBlocks(blocks, offered) : [];
  const offeredById = new Map(offeredBlocks.map((b) => [b.id, b]));
  const offers = placeBlocks(offeredBlocks);
  const leaving = offered ? droppedIds(blocks, offered) : null;
  const order = new Map(inOrder(blocks).map((b, i) => [b.id, i]));

  /** The plan minute under the pointer: the column's day and the height within it. */
  const minuteAt = (x: number, y: number): { day: number; minute: number } | null => {
    const g = grid.current;
    if (!g) return null;
    const cols = Array.from(g.querySelectorAll<HTMLElement>(".wi-col"));
    if (cols.length === 0) return null;
    let col = cols[0]!;
    for (const c of cols) if (x >= c.getBoundingClientRect().left) col = c;
    const r = col.getBoundingClientRect();
    return { day: Number(col.dataset.day), minute: ((y - r.top) / r.height) * DAY_MIN };
  };

  const press = (e: JSX.TargetedPointerEvent<HTMLElement>, b: PlanBlock, grip: Grip) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const from = minuteAt(e.clientX, e.clientY);
    choose(b.id);
    (e.currentTarget.closest("[data-block]") as HTMLElement | null)?.focus({ preventScroll: true });
    if (!from) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const copy = e.altKey && grip === "move";
    let began = false;
    const move = (ev: PointerEvent) => {
      if (!began) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_AFTER_PX) return;
        began = true;
        if (!beginDrag(b.id, grip, copy)) return stop();
        document.documentElement.dataset.planDrag = grip;
      }
      // Escape ends a drag from the keyboard: the pointer then has nothing to move.
      if (!drag.peek()) return stop();
      const at = minuteAt(ev.clientX, ev.clientY);
      if (at) moveDrag((at.day - from.day) * DAY_MIN + (at.minute - from.minute));
    };
    const up = () => {
      stop();
      if (began && drag.peek()) endDrag();
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      delete document.documentElement.dataset.planDrag;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const addAt = (e: JSX.TargetedMouseEvent<HTMLElement>, day: number) => {
    if ((e.target as HTMLElement).closest("[data-block]")) return;
    const r = e.currentTarget.getBoundingClientRect();
    addBlock(armedKind.peek(), day, snap(((e.clientY - r.top) / r.height) * DAY_MIN));
  };

  const armed = kindOf(armedKind.value).label.toLowerCase();

  return (
    <div class="wi-cal surface-glass lit" ref={root} data-dragging={dragging ? dragging.grip : undefined} data-copy={dragging?.copy ? "" : undefined}>
      {/* With no block to tab to, the calendar itself takes focus, so a narrow screen can still scroll it from the keyboard. */}
      <div class="wi-cal-scroll" role="group" aria-label="The week, hour by hour" tabIndex={blocks.length === 0 ? 0 : undefined}>
        <div class="wi-cal-inner">
          <div class="wi-cal-head">
            <span class="wi-gutter" aria-hidden="true" />
            {COLUMNS.map((day) => {
              const date = columnDate(p.week, day);
              const night = day >= 0 && day <= 6 ? sums?.nights[day] : undefined;
              const change = night?.changeMin ?? 0;
              return (
                <div key={day} class="wi-day-head" data-edge={isEdgeColumn(day) ? "" : undefined} data-tip={day < 0 ? "The evening before the week, where Monday's night can begin" : day > 6 ? "The morning after the week, where Sunday's night can end" : undefined}>
                  <p class="wi-day-name">
                    <span class="w-600">{date ? formatWeekday(date) : ""}</span> <span class="c-3">{date ? formatDay(date, { weekday: false }) : ""}</span>
                  </p>
                  {night ? (
                    <p class="wi-day-night num" data-tip="Time in bed for the night that ends this morning">
                      <Icon name="moon" size={16} />
                      <span>{night.inBedMin > 0 ? planDuration(night.inBedMin) : "No night"}</span>
                      {change !== 0 ? (
                        <span class="wi-day-change" data-way={change > 0 ? "more" : "less"}>
                          {planChange(change)}
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div class="wi-grid" ref={grid}>
            <div class="wi-hours" aria-hidden="true">
              {HOUR_MARKS.map((h) => (
                <span key={h} style={{ "--top": pct(h * 60) } as JSX.CSSProperties}>
                  {h === 0 ? "" : formatClock(h * 60, { compact: true })}
                </span>
              ))}
            </div>
            {COLUMNS.map((day) => (
              <div
                key={day}
                class="wi-col"
                data-day={day}
                data-edge={isEdgeColumn(day) ? "" : undefined}
                onPointerDown={(e) => {
                  if (!(e.target as HTMLElement).closest("[data-block]")) choose(null);
                }}
                onDblClick={(e) => addAt(e, day)}
                data-tip={picked || dragging ? undefined : `Double-click an empty time to add ${armed} there`}
              >
                {(ghosts.get(day) ?? [])
                  .filter((g) => g.part === "block")
                  .map((g) => (
                    <span key={`ghost:${g.blockId}`} class="wi-ghost" aria-hidden="true" style={{ "--top": pct(g.from), "--h": pct(g.to - g.from), ...toneStyle(kindOf(p.baseBlocks.find((b) => b.id === g.blockId)!.kind).tone as Tone) } as JSX.CSSProperties} />
                  ))}
                {(placed.get(day) ?? []).map((piece) => {
                  const b = byId.get(piece.blockId)!;
                  const tone = kindOf(b.kind).tone as Tone;
                  const box = { "--top": pct(piece.from), "--h": pct(piece.to - piece.from), "--l": `${(piece.lane / piece.lanes) * 100}%`, "--w": `${100 / piece.lanes}%`, ...toneStyle(tone) } as JSX.CSSProperties;
                  if (piece.part !== "block") return <span key={`${piece.part}:${b.id}`} class="wi-buffer" aria-hidden="true" data-side={piece.part} style={box} />;
                  const isChosen = picked === b.id;
                  const isLongest = longest.get(b.id) === piece;
                  const size = sizeOf(piece);
                  // The piece that has room writes the block's times; the others say them on hover.
                  const says = isLongest && (size === "md" || size === "lg");
                  // A dash and one "am" for two morning times: "3:15 am to 10:15 am" is wider than a day's column, and lost its end to an ellipsis.
                  const times = says ? formatClockSpan(b.start, b.end) : "";
                  return (
                    <div
                      key={`block:${b.id}`}
                      class="wi-block"
                      data-block={b.id}
                      data-start={piece.hasStart ? "" : undefined}
                      data-kind={b.kind}
                      data-size={size}
                      data-chosen={isChosen ? "" : undefined}
                      data-locked={b.locked ? "" : undefined}
                      data-clash={inClash.has(b.id) ? "" : undefined}
                      data-live={dragging?.id === b.id ? "" : undefined}
                      data-leaving={leaving?.has(b.id) ? "" : undefined}
                      data-open-top={piece.hasStart ? undefined : ""}
                      data-open-bottom={piece.hasEnd ? undefined : ""}
                      style={{ ...box, zIndex: isChosen ? 4 : 2 }}
                      role={piece.hasStart ? "button" : undefined}
                      tabIndex={piece.hasStart ? 0 : undefined}
                      aria-hidden={piece.hasStart ? undefined : "true"}
                      aria-pressed={piece.hasStart ? isChosen : undefined}
                      data-tip={says || dragging || isChosen ? undefined : blockLine(b)}
                      onFocus={piece.hasStart ? () => choose(b.id) : undefined}
                      onPointerDown={(e) => press(e, b, "move")}
                    >
                      {piece.hasStart && !b.locked ? <span class="wi-edge" data-grip="start" onPointerDown={(e) => press(e, b, "start")} /> : null}
                      {/* The block's name for a screen reader is its whole line; what is drawn is a shortened form of the same, so it is hidden from it. */}
                      {piece.hasStart ? (
                        <span class="visually-hidden">
                          {blockLine(b)}
                          {inClash.has(b.id) ? ", in a conflict" : ""}, block {(order.get(b.id) ?? 0) + 1} of {blocks.length}
                        </span>
                      ) : null}
                      <span class="wi-block-text" aria-hidden="true">
                        <span class="wi-block-title">
                          {b.locked ? <Icon name="lock" size={16} /> : null}
                          <span class="truncate">{blockTitle(b)}</span>
                        </span>
                        {says && twoLines(piece) ? (
                          // A night from the evening to the morning says both halves of the day and is wider than a narrow column: it breaks at the dash, and nowhere else.
                          <span class="wi-block-time wi-block-time-wrap num">
                            <span>{times.slice(0, times.indexOf(DASH) + 1)}</span>
                            <wbr />
                            <span>{times.slice(times.indexOf(DASH) + 1)}</span>
                          </span>
                        ) : says ? (
                          <span class="wi-block-time num truncate">{times}</span>
                        ) : null}
                        {says && size === "lg" ? <span class="wi-block-time num truncate">{planDuration(b.end - b.start)}</span> : null}
                      </span>
                      {piece.hasEnd && !b.locked ? <span class="wi-edge" data-grip="end" onPointerDown={(e) => press(e, b, "end")} /> : null}
                    </div>
                  );
                })}
                {(offers.get(day) ?? [])
                  .filter((o) => o.part === "block")
                  .map((o) => (
                    <span
                      key={`offer:${o.blockId}`}
                      class="wi-offer"
                      aria-hidden="true"
                      data-open-top={o.hasStart ? undefined : ""}
                      data-open-bottom={o.hasEnd ? undefined : ""}
                      style={{ "--top": pct(o.from), "--h": pct(o.to - o.from), ...toneStyle(kindOf(offeredById.get(o.blockId)!.kind).tone as Tone) } as JSX.CSSProperties}
                    />
                  ))}
                {(clashes.get(day) ?? []).map((c) => (
                  <span key={`clash:${c.from}:${c.to}`} class="wi-clash" aria-hidden="true" data-kind={c.kind} style={{ "--top": pct(c.from), "--h": pct(c.to - c.from) } as JSX.CSSProperties} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
