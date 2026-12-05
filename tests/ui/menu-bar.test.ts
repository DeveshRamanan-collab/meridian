/**
 * Meridian's item in the macOS menu bar and the reminders (src/app/menu-bar.ts,
 * src/app/reminders.ts and their words in views/prefs/mac-rules.ts), under Node: when the
 * weekly export is due, when a check-in prompt comes, what the item shows, and how it is put up,
 * hidden and asked for. The platform layer's calls are the real ones, given a stand-in
 * `desktop` that records what it is asked.
 */
import { afterEach, describe, expect, it } from "vitest";
import { resetMacApp, setMacAppDeps } from "@/app/mac-app";
import { menuBar, menuBarNow, menuBarRun, menuBarUp, pressMenuBar, resetMenuBar, setMenuBarDeps, showMenuBar, startMenuBar } from "@/app/menu-bar";
import { checkReminders, doseReminders, doseRun, measuredAtMinutes, notices, promptAt, reminderSunday, resetReminders, setDoseReminders, setReminderDeps, showReminders, startReminders, turnDoseReminders, weeklyExportDue } from "@/app/reminders";
import { core } from "@/app/core";
import { setDisplayZone } from "@/app/selection";
import { CHECK_IN_WINDOWS, EXPORT_REMINDER, MENU_BAR_TITLE_MAX, checkInIds, checkInNotice, checkInValue, checkInWords, doseNotice, doseWords, menuBarContent, menuBarWords, trialMorningNotice, type MenuBarInput } from "@/app/views/prefs/mac-rules";
import type { MeridianCore } from "@/contracts";
import type { DoseSlot, Medication } from "@/contracts/medications";
import type { Desktop } from "@/platform/desktop";
import { isoDate, localDayOf, localToUtc } from "@/util/tz";

const ZONE = "Australia/Sydney";
const at = (y: number, mo: number, d: number, h: number, mi = 0) => localToUtc(ZONE, y, mo, d, h, mi);

describe("when the weekly export is due (PLAN.md 8 step 1)", () => {
  // Sunday 6 December 2026, Sydney; the week began on Monday 30 November.
  it("is due from 7 pm on Sunday when nothing was imported since that week's Monday, and stays due until an import", () => {
    const lastImport = at(2026, 11, 29, 10); // the Sunday before
    // before 7 pm the Sunday that counts is the one before, whose week's export did arrive
    expect(weeklyExportDue(at(2026, 12, 6, 18, 59), ZONE, lastImport)).toBeNull();
    expect(weeklyExportDue(at(2026, 12, 6, 19, 0), ZONE, lastImport)).toEqual({ sunday: "2026-12-06", at: at(2026, 12, 6, 19, 0) });
    expect(weeklyExportDue(at(2026, 12, 8, 9, 0), ZONE, lastImport)).toEqual({ sunday: "2026-12-06", at: at(2026, 12, 6, 19, 0) });
    // an import on Monday 30 November or later means the week's export arrived
    expect(weeklyExportDue(at(2026, 12, 6, 20, 0), ZONE, at(2026, 11, 30, 0, 5))).toBeNull();
    // a vault never imported into is the first-run setup's to ask
    expect(weeklyExportDue(at(2026, 12, 6, 20, 0), ZONE, 0)).toBeNull();
  });

  it("finds the latest Sunday whose 7 pm has passed, across a daylight-saving change", () => {
    expect(isoDate(reminderSunday(at(2026, 12, 6, 19, 0), ZONE))).toBe("2026-12-06");
    expect(isoDate(reminderSunday(at(2026, 12, 6, 18, 0), ZONE))).toBe("2026-11-29");
    expect(isoDate(reminderSunday(at(2026, 12, 7, 8, 0), ZONE))).toBe("2026-12-06");
    // Sydney's clocks went forward on Sunday 4 October 2026: 7 pm that evening still counts
    expect(isoDate(reminderSunday(at(2026, 10, 4, 19, 30), ZONE))).toBe("2026-10-04");
  });
});

