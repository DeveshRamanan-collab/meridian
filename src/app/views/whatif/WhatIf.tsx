/**
 * What if? (PLAN.md 10.5 and 21): next week as a calendar of blocks to move, with three answers
 * to every edit kept apart: arithmetic that is exact, history that was observed, and a forecast
 * only where one has earned its place.
 *
 * The plan is the person's own. Nothing on this screen is worked out here: the usual week, the
 * sums, the similar nights and the forecasts are the planner's.
 */
import { useEffect } from "preact/hooks";
import type { PlanBlock, ScenarioSummary } from "@/contracts";
import { planDuration } from "@/planner/time";
import { formatInstant, formatWeek } from "@/ui/format";
import { Button, Chip, EmptyState, Icon, IconButton, Skeleton, Switch, toneStyle, type Tone } from "@/ui/kit";
import { core, useResource } from "../../core";
import { useHotkeys } from "../../hotkeys";
import { overlayOpen } from "../../overlays";
import { go } from "../../routes";
import { displayZone } from "../../selection";
import { Answers } from "./Answers";
import { Calendar } from "./Calendar";
import { Change } from "./Change";
import { BUFFER_MAX, DAY_MIN, KINDS, LABEL_MAX, STEP, TITLE_MAX, baseWords, blockTitle, bufferOf, defaultTitle, kindOf, leftOutWords, looksLikeWrongZone, markedWeeks, neighbour, spanWords } from "./plan-rules";
import {
  addBlock,
  archiveScenario,
  armedKind,
  canRedo,
  canUndo,
  cancelDrag,
  choose,
  chosen,
  copyPlan,
  dirty,
  drag,
  duplicateBlock,
  includeMarked,
  liveBlocks,
  nudge,
  openScenario,
  plan,
  planBusy,
  planTrouble,
  redo,
  removeBlock,
  renameBlock,
  saveScenario,
  setBuffer,
  setIncludeMarked,
  setTitle,
  startPlan,
  stepPlanWeek,
  toggleLock,
  undo,
  usual,
} from "./plan-state";
import "./whatif.css";

const text = (e: Event) => (e.currentTarget as HTMLInputElement).value;

