/**
 * Preview of the whole app frame: `node tests/ui/shoot.mjs app [--hash timeline]`.
 * It runs on the mock core (seeded, invented data), so the top bar shows a "Demo data" chip.
 *
 * `window.demo` gives the screenshot tool handles for states that need a gesture.
 */
import { createMockMeridian } from "@/contracts/mock";
import { askQuestion } from "./ask/state";
import { boot } from "./boot";
import { core } from "./core";
import { openImport, openReceipt, portalFrozen, startImport } from "./import/state";
import { propose, refine } from "./selection";
import { askOpen, paletteOpen, shortcutsOpen } from "./ui";

const host = document.getElementById("app")!;
const empty = new URLSearchParams(location.search).has("empty");
boot(host, createMockMeridian({ empty }));

Object.assign(window, {
  demo: {
    palette: (q = "") => {
      paletteOpen.value = true;
      setTimeout(() => {
        const input = document.querySelector<HTMLInputElement>(".palette-input input");
        if (input && q) {
          input.value = q;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }, 60);
    },
    shortcuts: () => (shortcutsOpen.value = true),
    /** The import layer: idle, part-way through an invented file, a file that is not an export, or a receipt by outcome. */
    importer: () => openImport(),
    importing: (hide = false) => {
      portalFrozen.value = true;
      if (!hide) openImport();
      startImport(new File([new Uint8Array(48_000_000)], "export.zip", { type: "application/zip" }));
    },
    notExport: () => {
      openImport();
      startImport(new File(["x"], "holiday.jpg"));
    },
    receipt: async (outcome = "published") => {
      const all = await core.peek()!.ingest.receipts();
      const r = all.find((x) => x.outcome === outcome);
      if (r) openReceipt(r.importId);
    },
    ask: (q?: string) => {
      askOpen.value = true;
      if (q) askQuestion(q);
    },
    evidence: () => document.querySelector<HTMLElement>(".claim-open")?.click(),
    narrow: () => {
      propose({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Sleep onset");
      refine({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Thursday night");
    },
  },
});

requestAnimationFrame(() => requestAnimationFrame(() => (document.documentElement.dataset.ready = "1")));