describe("check-in prompts (PLAN.md 23.2)", () => {
  it("come once a day at a minute inside each chosen window, the same all day and different on other days", () => {
    const day = localDayOf(ZONE, at(2026, 12, 7, 12));
    for (const w of CHECK_IN_WINDOWS) {
      const t = promptAt("seed-1", day, w.id, ZONE);
      expect(t).toBeGreaterThanOrEqual(at(2026, 12, 7, Math.floor(w.from / 60)));
      expect(t).toBeLessThan(at(2026, 12, 7, Math.floor(w.to / 60)));
      expect(promptAt("seed-1", day, w.id, ZONE)).toBe(t);
    }
    const days = Array.from({ length: 14 }, (_, i) => promptAt("seed-1", day + i, "evening", ZONE) - localToUtc(ZONE, 2026, 12, 7 + i, 0, 0));
    expect(new Set(days).size).toBeGreaterThan(7);
    expect(promptAt("seed-2", day, "morning", ZONE)).not.toBe(promptAt("seed-1", day, "morning", ZONE));
  });

  it("read a trial's measurement time only where it is a clock time", () => {
    expect(measuredAtMinutes("3 pm")).toBe(900);
    expect(measuredAtMinutes("3:30pm")).toBe(930);
    expect(measuredAtMinutes("at 9.30 am")).toBe(570);
    expect(measuredAtMinutes("15:00")).toBe(900);
    expect(measuredAtMinutes("12 am")).toBe(0);
    expect(measuredAtMinutes("3")).toBeNull();
    expect(measuredAtMinutes("after lunch")).toBeNull();
    expect(measuredAtMinutes("13 pm")).toBeNull();
    expect(measuredAtMinutes(undefined)).toBeNull();
  });

  it("are chosen by window, and say how to reach the quick check-in when the notification cannot be clicked", () => {
    expect(checkInValue(["evening", "morning"])).toBe("morning,evening");
    expect(checkInIds("morning,evening,lunch")).toEqual(["morning", "evening"]);
    const w = checkInWords();
    expect(w.choices.map((c) => c.label)).toEqual(["Off", "Mornings", "Afternoons", "Evenings", "Mornings and afternoons", "Mornings and evenings", "Afternoons and evenings", "Mornings, afternoons and evenings"]);
    expect(checkInNotice({ key: true, menuBar: true })).toBe("Time for a quick check-in. Press Option-Shift-L, or choose Quick check-in in Meridian's menu bar item.");
    expect(checkInNotice({ key: false, menuBar: false })).toBe("Time for a quick check-in. Open Meridian and press N.");
    expect(trialMorningNotice([{ question: "Does a walk after lunch help my afternoons?", label: "Walk after lunch" }])).toBe("Today in your trial “Does a walk after lunch help my afternoons?”: Walk after lunch.");
    expect(EXPORT_REMINDER).toBe("Weekly check-in: on your iPhone, Health › your picture › Export All Health Data, then AirDrop it to this Mac.");
  });
});

const input = (o: Partial<MenuBarInput> = {}): MenuBarInput => ({
  headline: {
    week: "2026-W49",
    states: [
      { metric: "hrv.night", value: 64.2, deviation: 6, verdict: "better", label: "Overnight HRV 64 ms, 6 above your normal", unit: "ms" },
      { metric: "sleep.asleep", value: 444, deviation: -10, label: "Time asleep 7 h 24 min, about your normal", unit: "min" },
      { metric: "hr.resting", value: 52, deviation: -2, verdict: "better", label: "Resting heart rate 52 bpm, 2 below your normal", unit: "count/min" },
    ],
  },
  trials: [],
  exportDue: false,
  checkInAsked: null,
  zone: ZONE,
  can: { importLatest: true, backUp: true },
  ...o,
});

