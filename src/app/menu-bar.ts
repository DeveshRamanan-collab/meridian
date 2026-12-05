/**
 * Meridian's item in the macOS menu bar (PLAN.md 8 steps 1 and 9, 14 "Menu bar item", M2), in
 * the app's own window only. Its title is the latest week's headline numbers, or "⟳ Export due"
 * while the weekly export is due; its menu has the week's three numbers in the core's own words,
 * today's condition in each running trial, then the quick check-in, Open Meridian, and the
 * import and backup this window can do. The words are in `views/prefs/mac-rules.ts`; every
 * number is the core's (`evidence.metricStates`).
 *
 * The item goes when the page reloads, so it is put up on every load once the person has said
 * yes to it, and changed whenever what it shows changes. It never asks for the permission by
 * itself: Settings does, from a click. Hiding it is the person's choice, kept by this window
 * like the other choices about this Mac. Every call to the Mac goes through `src/platform`.
 */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import type { CanonicalUnit, MeridianCore } from "@/contracts";
import { managePermissions, menuBarState, removeTray, requestMenuBar, setTray, type AccessState, type Desktop, type TrayMenuItem, type TrayResult } from "@/platform/desktop";
import { backUpNow, backupsOn } from "./backups";
import { core } from "./core";
import { downloadsWatched, importLatest } from "./downloads";
import { bringWindowUp, startMacApp, windowDesktop } from "./mac-app";
import { checkInDue, exportDue, trialsToday } from "./reminders";
import { go } from "./routes";
import { displayZone } from "./selection";
import { onDemo } from "./vaults";
import { MENU_BAR_METRICS, menuBarContent, type MenuAct, type MenuBarHeadline, type MenuLine } from "./views/prefs/mac-rules";

/**
 * Meridian's item in the menu bar, for Settings. "none": nothing to say (not the app's own
 * window, or the window has no menu bar item); "on": the item is up; "hidden": the person took
 * it down; "ask": not allowed yet (`denied` once the person said no, which only the app's
 * Permissions dialog changes); "full": every shared slot is in use; "failed": refused otherwise.
 */
export type MenuBar = { kind: "none" } | { kind: "on" } | { kind: "hidden" } | { kind: "ask"; denied: boolean } | { kind: "full" } | { kind: "failed" };

/** What became of the last press in Settings' row about the item. */
export type MenuBarRun = "idle" | "asking" | "done";

/** How the platform layer and the rest of the app are reached; replaced in tests and previews. */
export interface MenuBarDeps {
  setTray: typeof setTray;
  removeTray: typeof removeTray;
  menuBarState: typeof menuBarState;
  requestMenuBar: typeof requestMenuBar;
  managePermissions: typeof managePermissions;
  /** What a pick in the menu does. */
  act(act: MenuAct): void;
}

const HIDDEN_KEY = "meridian.menu-bar-hidden";

function act(a: MenuAct): void {
  // Every pick but the backup brings the window up, which takes the keyboard after the pick.
  if (a !== "backup") bringWindowUp();
  switch (a) {
    case "export":
      void importLatest();
      return;
    case "week":
      go("week");
      return;
    case "check_in":
      checkIn();
      return;
    case "open":
      return;
    case "import":
      void importLatest();
      return;
    case "backup":
      void backUpNow();
      return;
  }
}

const REAL: MenuBarDeps = { setTray, removeTray, menuBarState, requestMenuBar, managePermissions, act };

const barSignal = signal<MenuBar>({ kind: "none" });
const runSignal = signal<MenuBarRun>("idle");
const headlineSignal = signal<MenuBarHeadline | null>(null);

/** Meridian's item in the menu bar, for Settings and the reminders. */
export const menuBar: ReadonlySignal<MenuBar> = barSignal;
export const menuBarRun: ReadonlySignal<MenuBarRun> = runSignal;
/** True while the item is up, so a reminder can say to use it. */
export const menuBarUp: ReadonlySignal<boolean> = computed(() => barSignal.value.kind === "on");

