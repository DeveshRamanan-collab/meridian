import { afterEach, describe, expect, it } from "vitest";
import type { MeridianCore, Settings, SettingsPreview } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { switchCore } from "@/app/core";
import { GOALS_TEXT_MAX, changeTitle, changedColumns, changesAnything, cleanGoalsText, exampleWords, goalsTextRoom, isPreviewed, latestDays, latestWeeks, previewCounts, previewExample, previewWords } from "@/app/views/prefs/preview-rules";
import { SLOW_AFTER_MS, applyChange, askChange, keepAsIs, pendingChange, refreshPreview, type SaveSettings } from "@/app/views/prefs/preview-state";

const mock = (empty = false): MeridianCore => createMockMeridian({ empty, latencyMs: 0, timeScale: 0 });
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** 2026-11-28 13:00 UTC, which is 29 Nov 00:00 in Sydney. */
const T0 = 1_795_870_800;
const H = 3600;

const settings = (over: Partial<Settings> = {}): Settings => ({
  displayZone: "Australia/Sydney",
  weekStart: 1,
  sleepDateRule: "start_date",
  napWindow: { earliestMin: 540, latestMin: 1200, maxHours: 3 },
  units: {},
  sourcePriority: [],
  baselineDays: 28,
  fullDataMode: true,
  goals: [],
  goalsInOwnWords: "",
  briefAfterImport: true,
  reducedMotion: "system",
  ...over,
});

/** A comparison written by hand: two nights and a nap move, one sleep changes kind, one is at the edge. */
const preview = (over: Partial<SettingsPreview> = {}): SettingsPreview => ({
  settings: settings(),
  rederives: true,
  from: "2026-11-01",
  to: "2026-11-30",
  columns: ["sleep.asleep", "sleep.inbed", "sleep.naps", "sleep.nap_min"],
  sessions: [
    { start: T0 - 49 * H, end: T0 - 41 * H, before: null, after: { date: "2026-11-27", kind: "main" } },
    { start: T0 - 25 * H, end: T0 - 17 * H, before: { date: "2026-11-28", kind: "main" }, after: { date: "2026-11-27", kind: "split" } },
    { start: T0 - 10 * H, end: T0 - 9 * H, before: { date: "2026-11-28", kind: "nap" }, after: { date: "2026-11-27", kind: "nap" } },
    { start: T0 - H, end: T0 + 7 * H, before: { date: "2026-11-29", kind: "main" }, after: { date: "2026-11-28", kind: "main" } },
    { start: T0 + 12 * H, end: T0 + 13 * H, before: { date: "2026-11-29", kind: "nap" }, after: { date: "2026-11-29", kind: "main" } },
  ],
  days: [
    { date: "2026-11-27", column: "sleep.asleep", before: 400, after: 850 },
    { date: "2026-11-27", column: "sleep.inbed", before: 430, after: 900 },
    { date: "2026-11-28", column: "sleep.asleep", before: 450, after: 465 },
    { date: "2026-11-29", column: "sleep.asleep", before: 465, after: NaN },
    { date: "2026-11-29", column: "sleep.naps", before: 1, after: 0 },
  ],
  weeks: [
    { weekStart: "2026-11-16", column: "sleep.asleep", before: 3000, after: 3020 },
    { weekStart: "2026-11-23", column: "sleep.asleep", before: 2800, after: 2780 },
    { weekStart: "2026-11-23", column: "sleep.inbed", before: 3100, after: 3090 },
  ],
  ...over,
});

const nothing = (over: Partial<SettingsPreview> = {}): SettingsPreview => preview({ sessions: [], days: [], weeks: [], ...over });

