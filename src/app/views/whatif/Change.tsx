/**
 * What if?, finding a change (PLAN.md 21.3 and 21.5): three ways to ask the planner for a change
 * instead of dragging one. The smallest change that reaches a goal, where the time for something
 * new would come from, and the weeks that trade one good thing for another.
 *
 * Every search, sum and score is the planner's. A proposal is outlined on the calendar and
 * changes nothing until it is taken. Taking it is one step, and undo brings the plan back.
 */
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import type { IsoDate, PlanFrontier, PlanFrontierPoint, PlanSearch, PlanSubstitution, PriorityKind } from "@/contracts";
import { planDuration } from "@/planner/time";
import { formatNumber, formatWeekday } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Segmented, Skeleton, toneStyle, type Tone } from "@/ui/kit";
import { core, useResource } from "../../core";
import {
  AMOUNT_MAX,
  AMOUNT_MIN,
  AMOUNT_STEP,
  FIT_KINDS,
  FIT_MAX,
  GOALS,
  MEASURES,
  SLEEP_WAYS,
  axisScale,
  editRows,
  fitKey,
  fitOption,
  goalKey,
  goalWords,
  measureOf,
  prioritiesOf,
  roomRows,
  smallestWords,
  tickWords,
  tieWords,
  tradeAxes,
  tradeChanges,
  tradeCost,
  tradeLine,
  tradePoints,
  waysOf,
  type EditRow,
  type TradePoint,
} from "./change-rules";
import {
  askedFit,
  askedGoal,
  askedTrade,
  clearAsked,
  counted,
  findFit,
  findSmallest,
  findTrades,
  fitDay,
  fitKind,
  fitMin,
  fitPick,
  goalMin,
  goalWhat,
  offer,
  setFitMin,
  setGoalMin,
  sleepWay,
  take,
  taken,
  toggleCounted,
  tool,
  tradeAxesChosen,
  tradePick,
  untake,
  wayAt,
  type Tool,
} from "./change-state";
import { columnDate, kindOf } from "./plan-rules";
import { plan, settledKey, type Plan } from "./plan-state";

const TOOLS: { value: Tool; label: string }[] = [
  { value: "smallest", label: "Smallest change" },
  { value: "fit", label: "Fit something in" },
  { value: "trade", label: "Trade-offs" },
];

const LEADS: Record<Tool, string> = {
  smallest: "Say what you want more of. The planner finds the change that moves the least, and it never moves a locked block.",
  fit: "Say what you want to add. The planner shows each place the time could come from, with its exact sums.",
  trade: "The planner tries earlier and later lights-out, and evening workouts and study moved into the day or left out. It keeps the weeks that no other week beats on everything you count for less change.",
};

export function Change() {
  const p = plan.value;
  // The outlines on the calendar belong to this card, and go when it does.
  useEffect(() => () => offer(null), []);
  if (!p) return null;
  const which = tool.value;
  const done = taken.value;
  return (
    <section class="wi-find surface-glass lit" aria-label="Find a change">
      <header class="wi-find-head">
        <div class="wi-find-lead">
          <h2 class="eyebrow">Find a change</h2>
          <p class="t-13 c-2 prose">{LEADS[which]}</p>
        </div>
        <Segmented label="What to find" value={which} options={TOOLS} onChange={(t) => (tool.value = t)} />
      </header>
      {which === "smallest" ? <Smallest plan={p} /> : which === "fit" ? <Fit plan={p} /> : <Trade plan={p} />}
      {done ? (
        <p class="wi-taken t-13" role="status">
          <Icon name="check" size={16} />
          <span>{done}</span>
          <Button size="sm" variant="ghost" icon="undo" onClick={() => void untake()}>
            Undo
          </Button>
        </p>
      ) : null}
    </section>
  );
}

// ───────────────────────────────────────────────────────────── shared pieces

