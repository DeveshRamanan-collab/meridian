/**
 * The extras of the F0 run: the application menu (keeping `{role: "editMenu"}`), a menu bar
 * item, a notification, a global shortcut registered and unregistered again, and the Dock
 * icon and badge. Each outcome is recorded. `window.setOptions` is deliberately not called:
 * options that differ from the window's reload the page.
 */

import { errorInfo, sleep, type TestDef } from "../lab";

export interface MenuActions {
  runAll(): void;
  copyReport(): void;
}

async function attempt<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: ReturnType<typeof errorInfo> }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: errorInfo(error) };
  }
}

export function makeExtras(actions: MenuActions, icon: () => string): TestDef {
  return {
    id: "extras",
    title: "Menus, menu bar item, notification, shortcut, Dock",
    purpose: "Whether the app's own menu, a menu bar item, a notification, a global shortcut and the Dock tile work.",
    timeoutMs: 180_000,
    needsFullAccess: false,
    async run(ctx) {
      const { desktop } = ctx;
      const results: Record<string, unknown> = {};

      results.applicationMenu = await attempt(() =>
        desktop.Menu.setApplicationMenu([
          {
            label: "Lab",
            submenu: [
              { label: "Run All Tests", click: () => actions.runAll() },
              { label: "Copy Report", accelerator: "CmdOrCtrl+Shift+C", click: () => actions.copyReport() },
            ],
          },
          { role: "editMenu" },
        ]),
      );

      results.trayBefore = await desktop.permissions.state("menu-bar").catch(() => null);
      results.tray = await attempt(() =>
        desktop.tray.set({
          title: "Lab",
          toolTip: "Meridian Lab feasibility run",
          menu: [{ label: "Show Meridian Lab", click: () => void desktop.window.show().catch(() => undefined) }],
        }),
      );

      results.notificationBefore = await desktop.permissions.state("notifications").catch(() => null);
      results.notification = await attempt(() =>
        desktop.notification.show({ body: "Meridian Lab: the feasibility run is under way. Results stay on this Mac." }),
      );

      results.shortcutBefore = await desktop.permissions.state("shortcuts").catch(() => null);
      let pressed = 0;
      results.shortcut = await attempt(() => desktop.globalShortcut.register("Alt+Shift+M", () => (pressed += 1)));
      results.shortcutUnregister = await attempt(() => desktop.globalShortcut.unregister("Alt+Shift+M"));

      results.dockIcon = await attempt(() => desktop.app.dock.setIcon(icon()));
      results.dockBadge = await attempt(() => desktop.app.dock.setBadge("F0"));

      // Leave the menu bar item and badge up for a moment, then take them down again.
      await sleep(2000);
      results.trayRemove = await attempt(() => desktop.tray.remove());
      results.dockBadgeClear = await attempt(() => desktop.app.dock.setBadge(""));
      results.shortcutPresses = pressed;

      const names = ["applicationMenu", "tray", "notification", "shortcut", "dockIcon", "dockBadge"];
      const worked = names.filter((name) => (results[name] as { ok: boolean }).ok);
      const failedText = names
        .filter((name) => !(results[name] as { ok: boolean }).ok)
        .map((name) => `${name} (${(results[name] as { error: { code: string } }).error.code})`);
      const shortcut = results.shortcut as { ok: boolean; value?: boolean };
      return {
        status: worked.length === names.length ? "passed" : "failed",
        summary:
          `${worked.length} of ${names.length} worked${failedText.length ? `; failed: ${failedText.join(", ")}` : ""}. ` +
          `Shortcut registered: ${shortcut.ok ? String(shortcut.value) : "no"}.`,
        data: results,
      };
    },
  };
}
