/**
 * Canvas: boards that keep nights, workouts, claims, scenarios, Lab results and notes side by side
 * (PLAN.md 12.7, 17.5; F7: A91). PROPOSED CONTRACT: types only, for the interface thread to read
 * before the core builds it (NOTES LC3).
 *
 * A board is a stored list of cards. A card is a serialised selection (PLAN.md 9.1: its snapshot,
 * ranges, metrics and entity) plus where it sits on the board, its size, a title and a note. A Lab
 * card also keeps its Meridian query (./lab), which runs on the card's snapshot. A card is pinned
 * to its selection's snapshot, so after an import it still shows what it showed; `resolve` then
 * says, card by card, whether the newest snapshot shows the same thing, something different, or
 * no longer has what the card points at, and `repin` moves cards to a newer snapshot.
 *
 * Boards are your own data (PLAN.md 17.5): append-only in the vault under `stores/canvas/`. A save
 * writes a new version holding only what changed, so every earlier version can be opened again
 * (unlimited undo, B14), and removing a board can be undone. The board's view (pan and zoom) is
 * kept with it. Names, titles and notes are untrusted text: show them with `textContent`.
 *
 * Limits: 100 boards, 200 cards on a board; a name or title at most 120 characters, a note at most
 * 2,000. A save over a limit is refused with `invalid_query`, and the message names the limit.
 */
import type { MeridianQuery } from "./lab";
import type { EntityRef, Selection, SnapshotId, UtcSeconds } from "./types";

/** How a card is drawn. The selection says what it shows; the kind says which card face to use. */
export type CanvasCardKind =
  /** A Lab answer: `query` run on the card's snapshot. */
  | "lab"
  /** A night (`selection.entity` kind "night"), a workout, or a day. */
  | "night"
  | "workout"
  | "day"
  /** A fact from a briefing or an answer (`selection.entity` kind "fact" or "claim"). */
  | "claim"
  /** A What if? scenario (`selection.entity` kind "scenario"). */
  | "scenario"
  /** A chart of `selection.metrics` over `selection.ranges`. */
  | "chart"
  /** Text only: `selection` is null. */
  | "note";