export function WhatIf() {
  const c = core.value;
  const p = plan.value;
  const busy = planBusy.value;
  const trouble = planTrouble.value;
  const emptyUsual = p?.base === "usual" && usual.value?.fromWeeks.length === 0;

  // The screen opens on next week, laid out as the usual week.
  useEffect(() => {
    if (c && !plan.peek() && !planBusy.peek()) void startPlan("usual");
  }, [c]);

  const picked = () => chosen.peek();
  const free = () => !overlayOpen();
  const withBlock = () => free() && picked() !== null && drag.peek() === null;
  useHotkeys(() => [
    { combo: "ArrowUp", label: "Move the chosen block 15 minutes earlier", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "move", -STEP) },
    { combo: "ArrowDown", label: "Move the chosen block 15 minutes later", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "move", STEP) },
    { combo: "ArrowLeft", label: "Move the chosen block a day earlier", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "move", -DAY_MIN) },
    { combo: "ArrowRight", label: "Move the chosen block a day later", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "move", DAY_MIN) },
    { combo: "shift+ArrowUp", label: "End the chosen block 15 minutes earlier", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "end", -STEP) },
    { combo: "shift+ArrowDown", label: "End the chosen block 15 minutes later", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "end", STEP) },
    { combo: "alt+ArrowUp", label: "Start the chosen block 15 minutes earlier", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "start", -STEP) },
    { combo: "alt+ArrowDown", label: "Start the chosen block 15 minutes later", group: "Tools", when: withBlock, run: () => void nudge(picked()!, "start", STEP) },
    { combo: "l", label: "Lock or unlock the chosen block", group: "Tools", when: withBlock, run: () => toggleLock(picked()!) },
    { combo: "d", label: "Copy the chosen block to the next day", group: "Tools", when: withBlock, run: () => void duplicateBlock(picked()!) },
    { combo: ["Backspace", "Delete"], label: "Remove the chosen block", group: "Tools", when: withBlock, run: () => removeBlock(picked()!) },
    { combo: "j", label: "Choose the next block", group: "Tools", when: () => free() && !!plan.peek(), run: () => choose(neighbour(plan.peek()!.blocks, picked(), 1)?.id ?? null) },
    { combo: "k", label: "Choose the block before", group: "Tools", when: () => free() && !!plan.peek(), run: () => choose(neighbour(plan.peek()!.blocks, picked(), -1)?.id ?? null) },
    { combo: "Escape", label: "Put a dragged block back, or let go of the chosen block", group: "Tools", when: () => free() && (drag.peek() !== null || picked() !== null), run: () => void (cancelDrag() || choose(null)) },
    { combo: "mod+z", label: "Undo the last change to the plan", group: "Tools", when: () => free() && canUndo.peek(), run: () => void undo() },
    { combo: "mod+shift+z", label: "Redo", group: "Tools", when: () => free() && canRedo.peek(), run: () => void redo() },
    { combo: "[", label: "Plan the week before", group: "Time", when: () => free() && !!plan.peek(), run: () => stepPlanWeek(-1) },
    { combo: "]", label: "Plan the week after", group: "Time", when: () => free() && !!plan.peek(), run: () => stepPlanWeek(1) },
    { combo: "mod+s", label: "Save the plan as a scenario", group: "Tools", when: () => free() && !!plan.peek(), run: () => void saveScenario() },
  ]);

  return (
    <div class="wi">
      <header class="wi-hero">
        <div>
          <p class="eyebrow">What if?</p>
          <h1 class="wi-title">Try a week before you live it</h1>
          <p class="t-13 c-2 prose">Move the blocks of next week. The sums are exact and follow your hand; the nights you have already recorded that were most like the plan are listed with what followed them; and a forecast appears only where one has earned its place.</p>
        </div>
      </header>

      {trouble ? (
        <p class="wi-trouble t-13" role="alert">
          <Icon name="warning" size={16} />
          <span>{trouble}</span>
        </p>
      ) : null}

      {!p ? (
        trouble ? (
          <EmptyState title="No plan on screen" icon="whatif" action={<Button onClick={() => void startPlan("empty")}>Start from an empty week</Button>}>
            Your usual week could not be read, so there is nothing to start from. An empty week still adds up exactly.
          </EmptyState>
        ) : (
          <div class="wi-loading" aria-busy="true">
            <Skeleton shape="block" height={420} label="Laying out your usual week" />
          </div>
        )
      ) : (
        <div class="wi-body">
          <div class="wi-main">
            <Toolbar />
            <AddRow />
            {emptyUsual ? <StartedFrom notice /> : null}
            <Inspector />
            <Calendar />
            {emptyUsual ? null : <StartedFrom />}
            <Change />
            <Scenarios />
          </div>
          <Answers />
        </div>
      )}
      {busy === "starting" && p ? <span class="visually-hidden" role="status">Reading your usual week</span> : null}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── the plan's own controls

function Toolbar() {
  const p = plan.value!;
  const busy = planBusy.value;
  const changed = dirty.value;
  const savedOnce = p.id !== null;
  return (
    <div class="wi-toolbar">
      <div class="wi-week" role="group" aria-label="The week being planned">
        <span class="eyebrow">Planning</span>
        <IconButton icon="chevronLeft" label="Plan the week before" keys="[" onClick={() => stepPlanWeek(-1)} />
        <p class="wi-week-name num" aria-live="polite">
          {formatWeek(p.week, { dates: true })}
        </p>
        <IconButton icon="chevronRight" label="Plan the week after" keys="]" onClick={() => stepPlanWeek(1)} />
      </div>

      <label class="wi-name">
        <span class="visually-hidden">Name of this plan</span>
        <input type="text" class="wi-input" value={p.title} maxLength={TITLE_MAX} placeholder={defaultTitle(p.week)} autocomplete="off" spellcheck={false} onInput={(e) => setTitle(text(e))} />
      </label>

      <div class="wi-actions">
        <IconButton icon="undo" label="Undo" keys="⌘Z" disabled={!canUndo.value} onClick={() => void undo()} />
        <IconButton icon="undo" class="wi-redo" label="Redo" keys="⇧⌘Z" disabled={!canRedo.value} onClick={() => void redo()} />
        <span class="wi-saved t-12 c-3" role="status">
          {busy === "saving" ? "Saving" : savedOnce ? (changed ? "Changes not saved" : "Saved") : "Not saved yet"}
        </span>
        <Button variant="primary" icon="bookmark" keys="⌘S" disabled={busy !== null || (savedOnce && !changed)} onClick={() => void saveScenario()}>
          {savedOnce ? "Save changes" : "Save scenario"}
        </Button>
      </div>
    </div>
  );
}

function AddRow() {
  const armed = armedKind.value;
  const near = chosen.value ? plan.value?.blocks.find((b) => b.id === chosen.value) : undefined;
  const day = near ? Math.min(Math.max(Math.floor(near.start / DAY_MIN), 0), 6) : 0;
  const dayName = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][day]!;
  return (
    <div class="wi-add" role="group" aria-label="Add a block">
      <span class="t-12 c-3">Add</span>
      {KINDS.map((k) => (
        <Chip key={k.kind} tone={k.tone as Tone} onClick={() => void addBlock(k.kind)} tip={`Add ${k.label.toLowerCase()} on ${dayName}${k.locked ? ", locked" : ""}${armed === k.kind ? ". A double-click on an empty time adds one there." : ""}`}>
          {k.label}
        </Chip>
      ))}
      <Button class="wi-add-find" size="sm" variant="ghost" icon="target" onClick={showFind} data-tip="Ask the planner for the smallest change that reaches a goal, where the time for something new would come from, or the weeks that trade one thing for another">
        Find a change
      </Button>
    </div>
  );
}