describe("Settings preview: the small rules", () => {
  it("previews the settings that move sleep between days, and no others", () => {
    expect(isPreviewed({ sleepDateRule: "start_date" })).toBe(true);
    expect(isPreviewed({ displayZone: "UTC" })).toBe(true);
    for (const patch of [{ weekStart: 7 as const }, { baselineDays: 60 as const }, { goals: [] }, { goalsInOwnWords: "x" }, { fullDataMode: false }]) expect(isPreviewed(patch)).toBe(false);
  });

  it("names the change as the start of a sentence", () => {
    expect(changeTitle({ sleepDateRule: "start_date" })).toBe("If a night belonged to the day it began");
    expect(changeTitle({ sleepDateRule: "wake_date" })).toBe("If a night belonged to the day you woke");
    expect(changeTitle({ displayZone: "Europe/London" })).toBe("If days were cut in London (Europe) time");
  });

  it("counts what the core listed, without working anything out", () => {
    const c = previewCounts(preview());
    expect(c).toEqual({ nights: 2, naps: 1, kinds: [["main", "split", 1], ["nap", "main", 1]], oneSided: 1, days: 3, weeks: 2 });
    expect(previewCounts(nothing())).toEqual({ nights: 0, naps: 0, kinds: [], oneSided: 0, days: 0, weeks: 0 });
    expect(changesAnything(preview())).toBe(true);
    expect(changesAnything(nothing())).toBe(false);
    expect(changesAnything(nothing({ weeks: [{ weekStart: "2026-11-23", column: "sleep.asleep", before: 1, after: 2 }] }))).toBe(true);
  });

  it("says what moves first, then what follows from it and which days were compared", () => {
    const w = previewWords(preview());
    expect(w.headline).toBe("2 nights and 1 nap would be counted on a different day.");
    expect(w.lines).toEqual([
      "3 days and 2 weekly totals would show different sleep figures.",
      "Read as another kind of sleep: 1 main sleep as part of a split sleep and 1 nap as a main sleep.",
      "1 sleep at the edge of the days compared would move in or out of them.",
    ]);
    expect(w.range).toBe("Compared over every day in your vault, 1 Nov 2026 to 30 Nov 2026.");
  });

  it("leads with the totals when no sleep moves, and says so when nothing changes at all", () => {
    const totals = previewWords(nothing({ days: [{ date: "2026-11-29", column: "sleep.asleep", before: 1, after: 2 }] }));
    expect(totals.headline).toBe("1 day would show different sleep figures.");
    expect(totals.lines).toEqual([]);
    const kinds = previewWords(nothing({ sessions: [{ start: 1, end: 2, before: { date: "2026-11-29", kind: "main" }, after: { date: "2026-11-29", kind: "nap" } }] }));
    expect(kinds.headline).toBe("No sleep moves to another day, but some would be read differently.");
    expect(kinds.lines).toEqual(["Read as another kind of sleep: 1 main sleep as a nap."]);
    const none = previewWords(nothing({ from: "", to: "" }));
    expect(none).toEqual({ headline: "Nothing in your vault would change.", lines: [], range: "" });
  });

  it("writes large counts with separators and plural kinds", () => {
    const sessions = Array.from({ length: 1200 }, (_, i) => ({ start: i * 86400, end: i * 86400 + 3600, before: { date: "2026-11-02", kind: "main" as const }, after: { date: "2026-11-01", kind: "split" as const } }));
    const w = previewWords(nothing({ sessions }));
    expect(w.headline).toBe("1,200 nights would be counted on a different day.");
    expect(w.lines).toEqual(["Read as another kind of sleep: 1,200 main sleeps as split sleeps."]);
  });

  it("shows the change on the most recent sleep that moves", () => {
    const e = previewExample(preview())!;
    expect(e).toEqual({ start: T0 - H, end: T0 + 7 * H, before: "2026-11-29", after: "2026-11-28", kind: "main" });
    // Clock times keep their "pm" on the same line with a narrow no-break space; the test reads them as plain spaces.
    const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
    expect(plain(exampleWords(e, "Australia/Sydney", false))).toBe("Your sleep of Sat 28 Nov, 11:00 pm–Sun 29 Nov, 7:00 am is counted on Sun 29 Nov now. It would be counted on Sat 28 Nov.");
    expect(plain(exampleWords(e, "Europe/London", true))).toBe("Your sleep of Sat 28 Nov, 12:00 pm–8:00 pm London time is counted on Sun 29 Nov now. It would be counted on Sat 28 Nov.");
    expect(exampleWords({ ...e, kind: "nap" }, "Australia/Sydney", false).startsWith("Your nap of ")).toBe(true);
    // With the core's offsets the clock is the one where the night is dated, whatever zone the screen is in:
    // a night recorded in Perth (eight hours ahead of UTC) reads in Perth's time on a screen set to Sydney.
    const perth = { ...e, startOffsetMinutes: 480, endOffsetMinutes: 480 };
    expect(plain(exampleWords(perth, "Australia/Sydney", false))).toBe("Your sleep of Sat 28 Nov, 8:00 pm–Sun 29 Nov, 4:00 am (the time where you were) is counted on Sun 29 Nov now. It would be counted on Sat 28 Nov.");
    // Each end is read with its own offset.
    expect(plain(exampleWords({ ...e, startOffsetMinutes: 480, endOffsetMinutes: 660 }, "Australia/Sydney", false))).toContain("Sat 28 Nov, 8:00 pm–Sun 29 Nov, 7:00 am (the time where you were)");
    // Offsets that are the zone's own change nothing in the sentence.
    expect(exampleWords({ ...e, startOffsetMinutes: 660, endOffsetMinutes: 660 }, "Australia/Sydney", false)).toBe(exampleWords(e, "Australia/Sydney", false));
    const carried = previewExample({ sessions: [{ start: T0 - H, end: T0 + 7 * H, startOffsetMinutes: 0, endOffsetMinutes: 0, before: { date: "2026-11-29", kind: "main" }, after: { date: "2026-11-28", kind: "main" } }] })!;
    expect(carried).toMatchObject({ startOffsetMinutes: 0, endOffsetMinutes: 0 });
    expect(exampleWords(carried, "Europe/London", true)).toBe(exampleWords(e, "Europe/London", true));
    expect(plain(exampleWords({ ...carried, startOffsetMinutes: 480, endOffsetMinutes: 480 }, "Europe/London", true))).toContain("4:00 am (the time where you were) is counted");
    expect(previewExample(nothing())).toBeNull();
    // A sleep that only changes kind, or is on one side only, is not an example of moving.
    expect(previewExample({ sessions: [preview().sessions[0]!, preview().sessions[4]!] })).toBeNull();
  });

  it("lists the changed columns in the core's order and their newest rows first", () => {
    const p = preview();
    expect(changedColumns(p)).toEqual(["sleep.asleep", "sleep.inbed", "sleep.naps"]);
    expect(latestDays(p, "sleep.asleep", 2)).toEqual([
      { date: "2026-11-29", before: 465, after: NaN },
      { date: "2026-11-28", before: 450, after: 465 },
    ]);
    expect(latestDays(p, "sleep.inbed", 4)).toEqual([{ date: "2026-11-27", before: 430, after: 900 }]);
    expect(latestDays(p, "sleep.nap_min", 4)).toEqual([]);
    expect(latestWeeks(p, "sleep.asleep", 4)).toEqual([
      { weekStart: "2026-11-23", before: 2800, after: 2780 },
      { weekStart: "2026-11-16", before: 3000, after: 3020 },
    ]);
    expect(latestWeeks(p, "sleep.asleep", 1)).toHaveLength(1);
  });
});