/** Board units are pixels at zoom 1; the interface snaps them to the 8 px grid. */
export interface CanvasPlace {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** An @ link inside a note: characters `at` to `at + length` of the note stand for `entity`. */
export interface CanvasLink {
  at: number;
  length: number;
  entity: EntityRef;
}

export interface CanvasCardInput {
  /** Leave out for a new card; the core gives it an id. */
  id?: string;
  kind: CanvasCardKind;
  /** What the card shows; null only for a note. Its snapshot is the one the card is pinned to. */
  selection: Selection | null;
  /** A Lab card's query. */
  query?: MeridianQuery;
  title: string;
  note: string;
  links?: CanvasLink[];
  place: CanvasPlace;
  /** Cards with the same group share their time axis (⌘⇧A); null for none. */
  axisGroup?: string | null;
}

export interface CanvasCard {
  id: string;
  kind: CanvasCardKind;
  selection: Selection | null;
  query: MeridianQuery | null;
  title: string;
  note: string;
  links: CanvasLink[];
  place: CanvasPlace;
  axisGroup: string | null;
  /** The snapshot the card is pinned to (its selection's); null for a note. */
  pinned: SnapshotId | null;
  createdAt: UtcSeconds;
  updatedAt: UtcSeconds;
}

/** Where the board was left. Zoom from 0.1 to 4. */
export interface CanvasView {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasBoardSummary {
  id: string;
  name: string;
  /** Goes up by one with each save, rename or restore. */
  version: number;
  createdAt: UtcSeconds;
  updatedAt: UtcSeconds;
  /** Cards on it. */
  count: number;
  /** The snapshots its cards are pinned to, oldest first. */
  snapshots: SnapshotId[];
}

export interface CanvasBoard extends CanvasBoardSummary {
  /** In drawing order: later cards are drawn on top. */
  cards: CanvasCard[];
  view: CanvasView;
}

export interface CanvasSave {
  id: string;
  /** The version you have. A save over a newer one is refused (`invalid_query` with `detail: { stale: true, version }`), so two windows never overwrite each other unseen. */
  version: number;
  name?: string;
  /** The whole list, in drawing order. Cards left out are removed (they stay in the history). The saved board lists them in the same order, so a new card's id is at its position. */
  cards: CanvasCardInput[];
  view?: CanvasView;
}

/** One card added to a board from anywhere ("Pin to Canvas" in Lab, Week or Evidence) without holding the board's version. */
export interface CanvasAdd {
  /** The board; leave out to add to the most recently changed board, or to a new board named "Pinned" when there is none. */
  board?: string;
  /** Without `place`, or with only `w` and `h`, the card goes in the first free spot to the right of the cards already there, on the 8 px grid; default size 320 × 240. */
  card: Omit<CanvasCardInput, "id" | "place"> & { place?: Partial<CanvasPlace> };
}

/** One version of a board, for the history and undo. */
export interface CanvasVersion {
  version: number;
  at: UtcSeconds;
  /** What the version did, in words: "Added a night card", "Moved 3 cards", "Renamed it", "Removed it". */
  change: string;
  count: number;
}

/** What the newest snapshot says about one card (A91: "survives imports"). */
export interface CanvasCardResolution {
  card: string;
  /**
   * "same": the newest snapshot shows exactly what the card shows. "changed": it shows something
   * else now (new or revised data, a changed answer). "gone": what the card points at is not in the
   * newest snapshot (a workout merged into another, a scenario you deleted, a column no longer
   * recorded). "unavailable": the card's own snapshot is no longer in the vault, so it cannot be
   * shown as it was. "note": a note, nothing to check.
   */
  state: "same" | "changed" | "gone" | "unavailable" | "note";
  pinned: SnapshotId | null;
  /** One plain sentence: what changed, or why it is gone ("The newest export adds 6 days: the difference is now 4 ms, it was 6 ms."). */
  reason: string;
  /** Where the target is now when its id changed (the workout it was merged into); null otherwise. */
  successor: EntityRef | null;
}

export interface CanvasResolution {
  board: string;
  version: number;
  /** The snapshot the cards were checked against (default the newest). */
  snapshot: SnapshotId;
  cards: CanvasCardResolution[];
  /** A sentence or two for the board's banner: "Two cards show something different in the newest export; one points at a workout that is gone." */
  lines: string[];
}

export interface CanvasClient {
  /** Boards, the most recently changed first; removed boards are left out. */
  list(): Promise<CanvasBoardSummary[]>;
  create(q: { name: string }): Promise<CanvasBoard>;
  /** The board as it is now, or as it was at `version`. `not_found` for an unknown or removed board. */
  open(q: { id: string; version?: number }): Promise<CanvasBoard>;
  /** Writes a new version. `invalid_query` names what is wrong (a limit, a bad selection or query, a stale version). A save that changes only `view` writes no version (see `setView`). */
  save(q: CanvasSave): Promise<CanvasBoard>;
  /** Appends one card as a new version, whatever version is current; returns the board with the new card last. */
  add(q: CanvasAdd): Promise<{ board: CanvasBoard; card: CanvasCard }>;
  /** Keeps where the board was left (pan and zoom). Writes no version, so undo never steps through scrolling, and needs no version. */
  setView(q: { id: string; view: CanvasView }): Promise<void>;
  /** Undo in one call: writes a new version equal to `version` (cards, names and all; the view stays). */
  revert(q: { id: string; version: number }): Promise<CanvasBoard>;
  rename(q: { id: string; name: string }): Promise<CanvasBoard>;
  /** Removes it from the list; its history stays, and `restore` brings it back. */
  remove(id: string): Promise<void>;
  restore(id: string): Promise<CanvasBoard>;
  /** Removed boards, the most recently removed first, for an "undo remove" list. */
  removed(): Promise<CanvasBoardSummary[]>;
  /** Every version of a board, newest first. */
  history(id: string): Promise<CanvasVersion[]>;
  /** Checks every card against a snapshot (default the newest). Writes nothing. */
  resolve(q: { id: string; snapshot?: SnapshotId }): Promise<CanvasResolution>;
  /** Pins cards (default all but those gone) to a snapshot (default the newest), following `successor` where there is one, as one new version. */
  repin(q: { id: string; cards?: string[]; snapshot?: SnapshotId }): Promise<CanvasBoard>;
}
