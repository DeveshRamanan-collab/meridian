/**
 * The page's entry point (built by scripts/build.mjs into the single-file artifact).
 *
 * The frame is drawn at once and each screen waits for the core, which starts in its own
 * worker (src/workers/start.ts). The person's own vault opens first. Until the platform
 * layer hands this entry the Mac's vault folder, that vault is held in the worker's memory
 * for the session, and Settings says so. The demo vault is a second, separate core of
 * invented data that the first-run setup can open instead.
 */
import { createCore, createDemoCore } from "@/workers/start";
import { boot } from "./boot";
import { openOwnVault, setVaultStarters } from "./vaults";

const host = document.getElementById("app");
if (host) {
  boot(host);
  setVaultStarters({ own: () => createCore(), demo: () => createDemoCore() });
  void openOwnVault();
}
