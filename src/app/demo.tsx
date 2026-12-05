/**
 * Preview of the whole app frame: `node tests/ui/shoot.mjs app [--hash timeline]`.
 * It runs on the mock core (seeded, invented data), so the top bar shows a "Demo data" chip.
 *
 * `window.demo` gives the screenshot tool handles for states that need a gesture.
 */
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { askQuestion } from "./ask/state";
import { boot } from "./boot";
import { core, invalidateResources, startProblem } from "./core";
import { showBackups, type BackupFile, type BackupList, type BackupRun, type RestoreRun } from "./backups";
import { experimentsDemo } from "./demo-experiments";
import { showFound, type FoundState } from "./downloads";
import { openImport, openReceipt, portalFrozen, startImport } from "./import/state";
import { showMacApp, type InstallRun, type QuickKey, type QuickKeyRun } from "./mac-app";
import { displayZone, propose, refine, week } from "./selection";
import { askOpen, paletteOpen, shortcutsOpen } from "./ui";
import { openDemoVault, openOwnVault, setVaultStarters } from "./vaults";
import { raycastBody, regionById, surfacePointOf, type RegionId } from "@/ui/atlas";
import type { PinDraft } from "./views/body/soreness-rules";
import { patchPin, pinChosen, pinMode, placePin, savePin } from "./views/body/soreness-state";
import type { SpanId } from "./views/body/trend-rules";
import { trendSpan, trendsOpen } from "./views/body/trend-state";
import { openLedger } from "./views/evidence/state";
import { trialClock } from "./views/experiments/experiments-state";
import { chooseForm, logClock, patchDraft, saveDraft } from "./views/log/log-state";
import { saveDose } from "./views/meds/meds-actions";
import { medFormOf, newDoseForm, newMedForm } from "./views/meds/meds-rules";
import { doseForm, medForm } from "./views/meds/meds-state";
import { goalWords } from "./views/whatif/change-rules";
import { askedGoal, findFit, findSmallest, findTrades, fitDay, fitKind, fitMin, goalMin, goalWhat, resetChange, sleepWay, take, tool, tradePick } from "./views/whatif/change-state";
import { inOrder, weekAfter } from "./views/whatif/plan-rules";
import { addBlock, choose as choosePlanBlock, nudge, plan as planOnScreen, planNow, renameBlock, saveScenario, setBuffer, setTitle, startPlan } from "./views/whatif/plan-state";
import { openQuickLog } from "./views/log/QuickLog";
import type { Draft, FormId } from "./views/log/log-rules";
import { openOnboarding } from "./views/prefs/onboarding-state";
import type { OnboardingStep } from "./views/prefs/prefs-rules";
import { writeWithClaude } from "./views/week/fable-state";

