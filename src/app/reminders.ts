/**
 * Reminders in the installed app's own window (PLAN.md 8 step 1, 14, 22.5, 23.2): the Sunday
 * export reminder, check-in prompts at a random time inside each window the person chose, and
 * on a trial day the day's condition in the morning and a prompt for the outcome's rating at
 * its measurement time, and, when the person turns them on, a notice at each scheduled dose time.
 *
 * Nothing runs while the app is quit (PLAN.md 5.5), so what is due is looked at when the page
 * starts, every 30 seconds after, and whenever the vault or a choice changes. A reminder whose
 * moment passed while the app was closed is still given while it makes sense: the export
 * reminder until Monday evening, a prompt while its window is open. Notifications are plain
 * text and cannot be clicked, so each says how to reach the quick check-in (Option-Shift-L,
 * the menu bar item, or N in the window). Without the notifications permission, which is asked
 * for only from a click in Settings, a reminder shows only in the menu bar item.
 *
 * The choices (the Sunday reminder, the check-in windows, dose reminders) are about this Mac, so the window
 * keeps them, like the backup folder (NOTES U35, U43); so is what has been given, so a reload
 * does not repeat a reminder. Every call to the Mac goes through `src/platform`.
 */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import type { IsoDate, MeridianCore, TodayAssignment } from "@/contracts";
import type { DoseSlot } from "@/contracts/medications";
import { RETROSPECTIVE_AFTER_S } from "@/contracts/log-rules";
import { managePermissions, notificationsState, notify, requestNotifications, type AccessState, type Desktop } from "@/platform/desktop";
import { civilFromDays, dayStartUtc, isoDate, localDayOf, localToUtc, utcToLocal, weekdayOf } from "@/util/tz";
import { core } from "./core";
import { diskVault } from "./disk-vault";
import { foundExport } from "./downloads";
import { startMacApp, windowDesktop } from "./mac-app";
import { displayZone } from "./selection";
import { onDemo } from "./vaults";
import { chooseQuickScale, saved } from "./views/log/log-state";
import { scaleOf } from "./views/log/log-rules";
import { CHECK_IN_WINDOWS, EXPORT_REMINDER, checkInIds, checkInNotice, doseNotice, trialMorningNotice, type CheckInReach, type CheckInWindowId } from "./views/prefs/mac-rules";

/**
 * Notifications in the app's own window. "none": the window has none (or this is not the app's
 * window); "on": allowed; "ask": not allowed yet (`denied` once the person said no, which only
 * the app's Permissions dialog changes).
 */
export type Notices = { kind: "none" } | { kind: "on" } | { kind: "ask"; denied: boolean };

/** What became of the last press in Settings' row about notifications. */
export type NoticesRun = "idle" | "asking" | "done";

/** What became of the last turn of the dose reminders' switch: "refused" when notifications were not allowed, so they stayed off. */
export type DoseRun = "idle" | "asking" | "refused";

/** A check-in prompt that came and has not been answered. `scale` is the rating a trial asks for, null for an ordinary prompt. */
export interface CheckInDue {
  /** When it came, UTC seconds. */
  at: number;
  /** After this it is no longer asked for: an answer later than two hours is written down later (PLAN.md 23.1). */
  until: number;
  scale: string | null;
}

/** The Sunday reminder's time on the wall clock (PLAN.md 8 step 1: 7 pm). */
export const SUNDAY_AT_MIN = 19 * 60;
/** The trial's morning notification comes between these times, the first time Meridian looks. */
export const TRIAL_MORNING = { from: 8 * 60, to: 12 * 60 };
/** How long after Sunday 7 pm the export reminder is still given when Meridian was not running then. */
export const SUNDAY_GRACE_S = 24 * 3600;
/** How long after a dose's scheduled time its reminder is still given when Meridian was not looking then. */
export const DOSE_GRACE_S = 3600;
const TICK_MS = 30_000;
/** How often today's trials are read again, besides when the day or the vault changes. */
const TRIALS_EVERY_S = 10 * 60;
/** How often today's dose times are read again, besides when the day or the vault changes and just before a notice. */
const DOSES_EVERY_S = 10 * 60;

