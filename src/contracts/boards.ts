/**
 * The comparison canvas (PLAN.md 12.7, 17.5 and A91): nights, workouts, claims, scenarios and
 * charts placed side by side on one board, with time and value axes that can be locked together,
 * and plain-text notes.
 *
 * Each card is a serialised selection (PLAN.md 9.1) pinned to the snapshot it was made from, so a
 * board reopens after later imports showing exactly what it showed: a night pinned to the week-8
 * import still shows week 8's night even when week 9 corrected it. Moving a card to a newer import
 * is an explicit step (`repin`), which says first what would change. A scenario is edited in place
 * by the planner, so its card keeps a copy of the scenario as it was when pinned.
 *
 * Boards are your own data (PLAN.md 17.5): `stores/boards/<id>.jsonl` is append-only, one whole
 * board per version, so every version can be read back and undo is unlimited. Titles and notes are
 * your words, shown with `textContent`.
 */
import type { PlanArithmetic, PlanBlock, PlanConstraint } from "./planner";
import type { CanonicalUnit, EntityRef, EvidenceReceipt, Fact, IsoWeek, NightDetail, Selection, SeriesSlice, SnapshotId, TimeRange, UtcSeconds, WorkoutDetail } from "./types";

/** "board-" and 12 hex digits, made by the core. */
export type BoardId = string;
/** "card-" and 8 hex digits, made by the core. */
export type CardId = string;

export type CardKind = "night" | "workout" | "claim" | "scenario" | "chart" | "note";

/** Position and size on the board in CSS pixels at 100% zoom, on the 8-pixel grid (the core rounds to it). */
export interface CardLayout {
  x: number;
  y: number;
  /** 64 to 4,096. */
  w: number;
  /** 64 to 4,096. */
  h: number;
}

/** A scenario as it was when its card was pinned. */
export interface PinnedScenario {
  id: string;
  /** Your words; shown with `textContent`. */
  title: string;
  week: IsoWeek;
  zone: string;
  blocks: PlanBlock[];
  baseBlocks: PlanBlock[];
  constraints: PlanConstraint[];
  /** The scenario's `updatedAt` when pinned; a later edit in the planner makes it differ. */
  updatedAt: UtcSeconds;
}

export interface BoardCard {
  id: CardId;
  kind: CardKind;
  /** Your title for the card, at most 120 characters; "" for none. Shown with `textContent`. */
  title: string;
  layout: CardLayout;
  /**
   * What the card shows, pinned to `selection.snapshot`. A night's `entity` is `{ kind: "night", id:
   * the night's date }`; a workout's `{ kind: "workout", id }`; a claim's `{ kind: "claim", id: a fact
   * id "f:…" or a result id "r:…" }`; a scenario's `{ kind: "scenario", id }`; a chart shows
   * `metrics[0]` over `ranges[0]`. Null on notes.
   */
  selection: Selection | null;
  /** Notes only: plain text of at most 4,000 characters, with links written "@night:2026-09-21", "@workout:<id>", "@claim:<id>", "@scenario:<id>" or "@card:<id>". "" on other cards. */
  text: string;
  /** Scenario cards: the scenario as it was when pinned. */
  scenario?: PinnedScenario;
  pinnedAt: UtcSeconds;
}

/**
 * Cards whose axes move together (`⌘⇧A`, PLAN.md 12.7). A card belongs to at most one group.
 * `x`: "elapsed" lines each card up from its own start; "clock" by local time of day (a night from
 * its evening). `y`: cards whose series share a unit read one value range.
 */
export interface AxisGroup {
  id: string;
  cards: CardId[];
  x: "elapsed" | "clock" | null;
  y: boolean;
}

export interface Board {
  id: BoardId;
  /** Your words, 1 to 120 characters; shown with `textContent`. */
  title: string;
  cards: BoardCard[];
  axes: AxisGroup[];
  /** Where the board was last looked at: its pan in pixels and its zoom (0.1 to 4). */
  view: { x: number; y: number; zoom: number };
  archived: boolean;
  createdAt: UtcSeconds;
  updatedAt: UtcSeconds;
  /** 1 for the first version; each change adds one. */
  version: number;
  canUndo: boolean;
  canRedo: boolean;
}

export interface BoardSummary {
  id: BoardId;
  title: string;
  cards: number;
  updatedAt: UtcSeconds;
  archived: boolean;
}

/**
 * A card to place. Without `selection.snapshot` (or with ""), it is pinned to the snapshot being
 * viewed: HEAD, or the time machine's. Without `layout`, it goes to the right of the cards already
 * there. `origin` defaults to the canvas.
 */
export interface CardInput {
  kind: CardKind;
  selection?: Omit<Selection, "snapshot" | "origin"> & { snapshot?: SnapshotId; origin?: Selection["origin"] };
  text?: string;
  title?: string;
  layout?: Partial<CardLayout>;
}

/**
 * A whole board as the canvas holds it. Cards listed with an `id` keep what they show and their
 * snapshot (use `repin` to move them to a newer import); their title, layout and a note's text can
 * change. Cards listed without an `id` are new and pinned as `pin` pins them. Cards left out are
 * taken off the board (every version stays in its history). `version`, when given, must be the
 * board's current version, so an edit made on an out-of-date board is refused, not lost.
 */
