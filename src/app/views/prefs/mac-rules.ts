/**
 * Meridian as a Mac app, in words (PLAN.md 14, "Install" and "Window"): what Settings and the
 * first-run setup say about installing it, and the request to quit and reopen; what the menu
 * bar item shows and the reminders say (PLAN.md 8 step 1, 14, 22.5, 23.2). No DOM, no core
 * calls and no platform calls.
 */
import type { CanonicalUnit, IsoWeek, MetricState, TodayAssignment } from "@/contracts";
import { formatClock, formatDuration, formatValue, formatWeek } from "@/ui/format";
import { utcToLocal } from "@/util/tz";
import type { InstallRun, MacApp, QuickKey, QuickKeyRun } from "../../mac-app";
import type { MenuBar, MenuBarRun } from "../../menu-bar";
import type { DoseRun, Notices, NoticesRun } from "../../reminders";
import { scaleOf } from "../log/log-rules";

export interface InstallWords {
  title: string;
  note: string;
  /** What the button says, or null where there is nothing to press. */
  button: string | null;
  /** True while the button waits for the person's answer to Claude's own question. */
  waiting: boolean;
  /** What became of the last press. */
  result: { text: string; tone: "plain" | "good" | "bad" } | null;
}

/** PLAN.md 14's line for a window that cannot install the app. */
export const MAC_APP_LINE = "Meridian works best as a Mac app, which you can install from the Claude desktop app.";

const FROM_CLAUDE = "In the Claude desktop app, open this page and choose Install as app.";

/**
 * The row about the Mac app, or null where there is none: inside the app's own window, and
 * where this page cannot install it (then `MAC_APP_LINE` is shown by itself).
 */
export function installWords(app: MacApp, run: InstallRun): InstallWords | null {
  if (app.kind !== "page" || app.install === "unavailable") return null;
  if (app.install === "installed") {
    return {
      title: "Meridian for Mac",
      note: "Meridian is installed on this Mac. Open it from the Dock or from Launchpad. The app keeps its own vault in a folder on this Mac, apart from what this window holds.",
      button: null,
      waiting: false,
      result: null,
    };
  }
  const result: InstallWords["result"] =
    run === "installed"
      ? { text: "Claude is installing Meridian and says so itself if that fails. Open the app from the Dock or from Launchpad. What you imported in this window is not moved there, so import your export again in the app.", tone: "good" }
      : run === "cancelled"
        ? { text: "Nothing was installed.", tone: "plain" }
        : run === "failed"
          ? { text: `The install could not be started. ${FROM_CLAUDE}`, tone: "bad" }
          : run === "unavailable"
            ? { text: `This window cannot install the app. ${FROM_CLAUDE}`, tone: "bad" }
            : null;
  return {
    title: "Meridian for Mac",
    note: "As a Mac app, Meridian keeps your vault in a folder on this Mac, finds new exports in your Downloads folder and backs the vault up. Claude asks you before anything is installed.",
    button: run === "installed" ? null : run === "asking" ? "Waiting for your answer" : "Install Meridian for Mac",
    waiting: run === "asking",
    result,
  };
}

/** Whether the one line about the Mac app is shown instead of the row. */
export function showsMacAppLine(app: MacApp): boolean {
  return app.kind === "page" && app.install === "unavailable";
}

/**
 * The request made once when the window's options were only saved (PLAN.md 14, "Window").
 * `losesData` is true while the vault is held in memory with an import in it, which quitting
 * would drop.
 */
export function reopenWords(losesData: boolean): { title: string; body: string; close: string } {
  const how = "The window gets its own look the next time the app opens. Quit Meridian with Command-Q, then open it again from the Dock.";
  return {
    title: "Quit Meridian and open it again",
    body: losesData ? `${how} What you imported is held in memory and will be gone, so keep the vault on this Mac in Settings first, or import again afterwards.` : how,
    close: "Not now",
  };
}

/** Said wherever the global key does not work, so the person still has a way in. */
const IN_WINDOW = "Inside this window, N opens the quick check-in.";

/**
 * The row about the quick check-in's global key (PLAN.md 13), in the app's own window. Null
 * where there is nothing to say: outside that window, or where the window has no global
 * shortcuts. `run` is what became of the last press of the row's button.
 */
