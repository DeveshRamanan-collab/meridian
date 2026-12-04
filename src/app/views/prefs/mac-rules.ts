/**
 * Meridian as a Mac app, in words (PLAN.md 14, "Install" and "Window"): what Settings and the
 * first-run setup say about installing it, and the request to quit and reopen. No DOM, no
 * core calls and no platform calls.
 */
import type { InstallRun, MacApp, QuickKey, QuickKeyRun } from "../../mac-app";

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
