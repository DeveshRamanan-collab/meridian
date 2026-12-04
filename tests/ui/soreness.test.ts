/**
 * Soreness pins on the Body screen (src/app/views/body), under Node: the rules that turn a
 * click into a pin and the log's entries into what the body draws, and the saving flow on the
 * mock core and on the real core's log store.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { LogEntry, MeridianCore, RegionSession } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { DEFAULT_NOW } from "@/contracts/mock/truth";
import { switchCore } from "@/app/core";
import { setDisplayZone } from "@/app/selection";
import {
  DRAFT_PIN,
  SORE_SCALE,
  SORE_TYPES,
  againAt,
  atlasPins,
  entryFromPin,
  episodeEnd,
  episodeLevelWords,
  episodeLevels,
  episodeRange,
  episodeSpan,
  isSoreEntry,
  patchFromPin,
  pinCountWords,
  pinFromEntry,
  pinProblem,
  pinSpan,
  placedPin,
  sessionGroups,
  sessionOffset,
  sessionRange,
  soreAt,
  soreEntries,
  soreWords,
  spotOf,
  spotsIn,
  type PinDraft,
  type SoreEntry,
} from "@/app/views/body/soreness-rules";
import { cancelPin, changePin, logAgainAt, patchPin, pinChosen, pinDraft, pinMode, pinOriginal, pinSaving, pinTrouble, placePin, resetSoreness, savePin, withdrawPin } from "@/app/views/body/soreness-state";
import { entryLine, entryWords, recentRange } from "@/app/views/log/log-rules";
import { logClock, regionName, resetLog, restoreEntry, saved, withdrawBusy, withdrawTrouble, withdrawnNow } from "@/app/views/log/log-state";
import { MemoryFs } from "@/store/fs";
import { bodyField } from "@/ui/atlas/body";
import { viewOf } from "@/ui/atlas/map2d";
import { surfacePointOf } from "@/ui/atlas/pins";
import { regions } from "@/ui/atlas/regions";
import { openMeridian } from "@/workers/core/meridian";

const ZONE = "Australia/Sydney";
/** Monday 30 November 2026, 2:00 pm in Sydney: the moment the mock's data ends. */
const NOW = DEFAULT_NOW;
const DAY = 86400;
const plain = (s: string) => s.replace(/\s/g, " ");

const FOREARM: [number, number, number] = [0.27, 1.08, 0.05];
const THIGH: [number, number, number] = [-0.1, 0.55, 0.09];

let seq = 0;
function sore(o: { region?: string; point?: [number, number, number]; intensity?: number; type?: SoreEntry["pin"]["type"]; at?: number; id?: string; note?: string; version?: number; recordedAt?: number }): LogEntry {
  const at = o.at ?? NOW;
  const intensity = o.intensity ?? 5;
  return {
    id: o.id ?? `log:${++seq}`,
    version: o.version ?? 1,
    kind: "soreness",
    key: "soreness",
    value: intensity,
    recordedAt: o.recordedAt ?? at,
    refersTo: { start: at, end: at },
    lane: "app",
    pin: { region: o.region ?? "leftForearm", intensity, type: o.type ?? "ache", ...(o.point ? { point: o.point } : {}) },
    ...(o.note !== undefined ? { note: o.note } : {}),
  };
}
const placed = (entries: LogEntry[]) => soreEntries(entries);