describe("what the menu bar item shows (PLAN.md 14)", () => {
  it("titles the latest week's numbers, with an arrow only for a change the core called meaningful, in 30 characters", () => {
    const c = menuBarContent(input());
    expect(c.title.length).toBeLessThanOrEqual(MENU_BAR_TITLE_MAX);
    expect(c.title).toMatch(/^HRV 64↑ · Sleep 7h ?24m?$/);
    expect(c.menu.filter((l) => !("separator" in l)).map((l) => ("label" in l ? l.label : ""))).toEqual([
      expect.stringContaining("Week 49"),
      "Overnight HRV 64 ms, 6 above your normal",
      "Time asleep 7 h 24 min, about your normal",
      "Resting heart rate 52 bpm, 2 below your normal",
      "Quick check-in",
      "Open Meridian",
      "Import the latest export from Downloads",
      "Back up the vault now",
    ]);
  });

  it("says the export is due first, names today's condition in a running trial, and when a prompt was asked", () => {
    const c = menuBarContent(input({ exportDue: true, trials: [{ question: "Does a walk after lunch help?", label: "Walk after lunch" }], checkInAsked: at(2026, 12, 7, 14, 37), can: { importLatest: false, backUp: false } }));
    expect(c.title).toBe("⟳ Export due");
    expect(c.toolTip).toBe("Your weekly Health export is due.");
    const labels = c.menu.map((l) => ("separator" in l ? "—" : l.label));
    expect(labels[0]).toBe("Export due: AirDrop this week's Health export to this Mac");
    expect(labels).toContain("Today in your trial");
    expect(labels).toContain("Walk after lunch");
    expect(labels.at(-2)).toMatch(/^Quick check-in, asked at 2:37/);
    expect(labels.at(-1)).toBe("Open Meridian");
  });

  it("shows only its name and the actions for the demo or an empty vault", () => {
    const c = menuBarContent(input({ headline: null, can: { importLatest: false, backUp: false } }));
    expect(c.title).toBe("Meridian");
    expect(c.menu.map((l) => ("separator" in l ? "—" : l.label))).toEqual(["Quick check-in", "Open Meridian"]);
  });
});

