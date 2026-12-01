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
import { applyWindowOptions, installState, openDesktop, requestInstall, type Desktop, type InstallState } from "@/platform/desktop";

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

/** How the platform layer is reached; replaced in tests and previews. */
export interface MacAppDeps {
  openDesktop(): Promise<Desktop | null>;
  applyWindowOptions(d: Desktop | null): Promise<{ applied: "now" | "next_open" | "unavailable"; reloading: boolean }>;
  installState(d: Desktop | null): Promise<InstallState>;
  requestInstall(d: Desktop | null): Promise<"installed" | "cancelled" | "unavailable" | "failed">;
}

const REAL: MacAppDeps = { openDesktop, applyWindowOptions, installState, requestInstall };
const REOPEN_KEY = "meridian.reopen-asked";

const stateSignal = signal<MacApp>({ kind: "checking" });
const runSignal = signal<InstallRun>("idle");
const reopenClosed = signal(false);
const wantedSignal = signal(false);

export const macApp: ReadonlySignal<MacApp> = stateSignal;
export const installRun: ReadonlySignal<InstallRun> = runSignal;
/** True while the frame should leave room for the window's own buttons: the options are in effect in this window. */
export const macWindow: ReadonlySignal<boolean> = computed(() => stateSignal.value.kind === "window" && stateSignal.value.look === "applied");
/** True while the request to quit the app and open it again is on screen. It is made once per run of the app. */
export const reopenAsked: ReadonlySignal<boolean> = computed(() => stateSignal.value.kind === "window" && stateSignal.value.look === "next_open" && !reopenClosed.value);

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

/** Sets what is on screen directly. For tests and previews only. */
export function showMacApp(o: { state?: MacApp; run?: InstallRun; reopenClosed?: boolean }): void {
  if (o.state) stateSignal.value = o.state;
  if (o.run) runSignal.value = o.run;
  if (o.reopenClosed !== undefined) reopenClosed.value = o.reopenClosed;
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
}
