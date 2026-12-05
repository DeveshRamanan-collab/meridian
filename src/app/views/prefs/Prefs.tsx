/**
 * Settings (PLAN.md 7, `⌘,`): where the vault lives and what protects it, how time and
 * baselines are worked out, which source wins, what Claude receives, and how the app
 * looks. A change is saved as it is made and the screen says so; a change that makes the
 * core recompute (time zone, week start, the sleep-date rule, the baseline window, source
 * order) drops every cached read so all screens follow.
 *
 * The same controls are used by the first-run steps (`Onboarding.tsx`).
 */
import type { ComponentChildren } from "preact";
import { signal } from "@preact/signals";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AiStatus, Settings, SourceInfo, VaultInfo } from "@/contracts";
import { formatBytes, formatInstant, formatInt } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Segmented, Skeleton, Switch } from "@/ui/kit";
import { core, invalidateResources, useResource } from "../../core";
import { displayZone, setDisplayZone, viewSnapshot } from "../../selection";
import { announce, appearance, motionChoice, type Appearance, type MotionChoice } from "../../ui";
import { diskVault } from "../../disk-vault";
import { leaveDemo, onDemo } from "../../vaults";
import { availabilityWords } from "../evidence/ledger-rules";
import { openEvidenceSection, openLedger } from "../evidence/state";
import { backupsOn } from "../../backups";
import { Backups } from "./Backups";
import { ChangePreview } from "./ChangePreview";
import { DiskVault } from "./DiskVault";
import { MacAppOffer, MenuBarRow, QuickLogKey, ReminderRows } from "./MacApp";
import { backupWords } from "./disk-rules";
import { openOnboarding } from "./onboarding-state";
import { GOALS, PREFS_SECTIONS, briefAfterImportWords, goalWords, motionToSetting, moveInOrder, orderSources, placeWords, protectionWords, recomputes, toggleGoal, zoneChoices, zoneGroups, zoneWords, type PrefsSection } from "./prefs-rules";
import { GOALS_TEXT_MAX, cleanGoalsText, goalsTextRoom, isPreviewed } from "./preview-rules";
import { askChange, keepAsIs, pendingChange, refreshPreview } from "./preview-state";
import "./prefs.css";

/** Saves a change. `quiet` leaves out the spoken "… saved", for text that is saved as it is typed. */
export type Save = (patch: Partial<Settings>, what: string, o?: { quiet?: boolean }) => Promise<boolean>;

/**
 * A change that has been asked for but not yet read back from the core. It applies only on
 * top of the settings it was made against, so it falls away by itself when the core's
 * answer arrives, and Settings and the first-run steps always show the same thing.
 */
const unsaved = signal<{ base: Settings; patch: Partial<Settings> } | null>(null);
const saveProblem = signal<string | null>(null);

/** The saved settings, shown at once when changed and put back if the core refuses. */
export function useSettings(): { settings: Settings | undefined; save: Save; problem: string | null; loading: boolean } {
  const c = core.value;
  const res = useResource<Settings>(c ? "settings" : null, () => c!.vault.settings());
  const saved = res.data;
  const waiting = unsaved.value;
  const settings = saved && waiting && waiting.base === saved ? { ...saved, ...waiting.patch } : saved;
  const save: Save = async (patch, what, o) => {
    const cur = core.peek();
    if (!cur || !saved) return false;
    const before = unsaved.peek();
    unsaved.value = { base: saved, patch: before && before.base === saved ? { ...before.patch, ...patch } : patch };
    saveProblem.value = null;
    try {
      const next = await cur.vault.updateSettings(patch);
      if (patch.displayZone) setDisplayZone(next.displayZone);
      invalidateResources(recomputes(patch) ? undefined : "settings");
      if (!o?.quiet) announce(`${what} saved`);
      // A preview still on screen compared against the settings that have just been replaced.
      if (recomputes(patch)) refreshPreview(cur, save);
      return true;
    } catch (e) {
      unsaved.value = null;
      saveProblem.value = `${what} was not saved: ${e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "the core refused the change."}`;
      return false;
    }
  };
  return { settings, save, problem: saveProblem.value, loading: res.loading };
}

/** One setting: what it is and what it changes on the left, the control on the right. */
export function Row(props: { title: string; note?: ComponentChildren; children: ComponentChildren; stack?: boolean }) {
  return (
    <div class={"pf-row" + (props.stack ? " pf-row-stack" : "")}>
      <div class="pf-row-text">
        <p class="t-13 w-500">{props.title}</p>
        {props.note ? <p class="t-12 c-3">{props.note}</p> : null}
      </div>
      <div class="pf-row-control">{props.children}</div>
    </div>
  );
}

