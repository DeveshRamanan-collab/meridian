/**
 * Preview of the whole app frame: `node tests/ui/shoot.mjs app [--hash timeline]`.
 * It runs on a stand-in core with invented data, so the top bar shows a "Demo data" chip.
 *
 * `window.demo` gives the screenshot tool handles for states that need a gesture.
 */
import { createStubCore } from "../../tests/ui/stub-core";
import { boot } from "./boot";
import { propose, refine } from "./selection";
import { askOpen, paletteOpen, shortcutsOpen } from "./ui";

const host = document.getElementById("app")!;
const empty = new URLSearchParams(location.search).has("empty");
boot(host, createStubCore({ empty }));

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
    ask: () => (askOpen.value = true),
    evidence: () => document.querySelector<HTMLElement>(".claim-open")?.click(),
    narrow: () => {
      propose({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Sleep onset");
      refine({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Thursday night");
    },
  },
});

requestAnimationFrame(() => requestAnimationFrame(() => (document.documentElement.dataset.ready = "1")));
