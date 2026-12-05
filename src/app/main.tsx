/**
 * The page's entry point (built by scripts/build.mjs into the single-file artifact).
 *
 * The frame is drawn at once and each screen waits for the core, which starts in its own
 * worker (src/workers/start.ts). The person's own vault opens first: from its folder on this
 * Mac in the installed app once full access is allowed, and held in the worker's memory for
 * the session anywhere else (src/app/disk-vault.ts decides, and Settings says which). The
 * demo vault is a second, separate core of invented data that the first-run setup can open
 * instead. While the vault is on this Mac, Downloads is watched for a new export
 * (src/app/downloads.ts). In the installed app's own window the window's options are set
 * first, the same ones on every load (src/app/mac-app.ts), Option-Shift-L is registered so
 * the quick check-in opens from any app, the menu bar item is put up once allowed
 * (src/app/menu-bar.ts), and the reminders start (src/app/reminders.ts).
 */
import { createCore, createDemoCore } from "@/workers/start";
import { boot } from "./boot";
import { setDiskDeps, startOwnVault } from "./disk-vault";
import { watchDownloads } from "./downloads";
import { importOpen } from "./import/state";
import { quickKey, startMacApp, startQuickLogKey } from "./mac-app";
import { menuBarUp, startMenuBar } from "./menu-bar";
import { startReminders } from "./reminders";
import { openOwnVault, setVaultStarters } from "./vaults";
import { openQuickLog } from "./views/log/QuickLog";
import { onboardingOpen } from "./views/prefs/onboarding-state";

const host = document.getElementById("app");
if (host) {
  boot(host);
  setDiskDeps({ createCore });
  setVaultStarters({ own: startOwnVault, demo: () => createDemoCore() });
  watchDownloads();
  // The window's options come first. When they differ from the ones the window has, the window
  // is rebuilt and this page is loaded again, so a page that is about to go does not open the
  // vault. Neither a slow answer nor a reload that never comes may leave the frame empty.
  const waited = new Promise<{ reloading: boolean }>((done) => setTimeout(() => done({ reloading: false }), 4000));
  void Promise.race([startMacApp(), waited]).then(({ reloading }) => {
    if (reloading) setTimeout(() => void openOwnVault(), 3000);
    else {
      void openOwnVault();
      // The same panel as N, and like N not over the import layer or the first-run setup, which have the screen to themselves.
      const checkIn = () => void (!importOpen.peek() && !onboardingOpen.peek() && openQuickLog());
      void startQuickLogKey(checkIn);
      // The menu bar item and the reminders, which keep Meridian useful while its window is closed.
      void startMenuBar(checkIn);
      void startReminders(() => ({ key: quickKey.peek().kind === "on", menuBar: menuBarUp.peek() }));
    }
  });
}