const SUNDAY_KEY = "meridian.sunday-reminder";
const WINDOWS_KEY = "meridian.check-in-windows";
const DOSES_KEY = "meridian.dose-reminders";
const SEED_KEY = "meridian.prompt-seed";
const GIVEN_KEY = "meridian.reminders-given";
/** How many given reminders are remembered: about two months of daily ones. */
const GIVEN_KEPT = 200;

/** How the platform layer and the clock are reached; replaced in tests. */
export interface ReminderDeps {
  /** UTC seconds. */
  now(): number;
  notify(d: Desktop | null, body: string): Promise<boolean>;
  notificationsState(d: Desktop | null): Promise<AccessState>;
  requestNotifications(d: Desktop | null): Promise<AccessState>;
  managePermissions(d: Desktop | null): Promise<boolean>;
}

const REAL: ReminderDeps = { now: () => Math.floor(Date.now() / 1000), notify, notificationsState, requestNotifications, managePermissions };

const noticesSignal = signal<Notices>({ kind: "none" });
const noticesRunSignal = signal<NoticesRun>("idle");
const sundaySignal = signal(readSunday());
const windowsSignal = signal<CheckInWindowId[]>(readWindows());
const dosesSignal = signal(readDoses());
const doseRunSignal = signal<DoseRun>("idle");
const dueSignal = signal<CheckInDue | null>(null);
const exportDueSignal = signal(false);
const trialsSignal = signal<TodayAssignment[]>([]);
const runningSignal = signal(false);

export const notices: ReadonlySignal<Notices> = noticesSignal;
export const noticesRun: ReadonlySignal<NoticesRun> = noticesRunSignal;
/** The Sunday export reminder is on (the default). */
export const sundayReminder: ReadonlySignal<boolean> = sundaySignal;
/** The windows a check-in prompt comes in; none by default. */
export const checkInWindows: ReadonlySignal<CheckInWindowId[]> = windowsSignal;
/** Dose reminders are on; off unless the person turns them on. */
export const doseReminders: ReadonlySignal<boolean> = dosesSignal;
export const doseRun: ReadonlySignal<DoseRun> = doseRunSignal;
/** The prompt waiting for an answer, for the menu bar item. */
export const checkInDue: ReadonlySignal<CheckInDue | null> = dueSignal;
/** The weekly export is due: the Sunday reminder is on, it has passed, and nothing has arrived since that week's Monday. */
export const exportDue: ReadonlySignal<boolean> = exportDueSignal;
/** Today's condition in each running trial of the person's own vault, for the menu bar item. */
export const trialsToday: ReadonlySignal<TodayAssignment[]> = trialsSignal;
/** True while reminders run: in the app's own window, after `startReminders`. Settings shows its reminder rows only then. */
export const remindersRunning: ReadonlySignal<boolean> = runningSignal;
/** Whether Settings has the reminder rows: in the app's own window only. */
export const showsReminders: ReadonlySignal<boolean> = computed(() => runningSignal.value);

let deps: ReminderDeps = REAL;
let desktop: Desktop | null = null;
let reach: () => CheckInReach = () => ({ key: false, menuBar: false });
let stops: (() => void)[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
/** The newest import's time in the open vault (UTC seconds), 0 for none, null while not known. */
let lastImport: number | null = null;
/** Today's trials as last read, with each one's prompt for its outcome, when it has one. */
let trialDay: { core: MeridianCore; date: IsoDate; at: number; prompts: { id: string; at: number; scale: string }[] } | null = null;
/** Today's scheduled dose times as last read. */
let doseDay: { core: MeridianCore; date: IsoDate; at: number; slots: DoseSlot[] } | null = null;
let ticking: Promise<void> | null = null;
let again = false;
const givenHere = new Set<string>();

/** Replaces how the platform layer and the clock are reached. For tests. */
export function setReminderDeps(next: Partial<ReminderDeps>): void {
  deps = { ...REAL, ...next };
}

// ───────────────────────────────────────────────────────────── what the window keeps

function stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // No storage in a private window or a preview: the choice lasts for this visit.
  }
}