describe("Goals in your own words: the small rules", () => {
  it("saves the words with one kind of line break and no space around them", () => {
    expect(cleanGoalsText("  Sleep better.\r\nFewer foggy days.\r  ")).toBe("Sleep better.\nFewer foggy days.");
    expect(cleanGoalsText("   ")).toBe("");
    expect(cleanGoalsText("<b>kept as typed</b>")).toBe("<b>kept as typed</b>");
  });

  it("never saves more than the core accepts", () => {
    expect(cleanGoalsText("x".repeat(GOALS_TEXT_MAX + 50))).toHaveLength(GOALS_TEXT_MAX);
    expect(cleanGoalsText(`${"x".repeat(GOALS_TEXT_MAX - 1)} y`)).toBe("x".repeat(GOALS_TEXT_MAX - 1));
  });

  it("says how much room is left only when the limit is near", () => {
    expect(goalsTextRoom("")).toBe("");
    expect(goalsTextRoom("x".repeat(GOALS_TEXT_MAX - 201))).toBe("");
    expect(goalsTextRoom("x".repeat(GOALS_TEXT_MAX - 200))).toBe("200 characters left.");
    expect(goalsTextRoom("x".repeat(GOALS_TEXT_MAX - 1))).toBe("1 character left.");
    expect(goalsTextRoom("x".repeat(GOALS_TEXT_MAX))).toBe("That is the most this box holds.");
  });

  it("is kept by the core as text, and a text that is too long is refused", async () => {
    const c = mock(true);
    expect((await c.vault.settings()).goalsInOwnWords).toBe("");
    const words = cleanGoalsText("Fewer foggy afternoons. <script>alert(1)</script>");
    expect((await c.vault.updateSettings({ goalsInOwnWords: words })).goalsInOwnWords).toBe(words);
    await expect(c.vault.updateSettings({ goalsInOwnWords: "x".repeat(GOALS_TEXT_MAX + 1) })).rejects.toMatchObject({ code: "invalid_query" });
    expect((await c.vault.settings()).goalsInOwnWords).toBe(words);
  });
});