/** The app's own window with a menu bar item. `permission` is the `menu-bar` permission's state. */
function withTray(o: { permission: "granted" | "prompt" | "denied" | "unavailable"; answer?: "granted" | "denied"; refuse?: string }) {
  const calls: string[] = [];
  const st = { permission: o.permission, answer: o.answer ?? "granted" };
  let item: { title?: string; toolTip?: string; menu?: { label?: string; type?: string; enabled?: boolean; click?: () => void }[] } | null = null;
  const desktop = {
    install: { state: async () => "installed", request: async () => "installed" },
    window: {
      setOptions: async (opt: unknown) => ({ applied: "now", reloading: false, options: opt }),
      show: async () => void calls.push("show"),
    },
    permissions: {
      state: async (name: string) => (name === "menu-bar" ? st.permission : "granted"),
      request: (names: string[]) => {
        calls.push(`request:${names.join(",")}`);
        if (st.permission === "prompt") st.permission = st.answer;
        return Promise.resolve({ "menu-bar": st.permission });
      },
      manage: () => {
        calls.push("manage");
        st.permission = st.answer;
        return Promise.resolve();
      },
    },
    tray: {
      set: async (opt: typeof item) => {
        calls.push("set");
        if (st.permission !== "granted") throw new Error("EPERM: not allowed");
        if (o.refuse) throw new Error(`${o.refuse}: refused`);
        item = opt;
        return true;
      },
      remove: async () => {
        calls.push("remove");
        item = null;
      },
    },
  } as unknown as Desktop;
  return { desktop, calls, item: () => item, pick: (label: string) => item?.menu?.find((m) => m.label === label)?.click?.() };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const store = new Map<string, string>();

describe("the menu bar item (PLAN.md 14, M2)", () => {
  afterEach(async () => {
    await resetMenuBar();
    resetReminders();
    resetMacApp();
    store.clear();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });
  const withStorage = () => ((globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

  it("is put up on every load once allowed, changes with what it shows, and a pick does what it says", async () => {
    withStorage();
    const d = withTray({ permission: "granted" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    const picked: string[] = [];
    setMenuBarDeps({ act: (a) => void picked.push(a) });
    expect(await startMenuBar(() => undefined)).toEqual({ kind: "on" });
    expect(menuBarUp.value).toBe(true);
    expect(d.item()!.title).toBe("Meridian");
    expect(d.calls).toEqual(["set"]);
    // the week's numbers arrive: the item changes, once
    showMenuBar({ headline: input().headline });
    await tick();
    expect(d.item()!.title).toBe(menuBarNow().title);
    expect(d.item()!.title).toMatch(/^HRV 64↑/);
    expect(d.calls).toEqual(["set", "set"]);
    showReminders({ exportDue: true });
    await tick();
    expect(d.item()!.title).toBe("⟳ Export due");
    // a line that is only read cannot be picked; an action can
    expect(d.item()!.menu!.find((m) => m.label?.startsWith("Week 49"))!.enabled).toBe(false);
    d.pick("Quick check-in");
    d.pick("Open Meridian");
    d.pick("Export due: AirDrop this week's Health export to this Mac");
    expect(picked).toEqual(["check_in", "open", "export"]);
    expect(menuBarWords(menuBar.value, menuBarRun.value)!.button).toBe("Hide from menu bar");
  });

  it("is hidden from Settings' press, stays hidden on the next load, and comes back on the next press", async () => {
    withStorage();
    const d = withTray({ permission: "granted" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    await startMenuBar(() => undefined);
    pressMenuBar();
    await tick();
    await tick();
    expect(menuBar.value).toEqual({ kind: "hidden" });
    expect(d.item()).toBeNull();
    expect(d.calls.at(-1)).toBe("remove");
    expect(menuBarWords(menuBar.value, menuBarRun.value)!.button).toBe("Show in menu bar");

    // the next load: nothing is put up
    await resetMenuBar();
    resetMacApp();
    const again = withTray({ permission: "granted" });
    setMacAppDeps({ openDesktop: async () => again.desktop });
    expect(await startMenuBar(() => undefined)).toEqual({ kind: "hidden" });
    expect(again.calls).toEqual([]);
    pressMenuBar();
    await expect.poll(() => menuBar.value).toEqual({ kind: "on" });
    expect(again.item()!.title).toBe("Meridian");
    expect(menuBarWords(menuBar.value, menuBarRun.value)!.result).toEqual({ text: "Meridian is in the menu bar.", tone: "good" });
  });

  it("never asks by itself, asks from Settings' press, and offers Meridian's permissions after a no", async () => {
    const d = withTray({ permission: "prompt", answer: "denied" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    expect(await startMenuBar(() => undefined)).toEqual({ kind: "ask", denied: false });
    expect(d.calls).toEqual([]);
    expect(menuBarWords(menuBar.value, menuBarRun.value)!.button).toBe("Show in menu bar");
    pressMenuBar();
    expect(d.calls).toEqual(["request:menu-bar"]);
    await expect.poll(() => menuBarRun.value).toBe("done");
    expect(menuBar.value).toEqual({ kind: "ask", denied: true });
    const words = menuBarWords(menuBar.value, menuBarRun.value)!;
    expect(words.button).toBe("Open permissions");
    expect(words.result).toEqual({ text: "The menu bar item was not turned on.", tone: "plain" });
  });

  it("says when every shared slot is in use, and nothing outside the app's own window", async () => {
    const d = withTray({ permission: "granted", refuse: "EAGAIN" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    expect(await startMenuBar(() => undefined)).toEqual({ kind: "full" });
    expect(menuBarWords(menuBar.value, menuBarRun.value)!.button).toBe("Try again");
    await resetMenuBar();
    resetMacApp();
    setMacAppDeps({ openDesktop: async () => ({ install: { state: async () => "available", request: async () => "installed" } }) as unknown as Desktop });
    expect(await startMenuBar(() => undefined)).toEqual({ kind: "none" });
    expect(menuBarWords(menuBar.value, menuBarRun.value)).toBeNull();
  });
});

describe("dose reminders (M3, NOTES U49)", () => {
  afterEach(async () => {
    resetReminders();
    resetMacApp();
    core.value = null;
    store.clear();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("name only the medicines and the time, and say how to reach the quick check-in", () => {
    expect(doseNotice({ key: true, menuBar: false }, ["Preventer inhaler"], 20 * 60)).toBe("Preventer inhaler, 8:00\u202fpm. Press Option-Shift-L to open the quick check-in.");
    expect(doseNotice({ key: false, menuBar: false }, ["Allergy tablet", "Eye drops", "Preventer inhaler"], 8 * 60 + 30)).toBe("Allergy tablet, Eye drops and Preventer inhaler, 8:30\u202fam. Open Meridian and press N.");
  });

  it("ask for notifications from the switch's click, and stay off with a reason when they are not allowed", async () => {
    const calls: string[] = [];
    let state: "prompt" | "granted" | "denied" = "prompt";
    setReminderDeps({
      notificationsState: async () => state,
      requestNotifications: async () => (calls.push("request"), (state = "denied")),
      managePermissions: async () => (calls.push("manage"), (state = "granted"), true),
    });
    showReminders({ notices: { kind: "ask", denied: false } });
    expect(doseWords(notices.value, false, "idle")!.note).toContain("Turning this on asks you to allow notifications first.");
    turnDoseReminders(true);
    // The request is made in the click itself, before anything is awaited.
    expect(calls).toEqual(["request"]);
    expect(doseRun.value).toBe("asking");
    expect(doseWords(notices.value, doseReminders.value, doseRun.value)!.waiting).toBe(true);
    await tick();
    await tick();
    expect(doseReminders.value).toBe(false);
    expect(doseRun.value).toBe("refused");
    expect(notices.value).toEqual({ kind: "ask", denied: true });
    const refused = doseWords(notices.value, doseReminders.value, doseRun.value)!;
    expect(refused.result).toEqual({ text: "Dose reminders stay off, because notifications are not allowed.", tone: "plain" });
    expect(refused.note).toContain("turning this on opens Meridian's permissions");
    // After a no, the switch opens Meridian's permissions, and they are allowed there.
    turnDoseReminders(true);
    expect(calls).toEqual(["request", "manage"]);
    await tick();
    await tick();
    expect(doseReminders.value).toBe(true);
    expect(doseRun.value).toBe("idle");
    expect(notices.value).toEqual({ kind: "on" });
    expect(doseWords(notices.value, true, "idle")!.result).toBe(null);
    // Turned off, and on again while notifications are allowed: nothing is asked.
    turnDoseReminders(false);
    turnDoseReminders(true);
    expect(calls).toHaveLength(2);
    expect(doseReminders.value).toBe(true);
    // Notifications taken away later: the switch stays on and the row says nothing can come.
    expect(doseWords({ kind: "ask", denied: true }, true, "idle")!.note).toContain("no dose reminder can come until they are allowed again");
    expect(doseWords({ kind: "none" }, true, "idle")).toBe(null);
  });

  it("are off until turned on, then come once at each time not yet recorded, for an hour", async () => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const d = withTray({ permission: "granted" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    setDisplayZone(ZONE);
    let now = at(2026, 12, 7, 8, 5);
    const sent: string[] = [];
    setReminderDeps({ now: () => now, notify: async (_d, body) => (sent.push(body), true), notificationsState: async () => "granted" });
    const slot = (medication: string, h: number, status: DoseSlot["status"] = "upcoming"): DoseSlot => ({ medication, time: `${String(h).padStart(2, "0")}:00`, at: at(2026, 12, 7, h), status });
    let slots = [slot("med:1", 8), slot("med:2", 8), slot("med:2", 20)];
    let reads = 0;
    const meds = [
      { id: "med:1", name: "Allergy tablet" },
      { id: "med:2", name: "Preventer inhaler" },
    ] as Medication[];
    core.value = {
      vault: { info: async () => ({ snapshots: [] }), onChange: () => () => undefined },
      experiments: { today: async () => [] },
      medications: {
        days: async () => (reads++, { days: [{ date: "2026-12-07", slots }], totals: {}, summary: "" }),
        list: async () => meds,
      },
    } as unknown as MeridianCore;
    await startReminders(() => ({ key: true, menuBar: false }));
    expect(doseReminders.value).toBe(false);
    expect(sent).toEqual([]);
    expect(reads).toBe(0);

    setDoseReminders(true);
    await checkReminders();
    // One notice for the two medicines due at 8 am; the evening time has not come.
    expect(sent).toEqual(["Allergy tablet and Preventer inhaler, 8:00\u202fam. Press Option-Shift-L to open the quick check-in."]);
    expect(store.get("meridian.dose-reminders")).toBe("on");
    now += 60;
    await checkReminders();
    expect(sent).toHaveLength(1);

    // The evening dose was entered before its time came: nothing is sent for it.
    slots = [slot("med:1", 8, "taken"), slot("med:2", 8, "taken"), slot("med:2", 20, "taken")];
    now = at(2026, 12, 7, 20, 2);
    await checkReminders();
    expect(sent).toHaveLength(1);

    // Opened more than an hour after a time: too late to remind.
    slots = [slot("med:2", 20)];
    now = at(2026, 12, 7, 21, 5);
    await checkReminders();
    expect(sent).toHaveLength(1);

    // Turned off: nothing more, and nothing is read.
    setDoseReminders(false);
    const before = reads;
    now = at(2026, 12, 7, 20, 30);
    await checkReminders();
    expect(sent).toHaveLength(1);
    expect(reads).toBe(before);
  });
});
