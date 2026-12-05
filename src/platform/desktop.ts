/**
 * The installed Mac app's `desktop` capability (PLAN.md 14), as the rest of `src/platform/`
 * uses it. This and `sample.ts` are the only files that call `claude.use()`.
 *
 * `openDesktop()` resolves the namespace, or null where this view has none (a browser, the
 * artifact panel, a saved copy). Inside the app's window it resolves even before the person has
 * allowed full access, so callers check `access()` and ask with `requestAccess()` from a click
 * (a call that has to ask while the window is hidden rejects `ENOTSUP`).
 */
/// <reference path="./contract/claude.d.ts" />
/// <reference path="./contract/desktop.d.ts" />

export type Desktop = ClaudeDesktop;
export type DesktopFs = ClaudeDesktop.Fs;
export type AccessState = ClaudeDesktop.PermissionState;

export async function openDesktop(): Promise<Desktop | null> {
  const runtime = (globalThis as { claude?: Claude }).claude;
  if (!runtime || typeof runtime.use !== "function") return null;
  return (await runtime.use("desktop").catch(() => null)) ?? null;
}

/** The errno-style code a desktop call rejected with ("ENOENT: ..." gives "ENOENT"), or "". */
export function errorCode(e: unknown): string {
  const message = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const m = /^([A-Z][A-Z0-9_]+)\b/.exec(message);
  return m ? m[1]! : "";
}

/** Whether this window can use files and commands now, without asking. */
export async function accessState(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.fs || !desktop.permissions) return "unavailable";
  return desktop.permissions.state("full-access").catch(() => "unavailable" as const);
}

/** Asks for full access. Call it from the person's click; it waits for their answer. */
export async function requestAccess(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.fs || !desktop.permissions) return "unavailable";
  const states = await desktop.permissions.request(["full-access"]).catch(() => null);
  return states?.["full-access"] ?? "unavailable";
}

/**
 * A plain-text notification (300 characters at most), such as "New Health export found in
 * Downloads (612 MB)". Resolves false where notifications are off, refused or not available;
 * it never asks the person by itself (turn reminders on from a click first: `requestNotifications`).
 */
export async function notify(desktop: Desktop | null, body: string): Promise<boolean> {
  if (!desktop?.notification || !desktop.permissions) return false;
  if ((await desktop.permissions.state("notifications").catch(() => "unavailable")) !== "granted") return false;
  return desktop.notification.show({ body: body.slice(0, 300) }).then(
    () => true,
    () => false,
  );
}

/** Asks to show notifications. Call it from the person's click. */
export async function requestNotifications(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.permissions) return "unavailable";
  const states = await desktop.permissions.request(["notifications"]).catch(() => null);
  return states?.notifications ?? "unavailable";
}

/** The notifications permission as it stands, without asking: "prompt" can be asked for from a click, "denied" only changed in `managePermissions`. */
export async function notificationsState(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.notification || !desktop.permissions) return "unavailable";
  return desktop.permissions.state("notifications").catch(() => "unavailable" as const);
}

// ───────────────────────────────────────────────────────────── the menu bar item

export type TrayMenuItem = ClaudeDesktop.TrayMenuItem;

/**
 * What putting up the menu bar item came to: "set"; "not_allowed" (the `menu-bar` permission is
 * not granted: ask with `requestMenuBar` from a click); "invalid" (`EINVAL`: a title or menu the
 * app refused); "no_slot" (`EAGAIN`: all shared desktop slots are in use); "unavailable" (no
 * menu bar item in this window).
 */
export type TrayResult = "set" | "not_allowed" | "invalid" | "no_slot" | "unavailable";

/**
 * Puts Meridian's item at the right of the macOS menu bar, or changes the one already there
 * (PLAN.md 14, "Menu bar item"). It goes when the page reloads or the window closes, so set it
 * on every load. It never asks for the permission by itself, so it can run at start-up. The
 * title is plain text cut to 30 characters and the tooltip to 100; menu labels are plain text.
 */