/** Brings the card under the calendar into view, with the keyboard on its first choice. */
function showFind(): void {
  const card = document.querySelector<HTMLElement>(".wi-find");
  if (!card) return;
  card.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true });
}

/** The chosen block's own controls, in a row that keeps its height so the calendar never jumps. */
function Inspector() {
  const id = chosen.value;
  // While a block is dragged the row follows it.
  const b: PlanBlock | undefined = id ? liveBlocks.value.find((x) => x.id === id) : undefined;
  if (!b) {
    return (
      <div class="wi-inspector" data-empty="">
        <p class="t-12 c-3">Drag a block to move it, or its top or bottom edge to change when it starts or ends. Hold ⌥ while dragging to place a copy. With the keyboard, Tab reaches each block and the arrow keys move the chosen one.</p>
      </div>
    );
  }
  const kind = kindOf(b.kind);
  const number = (side: "before" | "after", value: number | undefined) => (
    <label class="wi-buffer-field" data-tip={side === "before" ? "Time this block needs before it starts: travel, changing" : "Time this block needs after it ends: a shower, the trip back"}>
      <span class="t-11 c-3">{side === "before" ? "Before" : "After"}</span>
      <input type="number" class="wi-input num" inputMode="numeric" min={0} max={BUFFER_MAX} step={5} value={value ?? 0} aria-label={`Minutes needed ${side} ${blockTitle(b)}`} onInput={(e) => setBuffer(b.id, side, bufferOf(text(e)))} />
      <span class="t-11 c-3">min</span>
    </label>
  );
  return (
    <div class="wi-inspector" role="group" aria-label={`${blockTitle(b)}: the chosen block`}>
      <span class="wi-kind-dot" style={toneStyle(kind.tone as Tone)} role="img" aria-label={kind.label} data-tip={kind.label} />
      <label class="wi-label-field">
        <span class="visually-hidden">Your name for this block</span>
        <input type="text" class="wi-input" value={b.label ?? ""} maxLength={LABEL_MAX} placeholder={`Name this ${kind.label.toLowerCase()}`} autocomplete="off" onInput={(e) => renameBlock(b.id, text(e))} />
      </label>
      <p class="wi-span t-12 num" aria-live="polite">
        {spanWords(b)} <span class="c-3">· {planDuration(b.end - b.start)}</span>
      </p>
      {number("before", b.bufferBefore)}
      {number("after", b.bufferAfter)}
      <span class="wi-lock" data-tip="A locked block stays where it is: it cannot be dragged, and nothing that suggests changes will move it">
        <Switch checked={b.locked} label={`Lock ${blockTitle(b)}`} onChange={() => toggleLock(b.id)} />
        <span class="t-12">Locked</span>
      </span>
      <IconButton size="sm" icon="copy" label={`Copy ${blockTitle(b)} to the next day`} tip="Copy to the next day" keys="D" onClick={() => void duplicateBlock(b.id)} />
      <IconButton size="sm" icon="trash" label={`Remove ${blockTitle(b)}`} tip="Remove this block" keys="⌫" onClick={() => removeBlock(b.id)} />
    </div>
  );
}

