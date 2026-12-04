/**
 * The insights service (PLAN.md 20.3, 20.6; `contracts/insights.ts`; NOTES I1 to I10).
 *
 * Three files in the vault, each rewritten whole and atomically:
 * - `stores/insights/lifecycle.json`: every insight with its transitions and evaluations, the
 *   imports evaluated and your thresholds (`LifecycleState`);
 * - `stores/insights/questions.json`: saved questions with every version and every answer;
 * - `stores/insights/bookmarks.json`: bookmarks with the answer each was saved with.
 *
 * The real core calls `evaluate(snapshot)` after each published import. Reads also catch up on
 * published snapshots newer than the last one evaluated (the mock's snapshots were never imported,
 * and an app that stopped between publishing and evaluating catches up the same way). Everything
 * is read through the core's own contract, so the real core and the mock run this same code. One
 * lock keeps the evaluations and your actions in order.
 */
import type {
  Bookmark,
  BookmarkInput,
  BookmarkRerun,
  BookmarkSummary,
  BookmarkView,
  CanonicalUnit,
  Insight,
  InsightInbox,
  InsightReport,
  InsightsClient,
  InsightState,
  InsightSummary,
  InsightThreshold,
  IsoDate,
  MeridianCore,
  QueryAnswer,
  QueryDefinition,
  QueryFilters,
  QueryTerm,
  QuestionAnswerRecord,
  QuestionInput,
  QuestionVersion,
  SavedQuestion,
  SavedQuestionSummary,
  Selection,
  Settings,
  SnapshotId,
  SnapshotInfo,
  UtcSeconds,
} from "../contracts";
import { formatDelta } from "../engine/format";
import { frameFromDayTable, logKeyWords, RATING_LABELS, type FrameLog } from "../engine/frame";
import { readJson, writeAtomic, type VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate } from "../util/tz";
import { checkDefinition, digestOf, evidenceDiff, runDefinition } from "./definitions";
import { placeholderGate, type InsightGate } from "./gate";
import { dateWords, dismiss, emptyState, evaluateSnapshot, insightOf, isOpen, LIFECYCLE_VERSION, restore, SCAN_WEEKS, snooze, stateOf, summaryOf, wakeSnoozes, type LifecycleState, type StoredInsight } from "./lifecycle";
import { ASSOC_OUTCOMES, CHANGE_COLUMNS, defaultThreshold, MIN_USUAL_WEEKS, readerFromFrame, WINDOW_DAYS } from "./scan";

export const INSIGHTS_DIR = "stores/insights";
const LIFECYCLE_PATH = `${INSIGHTS_DIR}/lifecycle.json`;
const QUESTIONS_PATH = `${INSIGHTS_DIR}/questions.json`;
const BOOKMARKS_PATH = `${INSIGHTS_DIR}/bookmarks.json`;

export const QUESTION_MAX = 300;
export const NAME_MAX = 120;
export const QUESTIONS_MAX = 200;
export const BOOKMARKS_MAX = 500;
/** Answers kept per saved question (the oldest go first). */
export const ANSWERS_KEEP = 120;
/** The earliest day read for an evaluation, at most this many days before the snapshot's last day. */
const READ_DAYS_MAX = 3 * 366;
/** Snapshots a catch-up evaluates at most in one go (the newest of them). */
const CATCH_UP_MAX = 8;

const QUESTION_ID = /^q-[0-9a-f]{12}$/;
const BOOKMARK_ID = /^bm-[0-9a-f]{12}$/;
const STATES: InsightState[] = ["candidate", "shown", "supported", "weakened", "replicated", "retired", "snoozed", "dismissed"];

export interface InsightsDeps {
  core: () => Pick<MeridianCore, "vault" | "query" | "logs" | "engine">;
  fs: VaultFs;
  now: () => UtcSeconds;
  /** The false-discovery gate (default the placeholder of `gate.ts`; NOTES I4). */
  gate?: InsightGate;
  /** How many of the newest published snapshots to evaluate the first time (default 1, HEAD). */
  firstUse?: number;
}

export type InsightsService = InsightsClient & {
  /** Evaluates a newly published snapshot: the lifecycle now, the saved questions queued behind it. */
  evaluate(snapshot: SnapshotId): Promise<void>;
};

interface QuestionsFile {
  version: 1;
  questions: SavedQuestion[];
}
interface BookmarksFile {
  version: 1;
  bookmarks: Bookmark[];
}