export async function setTray(desktop: Desktop | null, options: { title: string; toolTip?: string; menu: TrayMenuItem[] }): Promise<TrayResult> {
  if (!desktop?.tray || !desktop.permissions) return "unavailable";
  const state = await desktop.permissions.state("menu-bar").catch(() => "unavailable" as const);
  if (state === "unavailable") return "unavailable";
  if (state !== "granted") return "not_allowed";
  const shown: ClaudeDesktop.TrayOptions = { title: options.title.slice(0, 30), menu: options.menu };
  if (options.toolTip) shown.toolTip = options.toolTip.slice(0, 100);
  return desktop.tray.set(shown).then(
    (): TrayResult => "set",
    (e: unknown): TrayResult => {
      const code = errorCode(e);
      return code === "EINVAL" ? "invalid" : code === "EAGAIN" ? "no_slot" : code === "EPERM" ? "not_allowed" : "unavailable";
    },
  );
}

/** Takes the menu bar item down (and gives its shared slot back). Needs no permission; quiet if there is none. */
export async function removeTray(desktop: Desktop | null): Promise<void> {
  await desktop?.tray?.remove().catch(() => undefined);
}

/** The `menu-bar` permission as it stands, without asking ("unavailable" where the window has no menu bar item). */
export async function menuBarState(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.tray || !desktop.permissions) return "unavailable";
  return desktop.permissions.state("menu-bar").catch(() => "unavailable" as const);
}

/** Asks to put an item in the menu bar. Call it from the person's click. */
export async function requestMenuBar(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.tray || !desktop.permissions) return "unavailable";
  const states = await desktop.permissions.request(["menu-bar"]).catch(() => null);
  return states?.["menu-bar"] ?? "unavailable";
}

/**
 * What registering a global shortcut came to: "registered"; "taken" (another app holds the chord);
 * "not_allowed" (the shortcuts permission is not granted: ask with `requestShortcuts` from a
 * click); "invalid" (not a chord macOS allows, such as one without two modifiers); "no_slot" (all
 * shared desktop slots are in use); "unavailable" (no desktop app here).
 */
export type ShortcutResult = "registered" | "taken" | "not_allowed" | "invalid" | "no_slot" | "unavailable";

/**
 * Registers a chord such as "Alt+Shift+L" (PLAN.md 13: ⌥⇧L opens the quick log, ⌥⇧M brings
 * Meridian forward). `onFire` runs each time the chord is pressed, in any app. It never asks for
 * the permission by itself, so it can run at start-up.
 */
export async function registerShortcut(desktop: Desktop | null, accelerator: string, onFire: () => void): Promise<ShortcutResult> {
  if (!desktop?.globalShortcut || !desktop.permissions) return "unavailable";
  const state = await desktop.permissions.state("shortcuts").catch(() => "unavailable" as const);
  if (state === "unavailable") return "unavailable";
  if (state !== "granted") return "not_allowed";
  return desktop.globalShortcut.register(accelerator, onFire).then(
    (ok): ShortcutResult => (ok ? "registered" : "taken"),
    (e: unknown): ShortcutResult => {
      const code = errorCode(e);
      return code === "EINVAL" ? "invalid" : code === "EAGAIN" ? "no_slot" : code === "EPERM" ? "not_allowed" : "unavailable";
    },
  );
}

/** Asks to turn on global shortcuts. Call it from the person's click. */
export async function requestShortcuts(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.permissions) return "unavailable";
  const states = await desktop.permissions.request(["shortcuts"]).catch(() => null);
  return states?.shortcuts ?? "unavailable";
}

/** The shortcuts permission as it stands, without asking: "prompt" can be asked for from a click, "denied" only changed in `managePermissions`. */
export async function shortcutsState(desktop: Desktop | null): Promise<AccessState> {
  if (!desktop?.globalShortcut || !desktop.permissions) return "unavailable";
  return desktop.permissions.state("shortcuts").catch(() => "unavailable" as const);
}

