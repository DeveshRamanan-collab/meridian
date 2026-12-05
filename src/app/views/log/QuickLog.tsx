/**
 * The quick log (PLAN.md 10.9 and 23.2): a small floating panel for one check-in about this
 * moment, opened with N from any screen. A number key picks the rating, Return saves, and
 * the panel closes with a short pulse. It floats over the screen without covering it, so
 * what you were looking at stays in view.
 *
 * In the installed app, Option-Shift-L opens the same panel from any app: `src/app/mac-app.ts`
 * registers the key and brings the window forward. The panel is this window's; a panel of its
 * own over other apps would need the overlay permission and is not built.
 */
import { Button, Chip, IconButton, Keys } from "@/ui/kit";
import { core } from "../../core";
import { go, route } from "../../routes";
import { quickLogOpen } from "../../ui";
import { QuickDoses } from "../meds/QuickDoses";
import { RatingRow } from "./RatingRow";
import { RATING_MAX, SCALES, TEXT_MAX, scaleOf } from "./log-rules";
import { chooseQuickScale, clearQuick, cycleQuickScale, pickQuick, problem, quickDone, quickNote, quickScale, quickValue, saveQuick, saving } from "./log-state";
import "./log.css";

/** How long the confirmation shows before the panel closes (PLAN.md 10.9: under 150 ms). */
const PULSE_MS = 140;

let layerEl: HTMLDivElement | null = null;
let panelEl: HTMLDivElement | null = null;
/** What had the keyboard before the panel took it, to hand it back. */
let cameFrom: HTMLElement | null = null;

/**
 * Opens an empty panel and gives it the keyboard at once, before the next frame draws it.
 * The key after N is usually the rating, and the same digits are the app's "go to" keys, so
 * the panel cannot wait a frame for the keyboard.
 */
export function openQuickLog(): void {
  if (quickLogOpen.peek()) {
    panelEl?.focus({ preventScroll: true });
    return;
  }
  clearQuick();
  cameFrom = typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
  quickLogOpen.value = true;
  if (layerEl && panelEl) {
    layerEl.inert = false;
    layerEl.dataset.open = "1";
    panelEl.focus({ preventScroll: true });
  }
}

export function closeQuickLog(): void {
  if (!quickLogOpen.peek()) return;
  quickLogOpen.value = false;
  const back = cameFrom;
  cameFrom = null;
  // Hand the keyboard back only if the panel still has it: a click elsewhere has already moved it.
  if (back?.isConnected && panelEl?.contains(document.activeElement)) back.focus({ preventScroll: true });
}

async function save(): Promise<void> {
  const value = quickValue.peek();
  if (value === null) {
    problem.value = `Pick a number from 0 to ${RATING_MAX} first.`;
    return;
  }
  const entry = await saveQuick(value, quickNote.peek());
  if (!entry) return;
  quickDone.value = true;
  setTimeout(closeQuickLog, PULSE_MS);
}

function onKey(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeQuickLog();
    return;
  }
  // A key the panel uses goes no further: the same digits are the app's "go to" keys.
  const mine = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  if (e.key === "Enter" && !e.shiftKey) {
    // Return on a button presses that button; anywhere else it saves.
    if ((e.target as HTMLElement).closest("button:not([role=radio])")) return;
    mine();
    void save();
    return;
  }
  // In the words field every other key is typing.
  if ((e.target as HTMLElement).tagName === "INPUT" || e.metaKey || e.ctrlKey || e.altKey) return;
  const value = quickValue.peek();
  if (/^[0-9]$/.test(e.key)) {
    mine();
    pickQuick(Number(e.key));
  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    mine();
    cycleQuickScale(e.key === "ArrowDown" ? 1 : -1);
  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    // From anywhere in the panel but the number row, which moves by itself: one up or one down, so 10 has a key too.
    mine();
    pickQuick(e.key === "ArrowRight" ? (value ?? -1) + 1 : (value ?? 1) - 1);
  }
}

export function QuickLog() {
  const open = quickLogOpen.value;
  const scale = scaleOf(quickScale.value) ?? SCALES[0]!;
  const value = quickValue.value;
  const done = quickDone.value;
  const busy = saving.value;
  const ready = !!core.value;
  const why = open ? problem.value : null;

  return (
    <div class="quicklog-layer" ref={(el) => void (layerEl = el)} data-open={open ? "1" : "0"} inert={!open}>
      <div ref={(el) => void (panelEl = el)} class="quicklog surface-float" role="dialog" aria-label="Quick check-in" tabIndex={-1} data-done={done ? "1" : undefined} onKeyDown={onKey}>
        <div class="quicklog-head">
          <div>
            <p class="eyebrow">Quick check-in · now</p>
            <h2 class="t-15 w-600">{scale.ask}</h2>
          </div>
          <IconButton icon="close" size="sm" label="Close" keys="Esc" onClick={closeQuickLog} />
        </div>

        <div class="lg-chips" role="group" aria-label="What to rate">
          {SCALES.map((s) => (
            <Chip
              key={s.key}
              tone="mind"
              dot={false}
              selected={s.key === scale.key}
              onClick={() => {
                chooseQuickScale(s.key);
                quickValue.value = null;
              }}
            >
              {s.label}
            </Chip>
          ))}
        </div>

        <RatingRow large scale={scale} value={value} disabled={busy || done} onChange={pickQuick} />

        <input type="text" class="lg-input" value={quickNote.value} maxLength={TEXT_MAX} placeholder="A few words (optional)" aria-label="A few words (optional)" onInput={(e) => (quickNote.value = (e.target as HTMLInputElement).value)} />

        <p class="quicklog-problem t-12" role="alert">
          {!ready ? "The vault is still opening." : why}
        </p>

        {open ? (
          <QuickDoses
            onOpenScreen={() => {
              closeQuickLog();
              go("meds");
            }}
          />
        ) : null}

        <footer class="quicklog-foot">
          <p class="t-12 c-3" aria-hidden="true">
            <Keys>0</Keys> to <Keys>9</Keys> or <Keys>← →</Keys> pick · <Keys>↑ ↓</Keys> what to rate
          </p>
          <span class="quicklog-actions">
            {route.value !== "log" ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  closeQuickLog();
                  go("log");
                }}
              >
                Other kinds
              </Button>
            ) : null}
            <Button size="sm" variant="primary" icon="check" keys="↩" disabled={busy || done || !ready} onClick={() => void save()}>
              {done ? "Saved" : "Save"}
            </Button>
          </span>
        </footer>
      </div>
    </div>
  );
}
