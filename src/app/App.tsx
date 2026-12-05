/**
 * The application root: the frame, the global keys, and the view for the current route.
 *
 * It owns nothing about health data. It reads the vault's state and the list of weeks from
 * the core so the top bar is right, and hands everything else to the views.
 */
import { useEffect, useRef } from "preact/hooks";
import type { IsoWeek, VaultInfo } from "@/contracts";
import { installAura, installTooltips } from "@/ui/kit";
import { core, invalidateResources, startProblem } from "./core";
import { backUpNow, backupsOn, installBackupAfterImport } from "./backups";
import { downloadsWatched, importLatest } from "./downloads";
import { bindKeys, installHotkeys, useHotkeys, type Binding } from "./hotkeys";
import { installMacWindow } from "./mac-app";
import { destinationById, destinations, go, route } from "./routes";
import { NO_WEEK, backToWeek, canStepForward, isNarrowed, setDisplayZone, setViewSnapshot, setWeek, setWeeks, stepBack, stepForward, stepWeek, week, weekOf, weeks } from "./selection";
import { EvidenceDrawer } from "./evidence/EvidenceDrawer";
import { ImportOverlay, installWindowDrop } from "./import/ImportOverlay";
import { closeImport, importOpen, openImport } from "./import/state";
import { Ask } from "./shell/Ask";
import { Palette } from "./shell/Palette";
import { Hud, MoreSheet, Rail, TabBar } from "./shell/Shell";
import { Shortcuts } from "./shell/Shortcuts";
import { StartProblem } from "./shell/StartProblem";
import { KeepNote } from "./shell/KeepNote";
import { WindowNote } from "./shell/WindowNote";
import { announce, announcement, askOpen, closeTopOverlay, cycleAppearance, evidenceTarget, installAppearance, moreOpen, motionChoice, paletteOpen, quickLogOpen, shortcutsOpen } from "./ui";
import { views } from "./views";
import { QuickLog, closeQuickLog, openQuickLog } from "./views/log/QuickLog";
import { Onboarding } from "./views/prefs/Onboarding";
import { closeOnboarding, onboardingOpen, openOnboarding, wasOnboarded } from "./views/prefs/onboarding-state";
import { overlayOpen } from "./overlays";
import { motionFromSetting, shouldOnboard } from "./views/prefs/prefs-rules";
import { Soon } from "./views/Soon";
import { installBriefAfterImport } from "./views/week/after-import";

function globalKeys(): Binding[] {
  const list: Binding[] = destinations
    .filter((d) => d.key)
    .map((d) => ({ combo: d.key!, label: d.label, group: "Go to" as const, run: () => go(d.id) }));
  list.push(
    { combo: "mod+,", label: "Settings", group: "Go to", run: () => go("prefs") },
    { combo: "mod+k", label: "Search everything", group: "General", run: () => (paletteOpen.value = !paletteOpen.value) },
    { combo: ["/", "mod+l"], label: "Ask a question", group: "General", run: () => (askOpen.value = true) },
    { combo: "?", label: "Show these shortcuts", group: "General", run: () => (shortcutsOpen.value = !shortcutsOpen.value) },
    { combo: "mod+o", label: "Import a Health export", group: "General", run: openImport },
    // PLAN.md 13: N is a new quick log entry. Not over the import layer or the first-run setup, which have the screen to themselves.
    { combo: "n", label: "Quick check-in", group: "General", when: () => !importOpen.value && !onboardingOpen.value, run: openQuickLog },
    {
      combo: "Escape",
      label: "Close the panel on top",
      group: "General",
      inFields: true,
      when: overlayOpen,
      // The import layer sits above everything except the palette and the shortcut list; first-run setup sits just under it.
      run: () => {
        if (paletteOpen.value || shortcutsOpen.value) closeTopOverlay();
        else if (quickLogOpen.value) closeQuickLog();
        else if (importOpen.value) closeImport();
        else if (onboardingOpen.value) closeOnboarding();
        else closeTopOverlay();
      },
    },
    // A trial runs over its own dates and the week is not shown on Experiments, so the week keys rest there.
    { combo: "[", label: "Previous week", group: "Time", when: () => route.peek() !== "experiments", run: () => stepWeek(-1) },
    { combo: "]", label: "Next week", group: "Time", when: () => route.peek() !== "experiments", run: () => stepWeek(1) },
    { combo: "Backspace", label: "Back one step in the selection", group: "Selection", when: () => isNarrowed.value, run: () => void stepBack() },
    { combo: "shift+Backspace", label: "Back to the whole week", group: "Selection", when: () => isNarrowed.value, run: backToWeek },
    { combo: "mod+shift+z", label: "Forward one step in the selection", group: "Selection", when: () => canStepForward.value, run: () => void stepForward() },
    {
      combo: "mod+shift+a",
      label: "Change appearance",
      group: "View",
      run: () => {
        const next = cycleAppearance();
        announce(next === "system" ? "Appearance follows the system" : next === "night" ? "Night appearance" : "Daylight appearance");
      },
    },
  );
  return list;
}

