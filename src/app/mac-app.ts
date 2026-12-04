/**
 * Meridian as a Mac app (PLAN.md 14, "Install" and "Window").
 *
 * Inside the installed app's own window the page sets the window's options once on every
 * load, always the same ones, and lays its frame out around the window's own buttons once
 * the options are in effect. During the install itself the options are only saved, so the
 * page asks once for the app to be quit and opened again. Outside that window (the Claude
 * desktop app's panel, a browser) the page offers "Install Meridian for Mac" where Claude can
 * install it, and otherwise says in a line where the app comes from.
 *
 * Every call to the Mac goes through `src/platform`; this file decides when to make it and
 * says what happened.
 */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import { applyWindowOptions, installState, managePermissions, openDesktop, registerShortcut, requestInstall, requestShortcuts, shortcutsState, showWindow, unregisterShortcut, type Desktop, type InstallState, type ShortcutResult } from "@/platform/desktop";

/** Where this page is running, as far as the Mac app goes. */
export type MacApp =
  /** Not looked at yet. */
  | { kind: "checking" }
  /** The installed app's own window. `look` is "applied" once the window has its options, "next_open" when they were only saved for the next time the app opens. */
  | { kind: "window"; look: "applied" | "next_open" }
  /** Not the app's own window. `install` says whether this page can offer to install the app. */
  | { kind: "page"; install: InstallState };

/** What became of the last press of "Install Meridian for Mac". */
export type InstallRun = "idle" | "asking" | "installed" | "cancelled" | "unavailable" | "failed";

/**
 * The quick check-in's global key (PLAN.md 13: Option-Shift-L from any app), in the app's own
 * window. "none": nothing to say (not the app's window, or the window has no global
 * shortcuts); "on": the key works; "ask": shortcuts are not allowed yet (`denied` once the
 * person said no, which only the app's Permissions dialog changes); "taken": another app holds
 * the key; "full": every shared slot is in use; "failed": the key was refused for another reason.
 */
export type QuickKey = { kind: "none" } | { kind: "on" } | { kind: "ask"; denied: boolean } | { kind: "taken" } | { kind: "full" } | { kind: "failed" };

/** What became of the last press in Settings' row about the key. */
export type QuickKeyRun = "idle" | "asking" | "done";

/** The chord, as the platform layer takes it. */
export const QUICK_LOG_KEY = "Alt+Shift+L";

/** How the platform layer is reached; replaced in tests and previews. */
export interface MacAppDeps {
  openDesktop(): Promise<Desktop | null>;
  applyWindowOptions(d: Desktop | null): Promise<{ applied: "now" | "next_open" | "unavailable"; reloading: boolean }>;
  installState(d: Desktop | null): Promise<InstallState>;
  requestInstall(d: Desktop | null): Promise<"installed" | "cancelled" | "unavailable" | "failed">;
  registerShortcut(d: Desktop | null, accelerator: string, onFire: () => void): Promise<ShortcutResult>;
  unregisterShortcut(d: Desktop | null, accelerator: string): Promise<void>;
  shortcutsState(d: Desktop | null): Promise<"granted" | "prompt" | "denied" | "unavailable">;
  requestShortcuts(d: Desktop | null): Promise<"granted" | "prompt" | "denied" | "unavailable">;
  managePermissions(d: Desktop | null): Promise<boolean>;
  showWindow(d: Desktop | null): Promise<boolean>;
}

const REAL: MacAppDeps = { openDesktop, applyWindowOptions, installState, requestInstall, registerShortcut, unregisterShortcut, shortcutsState, requestShortcuts, managePermissions, showWindow };
const REOPEN_KEY = "meridian.reopen-asked";

const stateSignal = signal<MacApp>({ kind: "checking" });
const runSignal = signal<InstallRun>("idle");
const reopenClosed = signal(false);
const wantedSignal = signal(false);
const keySignal = signal<QuickKey>({ kind: "none" });
const keyRunSignal = signal<QuickKeyRun>("idle");