let deps: MenuBarDeps = REAL;
let desktop: Desktop | null = null;
/** Opens the quick check-in; given by the page's entry point, like the global key's. */
let checkIn: () => void = () => undefined;
let stops: (() => void)[] = [];
let started = false;
/** The last content put up, so an unchanged item is not set again. */
let shown = "";

/** Replaces how the platform layer and the app are reached. For tests and previews. */
export function setMenuBarDeps(next: Partial<MenuBarDeps>): void {
  deps = { ...REAL, ...next };
}

function readHidden(): boolean {
  try {
    return globalThis.localStorage?.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function storeHidden(hidden: boolean): void {
  try {
    if (hidden) globalThis.localStorage?.setItem(HIDDEN_KEY, "1");
    else globalThis.localStorage?.removeItem(HIDDEN_KEY);
  } catch {
    // Without storage the choice lasts until the page loads again.
  }
}

/** What Settings says when the item could not be put up. "not_allowed" reads the permission to tell a question still to ask from a no. */
async function barFrom(result: TrayResult): Promise<MenuBar> {
  switch (result) {
    case "set":
      return { kind: "on" };
    case "no_slot":
      return { kind: "full" };
    case "invalid":
      return { kind: "failed" };
    case "unavailable":
      return { kind: "none" };
    case "not_allowed":
      return askFrom(await deps.menuBarState(desktop).catch((): AccessState => "unavailable"));
  }
}

function askFrom(state: AccessState): MenuBar {
  return state === "unavailable" ? { kind: "none" } : state === "granted" ? { kind: "failed" } : { kind: "ask", denied: state === "denied" };
}

/** The menu as the app takes it: plain labels, a pick calls back into the page. */
function trayMenu(lines: MenuLine[]): TrayMenuItem[] {
  return lines.map((l): TrayMenuItem => {
    if ("separator" in l) return { type: "separator" };
    const a = l.act;
    return a ? { label: l.label, click: () => deps.act(a) } : { label: l.label, enabled: false };
  });
}

/** The content as it stands. */
const content = computed(() =>
  menuBarContent({
    headline: onDemo.value ? null : headlineSignal.value,
    trials: trialsToday.value.map((t) => ({ question: t.question, label: t.label })),
    exportDue: exportDue.value,
    checkInAsked: checkInDue.value?.at ?? null,
    zone: displayZone.value,
    can: { importLatest: downloadsWatched.value, backUp: backupsOn.value },
  }),
);

/** Puts the item up with what it shows now, or changes it; quiet when nothing changed. */
async function put(force = false): Promise<MenuBar> {
  const c = content.peek();
  const key = JSON.stringify(c);
  if (!force && key === shown && barSignal.peek().kind === "on") return barSignal.peek();
  shown = key;
  const bar = await barFrom(await deps.setTray(desktop, { title: c.title, toolTip: c.toolTip || undefined, menu: trayMenu(c.menu) }).catch((): TrayResult => "unavailable"));
  if (bar.kind !== "on") shown = "";
  barSignal.value = bar;
  return bar;
}

/** Reads the latest week's three headline numbers of the person's own vault, with each column's unit. */
async function readHeadline(c: MeridianCore): Promise<MenuBarHeadline | null> {
  const [states, columns] = await Promise.all([c.evidence.metricStates({ metrics: [...MENU_BAR_METRICS] }), c.query.dayColumns()]);
  if (!states.length) return null;
  const units = new Map<string, CanonicalUnit>(columns.map((col) => [col.id, col.unit]));
  return {
    week: states[0]!.week,
    states: MENU_BAR_METRICS.flatMap((m) => {
      const s = states.find((x) => x.metric === m);
      return s ? [{ metric: s.metric, value: s.value, deviation: s.deviation, verdict: s.verdict, label: s.label, unit: units.get(s.metric) ?? null }] : [];
    }),
  };
}

/** Follows the vault on screen: its headline now, and again after each change. */
function followVault(): () => void {
  let unsubscribe: (() => void) | null = null;
  const stop = effect(() => {
    const c = core.value;
    const demo = onDemo.value;
    unsubscribe?.();
    unsubscribe = null;
    headlineSignal.value = null;
    if (!c || demo) return;
    const read = () =>
      void readHeadline(c)
        .then((h) => {
          if (core.peek() === c) headlineSignal.value = h;
        })
        .catch(() => undefined);
    read();
    unsubscribe = c.vault.onChange(() => {
      if (core.peek() === c) read();
    });
  });
  return () => {
    stop();
    unsubscribe?.();
  };
}

/**
 * Puts the item up in the app's own window when the person has not hidden it and the item is
 * allowed; anywhere else it does nothing. The page's entry point calls it once per load, after
 * `startMacApp`, with what opens the quick check-in. It never asks for the permission: Settings
 * does, from a click.
 */
export async function startMenuBar(openCheckIn: () => void): Promise<MenuBar> {
  await startMacApp();
  const d = windowDesktop();
  if (!d || started) return barSignal.peek();
  started = true;
  desktop = d;
  checkIn = openCheckIn;
  stops = [followVault()];
  if (readHidden()) {
    const state = await deps.menuBarState(desktop).catch((): AccessState => "unavailable");
    barSignal.value = state === "unavailable" ? { kind: "none" } : { kind: "hidden" };
  } else {
    const state = await deps.menuBarState(desktop).catch((): AccessState => "unavailable");
    if (state === "granted") await put(true);
    else barSignal.value = askFrom(state);
  }
  // What it shows changes: the item changes with it, while it is up.
  stops.push(
    effect(() => {
      void content.value;
      if (barSignal.peek().kind === "on") void put();
    }),
  );
  return barSignal.peek();
}

/**
 * The press in Settings' row: asks for the item when that is still a question, opens the app's
 * Permissions after a no, puts a hidden item back, tries again after a refusal, or takes the item
 * down when it is up. Call it straight from the click: the first request is made before anything
 * is awaited.
 */
export function pressMenuBar(): void {
  const bar = barSignal.peek();
  if (!started || bar.kind === "none" || runSignal.peek() === "asking") return;
  runSignal.value = "asking";
  const done = () => (runSignal.value = "done");
  if (bar.kind === "on") {
    storeHidden(true);
    shown = "";
    void deps
      .removeTray(desktop)
      .catch(() => undefined)
      .then(() => {
        barSignal.value = { kind: "hidden" };
        // Taking it down is not news; "done" would say it was put up.
        runSignal.value = "idle";
      });
    return;
  }
  storeHidden(false);
  const asked: Promise<unknown> = bar.kind === "ask" ? (bar.denied ? deps.managePermissions(desktop) : deps.requestMenuBar(desktop)) : Promise.resolve();
  void asked
    .catch(() => undefined)
    .then(() => put(true))
    .then(done, done);
}

/** Takes the item down and stops following the vault. For tests; a page that reloads loses the item by itself. */
export async function stopMenuBar(): Promise<void> {
  for (const stop of stops) stop();
  stops = [];
  if (started && barSignal.peek().kind === "on") await deps.removeTray(desktop).catch(() => undefined);
  started = false;
  shown = "";
  barSignal.value = { kind: "none" };
  runSignal.value = "idle";
}

/** Sets what Settings shows directly. For tests and previews only. */
export function showMenuBar(o: { bar?: MenuBar; run?: MenuBarRun; headline?: MenuBarHeadline | null }): void {
  if (o.bar) barSignal.value = o.bar;
  if (o.run) runSignal.value = o.run;
  if (o.headline !== undefined) headlineSignal.value = o.headline;
}

/** Forgets everything, as on a fresh load. For tests. */
export async function resetMenuBar(): Promise<void> {
  await stopMenuBar();
  deps = REAL;
  desktop = null;
  checkIn = () => undefined;
  headlineSignal.value = null;
}

/** The content the item would show now. For tests and previews. */
export function menuBarNow(): ReturnType<typeof menuBarContent> {
  return content.peek();
}
