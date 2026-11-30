/**
 * Preview of the whole app frame: `node tests/ui/shoot.mjs app [--hash timeline]`.
 * It runs on the mock core (seeded, invented data), so the top bar shows a "Demo data" chip.
 *
 * `window.demo` gives the screenshot tool handles for states that need a gesture.
 */
import { createMockMeridian } from "@/contracts/mock";
import { askQuestion } from "./ask/state";
import { boot } from "./boot";
import { core, startProblem } from "./core";
import { showFound, type FoundState } from "./downloads";
import { openImport, openReceipt, portalFrozen, startImport } from "./import/state";
import { propose, refine, week } from "./selection";
import { askOpen, paletteOpen, shortcutsOpen } from "./ui";
import { openDemoVault, openOwnVault, setVaultStarters } from "./vaults";
import { openLedger } from "./views/evidence/state";
import { openOnboarding } from "./views/prefs/onboarding-state";
import type { OnboardingStep } from "./views/prefs/prefs-rules";
import { writeWithClaude } from "./views/week/fable-state";

const host = document.getElementById("app")!;
const empty = new URLSearchParams(location.search).has("empty");
// `?noclaude` is a window where Claude cannot be asked: the app hides Claude's controls and answers offline.
const claude = !new URLSearchParams(location.search).has("noclaude");
boot(host, createMockMeridian({ empty, claude }));
// As on the real page, "Look around with demo data" in the first-run setup swaps the vault the
// preview started with for the invented one, and "Leave demo" brings the first one back.
// `?fail` makes the own vault refuse to open, to show what the app says then.
const fail = new URLSearchParams(location.search).has("fail");
setVaultStarters({
  own: async () => {
    if (fail) throw { code: "storage_unavailable", message: "The vault folder could not be read (preview)." };
    return createMockMeridian({ empty, claude });
  },
  demo: async () => createMockMeridian(),
});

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
    /** Vault switching: the demo vault, back to the vault the preview started with, or a failed start. */
    demoVault: () => openDemoVault(),
    ownVault: () => openOwnVault(),
    startProblem: () => startProblem.value,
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
    /** An export waiting in Downloads, in one of its states; `open` false leaves the import layer closed to show the top bar's button. */
    found: (state: FoundState = "new", open = true) => {
      const at = Math.floor(Date.now() / 1000) - 240;
      showFound({ file: { path: "~/Downloads/export.zip", name: "export.zip", bytes: 612_400_000, modifiedAt: at }, state, problem: state === "failed" ? "The system said: the file is in use by another app." : null, importedAt: state === "already" ? at - 7 * 86400 : undefined });
      if (open) openImport();
    },
    /** The note after "Import the latest export from Downloads" found nothing new. */
    nothingNew: () => {
      openImport();
      showFound(null, { since: Math.floor(Date.now() / 1000) - 6 * 86400 });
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
    /** The first-run setup at a step: welcome, vault, time, goals, claude or ready. Add `?empty` to the address for a vault with no imports. */
    onboarding: (step: OnboardingStep = "welcome") => openOnboarding(step),
    evidence: () => document.querySelector<HTMLElement>(".claim-open")?.click(),
    /** Claude's briefing for the week on screen, and the newest record of what was sent to Claude. */
    write: () => writeWithClaude(week.peek()),
    ledger: async () => {
      const [latest] = await core.peek()!.ai.ledger();
      if (latest) openLedger(latest.id);
    },
    narrow: () => {
      propose({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Sleep onset");
      refine({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Thursday night");
    },
  },
});

requestAnimationFrame(() => requestAnimationFrame(() => (document.documentElement.dataset.ready = "1")));
