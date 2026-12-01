/**
 * Soreness pins (PLAN.md 11.7, A3): the rules for placing one on the body and for reading
 * them back. A pin is a log entry of kind "soreness" that carries a body region, an optional
 * point on the skin, a strength from 0 to 10 and what it feels like. Strength 0 is how
 * "it has gone" is written down.
 *
 * Plain TypeScript with no DOM. Nothing here is a statistic: which pins the body draws is a
 * display rule (the newest entry at each spot), and how soreness relates to sessions or how
 * long it lasted is for the core to work out.
 */
import type { LogEntry, SorenessPin, TimeRange } from "@/contracts";
import { isRegionId, type RegionId } from "@/ui/atlas/regions";
import type { AtlasPin } from "@/ui/atlas/values";
import { RATING_MAX, TEXT_MAX, entryWords, inRange, type NewLogEntry, type Scale } from "../log/log-rules";

/** The end words of the soreness scale for one place on the body. */
export const SORE_SCALE: Scale = { key: "soreness", label: "Soreness", ask: "How sore is it here?", low: "None", high: "Worst I have had" };

export type SoreType = SorenessPin["type"];

export const SORE_TYPES: readonly { value: SoreType; label: string; tip: string }[] = [
  { value: "ache", label: "Ache", tip: "Dull and steady" },
  { value: "tight", label: "Tight", tip: "Pulls when it is stretched" },
  { value: "sharp", label: "Sharp", tip: "Sudden, on a movement" },
  { value: "stiff", label: "Stiff", tip: "Hard to get moving" },
  { value: "tender", label: "Tender", tip: "Sore to the touch" },
  { value: "other", label: "Other", tip: "Say what in your own words" },
];

type Point = [number, number, number];

/** A soreness entry this build can place: its pin names a region the body has. */
export type SoreEntry = LogEntry & { kind: "soreness"; pin: SorenessPin & { region: RegionId } };

export function isSoreEntry(e: LogEntry): e is SoreEntry {
  return e.kind === "soreness" && !!e.pin && isRegionId(e.pin.region);
}

// ───────────────────────────────────────────────────────────── the form

export interface PinDraft {
  region: RegionId;
  /** Where on the skin, in the body's own metres. Absent when only the region was chosen. */
  point?: Point;
  intensity: number | null;
  type: SoreType | null;
  note: string;
  /** The id of the entry being changed, or null for a new pin. */
  editing: string | null;
}

/**
 * A pin at a place. Placing again while a form is open moves the pin and keeps what was
 * filled in, so a click a little off can be corrected without starting over.
 */
export function placedPin(region: RegionId, point: Point | undefined, open: PinDraft | null): PinDraft {
  const at = point ? { region, point } : { region };
  if (!open) return { ...at, intensity: null, type: null, note: "", editing: null };
  const { point: _was, ...kept } = open;
  return { ...kept, ...at };
}

/** Why a pin cannot be saved yet, in plain words, or null. */
export function pinProblem(d: PinDraft): string | null {
  if (d.intensity === null || !Number.isInteger(d.intensity) || d.intensity < 0 || d.intensity > RATING_MAX) return `Pick a number from 0 to ${RATING_MAX}.`;
  if (d.intensity > 0 && !d.type) return "Choose what it feels like.";
  if (d.note.length > TEXT_MAX) return `Keep the words under ${TEXT_MAX} characters.`;
  return null;
}

function pinOf(d: PinDraft): SorenessPin {
  // At 0 there is nothing to describe: an unchosen kind is stored as "other".
  const pin: SorenessPin = { region: d.region, intensity: d.intensity ?? 0, type: d.type ?? "other" };
  if (d.point) pin.point = [d.point[0], d.point[1], d.point[2]];
  return pin;
}

/** A new pin about this moment. The entry's value repeats the strength, as the contract asks. */
export function entryFromPin(d: PinDraft, now: number): NewLogEntry {
  const note = d.note.trim();
  return { kind: "soreness", key: "soreness", value: d.intensity ?? 0, recordedAt: now, refersTo: { start: now, end: now }, lane: "app", pin: pinOf(d), ...(note ? { note } : {}) };
}

/** What a change writes: the strength, the kind, the place and the words. The time the entry is about stays. */
export function patchFromPin(d: PinDraft): Pick<LogEntry, "value" | "note" | "pin"> {
  // An emptied note is saved as empty: leaving the field out of a patch would keep the old one.
  return { value: d.intensity ?? 0, note: d.note.trim(), pin: pinOf(d) };
}

/** An entry as a filled form, for changing it. */
export function pinFromEntry(e: SoreEntry): PinDraft {
  return { region: e.pin.region, ...(e.pin.point ? { point: [...e.pin.point] as Point } : {}), intensity: e.pin.intensity, type: e.pin.type, note: e.note ?? "", editing: e.id };
}

