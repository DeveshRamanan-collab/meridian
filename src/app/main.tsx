/**
 * The page's entry point (built by scripts/build.mjs into the single-file artifact).
 *
 * The frame is drawn at once and each screen waits for the core, which starts in its own
 * worker (src/workers/start.ts). The person's own vault opens first: from its folder on this
 * Mac in the installed app once full access is allowed, and held in the worker's memory for
 * the session anywhere else (src/app/disk-vault.ts decides, and Settings says which). The
 * demo vault is a second, separate core of invented data that the first-run setup can open
 * instead.
 */
import { createCore, createDemoCore } from "@/workers/start";
import { boot } from "./boot";
import { setDiskDeps, startOwnVault } from "./disk-vault";
import { openOwnVault, setVaultStarters } from "./vaults";

const host = document.getElementById("app");
if (host) {
  boot(host);
  setDiskDeps({ createCore });
  setVaultStarters({ own: startOwnVault, demo: () => createDemoCore() });
  void openOwnVault();
}