/**
 * Opens the app's Permissions dialog, where the person turns each permission on or off, and
 * resolves when it closes (false where it could not open). Call it from the person's click.
 */
export async function managePermissions(desktop: Desktop | null): Promise<boolean> {
  if (!desktop?.permissions) return false;
  return desktop.permissions.manage().then(
    () => true,
    () => false,
  );
}

/**
 * Brings the app's window up. It takes the keyboard only right after the person pressed one of
 * the app's own things (its global shortcut, a menu item), once per press. False where there is
 * no window to bring up or the call was refused.
 */
export async function showWindow(desktop: Desktop | null): Promise<boolean> {
  if (!desktop?.window) return false;
  return desktop.window.show().then(
    () => true,
    () => false,
  );
}

/** Gives a chord back (and its shared slot). Needs no permission; quiet if it was not registered. */
export async function unregisterShortcut(desktop: Desktop | null, accelerator: string): Promise<void> {
  await desktop?.globalShortcut?.unregister(accelerator).catch(() => undefined);
}

/** The Dock tile's badge (24 characters at most; "" clears). False where the app is not running from its tile. */
export async function setBadge(desktop: Desktop | null, text: string): Promise<boolean> {
  if (!desktop?.app?.dock) return false;
  return desktop.app.dock.setBadge(text.slice(0, 24)).catch(() => false);
}

export type InstallState = "available" | "installed" | "unavailable";

/**
 * Whether this page can offer to install Meridian as a Mac app (PLAN.md 14, "Install"). Outside
 * the installed window `claude.use("desktop")` has only `install`: "available" means show
 * "Install Meridian for Mac"; "installed" means this computer has it; anything else reads
 * "unavailable" (say it is installed from the Claude desktop app).
 */
export async function installState(desktop: Desktop | null): Promise<InstallState> {
  if (!desktop?.install) return "unavailable";
  return desktop.install.state().catch(() => "unavailable" as const);
}

/** Asks Claude to install Meridian. Call it straight from the person's click; it waits for their answer. */
export async function requestInstall(desktop: Desktop | null): Promise<"installed" | "cancelled" | "unavailable" | "failed"> {
  if (!desktop?.install) return "unavailable";
  return desktop.install.request().catch(() => "failed" as const);
}

/**
 * The window's options (PLAN.md 14, "Window"). They must be exactly the same on every load:
 * options that differ from the window's rebuild it and reload the page.
 */
export const WINDOW_OPTIONS: Readonly<ClaudeDesktop.WindowOptions> = Object.freeze({
  titleBarStyle: "hiddenInset",
  trafficLightPosition: Object.freeze({ x: 18, y: 18 }),
  dragHeight: 44,
  vibrancy: "under-window",
  visualEffectState: "followWindow",
  width: 1440,
  height: 900,
  minWidth: 1100,
  minHeight: 720,
  backgroundColor: "#05070D",
});

/**
 * Sets the window's options; call it once on every load. `applied` is "now", or "next_open" when
 * they were only saved for the next time the app opens (during the install): then ask once to
 * quit and reopen. `reloading` means the window is being rebuilt and the page will load again.
 * "unavailable" outside the installed window, or when the call failed.
 */
export async function applyWindowOptions(desktop: Desktop | null): Promise<{ applied: "now" | "next_open" | "unavailable"; reloading: boolean }> {
  if (!desktop?.window) return { applied: "unavailable", reloading: false };
  try {
    const r = await desktop.window.setOptions({ ...WINDOW_OPTIONS, trafficLightPosition: { x: 18, y: 18 } });
    return { applied: r.applied, reloading: r.reloading };
  } catch {
    return { applied: "unavailable", reloading: false };
  }
}