function readSunday(): boolean {
  return stored(SUNDAY_KEY) !== "off";
}

function readWindows(): CheckInWindowId[] {
  return checkInIds(stored(WINDOWS_KEY) ?? "");
}

function readDoses(): boolean {
  return stored(DOSES_KEY) === "on";
}

/** This Mac's seed for the prompts' random times: made once and kept, so a reload keeps the day's times. */
function seed(): string {
  const kept = stored(SEED_KEY);
  if (kept) return kept;
  const made = Math.random().toString(36).slice(2, 12);
  store(SEED_KEY, made);
  return made;
}

function given(key: string): boolean {
  if (givenHere.has(key)) return true;
  try {
    const list = JSON.parse(stored(GIVEN_KEY) ?? "[]") as unknown;
    return Array.isArray(list) && list.includes(key);
  } catch {
    return false;
  }
}

function markGiven(key: string): void {
  givenHere.add(key);
  let list: string[] = [];
  try {
    const kept = JSON.parse(stored(GIVEN_KEY) ?? "[]") as unknown;
    if (Array.isArray(kept)) list = kept.filter((k): k is string => typeof k === "string");
  } catch {
    list = [];
  }
  store(GIVEN_KEY, JSON.stringify([...list.filter((k) => k !== key), key].slice(-GIVEN_KEPT)));
}

/** Turns the Sunday export reminder on or off for this Mac. */
export function setSundayReminder(on: boolean): void {
  sundaySignal.value = on;
  store(SUNDAY_KEY, on ? "on" : "off");
  later();
}

/** Chooses the windows a check-in prompt comes in; an empty list turns the prompts off. */
export function setCheckInWindows(ids: CheckInWindowId[]): void {
  windowsSignal.value = checkInIds(ids.join(","));
  store(WINDOWS_KEY, windowsSignal.peek().join(","));
  later();
}

/** Turns dose reminders on or off for this Mac. */
export function setDoseReminders(on: boolean): void {
  dosesSignal.value = on;
  store(DOSES_KEY, on ? "on" : "off");
  later();
}

/**
 * The dose reminders' switch in Settings. They come only as notifications, so turning them on
 * while notifications are not allowed asks for them in the same click (or opens Meridian's
 * permissions after a no), and they are turned on only if notifications then are; otherwise
 * they stay off and the row says why. Call it straight from the click: the request is made
 * before anything is awaited.
 */
export function turnDoseReminders(on: boolean): void {
  if (doseRunSignal.peek() === "asking") return;
  const n = noticesSignal.peek();
  if (!on || n.kind === "on") {
    doseRunSignal.value = "idle";
    setDoseReminders(on);
    return;
  }
  if (n.kind !== "ask") return;
  doseRunSignal.value = "asking";
  const asked: Promise<unknown> = n.denied ? deps.managePermissions(desktop) : deps.requestNotifications(desktop);
  void asked
    .catch(() => undefined)
    .then(() => deps.notificationsState(desktop).catch(() => "unavailable" as const))
    .then((state) => {
      noticesSignal.value = noticesFrom(state);
      const allowed = state === "granted";
      doseRunSignal.value = allowed ? "idle" : "refused";
      setDoseReminders(allowed);
    });
}

// ───────────────────────────────────────────────────────────── when things are due

/** The instant the wall clock in `zone` reads `minute` minutes after midnight on local day `day`. */
export function wallClock(zone: string, day: number, minute: number): number {
  const c = civilFromDays(day);
  return localToUtc(zone, c.year, c.month, c.day, Math.floor(minute / 60), minute % 60);
}

