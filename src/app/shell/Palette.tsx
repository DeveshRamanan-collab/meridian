/**
 * The command palette (PLAN.md 13, ⌘K): fuzzy search over every destination, action, week
 * and metric. Arrow keys move, Return runs, Escape closes.
 *
 * Natural-language queries ("sleep vs HRV last 90 days") are parsed by the core's offline
 * grammar and arrive here as one more provider when that exists; the palette itself only
 * ranks and runs commands.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { MetricInfo } from "@/contracts";
import type { Medication } from "@/contracts/medications";
import { colorForMetric } from "@/design/tokens";
import { formatWeek } from "@/ui/format";
import { FamilyDot, Icon, Keys, useFocusReturn, type IconName, type Tone } from "@/ui/kit";
import { core, useResource } from "../core";
import { fuzzyScore } from "../fuzzy";
import { comboLabel } from "../hotkeys";
import { macApp, pointAtInstall } from "../mac-app";
import { backUpNow, backupsOn } from "../backups";
import { downloadsWatched, importLatest } from "../downloads";
import { openImport } from "../import/state";
import { destinations, go } from "../routes";
import { backToWeek, isNarrowed, propose, setWeek, stepWeek, viewSnapshot, weeks } from "../selection";
import { appearance, askOpen, cycleAppearance, motionChoice, paletteOpen, shortcutsOpen } from "../ui";
import { openQuickLog } from "../views/log/QuickLog";
import { openDoseForm } from "../views/meds/meds-actions";
import { leaveDemo, onDemo } from "../vaults";

export interface Command {
  id: string;
  group: "Go to" | "Actions" | "Medications" | "Weeks" | "Metrics";
  title: string;
  hint?: string;
  keys?: string;
  icon?: IconName;
  tone?: Tone;
  /** Extra words that should match: synonyms, the metric id. */
  words?: string;
  run(): void;
}

function useCommands(): Command[] {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const metrics = useResource<MetricInfo[]>(c && paletteOpen.value ? `metrics:${snapshot}` : null, () => c!.query.metrics());
  // The same key and question as the Medications screen, so the two share one answer.
  const medicines = useResource<Medication[]>(c && paletteOpen.value ? `meds:list:${snapshot}` : null, () => c!.medications.list({ includeArchived: true }));
  const weekList = weeks.value;
  const narrowed = isNarrowed.value;
  const look = appearance.value;
  const motion = motionChoice.value;
  const demo = onDemo.value;
  const watched = downloadsWatched.value;
  const canBackUp = backupsOn.value;
  const canInstall = macApp.value.kind === "page" && macApp.value.install === "available";
  return useMemo(() => {
    const out: Command[] = [];
    for (const d of destinations) {
      out.push({ id: `go:${d.id}`, group: "Go to", title: d.label, hint: d.purpose, keys: d.key, icon: d.icon, run: () => go(d.id) });
    }
    out.push(
      { id: "act:ask", group: "Actions", title: "Ask a question", hint: "In plain English", keys: "/", icon: "ask", run: () => (askOpen.value = true) },
      { id: "act:import", group: "Actions", title: "Import a Health export", hint: "Opens the import screen", keys: comboLabel("mod+o"), icon: "import", words: "zip airdrop", run: openImport },
      { id: "act:quicklog", group: "Actions", title: "Quick check-in", hint: "Rate how you feel right now", keys: "N", icon: "log", words: "log rating energy fog mood journal entry note", run: openQuickLog },
      ...(watched ? [{ id: "act:import-latest", group: "Actions", title: "Import the latest export from Downloads", hint: "Looks in Downloads now", keys: comboLabel("mod+i"), icon: "import", words: "zip airdrop newest auto", run: () => void importLatest() } satisfies Command] : []),
      ...(canBackUp ? [{ id: "act:backup", group: "Actions", title: "Back up the vault now", hint: "An encrypted image in your backup folder", keys: comboLabel("mod+shift+b"), icon: "lock", words: "backup save copy restore", run: () => (go("prefs"), void backUpNow()) } satisfies Command] : []),
      ...(canInstall ? [{ id: "act:install", group: "Actions", title: "Install Meridian for Mac", hint: "Opens Settings at the install button", icon: "arrowDown", words: "mac app desktop dock download", run: () => (go("prefs"), pointAtInstall()) } satisfies Command] : []),
      { id: "act:prev", group: "Actions", title: "Previous week", keys: "[", icon: "chevronLeft", run: () => stepWeek(-1) },
      { id: "act:next", group: "Actions", title: "Next week", keys: "]", icon: "chevronRight", run: () => stepWeek(1) },
      { id: "act:keys", group: "Actions", title: "Keyboard shortcuts", keys: "?", icon: "keyboard", words: "hotkeys help", run: () => (shortcutsOpen.value = true) },
      {
        id: "act:theme",
        group: "Actions",
        title: "Change appearance",
        hint: look === "system" ? "Following the system" : look === "night" ? "Night" : "Daylight",
        icon: look === "daylight" ? "sun" : "moon",
        words: "theme dark light night daylight",
        run: () => void cycleAppearance(),
      },
      {
        id: "act:motion",
        group: "Actions",
        title: motion === "reduced" ? "Restore motion" : "Reduce motion",
        hint: "Animations become short cross-fades",
        icon: "play",
        words: "animation accessibility",
        run: () => (motionChoice.value = motion === "reduced" ? "system" : "reduced"),
      },
    );
    // One command for each medicine in the list: it opens the dose form on the Medications screen, set to that medicine and this moment.
    for (const m of medicines.data ?? []) {
      if (m.archived) continue;
      out.push({ id: `dose:${m.id}`, group: "Medications", title: `Log a dose of ${m.name}`, hint: "Opens the dose form, set to now", icon: "pill", words: "medication medicine tablet taken skipped dose", run: () => openDoseForm(m.id) });
    }
    if (narrowed) {
      out.push({ id: "act:week", group: "Actions", title: "Back to the whole week", keys: "⇧ ⌫", icon: "undo", run: backToWeek });
    }
    if (demo) {
      out.push({ id: "act:leave-demo", group: "Actions", title: "Leave the demo", hint: "Opens your own vault", icon: "undo", words: "exit quit demo data own vault", run: () => void leaveDemo() });
    }
    for (const w of weekList.slice(-16).reverse()) {
      out.push({ id: `week:${w}`, group: "Weeks", title: formatWeek(w, { dates: true, year: false }), hint: w, icon: "calendar", words: w, run: () => (setWeek(w), go("week")) });
    }
    for (const m of metrics.data ?? []) {
      out.push({
        id: `metric:${m.id}`,
        group: "Metrics",
        title: m.label,
        hint: "Open in Timeline",
        tone: colorForMetric(m.id, m.family),
        words: `${m.id} ${m.family}`,
        run: () => {
          propose({ metrics: [m.id] }, { view: "palette", gesture: "query" }, m.label);
          go("timeline");
        },
      });
    }
    return out;
  }, [metrics.data, medicines.data, weekList, narrowed, look, motion, demo, watched, canBackUp, canInstall]);
}