describe("Soreness: the form", () => {
  it("offers the six kinds the log store accepts, each with a hint, and a scale that ends on plain words", () => {
    expect(SORE_TYPES.map((t) => t.value)).toEqual(["ache", "tight", "sharp", "stiff", "tender", "other"]);
    expect(SORE_TYPES.every((t) => t.label && t.tip)).toBe(true);
    expect(SORE_SCALE).toMatchObject({ key: "soreness", low: "None", high: "Worst I have had" });
  });

  it("starts an empty pin where the body was clicked, or on the region as a whole", () => {
    expect(placedPin("leftForearm", FOREARM, null)).toEqual({ region: "leftForearm", point: FOREARM, intensity: null, type: null, note: "", editing: null });
    const whole = placedPin("leftForearm", undefined, null);
    expect(whole).toEqual({ region: "leftForearm", intensity: null, type: null, note: "", editing: null });
    expect("point" in whole).toBe(false);
  });

  it("moves the pin being filled in and keeps what was filled in", () => {
    const open: PinDraft = { region: "leftForearm", point: FOREARM, intensity: 6, type: "tight", note: "After climbing", editing: "log:9" };
    expect(placedPin("rightThigh", THIGH, open)).toEqual({ region: "rightThigh", point: THIGH, intensity: 6, type: "tight", note: "After climbing", editing: "log:9" });
    // Picking a region without pointing drops the exact spot.
    const whole = placedPin("leftWrist", undefined, open);
    expect(whole).toMatchObject({ region: "leftWrist", intensity: 6, type: "tight", editing: "log:9" });
    expect("point" in whole).toBe(false);
  });

  it("asks for a number, and for what it feels like unless the number is 0", () => {
    const d = placedPin("leftForearm", FOREARM, null);
    expect(pinProblem(d)).toBe("Pick a number from 0 to 10.");
    expect(pinProblem({ ...d, intensity: 11 })).toBe("Pick a number from 0 to 10.");
    expect(pinProblem({ ...d, intensity: 2.5 })).toBe("Pick a number from 0 to 10.");
    expect(pinProblem({ ...d, intensity: 4 })).toBe("Choose what it feels like.");
    expect(pinProblem({ ...d, intensity: 4, type: "sharp" })).toBeNull();
    expect(pinProblem({ ...d, intensity: 0 })).toBeNull();
    expect(pinProblem({ ...d, intensity: 4, type: "sharp", note: "x".repeat(2001) })).toMatch(/under 2000/);
  });

  it("writes a pin as a soreness entry about this moment, with the strength repeated as the entry's value", () => {
    const e = entryFromPin({ region: "leftForearm", point: FOREARM, intensity: 6, type: "tight", note: "  After climbing  ", editing: null }, NOW);
    expect(e).toEqual({ kind: "soreness", key: "soreness", value: 6, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app", note: "After climbing", pin: { region: "leftForearm", point: FOREARM, intensity: 6, type: "tight" } });
    expect(e.pin!.point).not.toBe(FOREARM);
    // No words, no exact spot, and "it has gone" with no kind chosen.
    const gone = entryFromPin({ region: "leftForearm", intensity: 0, type: null, note: " ", editing: null }, NOW);
    expect(gone).toEqual({ kind: "soreness", key: "soreness", value: 0, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app", pin: { region: "leftForearm", intensity: 0, type: "other" } });
  });

  it("changes the strength, the kind, the place and the words, and never the time", () => {
    const patch = patchFromPin({ region: "leftWrist", intensity: 3, type: "stiff", note: "", editing: "log:4" });
    expect(patch).toEqual({ value: 3, note: "", pin: { region: "leftWrist", intensity: 3, type: "stiff" } });
    expect(Object.keys(patch).sort()).toEqual(["note", "pin", "value"]);
  });

  it("fills the form from an entry, and starts a fresh entry at the same spot with only the kind kept", () => {
    const e = placed([sore({ id: "log:4", point: FOREARM, intensity: 6, type: "tight", note: "After climbing" })])[0]!;
    expect(pinFromEntry(e)).toEqual({ region: "leftForearm", point: FOREARM, intensity: 6, type: "tight", note: "After climbing", editing: "log:4" });
    expect(againAt(e)).toEqual({ region: "leftForearm", point: FOREARM, intensity: null, type: "tight", note: "", editing: null });
    const whole = placed([sore({ id: "log:5", intensity: 2 })])[0]!;
    expect("point" in pinFromEntry(whole)).toBe(false);
    expect("point" in againAt(whole)).toBe(false);
  });
});

describe("Soreness: reading the log back", () => {
  it("keeps only soreness entries whose region the body has, newest first", () => {
    const list: LogEntry[] = [
      sore({ id: "a", at: NOW - 2 * DAY }),
      sore({ id: "b", at: NOW }),
      sore({ id: "elsewhere", region: "forearm.left", at: NOW }),
      { id: "r", version: 1, kind: "rating", key: "soreness", value: 4, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app" },
      { id: "nopin", version: 1, kind: "soreness", key: "soreness", value: 4, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "csv" },
      sore({ id: "c", at: NOW - DAY }),
    ];
    expect(list.filter(isSoreEntry).map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(placed(list).map((e) => e.id)).toEqual(["b", "c", "a"]);
    expect(soreAt(placed([...list, sore({ id: "t", region: "rightThigh" })]), "rightThigh").map((e) => e.id)).toEqual(["t"]);
  });

  it("treats the same region and point as one spot, and a region with no point as its own spot", () => {
    const a = spotOf({ region: "leftForearm", point: FOREARM, intensity: 1, type: "ache" });
    expect(spotOf({ region: "leftForearm", point: [...FOREARM], intensity: 9, type: "sharp" })).toBe(a);
    expect(spotOf({ region: "leftForearm", point: [0.27, 1.09, 0.05], intensity: 1, type: "ache" })).not.toBe(a);
    expect(spotOf({ region: "leftForearm", intensity: 1, type: "ache" })).not.toBe(a);
    expect(spotOf({ region: "leftForearm", intensity: 1, type: "ache" })).toBe(spotOf({ region: "leftForearm", intensity: 5, type: "tight" }));
  });

  it("draws the newest entry at each spot in the days asked for, and nothing where that entry says 0", () => {
    const range = recentRange(NOW, ZONE);
    const list = placed([
      sore({ id: "arm-old", point: FOREARM, intensity: 7, at: NOW - 3 * DAY }),
      sore({ id: "arm-new", point: FOREARM, intensity: 3, at: NOW - DAY }),
      sore({ id: "leg-sore", point: THIGH, intensity: 5, at: NOW - 4 * DAY }),
      sore({ id: "leg-gone", point: THIGH, intensity: 0, at: NOW - 2 * DAY }),
      sore({ id: "wrist-whole", region: "leftWrist", intensity: 2, at: NOW }),
      sore({ id: "long-ago", region: "neck", intensity: 9, at: NOW - 40 * DAY }),
    ]);
    expect(spotsIn(list, range).map((e) => e.id)).toEqual(["wrist-whole", "arm-new"]);
    // A span that ends before "it has gone" still shows the leg as it was then.
    expect(spotsIn(list, { start: NOW - 5 * DAY, end: NOW - 3 * DAY + 1 }).map((e) => e.id)).toEqual(["arm-old", "leg-sore"]);
    expect(spotsIn(list, { start: NOW - 50 * DAY, end: NOW - 30 * DAY }).map((e) => e.id)).toEqual(["long-ago"]);
    expect(spotsIn([], range)).toEqual([]);
  });

  it("shows the week on screen, runs the newest week on to today, and shows the last two weeks while pins are placed", () => {
    const recent = recentRange(NOW, ZONE);
    const week48 = { start: recent.end - 8 * DAY, end: recent.end - DAY };
    const week40 = { start: week48.start - 56 * DAY, end: week48.end - 56 * DAY };
    expect(pinSpan({ placing: true, week: week40, newest: false, recent })).toEqual({ kind: "placing", range: recent });
    expect(pinSpan({ placing: false, week: week40, newest: false, recent })).toEqual({ kind: "week", range: week40 });
    // The mock's "now" is the Monday after week 48: a pin logged then belongs on the body with week 48 on screen.
    expect(pinSpan({ placing: false, week: week48, newest: true, recent })).toEqual({ kind: "to_today", range: { start: week48.start, end: recent.end } });
    // Today inside the newest week: nothing to run on to.
    expect(pinSpan({ placing: false, week: { start: recent.end - 3 * DAY, end: recent.end + 4 * DAY }, newest: true, recent }).kind).toBe("week");
    // Nothing imported yet: no week to show, so the last two weeks.
    expect(pinSpan({ placing: false, week: null, newest: false, recent })).toEqual({ kind: "placing", range: recent });
    expect(pinCountWords(1, "placing", 14)).toBe("1 soreness pin in the last 14 days");
    expect(pinCountWords(2, "to_today", 14)).toBe("2 soreness pins from this week to today");
    expect(pinCountWords(0, "week", 14)).toBe("0 soreness pins this week");
  });

  it("hands the Atlas one pin per spot, scaled from 0 to 1, placed on the skin when the entry names only a region", () => {
    const list = placed([sore({ id: "arm", point: FOREARM, intensity: 6 }), sore({ id: "wrist", region: "leftWrist", intensity: 10, at: NOW - 60 })]);
    const positionOf = (region: string): [number, number, number] => (region === "leftWrist" ? [0.3, 0.9, 0.02] : [0, 0, 0]);
    expect(atlasPins(list, positionOf, list[1]!, null)).toEqual([
      { id: "arm", region: "leftForearm", position: FOREARM, intensity: 0.6, selected: false },
      { id: "wrist", region: "leftWrist", position: [0.3, 0.9, 0.02], intensity: 1, selected: true },
    ]);
    // An older entry picked in a region's list picks out the pin that stands at its spot now.
    const older = placed([sore({ id: "arm-before", point: FOREARM, intensity: 9, at: NOW - DAY })])[0]!;
    expect(atlasPins(list, positionOf, older, null).map((p) => [p.id, p.selected])).toEqual([["arm", true], ["wrist", false]]);
    expect(atlasPins(list, positionOf, null, null).some((p) => p.selected)).toBe(false);
  });

  it("draws the form's own pin in place of the entry it changes or follows, and picks it out", () => {
    const list = placed([sore({ id: "arm", point: FOREARM, intensity: 6 }), sore({ id: "leg", point: THIGH, intensity: 4, at: NOW - 60 })]);
    const positionOf = (): [number, number, number] => [0, 1, 0];
    // Changing "arm" and moving it to the wrist: the old pin is not drawn twice.
    const moving = atlasPins(list, positionOf, list[0]!, { region: "leftWrist", intensity: 2, type: "ache", note: "", editing: "arm" });
    expect(moving.map((p) => [p.id, p.selected])).toEqual([["leg", false], [DRAFT_PIN, true]]);
    expect(moving[1]).toMatchObject({ region: "leftWrist", position: [0, 1, 0], intensity: 0.2 });
    // Logging the thigh again: the form's pin stands where the earlier one was, at a middling size until a number is picked.
    const again = atlasPins(list, positionOf, null, againAt(list[1]!));
    expect(again.map((p) => p.id)).toEqual(["arm", DRAFT_PIN]);
    expect(again[1]).toMatchObject({ position: THIGH, intensity: 0.5, selected: true });
  });

  it("says a pin in words, with the region's name in the journal and no kind once it has gone", () => {
    const [e, gone] = placed([sore({ point: FOREARM, intensity: 6, type: "tight" }), sore({ point: FOREARM, intensity: 0, type: "tight", at: NOW - 60 })]);
    expect(soreWords(e!)).toBe("6 of 10 · tight");
    expect(soreWords(gone!)).toBe("0 of 10");
    expect(entryWords(e!, regionName)).toEqual({ title: "Soreness, left forearm", value: "6 of 10 · tight", prose: false });
    expect(plain(entryLine(e!, ZONE, regionName))).toBe("Soreness, left forearm, 6 of 10 · tight, 2:00 pm");
  });
});

describe("Soreness: a pin for a region as a whole", () => {
  it("sits on the skin of every region, on the side the region faces, at the same point each time", () => {
    for (const r of regions) {
      const p = surfacePointOf(r.id);
      expect(p.every(Number.isFinite), r.id).toBe(true);
      // On the surface: the body's field is zero there, give or take the ray's last step.
      expect(Math.abs(bodyField(p[0], p[1], p[2])), r.id).toBeLessThan(0.004);
      expect(surfacePointOf(r.id)).toBe(p);
    }
    expect(viewOf(surfacePointOf("chest"))).toBe("front");
    expect(viewOf(surfacePointOf("upperBack"))).toBe("back");
    expect(viewOf(surfacePointOf("lowerBack"))).toBe("back");
    // A forearm wraps around: its pin is on the front, on the person's own left.
    const arm = surfacePointOf("leftForearm");
    expect(viewOf(arm)).toBe("front");
    expect(arm[0]).toBeGreaterThan(0.1);
    expect(surfacePointOf("rightForearm")[0]).toBeLessThan(-0.1);
  });
});

// ───────────────────────────────────────────────────────────── saving

const realNow = logClock.now;

async function onScreen(c: MeridianCore): Promise<MeridianCore> {
  expect(await switchCore(async () => c)).toBe(true);
  setDisplayZone(ZONE);
  logClock.now = () => NOW;
  resetSoreness();
  resetLog();
  return c;
}

const mock = () => createMockMeridian({ latencyMs: 0, timeScale: 0 });
const everything = { start: 0, end: NOW + 2 * DAY };
const soreIn = async (c: MeridianCore) => soreEntries(await c.logs.list({ range: everything, kinds: ["soreness"] }));

afterEach(async () => {
  logClock.now = realNow;
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

describe("Soreness: saving on the mock core", () => {
  it("saves a placed pin as a soreness entry, picks it out, and closes the form", async () => {
    const c = await onScreen(mock());
    const before = (await soreIn(c)).length;
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 6, type: "tight", note: "After Saturday's bouldering" });
    const done = savePin();
    expect(pinSaving.value).toBe(true);
    const e = await done;
    expect(pinSaving.value).toBe(false);
    expect(e).toMatchObject({ kind: "soreness", key: "soreness", value: 6, version: 1, recordedAt: NOW, refersTo: { start: NOW, end: NOW }, lane: "app", note: "After Saturday's bouldering", pin: { region: "leftForearm", point: FOREARM, intensity: 6, type: "tight" } });
    expect(pinDraft.value).toBeNull();
    expect(pinTrouble.value).toBeNull();
    expect(pinChosen.value).toBe(e!.id);
    // The Log's own "Saved" line is about the Log's form, not about a pin.
    expect(saved.value).toBeNull();
    const after = await soreIn(c);
    expect(after).toHaveLength(before + 1);
    expect(after[0]).toEqual(e);
    expect(spotsIn(after, recentRange(NOW, ZONE)).map((x) => x.id)).toContain(e!.id);
  });

  it("writes nothing and says why until a number and a kind are chosen", async () => {
    const c = await onScreen(mock());
    const before = (await soreIn(c)).length;
    expect(await savePin()).toBeNull();
    placePin("leftForearm", FOREARM);
    expect(await savePin()).toBeNull();
    expect(pinTrouble.value).toBe("Pick a number from 0 to 10.");
    patchPin({ intensity: 5 });
    expect(pinTrouble.value).toBeNull();
    expect(await savePin()).toBeNull();
    expect(pinTrouble.value).toBe("Choose what it feels like.");
    expect(pinDraft.value).toMatchObject({ region: "leftForearm", intensity: 5 });
    expect((await soreIn(c)).length).toBe(before);
  });

  it("moves an open pin without losing what was filled in, and drops it on Cancel", async () => {
    await onScreen(mock());
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 4, type: "tender", note: "On the outside" });
    placePin("leftWrist", [0.3, 0.9, 0.02]);
    expect(pinDraft.value).toEqual({ region: "leftWrist", point: [0.3, 0.9, 0.02], intensity: 4, type: "tender", note: "On the outside", editing: null });
    cancelPin();
    expect(pinDraft.value).toBeNull();
    expect(pinOriginal.value).toBeNull();
  });

  it("changes a pin as a new version, and logs the same spot again as a new entry", async () => {
    const c = await onScreen(mock());
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 6, type: "tight" });
    const first = (await savePin())!;
    const [listed] = await soreIn(c);

    changePin(listed!);
    expect(pinDraft.value).toEqual({ region: "leftForearm", point: FOREARM, intensity: 6, type: "tight", note: "", editing: first.id });
    patchPin({ intensity: 8, note: "Worse by the evening" });
    const changed = (await savePin())!;
    expect(changed).toMatchObject({ id: first.id, version: 2, value: 8, note: "Worse by the evening", refersTo: first.refersTo, pin: { region: "leftForearm", point: FOREARM, intensity: 8, type: "tight" } });
    expect(pinOriginal.value).toBeNull();
    const history = await c.logs.history(first.id);
    expect(history.map((v) => [v.version, v.pin?.intensity])).toEqual([[1, 6], [2, 8]]);

    // Two days on it has gone: a new entry at the same spot, strength 0, and the body stops drawing the spot.
    logClock.now = () => NOW + 2 * DAY;
    logAgainAt((await soreIn(c))[0]!);
    expect(pinDraft.value).toEqual({ region: "leftForearm", point: FOREARM, intensity: null, type: "tight", note: "", editing: null });
    patchPin({ intensity: 0 });
    const gone = (await savePin())!;
    expect(gone.id).not.toBe(first.id);
    expect(gone).toMatchObject({ version: 1, value: 0, refersTo: { start: NOW + 2 * DAY, end: NOW + 2 * DAY }, pin: { point: FOREARM, intensity: 0 } });
    const all = soreEntries(await c.logs.list({ range: { start: 0, end: NOW + 4 * DAY }, kinds: ["soreness"] }));
    expect(all.map((e) => e.id).slice(0, 2)).toEqual([gone.id, first.id]);
    expect(spotsIn(all, recentRange(NOW + 2 * DAY, ZONE)).map((e) => e.id)).not.toContain(first.id);
    expect(spotsIn(all, { start: NOW - DAY, end: NOW + DAY }).map((e) => e.id)).toEqual([first.id]);
  });

  it("says a write the core refused was not saved, and keeps the form", async () => {
    const real = mock();
    const c = await onScreen({ ...real, logs: { ...real.logs, add: () => Promise.reject({ code: "storage_error", message: "The vault could not be written." }) } } as MeridianCore);
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 6, type: "tight" });
    expect(await savePin(c)).toBeNull();
    expect(pinTrouble.value).toBe("Not saved. The vault could not be written.");
    expect(pinDraft.value).toMatchObject({ intensity: 6, type: "tight" });
    expect(pinSaving.value).toBe(false);
  });

  it("drops pin mode, a half-filled pin and the picked entry when the vault changes", async () => {
    await onScreen(mock());
    pinMode.value = true;
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 5 });
    pinChosen.value = "log:1";
    expect(await switchCore(async () => mock())).toBe(true);
    expect(pinMode.value).toBe(false);
    expect(pinDraft.value).toBeNull();
    expect(pinChosen.value).toBeNull();
  });
});