function newId(prefix: string): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return `${prefix}-${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

const usable = (s: SnapshotInfo) => s.status === "published" || s.status === "superseded";
const byExport = (a: SnapshotInfo, b: SnapshotInfo) => a.exportDate - b.exportDate || a.importedAt - b.importedAt;

/** Untrusted text you typed: a string, trimmed, 1 to `max` characters. */
function text(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw coreError("invalid_query", `${what} is empty.`);
  const t = v.trim();
  if (t.length > max) throw coreError("invalid_query", `${what} is longer than ${max} characters.`);
  return t;
}

/** A selection as plain data: checked for its shape, then copied through JSON. */
function checkSelection(s: unknown): Selection {
  const bad = (m: string) => coreError("invalid_query", `The selection ${m}.`);
  if (!s || typeof s !== "object" || Array.isArray(s)) throw bad("is not an object");
  const x = s as Record<string, unknown>;
  if (typeof x.snapshot !== "string") throw bad("needs the snapshot it was made on");
  if (!Array.isArray(x.ranges) || x.ranges.length > 50 || x.ranges.some((r) => !r || typeof r !== "object" || !Number.isFinite((r as { start?: unknown }).start) || !Number.isFinite((r as { end?: unknown }).end))) throw bad("needs a list of at most 50 time ranges");
  if (!Array.isArray(x.metrics) || x.metrics.length > 50 || x.metrics.some((m) => typeof m !== "string")) throw bad("needs a list of at most 50 metrics");
  if (!["clock", "sinceWake", "sinceWorkoutEnd", "sinceEvent"].includes(x.alignment as string)) throw bad("has an unknown alignment");
  const o = x.origin as { view?: unknown; gesture?: unknown } | undefined;
  if (!o || typeof o.view !== "string" || !["brush", "click", "keyboard", "query", "link"].includes(o.gesture as string)) throw bad("needs where it came from (a view and a gesture)");
  const json = JSON.stringify(s);
  if (json.length > 20_000) throw bad("is too large");
  return JSON.parse(json) as Selection;
}

export function insightsClient(d: InsightsDeps): InsightsService {
  const gate = d.gate ?? placeholderGate;
  const firstUse = Math.max(1, Math.floor(d.firstUse ?? 1));

  // ───────────────────────────────────────────────────────── the lock and the files

  let chain: Promise<unknown> = Promise.resolve();
  const locked = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn, fn);
    chain = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  };

  const loadState = async (): Promise<LifecycleState> => {
    const s = await readJson<LifecycleState>(d.fs, LIFECYCLE_PATH);
    return s && s.version === LIFECYCLE_VERSION ? s : emptyState();
  };
  const saveState = (s: LifecycleState) => writeAtomic(d.fs, LIFECYCLE_PATH, JSON.stringify(s));
  const loadQuestions = async (): Promise<QuestionsFile> => (await readJson<QuestionsFile>(d.fs, QUESTIONS_PATH)) ?? { version: 1, questions: [] };
  const saveQuestions = (f: QuestionsFile) => writeAtomic(d.fs, QUESTIONS_PATH, JSON.stringify(f));
  const loadBookmarks = async (): Promise<BookmarksFile> => (await readJson<BookmarksFile>(d.fs, BOOKMARKS_PATH)) ?? { version: 1, bookmarks: [] };
  const saveBookmarks = (f: BookmarksFile) => writeAtomic(d.fs, BOOKMARKS_PATH, JSON.stringify(f));

  const settings = () => d.core().vault.settings();
  const today = async () => localDayOf((await settings()).displayZone, d.now());

  // ───────────────────────────────────────────────────────── evaluation

  /** A snapshot's days and your log, as the lifecycle reads them. */
  const readerFor = async (snap: SnapshotInfo, s: LifecycleState, st: Settings) => {
    const core = d.core();
    const zone = st.displayZone;
    const through = localDayOf(zone, snap.exportDate) - 1;
    const k = Math.max(MIN_USUAL_WEEKS, Math.round(st.baselineDays / 7));
    let from = through - Math.max(WINDOW_DAYS, 7 * (k + SCAN_WEEKS + 2));
    for (const i of s.insights) if (isOpen(i) && i.found.monday) from = Math.min(from, parseIsoDate(i.found.monday) - 7 * ((i.usualWeeks ?? k) + 1));
    from = Math.max(from, through - READ_DAYS_MAX);
    const available = new Set((await core.query.dayColumns(snap.id)).map((c) => c.id));
    const columns = [...new Set([...CHANGE_COLUMNS, ...ASSOC_OUTCOMES, "cov.sleep", "cov.activity", "cov.heart"])].filter((c) => available.has(c) && !c.startsWith("log."));
    const [table, entries] = await Promise.all([
      core.query.days({ from: isoDate(from), to: isoDate(through), columns, snapshot: snap.id }),
      core.logs.list({ range: { start: dayStartUtc(zone, from), end: dayStartUtc(zone, through + 1) }, kinds: ["rating", "tag", "symptom"] }),
    ]);
    const logs: FrameLog[] = [];
    for (const e of entries) {
      const v = typeof e.value === "number" && Number.isFinite(e.value) ? e.value : null;
      if (v === null && e.kind !== "tag") continue;
      logs.push({ at: e.refersTo.start, kind: e.kind, key: e.key, value: v });
    }
    return readerFromFrame(frameFromDayTable(table), through, logs, zone);
  };

  /** Evaluates the lifecycle on one snapshot (not under the lock: callers hold it). True when it did. */
  const evaluateLifecycle = async (snapshot: SnapshotId, at: UtcSeconds): Promise<boolean> => {
    const core = d.core();
    const [info, st] = await Promise.all([core.vault.info(), settings()]);
    const snap = info.snapshots.find((x) => x.id === snapshot);
    if (!snap || !usable(snap)) return false;
    const s = await loadState();
    if (s.evaluated.some((e) => e.snapshot === snapshot)) return false;
    // the lifecycle moves forward in time: an older export imported later is not evaluated
    const last = s.evaluated.at(-1);
    const through = localDayOf(st.displayZone, snap.exportDate) - 1;
    if (last && through < parseIsoDate(last.through)) return false;
    const reader = await readerFor(snap, s, st);
    const next = evaluateSnapshot(s, { snapshot, at, reader, baselineDays: st.baselineDays, gate, today: localDayOf(st.displayZone, at) });
    await saveState(next);
    return true;
  };

  /** Re-runs every saved question's current version on a snapshot and records the answers. */
  const rerunQuestions = async (snapshot: SnapshotId, at: UtcSeconds): Promise<void> => {
    const f = await loadQuestions();
    let changed = false;
    for (const q of f.questions) {
      const prev = q.latest;
      if (prev.answer.snapshot === snapshot) continue;
      let answer: QueryAnswer;
      try {
        answer = await runDefinition(d.core(), q.current.definition, q.current.terms, q.current.filters, snapshot);
      } catch {
        continue; // the definition no longer runs on this snapshot (a column it read is gone); the last answer stands
      }
      const evidence = answer.digest !== prev.answer.digest;
      const diff = evidence ? await evidenceDiff(d.core(), prev.answer, answer) : null;
      record(q, { version: q.current.version, at, cause: "import", answer, changed: { definition: false, evidence, previous: previousOf(prev), diff }, lines: [] });
      changed = true;
    }
    if (changed) await saveQuestions(f);
  };

  /** Snapshots to evaluate now: published ones after the last evaluated (the newest few the first time). */
  const catchUp = async (): Promise<void> => {
    const core = d.core();
    const info = await core.vault.info();
    const snaps = info.snapshots.filter(usable).sort(byExport);
    if (!snaps.length) return;
    const s = await loadState();
    let todo: SnapshotInfo[];
    if (!s.evaluated.length) todo = snaps.slice(-firstUse);
    else {
      const done = new Set(s.evaluated.map((e) => e.snapshot));
      const last = snaps.find((x) => x.id === s.evaluated.at(-1)!.snapshot);
      todo = snaps.filter((x) => !done.has(x.id) && (!last || byExport(x, last) > 0)).slice(-CATCH_UP_MAX);
    }
    for (const x of todo) {
      const at = Math.min(d.now(), Math.max(x.importedAt, x.exportDate));
      if (await evaluateLifecycle(x.id, at)) await rerunQuestions(x.id, at);
    }
    // a snooze can end without an import
    const after = await loadState();
    if (wakeSnoozes(after, await today(), d.now())) await saveState(after);
  };

  const withState = <T>(fn: (s: LifecycleState, st: Settings) => Promise<T>): Promise<T> =>
    locked(async () => {
      await catchUp();
      return fn(await loadState(), await settings());
    });

  const find = (s: LifecycleState, id: unknown): StoredInsight => {
    const i = typeof id === "string" ? s.insights.find((x) => x.id === id) : undefined;
    if (!i) throw coreError("not_found", `No insight ${String(id)}.`);
    return i;
  };

  // ───────────────────────────────────────────────────────── the inbox and reports

  const visible = (i: StoredInsight) => i.evaluations > 0 && i.status !== "candidate" && !i.hold;

  const inboxOrder = (s: LifecycleState, st: Settings): InsightSummary[] => {
    const newest = s.evaluated.at(-1)?.snapshot ?? null;
    const sums = s.insights.filter((i) => i.evaluations > 0).map((i) => ({ i, sum: summaryOf(i, s, st.goals) }));
    const byScore = (a: { sum: InsightSummary }, b: { sum: InsightSummary }) => b.sum.score.total - a.sum.score.total || a.sum.id.localeCompare(b.sum.id);
    const pinned = sums.filter((x) => x.i.pinned && !x.i.hold && x.i.status !== "candidate").sort(byScore);
    const live = sums.filter((x) => !x.i.pinned && visible(x.i) && x.i.status !== "retired").sort(byScore);
    const ended = sums.filter((x) => !x.i.pinned && visible(x.i) && x.i.status === "retired" && x.i.transitions.at(-1)?.snapshot === newest && x.i.transitions.at(-1)?.to === "retired").sort(byScore);
    return [...pinned, ...live, ...ended].map((x) => x.sum);
  };

  const reportOf = async (s: LifecycleState, st: Settings, snapshot: SnapshotId | null): Promise<InsightReport> => {
    const ev = snapshot ? s.evaluated.find((e) => e.snapshot === snapshot) : s.evaluated.at(-1);
    if (snapshot && !ev) throw coreError("not_found", `The insights were not evaluated on snapshot ${snapshot}.`);
    const out: InsightReport = { snapshot: ev?.snapshot ?? null, at: ev?.at ?? null, shown: [], replicated: [], retired: [], weakened: [], supported: [], returned: [], candidates: [], questions: [], lines: [] };
    if (!ev) {
      out.lines.push("Insights appear after your first import.");
      return out;
    }
    for (const i of s.insights) {
      const sum = () => summaryOf(i, s, st.goals);
      const here = i.transitions.filter((t) => t.snapshot === ev.snapshot);
      if (here.some((t) => t.cause === "returned" || t.cause === "snooze_ended")) out.returned.push(sum());
      const statusNow = i.history.find((h) => h.snapshot === ev.snapshot)?.status;
      const before = [...i.history].reverse().find((h) => h.snapshot !== ev.snapshot && h.at <= ev.at)?.status ?? null;
      if (!statusNow) continue;
      if (statusNow === "candidate" && i.found.snapshot === ev.snapshot) out.candidates.push(sum());
      if (statusNow === before) continue;
      if (statusNow === "shown") out.shown.push(sum());
      else if (statusNow === "replicated") out.replicated.push(sum());
      else if (statusNow === "retired") out.retired.push(sum());
      else if (statusNow === "weakened") out.weakened.push(sum());
      else if (statusNow === "supported") out.supported.push(sum());
    }
    const qs = await loadQuestions();
    out.questions = qs.questions.filter((q) => q.answers.some((a) => a.answer.snapshot === ev.snapshot && a.cause === "import" && a.changed.evidence)).map(questionSummary);
    const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
    const parts: string[] = [];
    if (out.shown.length) parts.push(`${n(out.shown.length, "new insight", "new insights")} shown`);
    if (out.replicated.length) parts.push(`${out.replicated.length} replicated`);
    if (out.supported.length) parts.push(`${out.supported.length} supported`);
    if (out.weakened.length) parts.push(`${out.weakened.length} weakened`);
    if (out.retired.length) parts.push(`${out.retired.length} retired`);
    if (out.returned.length) parts.push(`${n(out.returned.length, "insight", "insights")} you set aside came back`);
    out.lines.push(parts.length ? `The import with data through ${dateWords(ev.through)}: ${parts.join(", ")}.` : `The import with data through ${dateWords(ev.through)} changed no insight.`);
    if (out.candidates.length) out.lines.push(`${n(out.candidates.length, "possible pattern is", "possible patterns are")} being watched; ${out.candidates.length === 1 ? "it is" : "they are"} shown once ${out.candidates.length === 1 ? "it passes" : "they pass"} the false-discovery check.`);
    if (out.questions.length) out.lines.push(`${n(out.questions.length, "saved question has", "saved questions have")} a new answer because the data changed.`);
    return out;
  };

  // ───────────────────────────────────────────────────────── thresholds

  const thresholdList = async (s: LifecycleState): Promise<InsightThreshold[]> => {
    const core = d.core();
    const head = (await core.vault.info()).head;
    const cols = new Map<string, { label: string; unit: CanonicalUnit }>();
    if (head) for (const c of await core.query.dayColumns(head).catch(() => [])) cols.set(c.id, { label: c.label, unit: c.unit });
    const out: InsightThreshold[] = [];
    const seen = new Set<string>();
    const add = (column: string, label: string, unit: CanonicalUnit) => {
      if (seen.has(column)) return;
      const dflt = defaultThreshold(column, unit);
      if (dflt === null) return;
      seen.add(column);
      const custom = s.thresholds[column];
      out.push({ column, label, unit, value: custom ?? dflt, default: dflt, custom: custom !== undefined });
    };
    for (const c of [...CHANGE_COLUMNS, ...ASSOC_OUTCOMES]) {
      const k = cols.get(c);
      if (k) add(c, k.label, k.unit);
    }
    // ratings you log, and any column you set a threshold for
    const ratings = new Set<string>(Object.keys(RATING_LABELS).map((k) => `log.${k}`));
    for (const i of s.insights) if (i.outcome.unit === "score") ratings.add(i.outcome.column);
    for (const c of Object.keys(s.thresholds)) if (c.startsWith("log.")) ratings.add(c);
    for (const c of [...ratings].sort()) add(c, RATING_LABELS[c.slice(4)] ?? `${logKeyWords(c.slice(4))} (0–10)`, "score");
    for (const c of Object.keys(s.thresholds)) {
      const k = cols.get(c);
      if (k) add(c, k.label, k.unit);
    }
    return out;
  };

  // ───────────────────────────────────────────────────────── saved questions

  const previousOf = (r: QuestionAnswerRecord) => ({ version: r.version, snapshot: r.answer.snapshot, value: r.answer.value, text: r.answer.text });

  const questionSummary = (q: SavedQuestion): SavedQuestionSummary => ({ id: q.id, question: q.question, version: q.version, pinned: q.pinned, latest: structuredClone(q.latest) });

  /** The plain sentences of an answer record. */
  const linesOf = (r: QuestionAnswerRecord): string[] => {
    const a = r.answer;
    const head = `On the data through ${dateWords(a.through)}: ${a.text}`;
    if (r.cause === "saved") return [`Saved. ${head}`];
    const out: string[] = [];
    const p = r.changed.previous;
    if (r.cause === "edit") out.push(r.changed.definition ? `Your edit (version ${r.version}) changed the answer${p ? `; version ${p.version} gave: ${p.text}` : ""}.` : `Your edit (version ${r.version}) gives the same answer as version ${p?.version ?? r.version - 1}.`);
    if (r.changed.evidence) {
      const diff = r.changed.diff;
      const why: string[] = [];
      if (diff?.newDays.length) why.push(`${diff.newDays.length} new day${diff.newDays.length === 1 ? "" : "s"}`);
      if (diff?.revisedCount) why.push(`${diff.revisedCount} revised value${diff.revisedCount === 1 ? "" : "s"} on ${new Set(diff.revisedDays.map((x) => x.date)).size} day${new Set(diff.revisedDays.map((x) => x.date)).size === 1 ? "" : "s"}`);
      if (!why.length && diff?.readsLog) why.push("a change in your log");
      out.push(`The data changed the answer${why.length ? ` (${why.join(" and ")})` : ""}${p && r.cause === "import" ? `; before, on the data then, it was: ${p.text}` : ""}.`);
    } else if (r.cause === "import") out.push("The new data leave the answer as it was.");
    out.push(head);
    return out;
  };

  const record = (q: SavedQuestion, r: QuestionAnswerRecord) => {
    r.lines = linesOf(r);
    q.answers.push(r);
    if (q.answers.length > ANSWERS_KEEP) q.answers.splice(0, q.answers.length - ANSWERS_KEEP);
    q.latest = r;
  };

  const versionOf = (version: number, at: UtcSeconds, question: string, c: { definition: QueryDefinition; terms: QueryTerm[]; filters: QueryFilters }): QuestionVersion => ({
    version,
    at,
    question,
    definition: c.definition,
    terms: c.terms,
    filters: c.filters,
    hash: digestOf({ definition: c.definition, terms: c.terms, filters: c.filters }),
  });

  const findQuestion = (f: QuestionsFile, id: unknown): SavedQuestion => {
    const q = typeof id === "string" && QUESTION_ID.test(id) ? f.questions.find((x) => x.id === id) : undefined;
    if (!q) throw coreError("not_found", `No saved question ${String(id)}.`);
    return q;
  };

  // ───────────────────────────────────────────────────────── bookmarks

  const bookmarkSummary = (b: Bookmark): BookmarkSummary => ({ id: b.id, name: b.name, createdAt: b.createdAt, snapshot: b.snapshot, kind: b.kind, text: b.text });

  const findBookmark = (f: BookmarksFile, id: unknown): Bookmark => {
    const b = typeof id === "string" && BOOKMARK_ID.test(id) ? f.bookmarks.find((x) => x.id === id) : undefined;
    if (!b) throw coreError("not_found", `No bookmark ${String(id)}.`);
    return b;
  };

  const diffWords = (diff: { newDays: string[]; revisedCount: number; revisedDays: { date: string }[]; readsLog: boolean }): string => {
    const parts: string[] = [];
    if (diff.newDays.length) parts.push(`${diff.newDays.length} new day${diff.newDays.length === 1 ? "" : "s"}`);
    if (diff.revisedCount) parts.push(`${diff.revisedCount} revised value${diff.revisedCount === 1 ? "" : "s"}`);
    return parts.length ? parts.join(" and ") : diff.readsLog ? "your log may have changed" : "no change in the days it reads";
  };

  // ───────────────────────────────────────────────────────── the service

  const service: InsightsService = {
    evaluate: (snapshot) =>
      locked(async () => {
        const at = d.now();
        if (await evaluateLifecycle(snapshot, at)) {
          // the saved questions run behind the lifecycle, under the same lock, so a read waits for them
          void locked(() => rerunQuestions(snapshot, at)).catch(() => null);
        }
      }),

    inbox: () =>
      withState(async (s, st) => {
        const insights = inboxOrder(s, st);
        const counts = Object.fromEntries(STATES.map((k) => [k, 0])) as Record<InsightState, number>;
        for (const i of s.insights) if (i.evaluations > 0) counts[stateOf(i)]++;
        const qs = await loadQuestions();
        const report = await reportOf(s, st, null);
        return { snapshot: s.evaluated.at(-1)?.snapshot ?? null, insights, questions: qs.questions.filter((q) => q.pinned).map(questionSummary), counts, lines: report.lines };
      }),

    list: (q) =>
      withState(async (s, st) => {
        const states = q?.states ?? STATES.filter((x) => x !== "candidate" && x !== "retired");
        if (!Array.isArray(states) || states.some((x) => !STATES.includes(x))) throw coreError("invalid_query", `states lists some of ${STATES.join(", ")}.`);
        return s.insights
          .filter((i) => i.evaluations > 0 && states.includes(stateOf(i)))
          .map((i) => summaryOf(i, s, st.goals))
          .sort((a, b) => b.score.total - a.score.total || a.id.localeCompare(b.id));
      }),

    get: (id) => withState(async (s, st) => insightOf(find(s, id), s, st.goals)),

    report: (q) =>
      withState(async (s, st) => {
        if (q?.snapshot !== undefined && typeof q.snapshot !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
        return reportOf(s, st, q?.snapshot ?? null);
      }),

    dismiss: (id) =>
      withState(async (s, st) => {
        const i = find(s, id);
        if (i.status === "candidate" || i.status === "retired") throw coreError("invalid_query", i.status === "candidate" ? "This insight has not been shown, so there is nothing to dismiss." : "This insight is retired already.");
        if (i.hold?.kind !== "dismissed") {
          dismiss(s, i, d.now());
          await saveState(s);
        }
        return insightOf(i, s, st.goals);
      }),

    snooze: (q) =>
      withState(async (s, st) => {
        const i = find(s, q?.id);
        const until = q?.until;
        const day = typeof until === "string" ? parseIsoDate(until) : NaN;
        if (!Number.isFinite(day) || isoDate(day) !== until) throw coreError("invalid_query", "until must be a date written YYYY-MM-DD.");
        if (day < (await today())) throw coreError("invalid_query", "until is before today.");
        if (i.status === "candidate" || i.status === "retired") throw coreError("invalid_query", i.status === "candidate" ? "This insight has not been shown, so there is nothing to snooze." : "This insight is retired already.");
        if (i.hold?.kind === "dismissed") throw coreError("invalid_query", "This insight is dismissed; bring it back before snoozing it.");
        snooze(s, i, until as IsoDate, d.now());
        await saveState(s);
        return insightOf(i, s, st.goals);
      }),

    restore: (id) =>
      withState(async (s, st) => {
        const i = find(s, id);
        if (i.hold) {
          restore(s, i, d.now());
          await saveState(s);
        }
        return insightOf(i, s, st.goals);
      }),

    pin: (q) =>
      withState(async (s) => {
        if (typeof q?.pinned !== "boolean") throw coreError("invalid_query", "pinned is true or false.");
        if (typeof q.id === "string" && QUESTION_ID.test(q.id)) {
          const f = await loadQuestions();
          const sq = findQuestion(f, q.id);
          if (sq.pinned !== q.pinned) {
            sq.pinned = q.pinned;
            await saveQuestions(f);
          }
          return;
        }
        const i = find(s, q.id);
        if (q.pinned && (i.status === "candidate" || i.hold?.kind === "dismissed")) throw coreError("invalid_query", i.status === "candidate" ? "This insight has not been shown, so it cannot be pinned." : "This insight is dismissed; bring it back before pinning it.");
        if (i.pinned !== q.pinned) {
          i.pinned = q.pinned;
          i.transitions.push({ at: d.now(), snapshot: null, from: stateOf(i), to: stateOf(i), cause: "pin", reason: q.pinned ? "You pinned it." : "You unpinned it.", evidence: null });
          await saveState(s);
        }
      }),

    thresholds: () => withState(async (s) => thresholdList(s)),

    setThreshold: (q) =>
      withState(async (s) => {
        const list = await thresholdList(s);
        const t = list.find((x) => x.column === q?.column);
        if (!t) throw coreError("invalid_query", `Meridian has no threshold for ${String(q?.column)}.`);
        if (q.value === null) delete s.thresholds[t.column];
        else {
          if (typeof q.value !== "number" || !Number.isFinite(q.value) || q.value <= 0) throw coreError("invalid_query", "A threshold is a number above 0, in the measure's unit.");
          if (t.unit === "score" && q.value > 10) throw coreError("invalid_query", "A rating's threshold is at most 10 points.");
          s.thresholds[t.column] = q.value;
        }
        await saveState(s);
        return thresholdList(s);
      }),

    answer: (q) =>
      locked(async () => {
        const c = checkDefinition(q?.definition, q?.terms ?? [], q?.filters ?? {});
        return runDefinition(d.core(), c.definition, c.terms, c.filters, q?.snapshot);
      }),

    saveQuestion: (q) =>
      withState(async () => {
        const question = text(q?.question, "The question", QUESTION_MAX);
        const c = checkDefinition(q?.definition, q?.terms ?? [], q?.filters ?? {});
        const f = await loadQuestions();
        if (f.questions.length >= QUESTIONS_MAX) throw coreError("invalid_query", `You can save at most ${QUESTIONS_MAX} questions; remove one first.`);
        const answer = await runDefinition(d.core(), c.definition, c.terms, c.filters);
        const at = d.now();
        const v = versionOf(1, at, question, c);
        const r: QuestionAnswerRecord = { version: 1, at, cause: "saved", answer, changed: { definition: false, evidence: false, previous: null, diff: null }, lines: [] };
        const sq: SavedQuestion = { id: newId("q"), question, version: 1, pinned: false, latest: r, current: v, versions: [v], answers: [] };
        record(sq, r);
        f.questions.push(sq);
        await saveQuestions(f);
        return structuredClone(sq);
      }),

    editQuestion: (q) =>
      withState(async () => {
        const f = await loadQuestions();
        const sq = findQuestion(f, q?.id);
        const question = text(q?.question, "The question", QUESTION_MAX);
        const c = checkDefinition(q?.definition, q?.terms ?? [], q?.filters ?? {});
        const at = d.now();
        const v = versionOf(sq.version + 1, at, question, c);
        if (v.hash === sq.current.hash) {
          // the same definition: only the words changed, which no answer depends on
          if (question !== sq.question) {
            sq.question = question;
            sq.current = { ...sq.current, question };
            sq.versions[sq.versions.length - 1] = sq.current;
            await saveQuestions(f);
          }
          return structuredClone(sq);
        }
        const prev = sq.latest;
        const answer = await runDefinition(d.core(), c.definition, c.terms, c.filters);
        // the old version on the same snapshot: tells the edit's effect apart from the data's
        let oldHere = prev.answer;
        if (prev.answer.snapshot !== answer.snapshot) {
          const old = sq.current;
          oldHere = await runDefinition(d.core(), old.definition, old.terms, old.filters, answer.snapshot).catch(() => prev.answer);
        }
        const evidence = oldHere.digest !== prev.answer.digest;
        const diff = evidence ? await evidenceDiff(d.core(), prev.answer, oldHere) : null;
        sq.version = v.version;
        sq.question = question;
        sq.current = v;
        sq.versions.push(v);
        record(sq, { version: v.version, at, cause: "edit", answer, changed: { definition: answer.digest !== oldHere.digest, evidence, previous: previousOf(prev), diff }, lines: [] });
        await saveQuestions(f);
        return structuredClone(sq);
      }),

    questions: () => withState(async () => (await loadQuestions()).questions.map(questionSummary)),

    question: (id) => withState(async () => structuredClone(findQuestion(await loadQuestions(), id))),

    removeQuestion: (id) =>
      withState(async () => {
        const f = await loadQuestions();
        const q = findQuestion(f, id);
        f.questions.splice(f.questions.indexOf(q), 1);
        await saveQuestions(f);
      }),

    bookmark: (b) =>
      locked(async () => {
        const name = text(b?.name, "The bookmark's name", NAME_MAX);
        const selection = checkSelection(b?.selection);
        const c = checkDefinition(b?.definition, [], b?.filters ?? {});
        if (b.snapshot !== undefined && typeof b.snapshot !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
        const f = await loadBookmarks();
        if (f.bookmarks.length >= BOOKMARKS_MAX) throw coreError("invalid_query", `You can keep at most ${BOOKMARKS_MAX} bookmarks; remove one first.`);
        const answer = await runDefinition(d.core(), c.definition, [], c.filters, b.snapshot);
        const bm: Bookmark = { id: newId("bm"), name, createdAt: d.now(), snapshot: answer.snapshot, kind: c.definition.kind, text: answer.text, selection, definition: c.definition, filters: c.filters, answer };
        f.bookmarks.push(bm);
        await saveBookmarks(f);
        return structuredClone(bm);
      }),

    bookmarks: () => locked(async () => (await loadBookmarks()).bookmarks.map(bookmarkSummary).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))),

    openBookmark: (id) =>
      locked(async () => {
        const b = findBookmark(await loadBookmarks(), id);
        const again = await runDefinition(d.core(), b.definition, [], b.filters, b.snapshot).catch(() => null);
        const reproduced = !!again && again.digest === b.answer.digest;
        const lines = [`${b.name}: as saved on the data through ${dateWords(b.answer.through)}. ${b.answer.text}`];
        if (!again) lines.push("The snapshot it was saved on can no longer be read, so this is the answer as it was saved.");
        else if (!reproduced) lines.push("Running it again on the same snapshot now gives a different answer (your log or a day setting changed since); the answer shown is the one saved.");
        return { bookmark: structuredClone(b), answer: structuredClone(b.answer), reproduced, lines };
      }),

    rerunBookmark: (q) =>
      locked(async () => {
        const b = findBookmark(await loadBookmarks(), q?.id);
        if (q.snapshot !== undefined && typeof q.snapshot !== "string") throw coreError("invalid_query", "snapshot must be a snapshot id.");
        const target = q.snapshot ?? (await d.core().vault.info()).head;
        if (!target) throw coreError("no_snapshot", "There is no import yet.");
        const latest = await runDefinition(d.core(), b.definition, [], b.filters, target);
        const same = latest.digest === b.answer.digest;
        const valueChange = latest.value !== null && b.answer.value !== null ? latest.value - b.answer.value : null;
        const diff = await evidenceDiff(d.core(), b.answer, latest);
        const lines: string[] = [];
        if (latest.snapshot === b.answer.snapshot) lines.push(same ? "This is the snapshot it was saved on, and the answer is the same." : "On the snapshot it was saved on, the answer is now different (your log or a day setting changed since).");
        else if (same) lines.push(`On the data through ${dateWords(latest.through)} the answer is the same as when it was saved (data through ${dateWords(b.answer.through)}).`);
        else {
          const unit = latest.unit ?? b.answer.unit;
          const moved = valueChange !== null && valueChange !== 0 && unit ? ` Its main number changed by ${formatDelta(b.answer.reads.columns[0] ?? "", unit, valueChange)}.` : "";
          lines.push(`On the data through ${dateWords(latest.through)} the answer changed from when it was saved (data through ${dateWords(b.answer.through)}): ${diffWords(diff)}.${moved}`);
        }
        lines.push(`Saved: ${b.answer.text}`, `Now: ${latest.text}`);
        return { bookmark: structuredClone(b), saved: structuredClone(b.answer), latest, same, valueChange, diff, lines };
      }),

    removeBookmark: (id) =>
      locked(async () => {
        const f = await loadBookmarks();
        const b = findBookmark(f, id);
        f.bookmarks.splice(f.bookmarks.indexOf(b), 1);
        await saveBookmarks(f);
      }),
  };
  return service;
}