describe("Settings preview: asking, keeping and applying, against the mock core", () => {
  const rule = { patch: { sleepDateRule: "start_date" as const }, what: "Sleep date rule" };
  const saver = (c: MeridianCore) => {
    const saved: Partial<Settings>[] = [];
    const save: SaveSettings = async (patch) => {
      saved.push(patch);
      await c.vault.updateSettings(patch);
      return true;
    };
    return { saved, save };
  };

  afterEach(() => keepAsIs());

  it("saves at once on a vault with nothing in it, with nothing left waiting", async () => {
    const c = mock(true);
    const { saved, save } = saver(c);
    await expect(askChange(c, rule, save)).resolves.toBe("saved");
    expect(saved).toEqual([rule.patch]);
    expect(pendingChange.value).toBeNull();
    expect((await c.vault.settings()).sleepDateRule).toBe("start_date");
  });

  it("waits with the core's preview when days would change, and saves nothing", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    const asking = askChange(c, rule, save);
    expect(pendingChange.value).toMatchObject({ state: "working", slow: false, patch: rule.patch });
    await expect(asking).resolves.toBe("shown");
    const p = pendingChange.value!;
    if (p.state !== "ready") throw new Error(`expected a preview, got ${p.state}`);
    expect(saved).toEqual([]);
    expect((await c.vault.settings()).sleepDateRule).toBe("wake_date");
    expect(p.preview.rederives).toBe(true);
    expect(p.preview.settings.sleepDateRule).toBe("start_date");
    expect(previewCounts(p.preview).nights).toBeGreaterThan(100);
    expect(p.columns.map((col) => col.id)).toEqual(p.preview.columns);
    expect(p.columns.find((col) => col.id === "sleep.asleep")).toMatchObject({ label: "Time asleep", unit: "min" });
  });

  it("applies exactly what was previewed: the days then read as the preview said", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    await askChange(c, rule, save);
    const p = pendingChange.value!;
    if (p.state !== "ready") throw new Error("expected a preview");
    const shown = latestDays(p.preview, "sleep.asleep", 4);
    expect(shown).toHaveLength(4);
    await expect(applyChange(save)).resolves.toBe(true);
    expect(saved).toEqual([rule.patch]);
    expect(pendingChange.value).toBeNull();
    for (const row of shown) {
      const after = (await c.query.days({ from: row.date, to: row.date, columns: ["sleep.asleep"] })).columns["sleep.asleep"]![0]!;
      if (Number.isNaN(row.after)) expect(after).toBeNaN();
      else expect(after).toBe(row.after);
    }
  });

  it("keeps things as they are: nothing is saved and nothing is left waiting", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    await askChange(c, rule, save);
    keepAsIs();
    expect(pendingChange.value).toBeNull();
    await expect(applyChange(save)).resolves.toBe(false);
    expect(saved).toEqual([]);
  });

  it("drops an answer that arrives after the person changed their mind", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    const asking = askChange(c, rule, save);
    keepAsIs();
    await expect(asking).resolves.toBe("dropped");
    expect(pendingChange.value).toBeNull();
    expect(saved).toEqual([]);
  });

  it("shows the later of two choices, whichever answer arrives first", async () => {
    const c = mock();
    const { save } = saver(c);
    const first = askChange(c, rule, save);
    const second = askChange(c, { patch: { displayZone: "Europe/London" }, what: "Time zone" }, save);
    await expect(first).resolves.toBe("dropped");
    await expect(second).resolves.toBe("shown");
    expect(pendingChange.value).toMatchObject({ state: "ready", patch: { displayZone: "Europe/London" }, what: "Time zone" });
  });

  it("does not apply a change whose preview is still being worked out", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    const asking = askChange(c, rule, save);
    await expect(applyChange(save)).resolves.toBe(false);
    expect(saved).toEqual([]);
    await asking;
  });

  it("says a slow preview is being worked out, and not a quick one", async () => {
    const c = mock();
    let answer!: (p: SettingsPreview) => void;
    const slow = { ...c, vault: { ...c.vault, previewSettings: () => new Promise<SettingsPreview>((res) => (answer = res)) } } as MeridianCore;
    const asking = askChange(slow, rule, saver(c).save);
    expect(pendingChange.value).toMatchObject({ state: "working", slow: false });
    await tick(SLOW_AFTER_MS + 60);
    expect(pendingChange.value).toMatchObject({ state: "working", slow: true });
    answer(await c.vault.previewSettings(rule.patch));
    await expect(asking).resolves.toBe("shown");
  });

  it("says why when the core cannot work the preview out, and the change can still be applied", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    const failing = { ...c, vault: { ...c.vault, previewSettings: () => Promise.reject({ code: "internal", message: "The days could not be read." }) } } as MeridianCore;
    await expect(askChange(failing, rule, save)).resolves.toBe("failed");
    expect(pendingChange.value).toMatchObject({ state: "failed", message: "The days could not be read.", patch: rule.patch });
    await expect(applyChange(save)).resolves.toBe(true);
    expect(saved).toEqual([rule.patch]);
    const silent = { ...c, vault: { ...c.vault, previewSettings: () => Promise.reject(new Error("  ")) } } as MeridianCore;
    await askChange(silent, rule, save);
    expect(pendingChange.value).toMatchObject({ state: "failed", message: "The core did not say why." });
  });

  it("still shows the counts when the core cannot name the columns", async () => {
    const c = mock();
    const unnamed = { ...c, query: { ...c.query, days: () => Promise.reject({ code: "internal", message: "no table" }) } } as MeridianCore;
    await expect(askChange(unnamed, rule, saver(c).save)).resolves.toBe("shown");
    expect(pendingChange.value).toMatchObject({ state: "ready", columns: [] });
  });

  it("asks again after another setting recomputed the days, and keeps waiting even if nothing would now change", async () => {
    const c = mock();
    const { saved, save } = saver(c);
    await askChange(c, rule, save);
    await c.vault.updateSettings({ weekStart: 7 });
    refreshPreview(c, save);
    expect(pendingChange.value).toMatchObject({ state: "working", patch: rule.patch });
    for (let i = 0; i < 200 && pendingChange.value?.state === "working"; i++) await tick(10);
    const again = pendingChange.value!;
    if (again.state !== "ready") throw new Error("expected a preview");
    expect(again.preview.settings.weekStart).toBe(7);
    expect(saved).toEqual([]);

    // The saved value chosen again: the core finds nothing to change, and the choice still waits for the person.
    const same = { patch: { sleepDateRule: "wake_date" as const }, what: "Sleep date rule" };
    await expect(askChange(c, same, save, { auto: false })).resolves.toBe("shown");
    expect(pendingChange.value).toMatchObject({ state: "ready", patch: same.patch });
    expect(saved).toEqual([]);
    refreshPreview(c, save);
    keepAsIs();
    expect(pendingChange.value).toBeNull();
  });

  it("does nothing when asked to refresh with no change waiting", () => {
    const c = mock();
    refreshPreview(c, saver(c).save);
    expect(pendingChange.value).toBeNull();
  });

  it("forgets a waiting change when another vault takes over", async () => {
    const c = mock();
    await askChange(c, rule, saver(c).save);
    expect(pendingChange.value).not.toBeNull();
    await switchCore(async () => mock(true));
    expect(pendingChange.value).toBeNull();
    await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
  });
});