export const macApp: ReadonlySignal<MacApp> = stateSignal;
export const installRun: ReadonlySignal<InstallRun> = runSignal;
/** True while the frame should leave room for the window's own buttons: the options are in effect in this window. */
export const macWindow: ReadonlySignal<boolean> = computed(() => stateSignal.value.kind === "window" && stateSignal.value.look === "applied");
/** True while the request to quit the app and open it again is on screen. It is made once per run of the app. */
export const reopenAsked: ReadonlySignal<boolean> = computed(() => stateSignal.value.kind === "window" && stateSignal.value.look === "next_open" && !reopenClosed.value);

/** The quick check-in's global key, for Settings. */
export const quickKey: ReadonlySignal<QuickKey> = keySignal;
export const quickKeyRun: ReadonlySignal<QuickKeyRun> = keyRunSignal;

/** True from the moment the install offer was asked for by name until the screen that shows it has brought it into view. */
export const installWanted: ReadonlySignal<boolean> = wantedSignal;

/** Asks the screen that shows the install offer to bring it into view (the search command does this after going to Settings). */
export function pointAtInstall(): void {
  wantedSignal.value = true;
}

/** The offer is in view; nothing more is wanted. */
export function installShown(): void {
  wantedSignal.value = false;
}

let deps: MacAppDeps = REAL;
let desktop: Desktop | null = null;
let started: Promise<{ reloading: boolean }> | null = null;
/** What the global key opens, once `startQuickLogKey` has been called; null before and after. */
let keyOpens: (() => void) | null = null;

/** Replaces how the platform layer is reached. For tests and previews. */
export function setMacAppDeps(next: Partial<MacAppDeps>): void {
  deps = { ...REAL, ...next };
}

/** Whether the request to quit and reopen was already put away in this run of the app. */
function reopenSeen(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(REOPEN_KEY) === "1";
  } catch {
    return false;
  }
}

async function start(): Promise<{ reloading: boolean }> {
  desktop = await deps.openDesktop().catch(() => null);
  // The same options on every load: options that differ rebuild the window and load the page again.
  const set = await deps.applyWindowOptions(desktop).catch(() => ({ applied: "unavailable" as const, reloading: false }));
  if (set.applied !== "unavailable") {
    reopenClosed.value = reopenSeen();
    stateSignal.value = { kind: "window", look: set.applied === "now" ? "applied" : "next_open" };
    return { reloading: set.reloading };
  }
  stateSignal.value = { kind: "page", install: await deps.installState(desktop).catch(() => "unavailable" as const) };
  return { reloading: false };
}

/**
 * Looks at where the page is running and, in the app's own window, sets the window's options.
 * The page's entry point calls it once per load, before the vault opens. `reloading` means the
 * window is being rebuilt and this page is about to be loaded again.
 */
export function startMacApp(): Promise<{ reloading: boolean }> {
  return (started ??= start());
}

/**
 * Asks Claude to install Meridian. Call it straight from the person's click: nothing is
 * awaited before the request, which Claude refuses without a click behind it.
 */
export function installMeridian(): void {
  const s = stateSignal.peek();
  if (s.kind !== "page" || s.install !== "available" || runSignal.peek() === "asking") return;
  runSignal.value = "asking";
  void deps.requestInstall(desktop).then(
    (answer) => (runSignal.value = answer),
    () => (runSignal.value = "failed"),
  );
}

/**
 * Marks the page while it is in the app's own window with its options in effect, so the
 * styles can lay the frame out around the window's buttons. Returns what undoes it.
 */
export function installMacWindow(): () => void {
  const root = document.documentElement;
  const stop = effect(() => {
    if (macWindow.value) root.dataset.window = "mac";
    else delete root.dataset.window;
  });
  return () => {
    stop();
    delete root.dataset.window;
  };
}

/** Puts the request to quit and reopen away for this run of the app. */
export function closeReopen(): void {
  reopenClosed.value = true;
  try {
    globalThis.sessionStorage?.setItem(REOPEN_KEY, "1");
  } catch {
    // Without storage the request is put away until the page loads again.
  }
}

// ───────────────────────────────────────────────────────────── the quick check-in's global key

/** The key was pressed, in any app: the window comes up (it takes the keyboard after this press) and the panel opens in it. */
function fired(): void {
  if (!keyOpens) return;
  void deps.showWindow(desktop).catch(() => false);
  keyOpens();
}