/** A new entry at the same spot as an earlier one: how it is now. The kind is kept, the strength is asked again. */
export function againAt(e: SoreEntry): PinDraft {
  return { region: e.pin.region, ...(e.pin.point ? { point: [...e.pin.point] as Point } : {}), intensity: null, type: e.pin.type, note: "", editing: null };
}

// ───────────────────────────────────────────────────────────── reading them back

function newestFirst(a: LogEntry, b: LogEntry): number {
  return b.refersTo.start - a.refersTo.start || b.recordedAt - a.recordedAt || (a.id < b.id ? 1 : -1);
}

/** Every soreness entry the body can place, newest first. */
export function soreEntries(entries: readonly LogEntry[]): SoreEntry[] {
  return entries.filter(isSoreEntry).sort(newestFirst);
}

/** One region's entries, newest first. */
export function soreAt(entries: readonly SoreEntry[], region: RegionId): SoreEntry[] {
  return entries.filter((e) => e.pin.region === region);
}

/** Two entries are about the same spot when they name the same region and the same point (or both name none). */
export function spotOf(pin: SorenessPin): string {
  return `${pin.region}|${pin.point ? pin.point.map((v) => v.toFixed(4)).join(",") : ""}`;
}

/**
 * What the body draws for a span of days: at each spot, the newest entry in the span, and
 * nothing where that entry says 0. `entries` is newest first.
 */
export function spotsIn(entries: readonly SoreEntry[], range: TimeRange): SoreEntry[] {
  const seen = new Set<string>();
  const out: SoreEntry[] = [];
  for (const e of entries) {
    if (!inRange(e.refersTo.start, range)) continue;
    const spot = spotOf(e.pin);
    if (seen.has(spot)) continue;
    seen.add(spot);
    if (e.pin.intensity > 0) out.push(e);
  }
  return out;
}

export type PinSpan = "placing" | "to_today" | "week";

/**
 * Which days of pins the body draws. While pins are being placed it is the last two weeks up
 * to today, so a pin about now is in view whatever week is on screen. Otherwise it is the
 * week on screen, and the newest week on record runs on to today: the days since it have no
 * week of their own to pick yet, and a pin logged in them should not vanish from the body.
 * A vault with nothing imported has no week at all (`week` is null) and shows the last two weeks.
 */
export function pinSpan(o: { placing: boolean; week: TimeRange | null; newest: boolean; recent: TimeRange }): { kind: PinSpan; range: TimeRange } {
  if (o.placing || !o.week) return { kind: "placing", range: o.recent };
  if (o.newest && o.recent.end > o.week.end) return { kind: "to_today", range: { start: o.week.start, end: o.recent.end } };
  return { kind: "week", range: o.week };
}

/** "2 soreness pins in the last 14 days", for the line above the body. */
export function pinCountWords(count: number, span: PinSpan, recentDays: number): string {
  const pins = `${count} soreness ${count === 1 ? "pin" : "pins"}`;
  return span === "placing" ? `${pins} in the last ${recentDays} days` : span === "to_today" ? `${pins} from this week to today` : `${pins} this week`;
}

/** The id of the pin that stands for the form being filled in. */
export const DRAFT_PIN = "draft";

/**
 * The pins for the Atlas. `positionOf` gives a point on the skin for a pin that names only a
 * region. `chosen` is the entry picked in a list or on the body: the pin at its spot is
 * picked out, also when a newer entry stands there now. The form's own pin is drawn in place
 * of the entry it changes or follows.
 */
export function atlasPins(spots: readonly SoreEntry[], positionOf: (region: RegionId) => Point, chosen: SoreEntry | null, draft: PinDraft | null): AtlasPin[] {
  const draftSpot = draft ? spotOf({ region: draft.region, point: draft.point, intensity: 0, type: "other" }) : null;
  const chosenSpot = chosen && !draft ? spotOf(chosen.pin) : null;
  const pins: AtlasPin[] = spots
    .filter((e) => !draft || (e.id !== draft.editing && spotOf(e.pin) !== draftSpot))
    .map((e) => ({ id: e.id, region: e.pin.region, position: e.pin.point ?? positionOf(e.pin.region), intensity: e.pin.intensity / RATING_MAX, selected: spotOf(e.pin) === chosenSpot }));
  // An unrated form shows a middling pin so the place can be seen before a number is picked.
  if (draft) pins.push({ id: DRAFT_PIN, region: draft.region, position: draft.point ?? positionOf(draft.region), intensity: (draft.intensity ?? RATING_MAX / 2) / RATING_MAX, selected: true });
  return pins;
}

/** "6 of 10 · tight", or "0 of 10". */
export function soreWords(e: SoreEntry): string {
  return entryWords(e).value;
}