const host = document.getElementById("app")!;
// The invented person's data ends at a fixed moment. The Log reads its clock from there, so "today" in a preview is the last day that has data.
const opened = Date.now();
logClock.now = () => DEFAULT_NOW + Math.floor((Date.now() - opened) / 1000);
trialClock.now = logClock.now;
planNow.now = logClock.now;
const empty = new URLSearchParams(location.search).has("empty");
// `?noclaude` is a window where Claude cannot be asked: the app hides Claude's controls and answers offline.
const claude = !new URLSearchParams(location.search).has("noclaude");
// Medications are logged by hand, because Apple Health's export carries no medication log. `?health` is a vault
// whose export did carry doses, to see how such a dose is marked; `?nomeds` is a vault with no medicines yet.
const medications = !new URLSearchParams(location.search).has("nomeds");
const medicationsHealth = new URLSearchParams(location.search).has("health");
boot(host, createMockMeridian({ empty, claude, medications, medicationsHealth }));
// As on the real page, "Look around with demo data" in the first-run setup swaps the vault the
// preview started with for the invented one, and "Leave demo" brings the first one back.
// `?fail` makes the own vault refuse to open, to show what the app says then; `?fail=newer`
// is a vault saved by a newer Meridian, in the core's words (NOTES S49).
const fail = new URLSearchParams(location.search).get("fail");
setVaultStarters({
  own: async () => {
    if (fail === "newer") throw { code: "storage_unavailable", message: "This vault was saved by a newer version of Meridian. Update Meridian to open it; nothing in the vault was changed.", detail: { kind: "newer_format", found: 2, supported: 1 } };
    if (fail !== null) throw { code: "storage_unavailable", message: "The vault folder could not be read (preview)." };
    return createMockMeridian({ empty, claude, medications, medicationsHealth });
  },
  demo: async () => createMockMeridian({ medicationsHealth }),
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
    /** The Log: the quick check-in panel, a form of one kind with some answers filled in, and saving it. */
    quickLog: () => openQuickLog(),
    logForm: (form: FormId, patch: Partial<Draft> = {}) => {
      chooseForm(form);
      patchDraft(patch);
    },
    logSave: () => saveDraft(),
    /**
     * Soreness pins on the Body screen: pin mode, a pin where a ray from the front (or the back) meets the skin at a
     * height and a sideways offset in metres, filled in; saving it; and picking a saved entry.
     */
    soreMode: (on = true) => (pinMode.value = on),
    sorePin: (x: number, y: number, patch: Partial<Pick<PinDraft, "intensity" | "type" | "note">> = {}, back = false) => {
      const hit = raycastBody([x, y, back ? -2 : 2], [0, 0, back ? 1 : -1]);
      if (!hit) return null;
      placePin(hit.region, hit.point);
      patchPin(patch);
      propose({ region: hit.region }, { view: "body", gesture: "click" }, regionById[hit.region].label);
      return hit.region;
    },
    soreSave: () => savePin(),
    /**
     * An invented run of soreness in one region, written to the preview's vault: an older
     * episode that closed with an entry of 0, one still open, and a climbing session written
     * down in the Log the evening before it began.
     */
    soreStory: async (region: RegionId = "leftForearm") => {
      const c = core.peek()!;
      const now = logClock.now();
      const point = surfacePointOf(region);
      const pin = (daysAgo: number, intensity: number, type: "ache" | "tight", note?: string) => {
        const t = now - Math.round(daysAgo * 86400);
        return c.logs.add({ kind: "soreness", key: "soreness", value: intensity, recordedAt: t, refersTo: { start: t, end: t }, lane: "app", pin: { region, point, intensity, type }, ...(note ? { note } : {}) });
      };
      await pin(17, 5, "tight", "After the long session on the wall");
      await pin(16, 3, "tight");
      await pin(14.5, 0, "tight");
      const climbed = now - Math.round(2.8 * 86400);
      await c.logs.add({ kind: "climb", key: "bouldering", value: "V4 overhang, crimps, five attempts", recordedAt: climbed + 5400, refersTo: { start: climbed, end: climbed + 5400 }, lane: "app" });
      await pin(2.2, 6, "ache", "Worse on small holds");
      await pin(1, 4, "ache");
      invalidateResources();
      propose({ region }, { view: "body", gesture: "click" }, regionById[region].label);
    },
    soreChoose: (id: string | null) => (pinChosen.value = id),
    /** The Body screen with a region picked, and the trends under the body over a span, shown or folded away. */
    region: (id: RegionId) => propose({ region: id }, { view: "body", gesture: "click" }, regionById[id].label),
    trends: (span: SpanId = "3m", open = true) => {
      trendSpan.value = span;
      trendsOpen.value = open;
    },
    /**
     * What if?: the usual week; the plan's worked example (lights-out 45 minutes earlier on four
     * nights); a chosen workout with time needed around it; a class that runs into a workout; the
     * example saved as a scenario; or a usual week that is empty because every recent week counts
     * as travel (the usual week comes back once those weeks are counted); or a night like none
     * recorded, for which only the arithmetic is given.
     */
    plan: async (state: "usual" | "example" | "chosen" | "conflict" | "saved" | "away" | "outside" = "usual") => {
      location.hash = "whatif";
      const c = core.peek();
      if (state === "away" && c) {
        const read = c.planner.usualWeek.bind(c.planner);
        c.planner.usualWeek = async (week, o) => {
          const u = await read(week, o);
          if (o?.includeMarked) return u;
          const excluded = Array.from({ length: 26 }, (_, i) => ({ week: weekAfter(week, -(i + 1)) ?? week, reason: "travel" }));
          return { ...u, fromWeeks: [], excluded, nights: u.nights.map((n) => ({ ...n, bedtime: null, wake: null })), workouts: [], blocks: [] };
        };
      }
      await startPlan("usual");
      const blocks = inOrder(planOnScreen.peek()?.blocks ?? []);
      const nights = blocks.filter((b) => b.kind === "sleep");
      const workout = blocks.find((b) => b.kind === "workout");
      if (state === "example" || state === "saved") for (const n of nights.slice(1, 5)) nudge(n.id, "start", -45);
      if (state === "chosen" && workout) {
        renameBlock(workout.id, "Gym with Priya");
        setBuffer(workout.id, "before", 20);
        setBuffer(workout.id, "after", 30);
      }
      if (state === "conflict") {
        addBlock("class", 1, 18 * 60);
        choosePlanBlock(null);
      }
      if (state === "saved") {
        setTitle("Earlier nights");
        await saveScenario();
        choosePlanBlock(null);
      }
      // A night like none recorded: lights-out at 4 am, up at 6.
      if (state === "outside" && nights[2]) {
        nudge(nights[2].id, "start", 5 * 60);
        nudge(nights[2].id, "end", -60);
        choosePlanBlock(null);
      }
      if (state === "example") choosePlanBlock(null);
    },
    /**
     * What if?, finding a change: the smallest change for three more hours of sleep opportunity; a
     * goal no change can reach; an hour more of open evening, which is searched and not solved
     * exactly; where half an hour of study on Wednesday could come from; the trade-off chart, as
     * it opens or with a week chosen; or a change just taken.
     */
    find: async (state: "smallest" | "cannot" | "evening" | "fit" | "trade" | "week" | "taken" = "smallest") => {
      location.hash = "whatif";
      await startPlan("usual");
      choosePlanBlock(null);
      resetChange();
      const c = core.peek();
      const p = planOnScreen.peek();
      if (!c || !p) return;
      if (state === "smallest" || state === "cannot" || state === "evening" || state === "taken") {
        goalWhat.value = state === "evening" ? "evening" : "sleep";
        goalMin.value = state === "cannot" ? 600 : state === "evening" ? 60 : 180;
        // Ten more hours by getting up later is more than the week has room for: Saturday's tennis is in the way.
        sleepWay.value = state === "cannot" ? "later" : "earlier";
        findSmallest();
        if (state === "taken") {
          const goal = askedGoal.peek()!;
          const s = await c.planner.minimumChange({ week: p.week, blocks: p.blocks, goal, constraints: p.constraints, zone: p.zone });
          if (s.best) take(s.best.blocks, `The plan now has ${goalWords(s.goal)}.`);
        }
      }
      if (state === "fit") {
        tool.value = "fit";
        fitKind.value = "study";
        fitMin.value = 30;
        fitDay.value = 2;
        findFit();
      }
      if (state === "trade" || state === "week") {
        tool.value = "trade";
        findTrades();
        if (state === "week") {
          const f = await c.planner.frontier({ week: p.week, blocks: p.blocks, constraints: p.constraints, zone: p.zone });
          tradePick.value = f.shown.find((id) => id !== "current") ?? null;
        }
      }
    },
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
    /**
     * Settings with the backup controls in one of their states (list, copying, done, failed, discarded, confirm, passphrase, restoring, restored, empty).
     * `auto` shows "Back up after each import" turned on, with the line as after an import (done or failed).
     */
    backups: (state = "list", auto = false) => {
      const at = Math.floor(Date.now() / 1000) - 3600;
      const folder = "~/Documents/Meridian Backups";
      const name = (daysAgo: number) => {
        const d = new Date((at - daysAgo * 86400) * 1000);
        const p = (n: number) => String(n).padStart(2, "0");
        return `meridian-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}00`;
      };
      const images: BackupFile[] = [0, 7, 14, 21, 28, 35, 42, 49].map((d, i) => ({ image: `/Users/you/Documents/Meridian Backups/${name(d)}.dmg`, name: name(d), bytes: 48_200_000 - i * 1_900_000, modifiedAt: at - d * 86400 }));
      const list: BackupList = { state: "ready", folder, images: state === "empty" ? [] : images, problem: null };
      const one = images[1]!;
      const run: BackupRun =
        state === "copying"
          ? { kind: "copying", bytes: 18_400_000, total: 48_200_000 }
          : state === "done"
            ? { kind: "done", image: images[0]!.image, bytes: images[0]!.bytes, at }
            : state === "failed"
              ? { kind: "failed", problem: "That folder could not be found or created. If it is on an external drive, check that the drive is connected. The system said: no such file or directory, mkdir '/Volumes/Archive/Meridian Backups'", pending: { path: name(0), digest: "0".repeat(64) } }
              : state === "discarded"
                ? { kind: "discarded" }
                : { kind: "idle" };
      const restore: RestoreRun =
        state === "confirm"
          ? { kind: "confirm", backup: one, askPassphrase: false, problem: null }
          : state === "passphrase"
            ? { kind: "confirm", backup: one, askPassphrase: true, problem: null }
            : state === "restoring"
              ? { kind: "restoring", backup: one, bytes: 21_000_000, total: 46_300_000 }
              : state === "restored"
                ? { kind: "done", backup: one, saved: images[0]!.image, vault: { head: "s13", snapshots: Array.from({ length: 13 }, (_, i) => ({ id: `s${i + 1}`, importedAt: at - (12 - i) * 7 * 86400 })) as never } }
                : { kind: "idle" };
      showBackups({ on: true, folder: state === "failed" ? "/Volumes/Archive/Meridian Backups" : folder, list, run, restore, afterImport: auto, auto });
      location.hash = "prefs";
    },
    /**
     * Meridian as a Mac app. `macWindow()` lays the frame out as in the app's own window, with
     * stand-ins for the window's three buttons where macOS draws them; `reopen()` shows the
     * request to quit and open the app again; `install(state, run)` shows the offer in Settings
     * (available, installed or unavailable; idle, asking, installed, cancelled or failed).
     */
    macWindow: (on = true) => {
      showMacApp({ state: on ? { kind: "window", look: "applied" } : { kind: "checking" } });
      document.getElementById("demo-window-buttons")?.remove();
      if (!on) return;
      const lights = document.createElement("div");
      lights.id = "demo-window-buttons";
      lights.setAttribute("aria-hidden", "true");
      lights.style.cssText = "position:fixed;top:18px;left:18px;z-index:1000;display:flex;gap:8px;pointer-events:none";
      for (const colour of ["#ff5f57", "#febc2e", "#28c840"]) {
        const dot = document.createElement("span");
        dot.style.cssText = `width:12px;height:12px;border-radius:50%;background:${colour};box-shadow:inset 0 0 0 0.5px rgba(0,0,0,0.2)`;
        lights.append(dot);
      }
      document.body.append(lights);
    },
    reopen: () => showMacApp({ state: { kind: "window", look: "next_open" }, reopenClosed: false }),
    /** Settings in the app's own window with the row about Option-Shift-L (on, ask, denied, taken, full, failed; idle, asking or done). */
    quickKey: (state: "on" | "ask" | "denied" | "taken" | "full" | "failed" = "ask", run: QuickKeyRun = "idle") => {
      const key: QuickKey = state === "ask" || state === "denied" ? { kind: "ask", denied: state === "denied" } : { kind: state };
      showMacApp({ state: { kind: "window", look: "applied" }, key, keyRun: run });
      location.hash = "prefs";
    },
    install: (state: "available" | "installed" | "unavailable" = "available", run: InstallRun = "idle") => {
      showMacApp({ state: { kind: "page", install: state }, run });
      location.hash = "prefs";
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
    /**
     * Experiments: `experiment(step, variant)` is the designer at a step; `trial(state)` a trial's page or the list;
     * `readout(kind)` a readout with each verdict; `replication()` the original, its repeat and both combined.
     * Each resolves once the state is on screen. See demo-experiments.ts for the states.
     */
    ...experimentsDemo,
    /**
     * Medications: the dose form for the first medicine in the list, set to now ("new"), or the form asking before a
     * second dose, after a dose of the as-needed medicine was logged a moment ago ("near"); and the medicine form,
     * empty ("new") or filled from the first medicine ("edit").
     */
    dose: async (state: "new" | "near" = "new") => {
      location.hash = "meds";
      const c = core.peek()!;
      const now = logClock.now();
      const medicines = await c.medications.list();
      const m = state === "near" ? medicines.find((x) => !x.schedule) : medicines[0];
      if (!m) return;
      if (state === "near") {
        await c.medications.addDose({ medication: m.id, at: now - 240, status: "taken" });
        invalidateResources();
      }
      doseForm.value = newDoseForm(m.id, now, displayZone.peek());
      if (state === "near") await saveDose(medicines, false);
    },
    medicine: async (state: "new" | "edit" = "new") => {
      location.hash = "meds";
      const [first] = await core.peek()!.medications.list();
      medForm.value = state === "edit" && first ? medFormOf(first) : newMedForm();
    },
    narrow: () => {
      propose({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Sleep onset");
      refine({ metrics: ["sleep.onset"] }, { view: "week", gesture: "click" }, "Thursday night");
    },
  },
});

requestAnimationFrame(() => requestAnimationFrame(() => (document.documentElement.dataset.ready = "1")));