export interface BoardEdit {
  id: BoardId;
  version?: number;
  title?: string;
  cards?: (CardInput & { id?: CardId })[];
  axes?: Omit<AxisGroup, "id">[] | AxisGroup[];
  view?: Board["view"];
}

export interface NoteLink {
  /** Where the link is in the note's text, as string indices (start inclusive, end exclusive). */
  start: number;
  end: number;
  entity: EntityRef | { kind: "card"; id: CardId };
  /** Whether it points at something this vault has (a card on this board, a night or workout at HEAD, a saved scenario, a known claim). */
  found: boolean;
}

export type CardContent =
  /** The night as the pinned snapshot has it, with its heart rate in 5-minute bins (null without heart data). */
  | { kind: "night"; night: NightDetail; heart: SeriesSlice | null }
  | { kind: "workout"; workout: WorkoutDetail }
  /** A fact ("f:…") at the pinned snapshot, or a statistics result's receipt ("r:…"). */
  | { kind: "claim"; fact: Fact | null; receipt: EvidenceReceipt | null }
  /** The pinned copy and its arithmetic; `changedSince` when the planner's scenario was edited after pinning. */
  | { kind: "scenario"; scenario: PinnedScenario; arithmetic: PlanArithmetic; changedSince: boolean }
  /** `values` is what to draw per bin: the bin's total for summed measures (steps), else its mean. */
  | { kind: "chart"; series: SeriesSlice; values: Float64Array }
  | { kind: "note"; links: NoteLink[] };

export interface OpenCard {
  card: BoardCard;
  /** Null when `missing` says why. */
  content: CardContent | null;
  /** One sentence when the card's snapshot or subject is not in this vault (a restored older backup), else null. */
  missing: string | null;
  /** The card's span of time for the time axes; null for claims, scenarios and notes. */
  window: TimeRange | null;
  /** A later import than the card's snapshot is HEAD. Whether this card's content differs there: `repin` with `dryRun`. */
  newer: boolean;
}

export interface AxisDomain {
  id: string;
  /** "elapsed": from 0 to `span` seconds after each card's start (the longest card). "clock": `from` to `to` in local minutes since midnight (a night counts from midnight before its evening, so may exceed 1,440). */
  x: { mode: "elapsed"; span: number } | { mode: "clock"; from: number; to: number } | null;
  /** The lowest and highest value drawn, per unit the group's cards share. */
  y: { unit: CanonicalUnit; min: number; max: number }[];
}

export interface OpenBoard {
  board: Board;
  head: SnapshotId | null;
  /** In the board's card order. */
  cards: OpenCard[];
  axes: AxisDomain[];
}

export interface CardChange {
  card: CardId;
  from: SnapshotId;
  to: SnapshotId;
  /** The card's content at `to` differs from its content at `from`. */
  changed: boolean;
  /** Plain sentences, one per difference, at most five ("The night now ends at 06:52 instead of 06:40."). */
  lines: string[];
}

export interface BoardVersion {
  version: number;
  at: UtcSeconds;
  /** What made it: "create", "pin", "edit", "repin", "undo", "redo" or "archive". */
  op: "create" | "pin" | "edit" | "repin" | "undo" | "redo" | "archive";
  cards: number;
}

export interface BoardsClient {
  /** A new, empty board. `invalid_query` for a title that is empty or over 120 characters. */
  create(q: { title: string }): Promise<Board>;
  /** Boards, the most recently changed first; archived ones only when asked. */
  list(q?: { archived?: boolean }): Promise<BoardSummary[]>;
  /** A board as stored now, or as it was at `version`. `not_found` if unknown. */
  get(id: BoardId, q?: { version?: number }): Promise<Board>;
  /** A board with every card's content read at the card's own snapshot, and the locked axes' ranges. */
  open(id: BoardId): Promise<OpenBoard>;
  /** Adds one card (from "Pin to canvas" anywhere). `not_found` when its night, workout, claim or scenario is not in its snapshot. */
  pin(q: { board: BoardId; card: CardInput }): Promise<Board>;
  /** Replaces the board's title, cards, axes and view (see `BoardEdit`). */
  save(q: BoardEdit): Promise<Board>;
  /**
   * Moves cards (all, or those listed) to `snapshot` (HEAD when left out) and says, card by card,
   * what differs there. `dryRun` moves nothing: the canvas's "newer data" check. Notes and
   * scenarios have no snapshot of their own and are left as they are.
   */
  repin(q: { board: BoardId; cards?: CardId[]; snapshot?: SnapshotId; dryRun?: boolean }): Promise<{ board: Board; changes: CardChange[] }>;
  /** Steps back one change (unlimited); the undone version stays in the history. `invalid_query` when there is nothing to undo. */
  undo(id: BoardId): Promise<Board>;
  redo(id: BoardId): Promise<Board>;
  /** Every version, oldest first. */
  history(id: BoardId): Promise<BoardVersion[]>;
  /** Hides a board from the list, or brings it back. Nothing is deleted. */
  archive(q: { id: BoardId; archived: boolean }): Promise<Board>;
}