/** The Sunday whose reminder applies at `now` (a local day number): the latest one whose 7 pm has passed. */
export function reminderSunday(now: number, zone: string): number {
  const today = localDayOf(zone, now);
  // Monday is 0 and Sunday 6, so this steps back to the Sunday on or before today.
  let sunday = today - ((weekdayOf(today) + 1) % 7);
  if (now < wallClock(zone, sunday, SUNDAY_AT_MIN)) sunday -= 7;
  return sunday;
}

/**
 * The weekly export is due at `now` when the latest Sunday 7 pm has passed and nothing was
 * imported since the Monday that began that week (PLAN.md 8 step 1). It stays due until an
 * import arrives. A vault with no import at all is not reminded: its first import is the
 * first-run setup's to ask for. Returns that Sunday and the reminder's moment, or null.
 */
export function weeklyExportDue(now: number, zone: string, newestImport: number): { sunday: IsoDate; at: number } | null {
  if (!newestImport) return null;
  const sunday = reminderSunday(now, zone);
  if (newestImport >= dayStartUtc(zone, sunday - 6)) return null;
  return { sunday: isoDate(sunday), at: wallClock(zone, sunday, SUNDAY_AT_MIN) };
}

/** A number from 0 up to 1 from a text: FNV-1a, enough to spread prompts over a window. */
function unitFrom(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) / 0x1_0000_0000;
}

/** When a window's prompt comes on local day `day`: a minute inside it drawn from this Mac's seed, the date and the window, the same all day. */
export function promptAt(seedText: string, day: number, windowId: CheckInWindowId, zone: string): number {
  const w = CHECK_IN_WINDOWS.find((x) => x.id === windowId)!;
  return wallClock(zone, day, w.from + Math.floor(unitFrom(`${seedText}:${isoDate(day)}:${w.id}`) * (w.to - w.from)));
}

/**
 * A trial's measurement time in the person's words ("3 pm", "3:30pm", "15:00", "at 9.30 am") as
 * minutes after midnight, or null when it is not a clock time that can be read without guessing
 * (a bare "3", "after lunch").
 */