/** What a registration came to, for Settings. "not_allowed" reads the permission to tell a question still to ask from a no. */
async function keyFrom(result: ShortcutResult): Promise<QuickKey> {
  switch (result) {
    case "registered":
      return { kind: "on" };
    case "taken":
      return { kind: "taken" };
    case "no_slot":
      return { kind: "full" };
    case "invalid":
      return { kind: "failed" };
    case "unavailable":
      return { kind: "none" };
    case "not_allowed":
      return { kind: "ask", denied: (await deps.shortcutsState(desktop).catch(() => "unavailable" as const)) === "denied" };
  }
}

async function register(): Promise<QuickKey> {
  const result = await deps.registerShortcut(desktop, QUICK_LOG_KEY, fired).catch((): ShortcutResult => "unavailable");
  const key = keyOpens ? await keyFrom(result) : { kind: "none" as const };
  keySignal.value = key;
  return key;
}

/**
 * In the app's own window, registers Option-Shift-L so that pressing it in any app brings the
 * window up and calls `open` (the quick check-in). It never asks for the permission itself, so
 * the page's entry point calls it once per load, after `startMacApp`; Settings says how it went.
 * Anywhere else it does nothing. Shortcuts end by themselves when the page reloads.
 */
export async function startQuickLogKey(open: () => void): Promise<QuickKey> {
  await startMacApp();
  if (stateSignal.peek().kind !== "window" || keyOpens) return keySignal.peek();
  keyOpens = open;
  return register();
}

/**
 * The press in Settings: asks for global shortcuts when that is still a question, opens the
 * app's Permissions when the person said no before, or tries the key again when another app
 * held it. Call it straight from the click: the first request is made before anything is awaited.
 */
export function turnOnQuickLogKey(): void {
  const key = keySignal.peek();
  if (!keyOpens || key.kind === "none" || key.kind === "on" || keyRunSignal.peek() === "asking") return;
  keyRunSignal.value = "asking";
  const asked = key.kind === "ask" ? (key.denied ? deps.managePermissions(desktop) : deps.requestShortcuts(desktop)) : Promise.resolve(true);
  void asked
    .catch(() => false)
    .then(() => register())
    .then(
      () => (keyRunSignal.value = "done"),
      () => (keyRunSignal.value = "done"),
    );
}

/** Gives the key back. For tests; a page that reloads gives it back by itself. */
export async function stopQuickLogKey(): Promise<void> {
  if (!keyOpens) return;
  keyOpens = null;
  keySignal.value = { kind: "none" };
  keyRunSignal.value = "idle";
  await deps.unregisterShortcut(desktop, QUICK_LOG_KEY).catch(() => undefined);
}

/**
 * The window's `desktop`, for the menu bar item and the reminders (src/app/menu-bar.ts,
 * src/app/reminders.ts), which run only in the app's own window: null anywhere else, and before
 * `startMacApp` has looked. Their calls still go through `src/platform`.
 */
export function windowDesktop(): Desktop | null {
  return stateSignal.peek().kind === "window" ? desktop : null;
}

/** Brings the window up after a pick in the menu bar item; it takes the keyboard after that pick. */
export function bringWindowUp(): void {
  void deps.showWindow(desktop).catch(() => false);
}

/** Sets what is on screen directly. For tests and previews only. */
export function showMacApp(o: { state?: MacApp; run?: InstallRun; reopenClosed?: boolean; key?: QuickKey; keyRun?: QuickKeyRun }): void {
  if (o.state) stateSignal.value = o.state;
  if (o.run) runSignal.value = o.run;
  if (o.reopenClosed !== undefined) reopenClosed.value = o.reopenClosed;
  if (o.key) keySignal.value = o.key;
  if (o.keyRun) keyRunSignal.value = o.keyRun;
}

/** Forgets everything, as on a fresh load. For tests. */
export function resetMacApp(): void {
  deps = REAL;
  desktop = null;
  started = null;
  stateSignal.value = { kind: "checking" };
  runSignal.value = "idle";
  reopenClosed.value = false;
  wantedSignal.value = false;
  keyOpens = null;
  keySignal.value = { kind: "none" };
  keyRunSignal.value = "idle";
}