/** An amount of time in quarter hours: a stepper for any amount, and the round ones a press away. */
function Amount(props: { label: string; value: number; max: number; presets: number[]; onChange(minutes: number): void; onEnter(): void }) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      props.onEnter();
      return;
    }
    const by = e.key === "ArrowUp" || e.key === "ArrowRight" ? AMOUNT_STEP : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -AMOUNT_STEP : e.key === "PageUp" ? 60 : e.key === "PageDown" ? -60 : 0;
    if (!by) return;
    e.preventDefault();
    props.onChange(props.value + by);
  };
  return (
    <div class="wi-amount">
      <span class="wi-amount-step">
        <IconButton size="sm" variant="secondary" icon="minus" label={`${props.label}: 15 minutes less`} tip="15 minutes less" disabled={props.value <= AMOUNT_MIN} onClick={() => props.onChange(props.value - AMOUNT_STEP)} />
        <span class="wi-amount-value num" role="spinbutton" tabIndex={0} aria-label={props.label} aria-valuenow={props.value} aria-valuemin={AMOUNT_MIN} aria-valuemax={props.max} aria-valuetext={planDuration(props.value)} onKeyDown={onKey}>
          {planDuration(props.value)}
        </span>
        <IconButton size="sm" variant="secondary" icon="plus" label={`${props.label}: 15 minutes more`} tip="15 minutes more" disabled={props.value >= props.max} onClick={() => props.onChange(props.value + AMOUNT_STEP)} />
      </span>
      <span class="wi-chips" role="group" aria-label={`${props.label}, round amounts`}>
        {props.presets.map((m) => (
          <Chip key={m} selected={props.value === m} onClick={() => props.onChange(m)}>
            {planDuration(m)}
          </Chip>
        ))}
      </span>
    </div>
  );
}

function AskRow(props: { label: string; children: ComponentChildren }) {
  return (
    <div class="wi-ask-row">
      <span class="wi-ask-label t-12 c-3">{props.label}</span>
      {props.children}
    </div>
  );
}