export function measuredAtMinutes(text: string | undefined): number | null {
  const m = /^\s*(?:at\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*$/i.exec(text ?? "");
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  if (minute > 59) return null;
  const half = m[3]?.toLowerCase().replace(/\./g, "");
  if (half) {
    if (hour < 1 || hour > 12) return null;
    return ((hour % 12) + (half === "pm" ? 12 : 0)) * 60 + minute;
  }
  // Without am or pm only a 24-hour time with its minutes is read.
  if (!m[2] || hour > 23) return null;
  return hour * 60 + minute;
}

// ───────────────────────────────────────────────────────────── looking

/** The person's own vault is on screen (not the demo). */
function ownCore(): MeridianCore | null {
  const c = core.peek();
  return c && !onDemo.peek() ? c : null;
}

function noticesFrom(state: AccessState): Notices {
  return state === "granted" ? { kind: "on" } : state === "prompt" ? { kind: "ask", denied: false } : state === "denied" ? { kind: "ask", denied: true } : { kind: "none" };
}

/** Reads today's trials again when the day, the vault or ten minutes have passed. */
async function trialsFor(c: MeridianCore, now: number, zone: string): Promise<NonNullable<typeof trialDay>> {
  const day = localDayOf(zone, now);
  const date = isoDate(day);
  if (trialDay && trialDay.core === c && trialDay.date === date && now - trialDay.at < TRIALS_EVERY_S) return trialDay;
  const list = await c.experiments.today().catch(() => [] as TodayAssignment[]);
  const prompts: { id: string; at: number; scale: string }[] = [];
  for (const a of list) {
    const e = await c.experiments.get(a.id).catch(() => null);
    const column = e?.protocol.outcome.column ?? "";
    const minutes = measuredAtMinutes(e?.protocol.outcome.measuredAt);
    const scale = column.startsWith("log.") ? column.slice(4) : "";
    if (minutes !== null && scaleOf(scale)) prompts.push({ id: a.id, at: wallClock(zone, day, minutes), scale });
  }
  const next = { core: c, date, at: now, prompts };
  if (core.peek() === c) {
    trialDay = next;
    trialsSignal.value = list;
  }
  return next;
}

/** Today's dose times, read again when the day, the vault or ten minutes have passed, or when `fresh`. */
async function doseSlots(c: MeridianCore, now: number, date: IsoDate, fresh: boolean): Promise<DoseSlot[] | null> {
  if (!fresh && doseDay && doseDay.core === c && doseDay.date === date && now - doseDay.at < DOSES_EVERY_S) return doseDay.slots;
  const read = await c.medications.days({ from: date, to: date }).catch(() => null);
  if (!read || core.peek() !== c) return null;
  const slots = read.days[0]?.slots ?? [];
  doseDay = { core: c, date, at: now, slots };
  return slots;
}

/**
 * Dose reminders: one notice for the medicines scheduled at the same time, from that time for an
 * hour, while nothing is recorded for them. The day's times are read again just before a notice,
 * so a dose entered since the last read stops it. Each time is reminded once.
 */
async function remindDoses(c: MeridianCore, d: Desktop | null, now: number, date: IsoDate): Promise<void> {
  const keyOf = (s: DoseSlot) => `dose:${s.medication}:${s.at}`;
  const dueIn = (slots: DoseSlot[]) => slots.filter((s) => s.status === "upcoming" && now >= s.at && now < s.at + DOSE_GRACE_S && !given(keyOf(s)));
  const cached = await doseSlots(c, now, date, false);
  if (!cached || !dueIn(cached).length) return;
  const fresh = await doseSlots(c, now, date, true);
  const due = fresh ? dueIn(fresh) : [];
  if (!due.length) return;
  const names = new Map((await c.medications.list({ includeArchived: true }).catch(() => [])).map((m) => [m.id, m.name]));
  if (core.peek() !== c) return;
  const times = [...new Set(due.map((s) => s.at))].sort((a, b) => a - b);
  for (const at of times) {
    const group = due.filter((s) => s.at === at);
    const [h, m] = group[0]!.time.split(":").map(Number) as [number, number];
    const text = doseNotice(reach(), group.map((s) => names.get(s.medication) ?? "Your medicine"), h * 60 + m);
    if (await deps.notify(d, text).catch(() => false)) for (const s of group) markGiven(keyOf(s));
  }
}

/** A prompt came: it waits in the menu bar item, and in a notification when they are allowed. */
async function prompt(key: string, due: CheckInDue, allowed: boolean): Promise<void> {
  markGiven(key);
  dueSignal.value = due;
  // A trial's prompt opens the quick check-in on its rating, from the key and the menu bar alike.
  if (due.scale) chooseQuickScale(due.scale);
  if (allowed) await deps.notify(desktop, checkInNotice(reach(), due.scale)).catch(() => false);
}

async function look(): Promise<void> {
  const d = desktop;
  if (!runningSignal.peek()) return;
  const now = deps.now();
  const zone = displayZone.peek();
  const state = await deps.notificationsState(d).catch(() => "unavailable" as const);
  // The person may change it in the app's own Permissions at any time.
  if (noticesRunSignal.peek() !== "asking") noticesSignal.value = noticesFrom(state);
  const allowed = state === "granted";
  const c = ownCore();

  // An answer, or the end of its two hours, puts a prompt away.
  const waiting = dueSignal.peek();
  if (waiting && now >= waiting.until) dueSignal.value = null;

  // The Sunday export reminder: for the vault kept on this Mac, whose imports are remembered.
  const onMac = c !== null && diskVault.peek().kind === "on";
  const due = sundaySignal.peek() && onMac && lastImport !== null && !foundExport.peek() ? weeklyExportDue(now, zone, lastImport) : null;
  exportDueSignal.value = due !== null;
  if (due && allowed && now < due.at + SUNDAY_GRACE_S && !given(`sunday:${due.sunday}`)) {
    if (await deps.notify(d, EXPORT_REMINDER).catch(() => false)) markGiven(`sunday:${due.sunday}`);
  }

  if (!c) {
    trialsSignal.value = [];
    return;
  }
  const day = localDayOf(zone, now);
  const date = isoDate(day);

  // Check-in prompts, one a day in each window chosen, while the window is open.
  for (const id of windowsSignal.peek()) {
    const key = `prompt:${date}:${id}`;
    const at = promptAt(seed(), day, id, zone);
    const w = CHECK_IN_WINDOWS.find((x) => x.id === id)!;
    if (now >= at && now < wallClock(zone, day, w.to) && !given(key)) await prompt(key, { at, until: at + RETROSPECTIVE_AFTER_S, scale: null }, allowed);
  }

  // Dose reminders, when turned on: only as notifications, so only when they are allowed.
  if (dosesSignal.peek() && allowed) await remindDoses(c, d, now, date);
  if (core.peek() !== c) return;

  // A trial day: the condition in the morning, and the outcome's rating at its measurement time.
  const trials = await trialsFor(c, now, zone);
  if (core.peek() !== c) return;
  const list = trialsSignal.peek();
  const minute = utcToLocal(zone, now).hour * 60 + utcToLocal(zone, now).minute;
  const morningKey = `trial:${date}`;
  if (list.length && allowed && minute >= TRIAL_MORNING.from && minute < TRIAL_MORNING.to && !given(morningKey)) {
    if (await deps.notify(d, trialMorningNotice(list)).catch(() => false)) {
      markGiven(morningKey);
      // The notification is where the person was shown the day's assignment (PLAN.md 22.3's audit trail).
      for (const a of list) await c.experiments.shown({ id: a.id, date: a.date }).catch(() => undefined);
    }
  }
  for (const p of trials.prompts) {
    const key = `trial-prompt:${date}:${p.id}`;
    if (now >= p.at && now < p.at + RETROSPECTIVE_AFTER_S && !given(key)) await prompt(key, { at: p.at, until: p.at + RETROSPECTIVE_AFTER_S, scale: p.scale }, allowed);
  }
}

/** Looks at what is due now. One look at a time; a request during one runs once more after it. For tests, it resolves when that is done. */
export function checkReminders(): Promise<void> {
  if (ticking) {
    again = true;
    return ticking;
  }
  ticking = (async () => {
    do {
      again = false;
      await look().catch(() => undefined);
    } while (again && runningSignal.peek());
  })().finally(() => {
    ticking = null;
  });
  return ticking;
}

/** A look soon, after whatever changed has settled. */
function later(): void {
  if (runningSignal.peek()) queueMicrotask(() => void checkReminders());
}

/** Follows the vault on screen: its newest import, and a fresh read of its trials. */
function followVault(): () => void {
  let unsubscribe: (() => void) | null = null;
  const stop = effect(() => {
    const c = core.value;
    void onDemo.value;
    unsubscribe?.();
    unsubscribe = null;
    lastImport = null;
    trialDay = null;
    doseDay = null;
    trialsSignal.value = [];
    if (!c) return;
    const newest = (info: { snapshots: { importedAt: number }[] }) => info.snapshots.reduce((t, s) => Math.max(t, s.importedAt), 0);
    void c.vault
      .info()
      .then((info) => {
        if (core.peek() !== c) return;
        lastImport = newest(info);
        later();
      })
      .catch(() => undefined);
    unsubscribe = c.vault.onChange((info) => {
      if (core.peek() !== c) return;
      lastImport = newest(info);
      trialDay = null;
      doseDay = null;
      later();
    });
  });
  return () => {
    stop();
    unsubscribe?.();
  };
}

/**
 * Starts the reminders in the app's own window; anywhere else it does nothing. The page's entry
 * point calls it once per load, after `startMacApp`. `howToReach` says which ways to the quick
 * check-in exist when a prompt comes. It never asks for notifications: Settings does, from a click.
 */
export async function startReminders(howToReach: () => CheckInReach): Promise<void> {
  await startMacApp();
  const d = windowDesktop();
  if (!d || runningSignal.peek()) return;
  desktop = d;
  reach = howToReach;
  sundaySignal.value = readSunday();
  windowsSignal.value = readWindows();
  dosesSignal.value = readDoses();
  runningSignal.value = true;
  stops = [
    followVault(),
    // A new answer puts the waiting prompt away.
    effect(() => {
      const s = saved.value;
      const waiting = dueSignal.peek();
      if (s && !s.changed && s.entry.kind === "rating" && waiting && s.entry.recordedAt >= waiting.at) dueSignal.value = null;
    }),
    // An export found in Downloads, a new vault or zone: look again.
    effect(() => {
      void foundExport.value;
      void diskVault.value;
      void displayZone.value;
      later();
    }),
  ];
  timer = setInterval(() => void checkReminders(), TICK_MS);
  await checkReminders();
}

/**
 * The press in Settings: asks for notifications when that is still a question, or opens the
 * app's Permissions after a no. Call it straight from the click: the request is made before
 * anything is awaited.
 */
export function turnOnNotices(): void {
  const n = noticesSignal.peek();
  if (n.kind !== "ask" || noticesRunSignal.peek() === "asking") return;
  noticesRunSignal.value = "asking";
  const asked: Promise<unknown> = n.denied ? deps.managePermissions(desktop) : deps.requestNotifications(desktop);
  void asked
    .catch(() => undefined)
    .then(() => deps.notificationsState(desktop).catch(() => "unavailable" as const))
    .then((state) => {
      noticesSignal.value = noticesFrom(state);
      noticesRunSignal.value = "done";
      later();
    });
}

/** Stops the reminders. For tests; a page that reloads stops them by itself. */
export function stopReminders(): void {
  if (timer) clearInterval(timer);
  timer = null;
  for (const stop of stops) stop();
  stops = [];
  runningSignal.value = false;
}

/** Sets what Settings and the menu bar item show directly. For tests and previews only. */
export function showReminders(o: { notices?: Notices; run?: NoticesRun; sunday?: boolean; windows?: CheckInWindowId[]; doses?: boolean; doseRun?: DoseRun; running?: boolean; due?: CheckInDue | null; exportDue?: boolean; trials?: TodayAssignment[] }): void {
  if (o.notices) noticesSignal.value = o.notices;
  if (o.run) noticesRunSignal.value = o.run;
  if (o.sunday !== undefined) sundaySignal.value = o.sunday;
  if (o.windows) windowsSignal.value = o.windows;
  if (o.doses !== undefined) dosesSignal.value = o.doses;
  if (o.doseRun) doseRunSignal.value = o.doseRun;
  if (o.running !== undefined) runningSignal.value = o.running;
  if (o.due !== undefined) dueSignal.value = o.due;
  if (o.exportDue !== undefined) exportDueSignal.value = o.exportDue;
  if (o.trials) trialsSignal.value = o.trials;
}

/** Forgets everything, as on a fresh load. For tests. */
export function resetReminders(): void {
  stopReminders();
  deps = REAL;
  desktop = null;
  reach = () => ({ key: false, menuBar: false });
  lastImport = null;
  trialDay = null;
  doseDay = null;
  givenHere.clear();
  noticesSignal.value = { kind: "none" };
  noticesRunSignal.value = "idle";
  sundaySignal.value = readSunday();
  windowsSignal.value = readWindows();
  dosesSignal.value = readDoses();
  doseRunSignal.value = "idle";
  dueSignal.value = null;
  exportDueSignal.value = false;
  trialsSignal.value = [];
}