export function Palette() {
  const open = paletteOpen.value;
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusReturn(open, panelRef);
  const commands = useCommands();

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return commands.filter((c) => c.group === "Go to" || c.group === "Actions");
    return commands
      .map((c) => ({ c, s: Math.max(fuzzyScore(q, c.title), c.words ? fuzzyScore(q, c.words) - 40 : -1, c.hint ? fuzzyScore(q, c.hint) - 120 : -1) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 40)
      .map((x) => x.c);
  }, [commands, query]);

  // Emptied and focused in the same task as the opening, so text typed straight after the shortcut is neither lost nor wiped a moment later.
  useLayoutEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    inputRef.current?.focus();
    const id = setTimeout(() => document.activeElement !== inputRef.current && inputRef.current?.focus(), 20);
    return () => clearTimeout(id);
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [index, results]);

  const run = (c: Command | undefined) => {
    if (!c) return;
    paletteOpen.value = false;
    c.run();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(results[index]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      paletteOpen.value = false;
    }
  };

  // Group headings appear when the ranked list changes group; with a query the list is ranked, so headings are dropped.
  const grouped = query.trim() === "";
  let lastGroup = "";
  return (
    <div class="overlay" data-open={open ? "1" : "0"} {...(open ? {} : { inert: true })} onPointerDown={(e) => e.target === e.currentTarget && (paletteOpen.value = false)}>
      <div ref={panelRef} class="palette surface-float" role="dialog" aria-modal="true" aria-label="Search and commands" onKeyDown={onKey}>
        <div class="palette-input">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="Go to, find a metric, run an action"
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[index] ? `pal-${results[index]!.id}` : undefined}
            autocomplete="off"
            spellcheck={false}
            onInput={(e) => {
              setQuery((e.currentTarget as HTMLInputElement).value);
              setIndex(0);
            }}
          />
          <Keys>Esc</Keys>
        </div>
        <div ref={listRef} class="palette-list" id="palette-list" role="listbox" aria-label="Results">
          {results.length === 0 ? (
            <p class="palette-empty t-13 c-2">Nothing matches “{query}”. Try a destination, a metric name or “week”.</p>
          ) : (
            results.map((c, i) => {
              const head = grouped && c.group !== lastGroup ? c.group : null;
              lastGroup = c.group;
              return (
                <>
                  {head ? (
                    <p class="eyebrow palette-group" key={`g-${head}`}>
                      {head}
                    </p>
                  ) : null}
                  <button
                    key={c.id}
                    id={`pal-${c.id}`}
                    type="button"
                    role="option"
                    aria-selected={i === index}
                    class="palette-item"
                    tabIndex={-1}
                    onPointerMove={() => i !== index && setIndex(i)}
                    onClick={() => run(c)}
                  >
                    {c.tone ? <FamilyDot tone={c.tone} /> : <Icon name={c.icon ?? "arrowRight"} size={16} />}
                    <span class="t-13 w-500">{c.title}</span>
                    {c.hint ? <span class="t-12 c-3 truncate">{c.hint}</span> : null}
                    {!grouped ? <span class="palette-kind t-11 c-3">{c.group}</span> : null}
                    {c.keys ? <Keys>{c.keys}</Keys> : null}
                  </button>
                </>
              );
            })
          )}
        </div>
        <footer class="palette-foot t-11 c-3">
          <span>
            <Keys>↑ ↓</Keys> move
          </span>
          <span>
            <Keys>↩</Keys> open
          </span>
        </footer>
      </div>
    </div>
  );
}