export function quickKeyWords(key: QuickKey, run: QuickKeyRun): InstallWords | null {
  const title = "Quick check-in from any app";
  const waiting = run === "asking";
  const press = (label: string) => (waiting ? "Waiting for your answer" : label);
  switch (key.kind) {
    case "none":
      return null;
    case "on":
      return {
        title,
        note: "Press Option-Shift-L in any app to bring Meridian forward with the quick check-in open.",
        button: null,
        waiting: false,
        result: run === "done" ? { text: "Option-Shift-L now opens the quick check-in from any app.", tone: "good" } : null,
      };
    case "ask":
      return key.denied
        ? {
            title,
            note: `Global shortcuts are turned off for Meridian, so Option-Shift-L does nothing outside this window. You can turn them on in Meridian's permissions. ${IN_WINDOW}`,
            button: press("Open permissions"),
            waiting,
            result: run === "done" ? { text: "Global shortcuts were not turned on.", tone: "plain" } : null,
          }
        : {
            title,
            note: `Once Meridian may use global shortcuts, Option-Shift-L brings it forward with the quick check-in open, from any app. Claude asks you first. ${IN_WINDOW}`,
            button: press("Allow shortcuts"),
            waiting,
            result: null,
          };
    case "taken":
      return {
        title,
        note: `Another app already uses Option-Shift-L, so it does not open the quick check-in. Quit that app or change its shortcut, then try again. ${IN_WINDOW}`,
        button: press("Try again"),
        waiting,
        result: run === "done" ? { text: "Option-Shift-L is still in use by another app.", tone: "bad" } : null,
      };
    case "full":
      return {
        title,
        note: `Meridian is already using as many shortcuts, menus and background tasks as the Claude desktop app allows at once, so Option-Shift-L could not be turned on. Try again in a moment. ${IN_WINDOW}`,
        button: press("Try again"),
        waiting,
        result: null,
      };
    case "failed":
      return {
        title,
        note: `Option-Shift-L could not be turned on. ${IN_WINDOW}`,
        button: press("Try again"),
        waiting,
        result: null,
      };
  }
}

/** Said where a permission can only be turned on again in the app's own dialog. */
const IN_PERMISSIONS = "You can turn it on in Meridian's permissions.";

