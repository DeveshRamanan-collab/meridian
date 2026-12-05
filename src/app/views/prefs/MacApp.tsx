/**
 * The offer to install Meridian as a Mac app (PLAN.md 14, "Install"), shared by Settings and
 * the first-run setup. It shows only outside the app's own window: a button where Claude can
 * install the app from this page, a sentence where the app is already on this Mac, and one
 * line where this window cannot install it. The state is in `src/app/mac-app.ts` and the
 * words are in `mac-rules.ts`. Inside the app's own window, Settings also has the row about the
 * quick check-in's global key (`QuickLogKey`), the menu bar item's row (`MenuBarRow`) and the
 * reminders' rows (`ReminderRows`): notifications, the Sunday export reminder, check-in prompts
 * and dose reminders. Their state is in `src/app/menu-bar.ts` and `src/app/reminders.ts`.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Button, Switch } from "@/ui/kit";
import { installMeridian, installRun, installShown, installWanted, macApp, quickKey, quickKeyRun, turnOnQuickLogKey } from "../../mac-app";
import { menuBar, menuBarRun, pressMenuBar } from "../../menu-bar";
import { checkInWindows, doseReminders, doseRun, notices, noticesRun, setCheckInWindows, setSundayReminder, showsReminders, sundayReminder, turnDoseReminders, turnOnNotices } from "../../reminders";
import { MAC_APP_LINE, SUNDAY_WORDS, checkInIds, checkInValue, checkInWords, doseWords, installWords, menuBarWords, noticeWords, quickKeyWords, showsMacAppLine, type InstallWords } from "./mac-rules";

/** The line under a row that says what became of the last press. */
function Result(props: { result: InstallWords["result"] }) {
  const r = props.result;
  if (!r) return null;
  return (
    <p class={"pf-mac-result t-12" + (r.tone === "bad" ? " pf-problem" : r.tone === "good" ? "" : " c-3")} role={r.tone === "bad" ? "alert" : "status"}>
      {r.text}
    </p>
  );
}

export function MacAppOffer() {
  const app = macApp.value;
  const words = installWords(app, installRun.value);
  const block = useRef<HTMLDivElement>(null);
  // "Install Meridian for Mac" in search goes to Settings and asks for this row by name.
  const wanted = installWanted.value;
  useEffect(() => {
    if (!wanted || !block.current) return;
    // After the new screen has taken focus and gone to its top, and the search box has closed.
    const timer = setTimeout(() => {
      const row = block.current?.querySelector<HTMLElement>(".pf-row");
      row?.scrollIntoView({ block: "center" });
      block.current?.querySelector<HTMLElement>(".pf-mac-install")?.focus({ preventScroll: true });
      installShown();
    }, 160);
    return () => clearTimeout(timer);
  }, [wanted, words !== null]);
  if (!words) return showsMacAppLine(app) ? <p class="pf-fineprint pf-mac-line t-12 c-3 prose">{MAC_APP_LINE}</p> : null;
  return (
    <div class="pf-mac" id="pf-mac" ref={block}>
      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">{words.title}</p>
          <p class="t-12 c-3">{words.note}</p>
        </div>
        {words.button ? (
          <div class="pf-row-control">
            {/* Claude takes the request only from a click, so nothing is awaited between the press and the request. */}
            <Button variant="primary" size="sm" icon="arrowDown" class="pf-mac-install" disabled={words.waiting} onClick={installMeridian}>
              {words.button}
            </Button>
          </div>
        ) : null}
      </div>
      <Result result={words.result} />
    </div>
  );
}

/**
 * Whether Option-Shift-L opens the quick check-in from any app, in the app's own window only,
 * with the one press that can change it: allow shortcuts, open Meridian's permissions, or try
 * the key again.
 */
export function QuickLogKey() {
  const words = quickKeyWords(quickKey.value, quickKeyRun.value);
  if (!words) return null;
  return (
    <div class="pf-mac" id="pf-quick-key">
      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">{words.title}</p>
          <p class="t-12 c-3">{words.note}</p>
        </div>
        {words.button ? (
          <div class="pf-row-control">
            {/* Claude asks only from a click, so the request is made in the same step as the press. */}
            <Button size="sm" disabled={words.waiting} onClick={turnOnQuickLogKey}>
              {words.button}
            </Button>
          </div>
        ) : null}
      </div>
      <Result result={words.result} />
    </div>
  );
}

/** A row with one press, as `QuickLogKey` has: the words, the button when there is something to press, and what became of the last press. */
function PressRow(props: { id: string; words: InstallWords | null; press(): void }) {
  const words = props.words;
  if (!words) return null;
  return (
    <div class="pf-mac" id={props.id}>
      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">{words.title}</p>
          <p class="t-12 c-3">{words.note}</p>
        </div>
        {words.button ? (
          <div class="pf-row-control">
            {/* Claude asks only from a click, so the request is made in the same step as the press. */}
            <Button size="sm" disabled={words.waiting} onClick={props.press}>
              {words.button}
            </Button>
          </div>
        ) : null}
      </div>
      <Result result={words.result} />
    </div>
  );
}

/**
 * Whether Meridian has an item in the menu bar, in the app's own window only, with the one press
 * that changes it: show it (asking first), hide it, open Meridian's permissions, or try again.
 */
export function MenuBarRow() {
  return <PressRow id="pf-menu-bar" words={menuBarWords(menuBar.value, menuBarRun.value)} press={pressMenuBar} />;
}

/** A row whose control is a switch or a select, laid out as the rows above, with what became of the last change under it. */
function ChoiceRow(props: { id: string; title: string; note: string; result?: InstallWords["result"]; children: ComponentChildren }) {
  return (
    <div class="pf-mac" id={props.id}>
      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">{props.title}</p>
          <p class="t-12 c-3">{props.note}</p>
        </div>
        <div class="pf-row-control">{props.children}</div>
      </div>
      <Result result={props.result ?? null} />
    </div>
  );
}

/**
 * The reminders, in the app's own window only (PLAN.md 8 step 1, 14, 23.2): notifications, which
 * carry them, with the one press that asks for them; the Sunday export reminder (on unless turned
 * off); the windows a check-in prompt comes in (none unless chosen); and dose reminders (off
 * unless turned on, and only with notifications, which turning them on asks for). The choices
 * are kept on this Mac.
 */
export function ReminderRows() {
  if (!showsReminders.value) return null;
  const prompts = checkInWords();
  const doses = doseWords(notices.value, doseReminders.value, doseRun.value);
  return (
    <>
      <PressRow id="pf-notices" words={noticeWords(notices.value, noticesRun.value)} press={turnOnNotices} />
      <ChoiceRow id="pf-sunday" title={SUNDAY_WORDS.title} note={SUNDAY_WORDS.note}>
        <Switch checked={sundayReminder.value} onChange={setSundayReminder} label={SUNDAY_WORDS.title} />
      </ChoiceRow>
      <ChoiceRow id="pf-check-ins" title={prompts.title} note={prompts.note}>
        <label class="pf-select">
          <span class="visually-hidden">{prompts.title}</span>
          <select value={checkInValue(checkInWindows.value)} onChange={(e) => setCheckInWindows(checkInIds((e.target as HTMLSelectElement).value))}>
            {prompts.choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      </ChoiceRow>
      {doses ? (
        <ChoiceRow id="pf-doses" title={doses.title} note={doses.note} result={doses.result}>
          {/* They come only as notifications: turning them on asks for those in the same click. */}
          <Switch checked={doseReminders.value} onChange={turnDoseReminders} label={doses.title} disabled={doses.waiting} />
        </ChoiceRow>
      ) : null}
    </>
  );
}