/** Keeps the top bar's facts (zone, snapshot, weeks) in step with the vault. */
function useVaultState(): void {
  const c = core.value;
  useEffect(() => {
    if (!c) return;
    let alive = true;
    let lastHead: string | null = null;
    // The week this effect chose when the vault listed none. It may be replaced by a better one; a week the person chose may not.
    let placed: IsoWeek | null = null;
    const apply = async (info: VaultInfo) => {
      if (!alive) return;
      // Only a newly published snapshot moves the view. A change of settings leaves an earlier snapshot you were looking at in place.
      if (info.head && info.head !== lastHead) setViewSnapshot(info.head);
      lastHead = info.head;
      const list = await c.briefing.weeks().catch((): IsoWeek[] => []);
      if (!alive) return;
      setWeeks(list);
      // Open on the newest week that has data, unless the user already moved. The contract
      // does not promise an order, so the newest is found, not assumed to be last.
      const latest = list.reduce<IsoWeek | undefined>((a, b) => (a === undefined || b > a ? b : a), undefined);
      if (latest) {
        if (!list.includes(week.peek())) setWeek(latest);
        return;
      }
      // The core lists no week it can brief on. Show the week of the newest record when there
      // is one, so every other screen opens where the data is, and the present week otherwise.
      if (week.peek() !== NO_WEEK && week.peek() !== placed) return;
      const newest = info.snapshots.find((s) => s.id === info.head)?.lastRecord;
      placed = weekOf(newest ?? Date.now() / 1000);
      if (placed !== week.peek()) setWeek(placed);
    };
    c.vault
      .settings()
      .then((s) => {
        if (!alive) return;
        setDisplayZone(s.displayZone);
        // The vault's motion setting wins over what this window last remembered.
        motionChoice.value = motionFromSetting(s.reducedMotion);
      })
      .catch(() => {});
    c.vault.info().then((info) => {
      // A vault that has never had an import opens on the first-run setup, once. Not over the import
      // layer: someone who is already importing has passed the welcome.
      // Nor over a setup that is already open: a vault moved to this Mac from inside the setup stays on its step.
      if (alive && !importOpen.peek() && !onboardingOpen.peek() && shouldOnboard(info, wasOnboarded())) openOnboarding();
      return apply(info);
    }, () => {});
    const stop = c.vault.onChange((info) => {
      invalidateResources();
      void apply(info);
    });
    return () => {
      alive = false;
      stop();
    };
  }, [c]);
}

export function App() {
  const current = route.value;
  const mainRef = useRef<HTMLElement>(null);
  const first = useRef(true);

  useEffect(() => {
    const stops = [installAppearance(), installHotkeys(), installAura(), installTooltips(), installWindowDrop(), installMacWindow(), installBriefAfterImport(), installBackupAfterImport(), bindKeys(globalKeys())];
    return () => stops.forEach((stop) => stop());
  }, []);
  // PLAN.md 13 gives the File menu's "Import latest from Downloads" this key; it exists only where Downloads is looked at.
  const watched = downloadsWatched.value;
  useHotkeys(() => (watched ? [{ combo: "mod+i", label: "Import the latest export from Downloads", group: "General", run: () => void importLatest() }] : []), [watched]);
  // "Back Up Vault Now" (PLAN.md 13): Settings shows the progress, so the key goes there first.
  const canBackUp = backupsOn.value;
  useHotkeys(() => (canBackUp ? [{ combo: "mod+shift+b", label: "Back up the vault now", group: "General", run: () => (go("prefs"), void backUpNow()) }] : []), [canBackUp]);
  useVaultState();

  // A new destination: tell screen readers, move focus to the view, start at the top.
  useEffect(() => {
    const d = destinationById.get(current);
    document.title = d ? `${d.label} · Meridian` : "Meridian";
    if (first.current) {
      first.current = false;
      return;
    }
    moreOpen.value = false;
    announce(d?.label ?? "");
    window.scrollTo(0, 0);
    mainRef.current?.focus({ preventScroll: true });
  }, [current]);

  // The week list drives the stepper; touching the signal here keeps App subscribed.
  void weeks.value;
  const View = views[current];
  // No core, and starting one failed: say so in place of the screen.
  const problem = core.value ? null : startProblem.value;
  return (
    <>
      <div class="app-ambient" aria-hidden="true" />
      <div class="app" data-route={current}>
        <a class="visually-hidden" href="#main" onClick={(e) => (e.preventDefault(), mainRef.current?.focus())}>
          Skip to the content
        </a>
        <Rail />
        <Hud />
        <main id="main" ref={mainRef} class="view" tabIndex={-1} key={current}>
          {problem ? <StartProblem problem={problem} /> : View ? <View /> : <Soon route={current} />}
        </main>
        <TabBar />
        <MoreSheet />
      </div>
      <EvidenceDrawer />
      <Ask />
      <Onboarding />
      <ImportOverlay />
      <QuickLog />
      <Palette />
      <Shortcuts />
      <WindowNote />
      <KeepNote />
      <div class="visually-hidden" role="status" aria-live="polite">
        {announcement.value}
      </div>
    </>
  );
}