function Section(props: { id: PrefsSection; title: string; lede?: string; children: ComponentChildren }) {
  return (
    <section id={`pf-${props.id}`} class="pf-section surface-glass lit" aria-labelledby={`pf-${props.id}-title`}>
      <header class="pf-section-head">
        <h2 id={`pf-${props.id}-title`} class="t-15 w-600">
          {props.title}
        </h2>
        {props.lede ? <p class="t-12 c-3 prose">{props.lede}</p> : null}
      </header>
      {props.children}
    </section>
  );
}

// ───────────────────────────────────────────────────────────── the controls (shared with onboarding)

/** " It is Tue 24 Nov, 6:05 pm there now.", or nothing for a zone this browser cannot tell the time in. */
function clockIn(zone: string, now: number): string {
  try {
    return ` It is ${formatInstant(now, zone)} there now.`;
  } catch {
    return "";
  }
}

/**
 * Choosing another value for a setting that moves sleep between days. The saved value again
 * drops a waiting change; anything else asks the core for a preview first (`preview-state`).
 */
function choose(patch: Partial<Settings>, what: string, settings: Settings, save: Save): void {
  const key = Object.keys(patch)[0] as keyof Settings;
  const c = core.peek();
  if (!c || !isPreviewed(patch)) return void save(patch, what);
  if (patch[key] === settings[key]) {
    const waiting = pendingChange.peek();
    if (waiting && key in waiting.patch) keepAsIs();
    return;
  }
  void askChange(c, { patch, what }, save);
}

/** The value a control shows: the one waiting to be applied, or else the saved one. */
function shown<K extends keyof Settings>(key: K, settings: Settings): Settings[K] {
  const waiting = pendingChange.value;
  return waiting && key in waiting.patch ? (waiting.patch[key] as Settings[K]) : settings[key];
}