/** At most `max` characters, with an ellipsis where it was cut. Text from the person stays as written otherwise. */
function cut(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

// ───────────────────────────────────────────────────────────── the menu bar item

/**
 * The numbers in the menu bar item (PLAN.md 14: "HRV 64↑ · Sleep 7.4h"), in this order: the
 * latest week's facts for these columns, as the Body screen and the Week cards read them
 * (`evidence.metricStates`). Their short names are for the title only.
 */
export const MENU_BAR_METRICS = ["hrv.night", "sleep.asleep", "hr.resting"] as const;
const SHORT_NAMES: Record<string, string> = { "hrv.night": "HRV", "sleep.asleep": "Sleep", "hr.resting": "Resting HR" };

/** The title's length limit, as the app takes it. */
export const MENU_BAR_TITLE_MAX = 30;

export interface MenuBarHeadline {
  week: IsoWeek;
  /** In `MENU_BAR_METRICS` order; `unit` is the day column's, null when the core does not list the column. */
  states: (Pick<MetricState, "metric" | "value" | "deviation" | "verdict" | "label"> & { unit: CanonicalUnit | null })[];
}

/** What a pick in the menu does: see `src/app/menu-bar.ts`. Null for a line that is only read. */
export type MenuAct = "export" | "week" | "check_in" | "open" | "import" | "backup";
export type MenuLine = { label: string; act: MenuAct | null } | { separator: true };

export interface MenuBarInput {
  /** The person's own vault's latest week; null for the demo, an empty vault, or while it is read. */
  headline: MenuBarHeadline | null;
  /** Today's condition in each running trial (`experiments.today`). */
  trials: Pick<TodayAssignment, "question" | "label">[];
  /** The Sunday reminder is on and the weekly export has not arrived. */
  exportDue: boolean;
  /** When a check-in prompt came that has not been answered yet, UTC seconds. */
  checkInAsked: number | null;
  zone: string;
  /** Which of the vault's actions this window has now. */
  can: { importLatest: boolean; backUp: boolean };
}

/** "HRV 64↑", "Sleep 7h 24m": a number as the core gave it, with an arrow only when the core called the change meaningful. */
function titlePart(s: MenuBarHeadline["states"][number]): string | null {
  if (s.value === null || !Number.isFinite(s.value) || !s.unit) return null;
  const value = s.unit === "min" ? formatDuration(s.value, { short: true }) : formatValue(s.value, s.unit, { bare: true });
  const arrow = s.verdict && s.deviation ? (s.deviation > 0 ? "↑" : "↓") : "";
  return `${SHORT_NAMES[s.metric] ?? s.metric} ${value}${arrow}`;
}

/**
 * What the menu bar item shows (PLAN.md 8 steps 1 and 9, 14, 22.5): a title of the latest
 * week's numbers (as many as fit in 30 characters), or "⟳ Export due" while the weekly export is
 * due; a menu with the week's three numbers in the core's own words, today's condition in each
 * running trial, then the quick check-in, Open Meridian, and the import and backup this window
 * has. Every number is the core's; labels from the person (a trial's
 * question and conditions) are plain text, cut to fit a menu.
 */
export function menuBarContent(i: MenuBarInput): { title: string; toolTip: string; menu: MenuLine[] } {
  const parts = (i.headline?.states ?? []).map(titlePart).filter((p): p is string => p !== null);
  let numbers = "";
  for (const p of parts) {
    const next = numbers ? `${numbers} · ${p}` : p;
    if (next.length > MENU_BAR_TITLE_MAX) break;
    numbers = next;
  }
  const title = i.exportDue ? "⟳ Export due" : numbers || "Meridian";
  const toolTip = i.exportDue ? "Your weekly Health export is due." : i.headline ? `Your latest week: ${formatWeek(i.headline.week, { dates: true })}` : "";

  const menu: MenuLine[] = [];
  const sep: MenuLine = { separator: true };
  if (i.exportDue) menu.push({ label: "Export due: AirDrop this week's Health export to this Mac", act: "export" }, sep);
  if (i.headline) {
    menu.push({ label: formatWeek(i.headline.week, { dates: true }), act: null });
    for (const s of i.headline.states) menu.push({ label: cut(s.label, 90), act: "week" });
    menu.push(sep);
  }
  if (i.trials.length) {
    const one = i.trials.length === 1;
    menu.push({ label: one ? "Today in your trial" : "Today in your trials", act: null });
    for (const t of i.trials) menu.push({ label: one ? cut(t.label, 90) : `${cut(t.label, 50)} (${cut(t.question, 38)})`, act: "week" });
    menu.push(sep);
  }
  const asked = i.checkInAsked !== null ? utcToLocal(i.zone, i.checkInAsked) : null;
  menu.push({ label: asked ? `Quick check-in, asked at ${formatClock(asked.hour * 60 + asked.minute)}` : "Quick check-in", act: "check_in" });
  menu.push({ label: "Open Meridian", act: "open" });
  if (i.can.importLatest) menu.push({ label: "Import the latest export from Downloads", act: "import" });
  if (i.can.backUp) menu.push({ label: "Back up the vault now", act: "backup" });
  return { title, toolTip, menu };
}

/**
 * The row about Meridian's item in the menu bar (PLAN.md 14), in the app's own window. Null where
 * there is nothing to say: outside that window, or where the window has no menu bar item. `run`
 * is what became of the last press of the row's button.
 */
export function menuBarWords(bar: MenuBar, run: MenuBarRun): InstallWords | null {
  const title = "Meridian in the menu bar";
  const waiting = run === "asking";
  const press = (label: string) => (waiting ? "Waiting for your answer" : label);
  const shows = "your latest week's overnight HRV, sleep and resting heart rate, today's condition when a trial is running, and the quick check-in, import and backup";
  switch (bar.kind) {
    case "none":
      return null;
    case "on":
      return {
        title,
        note: `Meridian's item in the menu bar shows ${shows}. While it is there, closing the window keeps Meridian running, so reminders still come.`,
        button: press("Hide from menu bar"),
        waiting,
        result: run === "done" ? { text: "Meridian is in the menu bar.", tone: "good" } : null,
      };
    case "hidden":
      return {
        title,
        note: `Meridian is not in the menu bar. Its item there shows ${shows}, and keeps Meridian running when the window is closed.`,
        button: press("Show in menu bar"),
        waiting,
        result: null,
      };
    case "ask":
      return bar.denied
        ? {
            title,
            note: `The menu bar item is turned off for Meridian. ${IN_PERMISSIONS}`,
            button: press("Open permissions"),
            waiting,
            result: run === "done" ? { text: "The menu bar item was not turned on.", tone: "plain" } : null,
          }
        : {
            title,
            note: `Meridian can keep an item in the menu bar that shows ${shows}, and keeps running there when the window is closed. Claude asks you first.`,
            button: press("Show in menu bar"),
            waiting,
            result: null,
          };
    case "full":
      return {
        title,
        note: "Meridian is already using as many shortcuts, menus and background tasks as the Claude desktop app allows at once, so its menu bar item could not be shown. Try again in a moment.",
        button: press("Try again"),
        waiting,
        result: null,
      };
    case "failed":
      return {
        title,
        note: "Meridian's menu bar item could not be shown.",
        button: press("Try again"),
        waiting,
        result: null,
      };
  }
}

// ───────────────────────────────────────────────────────────── reminders

/** The Sunday export reminder's words (PLAN.md 8 step 1), the notification as the plan gives it. */
export const EXPORT_REMINDER = "Weekly check-in: on your iPhone, Health › your picture › Export All Health Data, then AirDrop it to this Mac.";

export const SUNDAY_WORDS = {
  title: "Sunday export reminder",
  note: "At 7 pm on Sunday, if no export has arrived since Monday, Meridian reminds you to export from your iPhone and AirDrop it to this Mac, and its menu bar item says an export is due.",
};

/**
 * The row that turns dose reminders on (off unless the person turns them on). They come only as
 * notifications, so the row says what turning them on asks for, and why they stayed off. Null
 * where the window has no notifications.
 */
export function doseWords(n: Notices, on: boolean, run: DoseRun): { title: string; note: string; waiting: boolean; result: InstallWords["result"] } | null {
  if (n.kind === "none") return null;
  const what = "At each time you scheduled for a medicine, Meridian sends a notification with the medicine's name and the time, unless a dose is already recorded. macOS may also show it on the lock screen.";
  const ask = n.kind !== "ask" ? "" : on ? " Notifications are turned off for Meridian, so no dose reminder can come until they are allowed again." : n.denied ? " Notifications are turned off for Meridian, so turning this on opens Meridian's permissions." : " Turning this on asks you to allow notifications first.";
  return {
    title: "Dose reminders",
    note: what + ask,
    waiting: run === "asking",
    result: run === "refused" && !on ? { text: "Dose reminders stay off, because notifications are not allowed.", tone: "plain" } : null,
  };
}

export type CheckInWindowId = "morning" | "afternoon" | "evening";

/** The windows a check-in prompt can come in (PLAN.md 23.2), in minutes after local midnight. One prompt a day in each window chosen. */
export const CHECK_IN_WINDOWS: readonly { id: CheckInWindowId; name: string; from: number; to: number }[] = [
  { id: "morning", name: "Mornings", from: 9 * 60, to: 11 * 60 },
  { id: "afternoon", name: "Afternoons", from: 14 * 60, to: 16 * 60 },
  { id: "evening", name: "Evenings", from: 19 * 60, to: 21 * 60 },
];

/** A choice of windows as the select holds it: the ids in `CHECK_IN_WINDOWS` order, joined by commas; "" is off. */
export function checkInValue(ids: readonly CheckInWindowId[]): string {
  return CHECK_IN_WINDOWS.filter((w) => ids.includes(w.id))
    .map((w) => w.id)
    .join(",");
}

/** The windows in a select's value; anything else in it is left out. */
export function checkInIds(value: string): CheckInWindowId[] {
  const asked = value.split(",");
  return CHECK_IN_WINDOWS.filter((w) => asked.includes(w.id)).map((w) => w.id);
}

/** The row about check-in prompts: every choice, from off to all three windows, and what each window is. */
export function checkInWords(): { title: string; note: string; choices: { value: string; label: string }[] } {
  const sets: CheckInWindowId[][] = [[], ["morning"], ["afternoon"], ["evening"], ["morning", "afternoon"], ["morning", "evening"], ["afternoon", "evening"], ["morning", "afternoon", "evening"]];
  const nameOf = (id: CheckInWindowId) => CHECK_IN_WINDOWS.find((w) => w.id === id)!.name;
  const label = (ids: CheckInWindowId[]) => {
    if (!ids.length) return "Off";
    const names = ids.map((id, n) => (n === 0 ? nameOf(id) : nameOf(id).toLowerCase()));
    return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  };
  const span = (w: (typeof CHECK_IN_WINDOWS)[number]) => `${w.name.toLowerCase()} between ${formatClock(w.from, { compact: true })} and ${formatClock(w.to, { compact: true })}`;
  return {
    title: "Check-in prompts",
    note: `Meridian asks for a quick check-in once at a random time inside each window you choose, so ordinary days are recorded as well as difficult ones: ${CHECK_IN_WINDOWS.map(span).join(", ")}.`,
    choices: sets.map((ids) => ({ value: checkInValue(ids), label: label(ids) })),
  };
}

/**
 * The row about notifications, which carry the reminders (PLAN.md 14: asked for when reminders
 * are turned on, and without them reminders show only in the menu bar). Null where the window
 * has no notifications.
 */
export function noticeWords(n: Notices, run: NoticesRun): InstallWords | null {
  const title = "Reminders";
  const waiting = run === "asking";
  const press = (label: string) => (waiting ? "Waiting for your answer" : label);
  switch (n.kind) {
    case "none":
      return null;
    case "on":
      return {
        title,
        note: "Meridian reminds you with notifications while it is running, in its window or in the menu bar: the Sunday export, check-in prompts, the day's condition when a trial is running, and dose times if you turn them on.",
        button: null,
        waiting: false,
        result: run === "done" ? { text: "Notifications are on.", tone: "good" } : null,
      };
    case "ask":
      return n.denied
        ? {
            title,
            note: `Notifications are turned off for Meridian, so reminders show only in the menu bar. ${IN_PERMISSIONS}`,
            button: press("Open permissions"),
            waiting,
            result: run === "done" ? { text: "Notifications were not turned on.", tone: "plain" } : null,
          }
        : {
            title,
            note: "Meridian can remind you with notifications: the Sunday export, check-in prompts, the day's condition when a trial is running, and dose times if you turn them on. Claude asks you first. Without them, reminders show only in the menu bar.",
            button: press("Allow notifications"),
            waiting,
            result: null,
          };
  }
}

/** Which ways to the quick check-in this window has now, for a reminder that cannot be clicked. */
export interface CheckInReach {
  /** Option-Shift-L is registered. */
  key: boolean;
  /** The menu bar item is up. */
  menuBar: boolean;
}

function howToCheckIn(reach: CheckInReach): string {
  if (reach.key && reach.menuBar) return "Press Option-Shift-L, or choose Quick check-in in Meridian's menu bar item.";
  if (reach.key) return "Press Option-Shift-L to open the quick check-in.";
  if (reach.menuBar) return "Choose Quick check-in in Meridian's menu bar item.";
  return "Open Meridian and press N.";
}

/**
 * A check-in prompt's notification (PLAN.md 23.2), or, with `scale`, the prompt for a trial's
 * outcome at its measurement time (PLAN.md 22.5). A notification cannot be clicked, so it says
 * how to open the quick check-in.
 */
export function checkInNotice(reach: CheckInReach, scale: string | null = null): string {
  const s = scale ? scaleOf(scale) : undefined;
  return `${s ? `Time to rate your ${s.label.toLowerCase()} for your trial.` : "Time for a quick check-in."} ${howToCheckIn(reach)}`;
}

/**
 * A dose reminder at a scheduled time: the medicines due then and the time, nothing else (no
 * amount, no advice), and how to open the quick check-in. Names are the person's own, cut to fit.
 */
export function doseNotice(reach: CheckInReach, names: readonly string[], minutes: number): string {
  const list = names.map((n) => cut(n, 60));
  const who = list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
  return `${who}, ${formatClock(minutes)}. ${howToCheckIn(reach)}`;
}

/** The morning notification on a trial day: today's condition in each running trial, with its question. */
export function trialMorningNotice(trials: Pick<TodayAssignment, "question" | "label">[]): string {
  if (trials.length === 1) return `Today in your trial “${cut(trials[0]!.question, 120)}”: ${cut(trials[0]!.label, 120)}.`;
  return `Today in your trials: ${trials.map((t) => `${cut(t.label, 60)} (“${cut(t.question, 50)}”)`).join("; ")}.`;
}