/** A change, block by block: where each is now and where it would be. */
function EditTable(props: { rows: EditRow[] }) {
  return (
    <table class="wi-edits">
      <caption class="visually-hidden">What would change, block by block</caption>
      <thead>
        <tr>
          <th scope="col">Block</th>
          <th scope="col">Now</th>
          <th scope="col">Would be</th>
          <th scope="col">Change</th>
        </tr>
      </thead>
      <tbody>
        {props.rows.map((r) => (
          <tr key={r.id} data-way={r.way}>
            <th scope="row">
              <span class="wi-kind-dot" style={toneStyle(kindOf(r.kind).tone as Tone)} aria-hidden="true" />
              <span>{r.title}</span>
            </th>
            <td class="num c-2" data-label="Now">
              {r.was ?? "Not in the plan"}
            </td>
            <td class="num" data-label="Would be">
              {r.now ?? "Taken out"}
            </td>
            <td class="num" data-label="Change">
              <span class="wi-edit-change">{r.change}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Problem(props: { children: ComponentChildren }) {
  return (
    <p class="wi-cannot t-13" role="alert">
      <Icon name="warning" size={16} />
      <span>{props.children}</span>
    </p>
  );
}

const OUTLINE_NOTE = "Bright outlines on the calendar show where the blocks would be.";

/** Where an answer will go, before anything is asked. */
function Await() {
  return <p class="wi-await t-12 c-3">The planner's answer goes here. Nothing in your plan changes until you take a change.</p>;
}

// ───────────────────────────────────────────────────────────── the smallest change

function Smallest(props: { plan: Plan }) {
  const p = props.plan;
  const c = core.value;
  const key = settledKey.value;
  const goal = askedGoal.value;
  const what = goalWhat.value;
  const read = useResource<PlanSearch>(c && key && goal ? `plan-smallest:${key}:${goalKey(goal)}` : null, () => c!.planner.minimumChange({ week: p.week, blocks: p.blocks, goal: goal!, constraints: p.constraints, zone: p.zone }));
  const s = goal ? read.data : undefined;
  const ways = s ? waysOf(s) : [];
  const at = Math.min(wayAt.value, Math.max(ways.length - 1, 0));
  const way = ways[at];
  const shown = way && !read.stale ? way.blocks : null;
  useEffect(() => offer(shown), [shown]);

  return (
    <div class="wi-tool" data-split="">
      <div class="wi-ask">
        <AskRow label="More">
          <span class="wi-chips" role="group" aria-label="What you want more of">
            {GOALS.map((g) => (
              <Chip key={g.what} selected={what === g.what} tip={g.tip} onClick={() => (goalWhat.value = g.what)}>
                {g.label}
              </Chip>
            ))}
          </span>
        </AskRow>
        <AskRow label="How much">
          <Amount label="How much more" value={goalMin.value} max={AMOUNT_MAX} presets={[30, 60, 120, 180]} onChange={setGoalMin} onEnter={findSmallest} />
        </AskRow>
        {what === "sleep" ? (
          <AskRow label="By">
            <Segmented size="sm" label="How the nights grow" value={sleepWay.value} options={SLEEP_WAYS.map((w) => ({ value: w.way, label: w.label }))} onChange={(w) => (sleepWay.value = w)} />
          </AskRow>
        ) : null}
        <div class="wi-ask-go">
          <Button icon="target" onClick={findSmallest}>
            Find the smallest change
          </Button>
        </div>
      </div>

      {!goal ? (
        <Await />
      ) : read.error ? (
        <Problem>The planner could not work this out. {read.error.message}</Problem>
      ) : !s ? (
        <Skeleton shape="text" lines={3} label="Finding the smallest change" />
      ) : (
        <div class="wi-result" data-stale={read.stale ? "" : undefined} aria-busy={read.loading}>
          <h3 class="wi-result-title">For {goalWords(s.goal)}</h3>
          {!s.feasible || !way ? (
            <>
              <Problem>{s.lines[0] ?? "No change reaches this without moving a locked block or making a conflict."}</Problem>
              <Room search={s} open />
              <div class="wi-result-actions">
                <Button variant="ghost" onClick={clearAsked}>
                  Put it away
                </Button>
              </div>
            </>
          ) : (
            <>
              <dl class="wi-result-figures">
                <div>
                  <dt>Adds</dt>
                  <dd class="num">{planDuration(way.gainMin)}</dd>
                </div>
                <div>
                  <dt>Moves</dt>
                  <dd class="num">{planDuration(way.movedMin)}</dd>
                </div>
                <div>
                  <dt>Changes</dt>
                  <dd class="num">
                    {way.daysChanged} {s.goal.type === "sleepOpportunity" ? (way.daysChanged === 1 ? "night" : "nights") : way.daysChanged === 1 ? "day" : "days"}
                  </dd>
                </div>
              </dl>
              <EditTable rows={editRows(way.edits, p.blocks, way.blocks)} />
              {ways.length > 1 ? (
                <div class="wi-ways" role="group" aria-label="Changes that cost exactly the same">
                  <IconButton size="sm" icon="chevronLeft" label="The change before" disabled={at === 0} onClick={() => (wayAt.value = at - 1)} />
                  <p class="t-12 num" aria-live="polite">
                    Change {at + 1} of {ways.length}
                  </p>
                  <IconButton size="sm" icon="chevronRight" label="The next change" disabled={at >= ways.length - 1} onClick={() => (wayAt.value = at + 1)} />
                  <p class="t-12 c-2">{tieWords(s)}</p>
                </div>
              ) : null}
              <p class="t-12 c-2 prose">{smallestWords(s)}</p>
              <div class="wi-result-actions">
                <Button icon="check" onClick={() => take(way.blocks, `The plan now has ${goalWords(s.goal)}.`)}>
                  Make this change
                </Button>
                <Button variant="ghost" onClick={clearAsked}>
                  Put it away
                </Button>
                <span class="t-12 c-3">{OUTLINE_NOTE}</span>
              </div>
              <div class="wi-result-more">
                {/* The planner's own sentences are about its first choice, so they are given with that one only. */}
                {at === 0 ? (
                  <details class="wi-more">
                    <summary>How it adds up</summary>
                    <ul class="wi-lines">
                      {s.lines.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                <Room search={s} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Room(props: { search: PlanSearch; open?: boolean }) {
  const rows = roomRows(props.search);
  if (rows.length === 0) return null;
  const nights = props.search.goal.type === "sleepOpportunity";
  return (
    <details class="wi-more" open={props.open}>
      <summary>How far each {nights ? "night" : "day"} could change</summary>
      <p class="t-11 c-3">
        Each {nights ? "night" : "day"}, the most it could {nights ? "grow" : "take on"}, and what stops it going further.
      </p>
      <ul class="wi-room">
        {rows.map((r) => (
          <li key={r.date}>
            <span class="w-600">{r.name}</span>
            <span class="num">{r.minutes}</span>
            <span class="c-2">{r.limit}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ───────────────────────────────────────────────────────────── fitting something in

const DAYS = [0, 1, 2, 3, 4, 5, 6];

function Fit(props: { plan: Plan }) {
  const p = props.plan;
  const c = core.value;
  const key = settledKey.value;
  const add = askedFit.value;
  const read = useResource<PlanSubstitution>(c && key && add ? `plan-fit:${key}:${fitKey(add)}` : null, () => c!.planner.substitute({ week: p.week, blocks: p.blocks, add: add!, constraints: p.constraints, zone: p.zone }));
  const sub = add ? read.data : undefined;
  const options = sub?.options ?? [];
  const usable = options.filter((o) => o.feasible && o.blocks !== null);
  const picked = usable.find((o) => o.source === fitPick.value) ?? usable[0] ?? null;
  const shown = picked && !read.stale ? picked.blocks : null;
  useEffect(() => offer(shown), [shown]);
  const dayName = (day: number, style: "short" | "long") => {
    const date = columnDate(p.week, day);
    return date ? formatWeekday(date as IsoDate, style) : "";
  };

  return (
    <div class="wi-tool">
      <div class="wi-ask">
        <AskRow label="Add">
          <span class="wi-chips" role="group" aria-label="What to add">
            {FIT_KINDS.map((k) => (
              <Chip key={k} tone={kindOf(k).tone as Tone} selected={fitKind.value === k} onClick={() => (fitKind.value = k)}>
                {kindOf(k).label}
              </Chip>
            ))}
          </span>
        </AskRow>
        <AskRow label="For">
          <Amount label="How long" value={fitMin.value} max={FIT_MAX} presets={[15, 30, 45, 60]} onChange={setFitMin} onEnter={findFit} />
        </AskRow>
        <AskRow label="On">
          <Segmented size="sm" label="Which day" value={String(fitDay.value)} options={DAYS.map((d) => ({ value: String(d), label: dayName(d, "short") }))} onChange={(d) => (fitDay.value = Number(d))} />
        </AskRow>
        <div class="wi-ask-go">
          <Button icon="target" onClick={findFit}>
            See where the time comes from
          </Button>
        </div>
      </div>

      {!add ? (
        <Await />
      ) : read.error ? (
        <Problem>The planner could not work this out. {read.error.message}</Problem>
      ) : !sub ? (
        <Skeleton shape="text" lines={3} label="Finding where the time could come from" />
      ) : (
        <div class="wi-result" data-stale={read.stale ? "" : undefined} aria-busy={read.loading}>
          <h3 class="wi-result-title">
            {planDuration(sub.add.minutes)} of {kindOf(sub.add.kind).label.toLowerCase()} on {dayName(sub.add.day, "long")}
          </h3>
          <ul class="wi-sources">
            {options.map((o) => {
              const v = fitOption(o);
              const on = picked?.source === o.source;
              return (
                <li key={o.source} class="wi-source" data-on={on ? "" : undefined} data-cannot={v.feasible ? undefined : ""} onPointerEnter={v.feasible ? () => (fitPick.value = o.source) : undefined} onFocusIn={v.feasible ? () => (fitPick.value = o.source) : undefined}>
                  <p class="wi-source-title">{v.title}</p>
                  {v.feasible ? (
                    <>
                      <p class="wi-source-span num">{v.placed}</p>
                      <p class="t-12 c-2">{v.from}</p>
                      <ul class="wi-source-sums num">
                        {v.sums.map((sum, i) => (
                          <li key={i} data-changed={sum.changed ? "" : undefined}>
                            {sum.text}
                          </li>
                        ))}
                      </ul>
                      <Button size="sm" icon="check" onClick={() => take(o.blocks!, `${planDuration(sub.add.minutes)} of ${kindOf(sub.add.kind).label.toLowerCase()} added on ${dayName(sub.add.day, "long")}.`)} aria-label={`Add it here, ${v.title.toLowerCase()}`}>
                        Add it here
                      </Button>
                    </>
                  ) : (
                    <p class="t-12 c-2">{v.reason ?? "The time cannot come from here."}</p>
                  )}
                </li>
              );
            })}
          </ul>
          <div class="wi-result-actions">
            <Button variant="ghost" onClick={clearAsked}>
              Put it away
            </Button>
            {picked ? <span class="t-12 c-3">A bright outline on the calendar shows where the block would be, for the choice the pointer or the keyboard is on.</span> : null}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── trade-offs

function Trade(props: { plan: Plan }) {
  const p = props.plan;
  const c = core.value;
  const key = settledKey.value;
  const asked = askedTrade.value;
  const now = counted.value;
  const read = useResource<PlanFrontier>(c && key && asked ? `plan-trade:${key}:${asked.join(",")}` : null, () => c!.planner.frontier({ week: p.week, blocks: p.blocks, priorities: prioritiesOf(asked!), constraints: p.constraints, zone: p.zone }));
  const f = asked ? read.data : undefined;
  const points = f ? tradePoints(f) : [];
  const others = points.filter((t) => !t.current);
  // The weeks found that have no letter: drawn small, so the lettered ones are seen among them.
  const cloud = f ? f.points.filter((x) => !f.shown.includes(x.id)) : [];
  const pick = others.find((t) => t.id === tradePick.value) ?? null;
  const shown = pick && !read.stale ? pick.point.blocks : null;
  useEffect(() => offer(shown), [shown]);
  const auto = tradeAxes(points, asked ?? now);
  const axes = tradeAxesChosen.value ?? { x: auto[0], y: auto[1] };
  const setAxis = (side: "x" | "y", kind: PriorityKind) => {
    // Choosing what the other side already shows swaps the two.
    const other = side === "x" ? "y" : "x";
    tradeAxesChosen.value = axes[other] === kind ? { x: axes.y, y: axes.x } : { ...axes, [side]: kind };
  };

  return (
    <div class="wi-tool">
      <div class="wi-ask">
        <AskRow label="Count">
          <span class="wi-chips" role="group" aria-label="What a week is weighed on">
            {MEASURES.map((m) => {
              const on = now.includes(m.kind);
              const last = on && now.length <= 2;
              return (
                <Chip key={m.kind} selected={on} tip={last ? "At least two things stay counted, so there is something to set against something" : undefined} onClick={() => void toggleCounted(m.kind)}>
                  {m.label}
                </Chip>
              );
            })}
          </span>
        </AskRow>
        <div class="wi-ask-go">
          <Button icon="target" onClick={findTrades}>
            Show the trade-offs
          </Button>
        </div>
      </div>

      {!asked ? (
        <Await />
      ) : read.error ? (
        <Problem>The planner could not work this out. {read.error.message}</Problem>
      ) : !f ? (
        <Skeleton shape="block" height={220} label="Weighing the weeks the planner can make" />
      ) : others.length === 0 ? (
        <div class="wi-result">
          <p class="t-13 c-2 prose">No other week does better on what you count without doing worse on something else. Locked blocks never move, so unlocking one gives the planner more to work with.</p>
          <div class="wi-result-actions">
            <Button variant="ghost" onClick={clearAsked}>
              Put it away
            </Button>
          </div>
        </div>
      ) : (
        <div class="wi-result" data-stale={read.stale ? "" : undefined} aria-busy={read.loading}>
          <div class="wi-trade">
            <div class="wi-trade-plot">
              <TradeChart points={points} cloud={cloud} x={axes.x} y={axes.y} pick={pick?.id ?? null} onPick={(id) => (tradePick.value = id)} />
              <div class="wi-trade-axes">
                <label>
                  <span class="t-11 c-3">Up</span>
                  <select class="wi-select" value={axes.y} onChange={(e) => setAxis("y", (e.currentTarget as HTMLSelectElement).value as PriorityKind)}>
                    {MEASURES.map((m) => (
                      <option key={m.kind} value={m.kind}>
                        {m.axis}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span class="t-11 c-3">Across</span>
                  <select class="wi-select" value={axes.x} onChange={(e) => setAxis("x", (e.currentTarget as HTMLSelectElement).value as PriorityKind)}>
                    {MEASURES.map((m) => (
                      <option key={m.kind} value={m.kind}>
                        {m.axis}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p class="t-12 c-2 prose">
                Each dot is a week, placed by how much it changes from the plan as it is, which is the ring. {formatNumber(f.found)} {f.found === 1 ? "week is" : "weeks are"} not beaten by any other on everything you count for less change. The {others.length} with a letter are picked to differ from one another
                {cloud.length > 0 ? `, and the small dots are ${formatNumber(cloud.length)} of the others` : ""}.{f.exhaustive ? "" : " The search kept a well-spread part of the weeks to stay fast, so some may be missing."}
              </p>
            </div>
            <ol class="wi-trade-list" aria-label="The weeks with a letter, each as a change from the plan as it is">
              {others.map((t) => {
                const on = pick?.id === t.id;
                const changes = tradeChanges(t.point);
                return (
                  <li key={t.id} data-on={on ? "" : undefined}>
                    <button type="button" class="wi-trade-row" aria-pressed={on} onClick={() => (tradePick.value = on ? null : t.id)}>
                      <span class="wi-trade-letter" aria-hidden="true">
                        {t.letter}
                      </span>
                      <span class="visually-hidden">Week {t.letter}: </span>
                      <span class="wi-trade-changes">
                        {changes.length === 0 ? <span class="c-2">The same on all four</span> : null}
                        {changes.map((ch) => (
                          <span key={ch.kind} data-way={ch.way}>
                            <span class="c-2">{ch.label}</span> <span class="num w-600">{ch.value}</span>
                          </span>
                        ))}
                      </span>
                      <span class="wi-trade-cost t-11 c-3 num">{tradeCost(t.point)}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
          {pick ? (
            <section class="wi-trade-open" aria-label={`Week ${pick.letter}, block by block`}>
              <h3 class="wi-result-title">Week {pick.letter}, block by block</h3>
              <EditTable rows={editRows(pick.point.edits, p.blocks, pick.point.blocks)} />
              <div class="wi-result-actions">
                <Button icon="check" onClick={() => take(pick.point.blocks, `Week ${pick.letter} is now the plan.`)}>
                  Use this week
                </Button>
                <Button variant="ghost" onClick={clearAsked}>
                  Put it away
                </Button>
                <span class="t-12 c-3">{OUTLINE_NOTE}</span>
              </div>
            </section>
          ) : (
            <div class="wi-result-actions">
              <Button variant="ghost" onClick={clearAsked}>
                Put it away
              </Button>
              <span class="t-12 c-3">Choose a week, on the chart or in the list, to see what it would move.</span>
            </div>
          )}
          <details class="wi-more">
            <summary>How these weeks were found</summary>
            <ul class="wi-lines">
              {f.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </div>
  );
}

const W = 340;
const H = 264;
const PAD = { left: 54, right: 18, top: 16, bottom: 44 };

/** Places weeks that fall on the same spot side by side, so none hides another. */
function dodge(points: readonly { x: number; y: number }[]): number[] {
  const seen = new Map<string, number>();
  return points.map((p) => {
    const key = `${Math.round(p.x)}:${Math.round(p.y)}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n;
  });
}

function TradeChart(props: { points: TradePoint[]; cloud: PlanFrontierPoint[]; x: PriorityKind; y: PriorityKind; pick: string | null; onPick(id: string): void }) {
  const { points, cloud, x, y } = props;
  const every = [...points.map((t) => t.point), ...cloud];
  const xs = axisScale(every.map((w) => w.change[x]));
  const ys = axisScale(every.map((w) => w.change[y]));
  const px = (v: number) => PAD.left + ((v - xs.min) / (xs.max - xs.min)) * (W - PAD.left - PAD.right);
  const py = (v: number) => H - PAD.bottom - ((v - ys.min) / (ys.max - ys.min)) * (H - PAD.top - PAD.bottom);
  const at = points.map((t) => ({ x: px(t.point.change[x]), y: py(t.point.change[y]) }));
  const shift = dodge(at);
  const midY = (PAD.top + H - PAD.bottom) / 2;
  return (
    <svg class="wi-trade-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${measureOf(y).axis} against ${measureOf(x).axis}, each as a change from the plan as it is, for ${points.length - 1} other weeks. The list beside the chart says each week in words.`}>
      {xs.ticks.map((t) => (
        <g key={`x${t}`}>
          <line class={t === 0 ? "wi-trade-zero" : "wi-trade-grid"} x1={px(t)} x2={px(t)} y1={PAD.top} y2={H - PAD.bottom} />
          <text class="wi-trade-tick" x={px(t)} y={H - PAD.bottom + 15} text-anchor="middle">
            {tickWords(t)}
          </text>
        </g>
      ))}
      {ys.ticks.map((t) => (
        <g key={`y${t}`}>
          <line class={t === 0 ? "wi-trade-zero" : "wi-trade-grid"} x1={PAD.left} x2={W - PAD.right} y1={py(t)} y2={py(t)} />
          <text class="wi-trade-tick" x={PAD.left - 7} y={py(t) + 3.5} text-anchor="end">
            {tickWords(t)}
          </text>
        </g>
      ))}
      <text class="wi-trade-axis" x={(PAD.left + W - PAD.right) / 2} y={H - 8} text-anchor="middle">
        {measureOf(x).axis}
      </text>
      <text class="wi-trade-axis" x={12} y={midY} text-anchor="middle" transform={`rotate(-90 12 ${midY})`}>
        {measureOf(y).axis}
      </text>
      {cloud.map((w) => (
        <circle key={w.id} class="wi-trade-cloud" cx={px(w.change[x])} cy={py(w.change[y])} r={2} />
      ))}
      {/* The week on show is drawn last, so no other dot covers it. */}
      {points
        .map((t, i) => ({ t, i }))
        .sort((a, b) => Number(a.t.id === props.pick) - Number(b.t.id === props.pick))
        .map(({ t, i }) => {
          const cx = at[i]!.x + shift[i]! * 15;
          const cy = at[i]!.y;
          if (t.current) return <circle key={t.id} class="wi-trade-now" cx={cx} cy={cy} r={6.5} data-tip={tradeLine(t)} />;
          return (
            <g key={t.id} class="wi-trade-dot" data-on={props.pick === t.id ? "" : undefined} data-tip={tradeLine(t)} onClick={() => props.onPick(t.id)}>
              <circle cx={cx} cy={cy} r={10.5} />
              <text x={cx} y={cy + 3.6} text-anchor="middle">
                {t.letter}
              </text>
            </g>
          );
        })}
    </svg>
  );
}