/** Where the plan started, and the two ways to start again. */
/** Where the plan started. An empty usual week is said above the calendar, as a notice, since the calendar is then empty too. */
function StartedFrom(props: { notice?: boolean }) {
  const p = plan.value!;
  const u = usual.value;
  const busy = planBusy.value;
  const fromUsual = p.base === "usual" && u !== null;
  const drawn = fromUsual ? u.fromWeeks.length : 0;
  const leftOut = fromUsual ? leftOutWords(u.excluded) : null;
  const marked = fromUsual ? markedWeeks(u.excluded) : 0;
  const including = includeMarked.value;
  return (
    <div class="wi-started" data-notice={props.notice ? "" : undefined} role={props.notice ? "note" : undefined}>
      <p class={props.notice ? "t-13 c-1" : "t-12 c-2"}>
        {fromUsual && drawn === 0
          ? "Your usual week is empty: no comparable week was found in the 26 weeks before your last import."
          : `Started from ${baseWords(p.base)}${drawn > 0 ? `: typical bedtimes, wake times and workouts by weekday, from your last ${drawn} comparable ${drawn === 1 ? "week" : "weeks"}` : ""}.`}
        {leftOut ? ` ${leftOut}` : ""}
        {fromUsual && including ? " Weeks with travel or an exam tag are counted." : ""}
        {fromUsual && looksLikeWrongZone(u) ? " Days recorded outside your time zone count as travel, so if every week is left out, check the time zone in Settings." : ""}
        {p.baseBlocks.length > 0 ? " Outlined shapes on the calendar show where a block was." : ""}
      </p>
      <div class="wi-started-actions">
        {fromUsual && (marked > 0 || including) ? (
          <Button
            size="sm"
            variant={drawn === 0 ? "secondary" : "ghost"}
            disabled={busy !== null}
            onClick={() => void setIncludeMarked(!including)}
            data-tip={including ? "Draw your usual week only from weeks with no travel day and no exam tag" : "Draw your usual week from those weeks too. The plan on screen starts again; undo brings it back"}
          >
            {including ? "Leave out travel and exam weeks" : "Count travel and exam weeks"}
          </Button>
        ) : null}
        {fromUsual && looksLikeWrongZone(u) ? (
          <Button size="sm" variant="ghost" icon="prefs" onClick={() => go("prefs")}>
            Time zone in Settings
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" icon="refresh" disabled={busy !== null} onClick={() => void startPlan("usual")}>
          Start again from the usual week
        </Button>
        {props.notice ? null : (
          <>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void startPlan("empty")}>
              Empty week
            </Button>
            <Button size="sm" variant="ghost" icon="copy" disabled={busy !== null} onClick={copyPlan} data-tip="Keep this plan as it is and try an alternative as a new scenario">
              Make a copy
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Scenarios() {
  const c = core.value;
  const p = plan.value!;
  const zone = displayZone.value;
  const busy = planBusy.value;
  const list = useResource<ScenarioSummary[]>(c ? "plan-scenarios" : null, () => c!.planner.scenarios());
  const rows = list.data ?? [];
  return (
    <section class="wi-scenarios" aria-label="Saved scenarios">
      <header>
        <p class="eyebrow">Saved scenarios</p>
        <p class="t-12 c-3" role="status">
          {list.data ? (rows.length === 0 ? "None yet" : `${rows.length} in this vault`) : ""}
        </p>
      </header>
      {list.error ? (
        <p class="t-12 c-2" role="alert">
          The saved scenarios could not be listed. {list.error.message}
        </p>
      ) : rows.length === 0 ? (
        <p class="t-12 c-3">Saving keeps this plan in your vault as a scenario you can open again, change, or copy to try an alternative.</p>
      ) : (
        <ul class="wi-scenario-list">
          {rows.map((s) => {
            const open = p.id === s.id;
            return (
              <li key={s.id} data-open={open ? "" : undefined}>
                <div class="wi-scenario-text">
                  <p class="t-13 w-600 truncate">{s.title}</p>
                  <p class="t-11 c-3 num">
                    {formatWeek(s.week, { dates: true })} · {s.blocks} {s.blocks === 1 ? "block" : "blocks"} · changed {formatInstant(s.updatedAt, zone)}
                  </p>
                </div>
                {open ? (
                  <span class="t-12 c-2">On screen</span>
                ) : (
                  <Button size="sm" disabled={busy !== null} onClick={() => void openScenario(s.id)} aria-label={`Open ${s.title}`}>
                    Open
                  </Button>
                )}
                <IconButton size="sm" icon="archive" label={`Archive ${s.title}`} tip="Take this scenario off the list. Its file stays in the vault." disabled={busy !== null} onClick={() => void archiveScenario(s.id, s.title)} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
