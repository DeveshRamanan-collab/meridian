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

/** The Dock tile's badge (24 characters at most; "" clears). False where the app is not running from its tile. */
export async function setBadge(desktop: Desktop | null, text: string): Promise<boolean> {
  if (!desktop?.app?.dock) return false;
  return desktop.app.dock.setBadge(text.slice(0, 24)).catch(() => false);
}