export function ZoneControl(props: { settings: Settings; save: Save }) {
  const zones = useMemo(() => {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    let supported: string[] | undefined;
    try {
      supported = intl.supportedValuesOf?.("timeZone");
    } catch {
      supported = undefined;
    }
    return zoneGroups(zoneChoices(props.settings.displayZone, supported));
  }, [props.settings.displayZone]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <Row title="Time zone" note={`Days, nights and weeks are cut in this zone: ${zoneWords(props.settings.displayZone)}.${clockIn(props.settings.displayZone, now)}`}>
      <label class="pf-select">
        <span class="visually-hidden">Time zone</span>
        <select value={shown("displayZone", props.settings)} onChange={(e) => choose({ displayZone: (e.target as HTMLSelectElement).value }, "Time zone", props.settings, props.save)}>
          {zones.map((g) => (
            <optgroup key={g.region} label={g.region}>
              {g.zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.city}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
    </Row>
  );
}

export function TimeControls(props: { settings: Settings; save: Save }) {
  const { settings: s, save } = props;
  return (
    <>
      <ZoneControl settings={s} save={save} />
      <ChangePreview setting="displayZone" settings={s} save={save} />
      <Row title="Week starts on" note="Weekly totals and the weekly briefing follow this.">
        <Segmented<"1" | "7">
          label="Week starts on"
          size="sm"
          value={String(s.weekStart) as "1" | "7"}
          onChange={(v) => void save({ weekStart: Number(v) as 1 | 7 }, "Week start")}
          options={[
            { value: "1", label: "Monday" },
            { value: "7", label: "Sunday" },
          ]}
        />
      </Row>
      <Row title="A night belongs to" note="A main sleep that starts on Monday night and ends on Tuesday morning is counted on one of the two days. Naps always belong to the day they start.">
        <Segmented<Settings["sleepDateRule"]>
          label="A night belongs to"
          size="sm"
          value={shown("sleepDateRule", s)}
          onChange={(v) => choose({ sleepDateRule: v }, "Sleep date rule", s, save)}
          options={[
            { value: "wake_date", label: "The day you woke", tip: "Monday night's sleep is Tuesday's" },
            { value: "start_date", label: "The day it began", tip: "Monday night's sleep is Monday's" },
          ]}
        />
      </Row>
      <ChangePreview setting="sleepDateRule" settings={s} save={save} />
    </>
  );
}

export function BaselineControl(props: { settings: Settings; save: Save }) {
  return (
    <Row title="Your usual is worked out from" note={'A shorter window follows recent change sooner; a longer one is steadier. Every "than your usual" in the app uses it.'}>
      <Segmented<"28" | "60" | "90">
        label="Baseline window"
        size="sm"
        value={String(props.settings.baselineDays) as "28" | "60" | "90"}
        onChange={(v) => void props.save({ baselineDays: Number(v) as 28 | 60 | 90 }, "Baseline window")}
        options={[
          { value: "28", label: "28 days" },
          { value: "60", label: "60 days" },
          { value: "90", label: "90 days" },
        ]}
      />
    </Row>
  );
}

/** The goal cards on their own: the first-run step uses them under its own heading. */
export function GoalCards(props: { settings: Settings; save: Save }) {
  return (
    <div class="pf-goals" role="group" aria-label="Goals">
      {GOALS.map((g) => {
        const on = props.settings.goals.includes(g);
        return (
          <button key={g} type="button" class={"pf-goal" + (on ? " is-on" : "")} aria-pressed={on} onClick={() => void props.save({ goals: toggleGoal(props.settings.goals, g) }, "Goals")}>
            <span class="pf-goal-check" aria-hidden="true">
              {on ? <Icon name="check" size={16} /> : null}
            </span>
            <span>
              <span class="t-13 w-500">{goalWords[g].label}</span>
              <span class="t-12 c-3">{goalWords[g].note}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** How long after the last keystroke the text is saved. */
const GOALS_TEXT_PAUSE_MS = 900;

/**
 * Goals in the person's own words (PLAN.md 8, first run step 4). The text is saved a moment
 * after typing stops, when the box is left and when the screen is; what is typed stays in the
 * box whatever the save does. It is shown back as plain text only.
 */
export function GoalsText(props: { settings: Settings; save: Save }) {
  const saved = props.settings.goalsInOwnWords ?? "";
  const [draft, setDraft] = useState(saved);
  const [status, setStatus] = useState<"" | "saving" | "saved" | "failed">("");
  // The vault the words were typed for: they are never saved into another one.
  const latest = useRef({ draft, saved, save: props.save, core: core.peek() });
  latest.current = { draft, saved, save: props.save, core: latest.current.core };
  // A text the core refused is not sent again by itself; changing it tries again.
  const refused = useRef<string | null>(null);
  const flush = () => {
    const now = latest.current;
    const text = cleanGoalsText(now.draft);
    if (text === now.saved || text === refused.current || core.peek() !== now.core) return;
    setStatus("saving");
    void now.save({ goalsInOwnWords: text }, "Your goals", { quiet: true }).then((ok) => {
      refused.current = ok ? null : text;
      setStatus(ok ? "saved" : "failed");
    });
  };
  useEffect(() => {
    if (cleanGoalsText(draft) === saved) return;
    const t = setTimeout(flush, GOALS_TEXT_PAUSE_MS);
    return () => clearTimeout(t);
  }, [draft, saved]);
  // Leaving the screen with the keyboard does not blur the box first, so the last words are saved here.
  useEffect(() => flush, []);
  const room = goalsTextRoom(draft);
  return (
    <label class="pf-goals-text">
      <span class="t-13 w-500">In your own words</span>
      <span class="t-12 c-3">Optional. What you are hoping to understand or change, as you would say it. Claude is given these words when it writes a briefing or answers a question.</span>
      <textarea
        rows={3}
        maxLength={GOALS_TEXT_MAX}
        value={draft}
        placeholder="For example: fewer foggy afternoons, and to know whether late training costs me sleep."
        onInput={(e) => {
          setDraft((e.target as HTMLTextAreaElement).value);
          setStatus("");
        }}
        onBlur={flush}
      />
      <span class="pf-goals-text-foot t-12 c-3" role="status" aria-live="polite">
        {[room, status === "saving" ? "Saving." : status === "saved" ? "Saved." : status === "failed" ? "Not saved. Your words are still in the box." : ""].filter(Boolean).join(" ")}
      </span>
    </label>
  );
}

export function GoalsControl(props: { settings: Settings; save: Save }) {
  return (
    <Row stack title="What you want from it" note="Briefings lean towards what you choose. Nothing is hidden by leaving one off.">
      <GoalCards settings={props.settings} save={props.save} />
      <GoalsText settings={props.settings} save={props.save} />
    </Row>
  );
}

export function ClaudeControl(props: { settings: Settings; save: Save }) {
  const on = props.settings.fullDataMode;
  const c = core.value;
  const status = useResource<AiStatus>(c ? "ai.status" : null, () => c!.ai.status());
  const brief = briefAfterImportWords(props.settings.briefAfterImport, status.data ? status.data.claude : null);
  return (
    <>
      <Row title="Let Claude read your records" note={on ? "When you ask a question or ask Claude to write a briefing, Claude can query your health records to answer it." : "Claude receives only the facts a briefing already shows, never the underlying records."}>
        <Switch checked={on} onChange={(v) => void props.save({ fullDataMode: v }, "Full-data mode")} label="Let Claude read your records" />
      </Row>
      <Row title={brief.title} note={brief.note}>
        <Switch checked={props.settings.briefAfterImport} onChange={(v) => void props.save({ briefAfterImport: v }, "Briefing after an import")} label={brief.title} />
      </Row>
      <p class="pf-fineprint t-12 c-3 prose">
        {brief.sends} What is sent is kept by Anthropic for up to 30 days and is not used to train models. Every number in an answer is checked against the engine on this Mac before you see it, and the Offline mode in Ask sends nothing at all.
      </p>
    </>
  );
}

/** Whether Claude can be asked from this window, and the way to everything that has been sent to it. */
function ClaudeSent() {
  const c = core.value;
  const status = useResource<AiStatus>(c ? "ai.status" : null, () => c!.ai.status());
  const can = availabilityWords(status.data);
  return (
    <Row title="What has been sent" note={can ? `${can.label}. ${can.note}` : "Every call to Claude is recorded on this device with everything it contained."}>
      <Button size="sm" iconRight="arrowRight" onClick={() => openLedger()}>
        See everything sent to Claude
      </Button>
    </Row>
  );
}

function SourceOrder(props: { settings: Settings; save: Save; sources: SourceInfo[] }) {
  const ordered = orderSources(props.sources, props.settings.sourcePriority);
  const ids = ordered.map((s) => s.id);
  return (
    <ol class="pf-sources">
      {ordered.map((s, i) => (
        <li key={s.id} class="pf-source">
          <span class="pf-source-rank num" aria-hidden="true">
            {i + 1}
          </span>
          <span class="pf-source-name">
            <span class="t-13 w-500">{s.label}</span>
            <span class="t-12 c-3">
              {s.name} · <span class="num">{formatInt(s.recordCount)}</span> {s.recordCount === 1 ? "record" : "records"}
            </span>
          </span>
          <span class="pf-source-move">
            <IconButton size="sm" icon="chevronUp" label={`Move ${s.label} up`} disabled={i === 0} onClick={() => void props.save({ sourcePriority: moveInOrder(ids, s.id, -1) }, "Source order")} />
            <IconButton size="sm" icon="chevronDown" label={`Move ${s.label} down`} disabled={i === ordered.length - 1} onClick={() => void props.save({ sourcePriority: moveInOrder(ids, s.id, 1) }, "Source order")} />
          </span>
        </li>
      ))}
    </ol>
  );
}

// ───────────────────────────────────────────────────────────── the screen

export function Prefs() {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const { settings, save, problem } = useSettings();
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  const sources = useResource<SourceInfo[]>(c && vault.data?.head ? `sources:${snapshot}` : null, () => c!.query.sources(snapshot || undefined));

  if (!c || !settings || !vault.data) {
    return (
      <div class="pf">
        <Skeleton shape="text" lines={2} label="Loading settings" />
        <Skeleton shape="block" height={420} />
      </div>
    );
  }
  const v = vault.data;
  const demo = c.mode === "mock";
  const place = placeWords(v, demo);
  const guard = protectionWords(v, demo);
  const noBackups = backupsOn.value ? null : backupWords(v, diskVault.value, demo);
  const head = v.snapshots.find((s) => s.id === v.head);
  const jump = (id: PrefsSection) => document.getElementById(`pf-${id}`)?.scrollIntoView({ block: "start", behavior: "smooth" });

  return (
    <div class="pf">
      <header class="pf-hero">
        <p class="eyebrow">Settings</p>
        <h1 class="pf-title">How Meridian works for you</h1>
        <p class="t-13 c-2" role="status" aria-live="polite">
          {problem ? <span class="pf-problem">{problem}</span> : "Changes are saved as you make them."}
        </p>
      </header>

      <div class="pf-body">
        <nav class="pf-nav" aria-label="Settings sections">
          {PREFS_SECTIONS.map((s) => (
            <button key={s.id} type="button" class="pf-nav-item t-13" onClick={() => jump(s.id)}>
              {s.label}
            </button>
          ))}
        </nav>

        <div class="pf-sections">
          <Section id="vault" title="Vault and privacy" lede="The vault is the one place your health data is kept.">
            {onDemo.value ? (
              <Row title="You are looking at the demo" note="Everything on screen is invented. Leaving the demo opens your own vault.">
                <Button size="sm" icon="undo" onClick={() => void leaveDemo()}>
                  Leave the demo
                </Button>
              </Row>
            ) : null}
            <Row title={place.where} note={v.path ? <span class="mono">{v.path}</span> : place.note}>
              {v.bytesUsed != null ? <span class="t-13 num">{formatBytes(v.bytesUsed)}</span> : null}
            </Row>
            <Row title={guard.label} note={guard.note}>
              <Chip tone={guard.ok === true ? "good" : guard.ok === false ? "watch" : undefined} icon={guard.ok === true ? "lock" : guard.ok === false ? "warning" : undefined} dot={false}>
                {guard.chip}
              </Chip>
            </Row>
            <DiskVault info={v} demo={demo} />
            <Row title={`${formatInt(v.snapshots.length)} ${v.snapshots.length === 1 ? "snapshot" : "snapshots"} kept`} note={head ? `The latest was imported ${formatInstant(head.importedAt, zone)}. Earlier ones are never deleted, so any import can be looked at again.` : "A snapshot is kept after every import."}>
              <Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => openEvidenceSection("snapshots")}>
                Snapshots
              </Button>
            </Row>
            <Backups info={v} />
            {noBackups ? <p class="pf-fineprint t-12 c-3 prose">{noBackups}</p> : null}
            <MacAppOffer />
            <QuickLogKey />
            <MenuBarRow />
            <ReminderRows />
          </Section>

          <Section id="time" title="Time and baselines" lede="These decide how records become days, weeks and your usual values. Changing one recomputes every screen.">
            <TimeControls settings={settings} save={save} />
            <BaselineControl settings={settings} save={save} />
          </Section>

          <Section id="sources" title="Sources" lede="When two sources recorded the same thing at the same time, the one higher in this list is counted.">
            {sources.data && sources.data.length ? (
              <SourceOrder settings={settings} save={save} sources={sources.data} />
            ) : (
              <p class="t-13 c-2">{sources.loading ? "Loading the sources." : "Sources appear here after your first import."}</p>
            )}
            <div>
              <Button size="sm" variant="ghost" icon="layers" onClick={() => openEvidenceSection("duplicates")}>
                See how one day was resolved
              </Button>
            </div>
          </Section>

          <Section id="claude" title="Claude" lede="Meridian explains your data with Claude Fable 5.2. The numbers themselves are always computed on this Mac.">
            <ClaudeControl settings={settings} save={save} />
            <ClaudeSent />
            <GoalsControl settings={settings} save={save} />
          </Section>

          <Section id="look" title="Appearance">
            <Row title="Theme" note="Night is the default; Daylight is for bright rooms.">
              <Segmented<Appearance>
                label="Theme"
                size="sm"
                value={appearance.value}
                onChange={(a) => (appearance.value = a)}
                options={[
                  { value: "system", label: "Match the Mac" },
                  { value: "night", label: "Night", icon: "moon" },
                  { value: "daylight", label: "Daylight", icon: "sun" },
                ]}
              />
            </Row>
            <Row title="Motion" note="Reduced replaces movement with short cross-fades. Charts and the body stay fully usable.">
              <Segmented<MotionChoice>
                label="Motion"
                size="sm"
                value={motionChoice.value}
                onChange={(m) => {
                  motionChoice.value = m;
                  void save({ reducedMotion: motionToSetting(m) }, "Motion");
                }}
                options={[
                  { value: "system", label: "Match the Mac" },
                  { value: "reduced", label: "Reduced" },
                  { value: "full", label: "Full" },
                ]}
              />
            </Row>
          </Section>

          <Section id="about" title="About">
            <p class="t-13 c-2 prose">Meridian is a personal wellness tool, not a medical device. It describes what your own records show and how sure that is; it does not diagnose, and a flag here is a reason to look, not a finding.</p>
            <Row title="First-time setup" note="The short walk through the vault, time, goals and Claude that opens on a new vault.">
              <Button size="sm" onClick={() => openOnboarding()}>
                Run setup again
              </Button>
            </Row>
            {head ? (
              <dl class="pf-versions t-12">
                {Object.entries(head.versions).map(([name, version]) => (
                  <div key={name}>
                    <dt class="c-3">{name}</dt>
                    <dd class="mono">{String(version)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </Section>
        </div>
      </div>
    </div>
  );
}
