/**
 * The page's entry point (built by scripts/build.mjs into the single-file artifact).
 *
 * Until the core build wires the real core in through the platform layer, the page starts
 * with whatever `globalThis.__meridianCore` holds, and otherwise with no core at all.
 */
import type { MeridianCore } from "@/contracts";
import { boot } from "./boot";

const host = document.getElementById("app");
if (host) boot(host, (globalThis as { __meridianCore?: MeridianCore }).__meridianCore);