describe("Soreness: saving on the real core", () => {
  it("keeps a pin with its point, a pin for a whole region, and every version of a changed one", async () => {
    const c = await onScreen(await openMeridian({ fs: new MemoryFs(), now: () => NOW, zone: ZONE } as Parameters<typeof openMeridian>[0]));
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 6, type: "tight", note: "<b>After climbing</b>" });
    const first = (await savePin())!;
    expect(pinTrouble.value).toBeNull();
    placePin("lowerBack");
    patchPin({ intensity: 3, type: "stiff" });
    const second = (await savePin())!;
    expect(second.pin).toEqual({ region: "lowerBack", intensity: 3, type: "stiff" });

    const listed = await soreIn(c);
    expect(listed.map((e) => e.id).sort()).toEqual([first.id, second.id].sort());
    expect(listed.find((e) => e.id === first.id)).toMatchObject({ kind: "soreness", key: "soreness", value: 6, lane: "app", recordedAt: NOW, note: "<b>After climbing</b>", pin: { region: "leftForearm", point: FOREARM, intensity: 6, type: "tight" } });

    changePin(listed.find((e) => e.id === first.id)!);
    placePin("leftWrist", [0.3, 0.9, 0.02]);
    patchPin({ intensity: 2, type: "ache", note: "" });
    const changed = (await savePin())!;
    expect(changed).toMatchObject({ id: first.id, version: 2, value: 2, note: "", refersTo: first.refersTo, pin: { region: "leftWrist", point: [0.3, 0.9, 0.02], intensity: 2, type: "ache" } });
    const history = await c.logs.history(first.id);
    expect(history.map((v) => [v.version, v.pin?.region, v.value])).toEqual([[1, "leftForearm", 6], [2, "leftWrist", 2]]);
    expect(soreAt(await soreIn(c), "leftForearm")).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────── a region's episodes

/** A soreness entry about an earlier moment, written straight to a core. */
async function pinAt(c: MeridianCore, daysAgo: number, intensity: number, region = "leftForearm"): Promise<LogEntry> {
  const at = NOW - Math.round(daysAgo * DAY);
  return c.logs.add({ kind: "soreness", key: "soreness", value: intensity, recordedAt: at, refersTo: { start: at, end: at }, lane: "app", pin: { region, point: FOREARM, intensity, type: "tight" } });
}

const session = (hoursBefore: number, o: Partial<RegionSession> = {}): RegionSession => ({ id: `w:${hoursBefore}`, source: "workout", label: "Climbing", start: NOW - hoursBefore * 3600, end: NOW - hoursBefore * 3600 + 5400, minutes: 90, hoursBefore, ...o });

describe("Soreness: an episode from the core, in words", () => {
  it("says how an episode ended around the core's own count of days", () => {
    expect(episodeEnd({ resolvedAt: null, daysToSymptomFree: null })).toMatchObject({ gone: false, label: "Not marked as gone" });
    expect(episodeEnd({ resolvedAt: NOW, daysToSymptomFree: 3 })).toMatchObject({ gone: true, label: "Gone after 3 days" });
    expect(episodeEnd({ resolvedAt: NOW, daysToSymptomFree: 1 }).label).toBe("Gone after 1 day");
    expect(episodeEnd({ resolvedAt: NOW, daysToSymptomFree: 2.5 }).label).toBe("Gone after 2.5 days");
    expect(episodeEnd({ resolvedAt: NOW, daysToSymptomFree: 0 }).label).toBe("Gone within about an hour");
  });

  it("names the days an episode covers, and the last entry of one that is still open", () => {
    const first = sore({ at: NOW - 4 * DAY, intensity: 6 });
    const mid = sore({ at: NOW - 2 * DAY, intensity: 3 });
    const zero = sore({ at: NOW - DAY, intensity: 0 });
    expect(plain(episodeSpan({ start: first.refersTo.start, resolvedAt: zero.refersTo.start, entries: [first, mid, zero] }, ZONE))).toBe("Thu 26 Nov to Sun 29 Nov");
    expect(plain(episodeSpan({ start: first.refersTo.start, resolvedAt: null, entries: [first, mid] }, ZONE))).toBe("Thu 26 Nov, last entry Sat 28 Nov");
    expect(plain(episodeSpan({ start: first.refersTo.start, resolvedAt: null, entries: [first] }, ZONE))).toBe("Thu 26 Nov");
    expect(plain(episodeSpan({ start: first.refersTo.start, resolvedAt: first.refersTo.start + 3600, entries: [first, sore({ at: first.refersTo.start + 3600, intensity: 0 })] }, ZONE))).toBe("Thu 26 Nov");
  });

  it("gives each entry's strength in order, for the bars and for their words", () => {
    const levels = episodeLevels({ entries: [sore({ intensity: 6 }), sore({ intensity: 3 }), sore({ intensity: 0 })] });
    expect(levels).toEqual([6, 3, 0]);
    expect(episodeLevelWords(levels)).toBe("3 entries in order: 6, 3, 0 of 10");
    expect(episodeLevelWords([4])).toBe("1 entry: 4 of 10");
  });

  it("splits sessions into before and during as the core's text does, and says when each started", () => {
    const groups = sessionGroups([session(60), session(22), session(0), session(-30)]);
    expect(groups.before.map((s) => s.hoursBefore)).toEqual([60, 22]);
    expect(groups.during.map((s) => s.hoursBefore)).toEqual([0, -30]);
    expect(sessionOffset(22)).toBe("22 hours before");
    expect(sessionOffset(1)).toBe("1 hour before");
    expect(sessionOffset(0.4)).toBe("under an hour before");
    expect(sessionOffset(48)).toBe("2 days before");
    expect(sessionOffset(0)).toBe("at the first entry");
    expect(sessionOffset(-30)).toBe("30 hours after the first entry");
    expect(sessionOffset(-50)).toBe("2 days after the first entry");
  });

  it("opens the Timeline on a session's own time, and on an episode from its earliest session to its last entry", () => {
    expect(sessionRange({ start: NOW - 7200, end: NOW - 1800 })).toEqual({ start: NOW - 7200, end: NOW - 1800 });
    // A session written down as a moment still needs some width to be seen.
    expect(sessionRange({ start: NOW, end: NOW })).toEqual({ start: NOW, end: NOW + 3600 });
    expect(episodeRange({ start: NOW - 2 * DAY, end: NOW, sessions: [session(22, { start: NOW - 2 * DAY - 22 * 3600 }), session(60, { start: NOW - 2 * DAY - 60 * 3600 })] })).toEqual({ start: NOW - 2 * DAY - 60 * 3600, end: NOW });
    expect(episodeRange({ start: NOW, end: NOW, sessions: [] })).toEqual({ start: NOW, end: NOW + 3600 });
  });

  it("puts the mock core's own episodes into words without changing a number", async () => {
    const c = await onScreen(mock());
    await pinAt(c, 12, 4);
    await pinAt(c, 3, 6);
    await pinAt(c, 2, 3);
    await pinAt(c, 0.5, 0);
    const history = await c.logs.regionHistory({ region: "leftForearm", label: "Left forearm" });
    expect(history.note).toBe("A workout label cannot tell which muscle was loaded.");
    expect(history.episodes).toHaveLength(2);
    const [old, recent] = history.episodes as [(typeof history.episodes)[0], (typeof history.episodes)[0]];
    // More than 7 days passed before the next entry, so the first episode was never closed.
    expect(episodeEnd(old)).toMatchObject({ gone: false });
    expect(episodeLevels(old)).toEqual([4]);
    expect(recent).toMatchObject({ peak: 6, daysToSymptomFree: 2.5 });
    expect(episodeEnd(recent).label).toBe("Gone after 2.5 days");
    expect(episodeLevels(recent)).toEqual([6, 3, 0]);
    expect(plain(episodeSpan(recent, ZONE))).toBe("Fri 27 Nov to Mon 30 Nov");
    const groups = sessionGroups(recent.sessions);
    expect(groups.before.length + groups.during.length).toBe(recent.sessions.length);
    expect(groups.before.every((s) => s.start < recent.start)).toBe(true);
    expect(groups.during.every((s) => s.start >= recent.start)).toBe(true);
    // The invented person trains most days, so the three days before have at least one session to show.
    expect(groups.before.length).toBeGreaterThan(0);
    expect(recent.text).toContain("Left forearm: sore from");
  });
});

// ───────────────────────────────────────────────────────────── withdrawing

describe("Soreness: withdrawing an entry", () => {
  it("takes a pin out of the list and off the body, keeps it to be put back, and puts it back", async () => {
    const c = await onScreen(mock());
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 6, type: "tight" });
    const e = (await savePin())! as SoreEntry;
    expect(pinChosen.value).toBe(e.id);

    const going = withdrawPin(e);
    expect(withdrawBusy.value).toBe(true);
    const gone = await going;
    expect(withdrawBusy.value).toBe(false);
    expect(gone).toMatchObject({ id: e.id, version: 2, withdrawn: true });
    expect((await soreIn(c)).map((x) => x.id)).not.toContain(e.id);
    expect((await c.logs.regionHistory({ region: "leftForearm" })).episodes).toEqual([]);
    expect(withdrawnNow.value).toEqual([e]);
    expect(pinChosen.value).toBeNull();
    expect(withdrawTrouble.value).toBeNull();

    const back = await restoreEntry(e);
    expect(back).toMatchObject({ id: e.id, version: 3, value: 6 });
    expect(back!.withdrawn).toBeUndefined();
    expect(withdrawnNow.value).toEqual([]);
    expect((await soreIn(c)).map((x) => x.id)).toContain(e.id);
    expect((await c.logs.regionHistory({ region: "leftForearm" })).episodes).toHaveLength(1);
  });

  it("lists the entries withdrawn in this visit newest first, and forgets them when the vault changes", async () => {
    const c = await onScreen(mock());
    const a = (await pinAt(c, 2, 5)) as SoreEntry;
    const b = (await pinAt(c, 1, 3, "lowerBack")) as SoreEntry;
    await withdrawPin(a);
    await withdrawPin(b);
    expect(withdrawnNow.value.map((e) => e.id)).toEqual([b.id, a.id]);
    expect(await switchCore(async () => mock())).toBe(true);
    expect(withdrawnNow.value).toEqual([]);
  });

  it("says a withdrawal the core refused did not go through, and leaves the entry where it was", async () => {
    const real = mock();
    const c = await onScreen({ ...real, logs: { ...real.logs, withdraw: () => Promise.reject({ code: "storage_error", message: "The vault could not be written." }) } } as MeridianCore);
    const e = (await pinAt(c, 1, 5)) as SoreEntry;
    pinChosen.value = e.id;
    expect(await withdrawPin(e)).toBeNull();
    expect(withdrawTrouble.value).toBe("Not withdrawn. The vault could not be written.");
    expect(withdrawnNow.value).toEqual([]);
    expect(pinChosen.value).toBe(e.id);
    expect((await soreIn(c)).map((x) => x.id)).toContain(e.id);
  });

  it("keeps every version on the real core: the entry, the withdrawal and the putting back", async () => {
    const c = await onScreen(await openMeridian({ fs: new MemoryFs(), now: () => NOW, zone: ZONE } as Parameters<typeof openMeridian>[0]));
    placePin("leftForearm", FOREARM);
    patchPin({ intensity: 6, type: "tight" });
    const e = (await savePin())! as SoreEntry;
    expect((await c.logs.regionHistory({ region: "leftForearm", label: "Left forearm" })).episodes).toHaveLength(1);
    expect(await withdrawPin(e)).toMatchObject({ withdrawn: true });
    expect(await soreIn(c)).toEqual([]);
    expect((await c.logs.regionHistory({ region: "leftForearm", label: "Left forearm" })).episodes).toEqual([]);
    expect(await restoreEntry(e)).toMatchObject({ id: e.id, version: 3 });
    expect((await c.logs.history(e.id)).map((v) => [v.version, v.withdrawn ?? false])).toEqual([[1, false], [2, true], [3, false]]);
    const [episode] = (await c.logs.regionHistory({ region: "leftForearm", label: "Left forearm" })).episodes;
    expect(episodeEnd(episode!)).toMatchObject({ gone: false, label: "Not marked as gone" });
    expect(episodeLevels(episode!)).toEqual([6]);
  });
});
