/**
 * `createMockMeridian()`: the whole `MeridianCore` on seeded synthetic data, for building and
 * testing screens before (and alongside) the real core. Same seed, same data. Everything is
 * invented; the planted patterns are listed in `MOCK_TRUTH`.
 *
 * Runs in a browser, a Web Worker or Node: no Node APIs and no DOM beyond reading a `File`.
 */
import { forecastClient } from "../../forecast/client";
import { labClient } from "../../lab/client";
import { experimentsClient } from "../../experiments/client";
import { insightsClient } from "../../insights/client";
import { plannerClient } from "../../planner/client";
import { csvLogService } from "../../store/csv-logs";
import { MemoryFs } from "../../store/fs";
import { mockMedications } from "./medications";
import type { MeridianCore, SeriesQuery } from "../clients";
import type { AiCall, AskAnswer, AskDelta, Briefing, BriefingDelta, BriefingReaction, BriefingReactionKind, DayEventKind, DayTable, IsoWeek, MetricInfo, SeriesSlice, Settings, SettingsPreview, SourceInfo } from "../types";
import { bandQueryProblem, bandsTotals, baselineBand, wideStart } from "../../derive/band";
import { compareSides, PREVIEW_COLUMNS, type PreviewSide } from "../../derive/preview";
import { applySettingsPatch, deriveSettingsOf, rederives } from "../../store/settings";
import { dayStartUtc, isoDate, localDayOf, offsetAt } from "../../util/tz";
import { buildBriefing } from "./briefing";
import { COLUMN_BY_ID, METRIC_BY_ID, METRICS, RAW_METRICS, SOURCES, resolutionsOf } from "./catalog";
import { DataStore, type SnapView } from "./data";
import { MockEngine } from "./engine";
import { Evidence } from "./facts";
import { MockVault } from "./ingest";
import { LogStore } from "./logs";
import { metricStates, planAnswer, type StatesSource } from "../../evidence/states";
import { betterDirection } from "../../derive/catalog";
import { FABLE_MODEL } from "../../evidence/briefing";
import { checkRegionQuery, regionHistory, regionWorkoutRange } from "../../evidence/region";
import { DEFAULT_NOW, DEFAULT_SEED, DEFAULT_ZONE, MOCK_TRUTH, mockTruth, type MockTruth } from "./truth";
import { coreError, createHandle, delay, parseDateOrThrow, respond } from "./util";
import { World } from "./world";

export { MOCK_TRUTH, mockTruth };
export type { MockTruth };

export interface MockOptions {
  /** Changes the noise, never the planted dates. Default 20261130. */
  seed?: number;
  /** The mock's present, UTC seconds. Default 2026-11-30T03:00:00Z (Monday afternoon in Sydney). */
  now?: number;
  /** Delay before every answer, in milliseconds. Default 30; tests use 0. */
  latencyMs?: number;
  /** Home zone of the simulated person. Default Australia/Sydney. */
  zone?: string;
  /** Multiplies the length of long operations (an import takes about 4 s at 1). Tests use 0. */
  timeScale?: number;
  /** Start with an empty vault (no imports, every read rejects with no_snapshot). */
  empty?: boolean;
  /** Whether `ai.status()` reports Claude as available (the demo simulates it). Default true. */
  claude?: boolean;
  /** Whether the demo starts with medicines and doses (`contracts/medications.ts`). Default true; never with `empty`. */
  medications?: boolean;
  /**
   * Whether the demo's doses also come from Apple Health. Default true, so every pairing case is
   * there; false is what Devesh sees (his export leaves the medication log out, NOTES Rx5): the
   * same medicines and days with every dose entered in Meridian and `healthNames()` empty.
   */
  medicationsHealth?: boolean;
}

const STEPS = [60, 300, 3600, 86400, 604800] as const;
const MAX_BINS = 20000;
const RAW_MAX_SPAN = 90000;
const RAW_PAGE = 20000;
const DAYS_MAX = 4000;
/** Snapshots the mock's insights evaluate the first time they are read (enough for some to replicate or retire). */
const MOCK_INSIGHT_IMPORTS = 6;
const EVENT_KINDS: DayEventKind[] = ["sleep", "nap", "workout", "hr_notification", "irregular_rhythm", "ecg", "symptom", "meal", "checkin", "tag", "life_event", "chapter", "travel", "device_change", "experiment", "calendar"];

export function createMockMeridian(opts: MockOptions = {}): MeridianCore {
  const now = opts.now ?? DEFAULT_NOW;
  const zone = opts.zone ?? DEFAULT_ZONE;
  const latency = Math.max(0, opts.latencyMs ?? 30);
  const timeScale = Math.max(0, opts.timeScale ?? 1);
  const world = new World({ seed: opts.seed ?? DEFAULT_SEED, now, zone });
  let vault: MockVault;
  const logs = new LogStore(world, () => vault.clock());
  // scenarios: the mock keeps them in memory, as it does the rest of its vault
  const planFs = new MemoryFs();
  /** Settings a preview derives under, for the length of one synchronous comparison. */
  let previewing: Settings | null = null;
  /** The demo's Transparency Ledger: one row per simulated Claude call (no request is ever sent). */
  const aiCalls: AiCall[] = [];
  let aiSeq = 0;
  const recordAi = (feature: AiCall["feature"], subject: string, reply: string, removed: number, at = vault.clock()): string => {
    const id = `ai:${++aiSeq}`;
    const payload = `(The demo vault sends nothing to Claude; in the app this row holds everything Claude was given for ${subject}.)`;
    aiCalls.push({ id, at, lane: "R", feature, subject, modelRequested: FABLE_MODEL, modelApplied: FABLE_MODEL, tierApplied: "complex", effort: feature === "briefing" ? "high" : "medium", inputBytes: payload.length, outputBytes: reply.length, payload, reply, tools: [], outcome: "ok", removed, trimmed: [] });
    return id;
  };
  const data = new DataStore(world, logs, () => previewing ?? vault.settings);
  // CSV import (NOTES S32 to S37): the same service as the real core; saved mappings in memory
  const csv = csvLogService({ fs: planFs, logs: () => ({ csvOrigins: () => logs.csvOrigins(), addMany: async (es) => logs.addMany(es) }), zone: () => vault.settings.displayZone, now: () => vault.clock() });
  vault = new MockVault(world, data, zone, () => timeScale, !!opts.empty);
  const ev = new Evidence(data, () => vault.settings.baselineDays);
  const engine = new MockEngine(ev, (id) => vault.viewFor(id), () => vault.settings.baselineDays, () => 150 * timeScale);
  const savedBriefings = new Map<string, Briefing>();
  const reactions = new Map<string, BriefingReaction[]>();
  const conversations = new Map<string, AskAnswer[]>();
  let askSeq = 0;
  let seeded = false;

  const ask = <T>(fn: () => T | Promise<T>) => respond(latency, fn);
  const view = (id?: string) => vault.viewFor(id);
  const statesOf = (snap: SnapView): StatesSource => ({
    weekFacts: (w) => ev.weekFacts(w, snap),
    weekMonday: (w) => ev.weekMonday(w),
    labelOf: (m) => COLUMN_BY_ID.get(m)?.label ?? METRIC_BY_ID.get(m)?.label ?? m,
  });

  // ───────────────────────────────────────────────────────── validation helpers

  const metricOf = (id: unknown) => {
    const def = typeof id === "string" ? METRIC_BY_ID.get(id) : undefined;
    if (!def) throw coreError("invalid_query", `Unknown metric ${String(id)}.`);
    return def;
  };
  const rangeOf = (r: unknown, field = "range") => {
    const x = r as { start?: unknown; end?: unknown } | undefined;
    if (!x || typeof x.start !== "number" || typeof x.end !== "number" || !Number.isFinite(x.start) || !Number.isFinite(x.end)) throw coreError("invalid_query", `${field} needs numeric start and end (UTC seconds).`);
    if (!(x.end > x.start)) throw coreError("invalid_query", `${field} must end after it starts.`);
    return { start: x.start, end: x.end };
  };
  const dayRange = (from: unknown, to: unknown) => {
    const d0 = parseDateOrThrow(from, "from");
    const d1 = parseDateOrThrow(to, "to");
    if (d1 < d0) throw coreError("invalid_query", "`to` is before `from`.");
    if (d1 - d0 + 1 > DAYS_MAX) throw coreError("invalid_query", `At most ${DAYS_MAX} days per request.`);
    return { d0, d1 };
  };

  const seriesOf = (q: SeriesQuery): SeriesSlice => {
    if (!q || typeof q !== "object") throw coreError("invalid_query", "A series query is an object.");
    const def = metricOf(q.metric);
    const { start, end } = rangeOf(q.range);
    const allowed = def.derivedFrom ? [86400, 604800] : resolutionsOf(def);
    let step: number;
    if (q.step !== undefined) {
      if (!STEPS.includes(q.step) || !allowed.includes(q.step)) throw coreError("invalid_query", `${def.id} has no level of ${String(q.step)} seconds; available: ${allowed.join(", ")}.`);
      step = q.step;
    } else {
      const target = q.targetBins ?? 600;
      if (!(typeof target === "number" && target >= 1)) throw coreError("invalid_query", "targetBins must be a positive number.");
      step = allowed.find((s) => (end - start) / s <= target) ?? allowed[allowed.length - 1]!;
    }
    if ((end - start) / step > MAX_BINS) throw coreError("invalid_query", `That is more than ${MAX_BINS} bins; use a coarser step.`);
    return data.series(def.id, start, end, step, view(q.snapshot));
  };

  const ensureSaved = () => {
    if (seeded) return;
    seeded = true;
    if (!vault.head) return;
    const snap = vault.viewFor(vault.head);
    const weeks = ev.weeks(snap).slice(0, 2);
    const head = vault.snapshot(vault.head)!;
    weeks.forEach((w, i) => {
      if (savedBriefings.has(w)) return;
      const b = buildBriefing(ev, w, snap, vault.settings.baselineDays, head.info.importedAt + 300 - i * 7 * 86400, "fable").briefing;
      b.ledgerId = recordAi("briefing", w, JSON.stringify({ headline: b.headline, changed: b.changed }), b.removed.length, b.createdAt);
      savedBriefings.set(w, b);
    });
  };

  const sourceInfos = (snap: SnapView): SourceInfo[] => {
    const rank = data.ctx().rank;
    const aggs = data.dayAggs(world.firstDay, Math.min(world.lastDay, localDayOf(zone, snap.end)), snap);
    const counts = SOURCES.map(() => 0);
    const first = SOURCES.map(() => Infinity);
    const last = SOURCES.map(() => -Infinity);
    for (const day of aggs) {
      for (const g of day.values()) {
        for (let s = 0; s < SOURCES.length; s++) {
          if (!g.bySrc[s]) continue;
          counts[s]! += g.bySrc[s]!;
          if (g.firstT < first[s]!) first[s] = g.firstT;
          if (g.lastT > last[s]!) last[s] = g.lastT;
        }
      }
    }
    return SOURCES.map((s) => ({
      id: s.id,
      label: s.label,
      category: s.category,
      name: s.name,
      ...(s.device ? { device: s.device } : {}),
      priority: rank[s.idx]!,
      first: Number.isFinite(first[s.idx]!) ? first[s.idx]! : 0,
      last: Number.isFinite(last[s.idx]!) ? last[s.idx]! : 0,
      recordCount: counts[s.idx]!,
    })).sort((a, b) => a.priority - b.priority);
  };

  const metricInfos = (snap: SnapView): MetricInfo[] => {
    const lastDay = Math.min(world.lastDay, localDayOf(zone, snap.end - 1));
    const d90 = Math.max(world.firstDay, lastDay - 89);
    const cols = data.dayColumns(d90, lastDay, METRICS.filter((m) => m.id !== "sleep").map((m) => m.id), snap);
    const dataStart = dayStartUtc(world.zone, world.firstDay) + 36000;
    return METRICS.map((m) => {
      const col = cols[m.id === "sleep" ? "sleep.inbed" : m.id];
      let have = 0;
      if (col) for (let i = 0; i < col.length; i++) if (Number.isFinite(col[i]!) && !(m.agg === "sum" && m.derivedFrom === "logs" && col[i] === 0)) have++;
      const info: MetricInfo = {
        id: m.id,
        label: m.label,
        family: m.family,
        kind: m.kind,
        unit: m.unit,
        displayUnits: [...m.displayUnits],
        maturity: m.maturity,
        appleTypes: [...m.appleTypes],
        first: dataStart,
        last: snap.end,
        sources: m.sources.map((s) => SOURCES[s]!.id),
        coverage90: Math.round((have / (lastDay - d90 + 1)) * 1000) / 1000,
        resolutions: m.derivedFrom ? [86400, 604800] : resolutionsOf(m),
      };
      if (m.accuracyNote) info.accuracyNote = m.accuracyNote;
      const better = betterDirection(m.id);
      if (better) info.better = better;
      return info;
    });
  };

  // ───────────────────────────────────────────────────────── the core

  const core: MeridianCore = {
    mode: "mock",

    ingest: {
      importArchive: (input) => vault.importArchive(input),
      decide: (importId, decisions) => ask(() => vault.decide(importId, decisions)),
      discardStaged: (importId) => ask(() => vault.discardStaged(importId)),
      changes: (importId) =>
        ask(() => {
          vault.ensureReceipts();
          return structuredClone(vault.importRec(importId).receipt.changes);
        }),
      changeRecords: (importId, groupId, cursor) => ask(() => vault.changeRecords(importId, groupId, cursor)),
      receipts: () => ask(() => vault.receipts()),
      onImported: (cb) => vault.onImported(cb),
    },

    vault: {
      info: () => ask(() => vault.info()),
      setViewSnapshot: (id) => ask(() => vault.setView(id)),
      backup: (destination) => vault.backup(destination),
      restore: (source) => vault.restore(source),
      settings: () => ask(() => structuredClone(vault.settings)),
      updateSettings: (patch) => ask(() => vault.updateSettings(patch)),
      previewSettings: (patch, po) =>
        ask((): SettingsPreview => {
          const next = applySettingsPatch(vault.settings, patch, SOURCES.map((x) => x.id));
          const columns = po?.columns ?? PREVIEW_COLUMNS;
          if (!Array.isArray(columns) || columns.some((c) => typeof c !== "string")) throw coreError("invalid_query", "columns must be a list of column ids.");
          for (const c of columns) if (!COLUMN_BY_ID.has(c)) throw coreError("invalid_query", `Unknown day-table column ${c}.`);
          const base: SettingsPreview = { settings: structuredClone(next), rederives: rederives(vault.settings, next), from: "", to: "", columns: [...columns], sessions: [], days: [], weeks: [] };
          let snap: SnapView;
          try {
            snap = view();
          } catch {
            return base; // nothing imported yet
          }
          const d0 = world.firstDay;
          const d1 = Math.min(world.lastDay, localDayOf(world.zone, snap.end));
          const range = { ...base, from: isoDate(d0), to: isoDate(d1) };
          if (!base.rederives) return range;
          const dates: string[] = [];
          for (let d = d0; d <= d1; d++) dates.push(isoDate(d));
          const side = (): PreviewSide => {
            const zone = data.zone();
            return { dates, columns: data.dayColumns(d0, d1, columns, snap), sessions: data.sessions(d0, d1, snap).map((r) => r.session), offsetMinutes: (at) => offsetAt(zone, at) / 60 };
          };
          const before = side();
          previewing = next;
          let after: PreviewSide;
          try {
            after = side();
          } finally {
            previewing = null;
          }
          return { ...range, ...compareSides(before, after, { columns, firstWeekday: deriveSettingsOf(next).firstWeekday }) };
        }),
      onChange: (cb) => vault.onChange(cb),
    },

    query: {
      metrics: (snapshot) => ask(() => metricInfos(view(snapshot))),
      sources: (snapshot) => ask(() => sourceInfos(view(snapshot))),
      series: (q) => ask(() => seriesOf(q)),
      baselineBand: (q) =>
        ask(() => {
          if (!q || typeof q !== "object") throw coreError("invalid_query", "A baseline band query is an object.");
          const problem = bandQueryProblem(q.step, q.baselineDays);
          if (problem) throw coreError("invalid_query", problem);
          const def = metricOf(q.metric);
          const range = rangeOf(q.range);
          const days = q.baselineDays ?? vault.settings.baselineDays;
          const asked = seriesOf({ metric: def.id, range, step: q.step, snapshot: q.snapshot });
          const wide = seriesOf({ metric: def.id, range: { start: wideStart(range.start, q.step, days), end: range.end }, step: q.step, snapshot: q.snapshot });
          return baselineBand(asked, wide, { total: bandsTotals(def.kind), baselineDays: days });
        }),
      seriesBatch: (qs) =>
        ask(() => {
          if (!Array.isArray(qs)) throw coreError("invalid_query", "seriesBatch takes a list of queries.");
          return qs.map(seriesOf);
        }),
      raw: (q) =>
        ask(() => {
          const def = metricOf(q?.metric);
          if (!RAW_METRICS.includes(def.id)) throw coreError("invalid_query", `${def.id} is computed, not recorded, so it has no raw points.`);
          const { start, end } = rangeOf(q.range);
          if (end - start > RAW_MAX_SPAN) throw coreError("invalid_query", `Raw points cover at most ${RAW_MAX_SPAN} seconds per request; use series for longer ranges.`);
          let offset = 0;
          if (q.cursor !== undefined) {
            const m = /^o:(\d+)$/.exec(String(q.cursor));
            if (!m) throw coreError("invalid_query", "Unknown cursor.");
            offset = +m[1]!;
          }
          return data.raw(def.id, start, end, view(q.snapshot), q.resolved !== false, offset, RAW_PAGE);
        }),
      days: (q) =>
        ask((): DayTable => {
          const { d0, d1 } = dayRange(q?.from, q?.to);
          const ids = q.columns ?? data.allColumnIds();
          if (!Array.isArray(ids)) throw coreError("invalid_query", "columns must be a list of column ids.");
          for (const id of ids) if (!COLUMN_BY_ID.has(id)) throw coreError("invalid_query", `Unknown day-table column ${String(id)}.`);
          const snap = view(q.snapshot);
          const cols = data.dayColumns(d0, d1, ids, snap);
          const dates: string[] = [];
          for (let d = d0; d <= d1; d++) dates.push(isoDate(d));
          return { snapshot: snap.id, dates, columns: cols, info: ids.map((id) => infoOf(id)) };
        }),
      dayColumns: (snapshot) =>
        ask(() => {
          view(snapshot);
          return data.allColumnIds().map((id) => infoOf(id));
        }),
      events: (q) =>
        ask(() => {
          const { start, end } = rangeOf(q?.range);
          if (q.kinds !== undefined && (!Array.isArray(q.kinds) || q.kinds.some((k) => !EVENT_KINDS.includes(k)))) throw coreError("invalid_query", "Unknown event kind.");
          return data.events(start, end, q.kinds, view(q.snapshot));
        }),
      sleepSessions: (q) =>
        ask(() => {
          const { d0, d1 } = dayRange(q?.from, q?.to);
          const naps = q.includeNaps === true;
          return data
            .sessions(d0, d1, view(q.snapshot))
            .filter((r) => naps || r.session.kind !== "nap")
            .map((r) => structuredClone(r.session));
        }),
      night: (date, snapshot) =>
        ask(() => {
          const day = parseDateOrThrow(date, "date");
          if (day < world.firstDay || day > world.lastDay) throw coreError("not_found", `No night on ${date}.`);
          const snap = view(snapshot);
          const factIds = ev.dayFacts(day, snap).facts.map((f) => f.id);
          return data.night(day, snap, factIds);
        }),
      workouts: (q) =>
        ask(() => {
          const { start, end } = rangeOf(q?.range);
          const snap = view(q.snapshot);
          return data.workoutsIn(start, end, snap).map(({ raw, unit }) => data.workoutSummary(raw, unit, snap));
        }),
      workout: (id, snapshot) =>
        ask(() => {
          if (typeof id !== "string" || !id.startsWith("ev:workout:")) throw coreError("not_found", `No workout ${String(id)}.`);
          return data.workoutDetail(id, view(snapshot));
        }),
      coverage: (q) =>
        ask(() => {
          const def = metricOf(q?.metric);
          const { d0, d1 } = dayRange(q.from, q.to);
          return data.coverage(def.id, d0, d1, view(q.snapshot), q.bySource === true);
        }),
      resolution: (q) =>
        ask(() => {
          const def = metricOf(q?.metric);
          if (!RAW_METRICS.includes(def.id)) throw coreError("invalid_query", `${def.id} is computed, not recorded, so it has no source resolution.`);
          const day = parseDateOrThrow(q.date, "date");
          if (q.priority !== undefined && (!Array.isArray(q.priority) || q.priority.some((id) => typeof id !== "string"))) throw coreError("invalid_query", "priority must be a list of source ids.");
          return data.resolution(def.id, day, view(q.snapshot), q.priority);
        }),
    },

    evidence: {
      facts: (q) =>
        ask(() => {
          const snap = view(q?.snapshot);
          let facts;
          if (q?.date !== undefined) facts = ev.dayFacts(parseDateOrThrow(q.date, "date"), snap).facts;
          else facts = ev.weekFacts(q?.week ?? ev.weeks(snap)[0]!, snap).facts;
          if (q?.metric !== undefined) facts = facts.filter((f) => f.metric === q.metric || f.id.startsWith(`f:${q.metric}.`));
          return structuredClone(facts);
        }),
      fact: (id, snapshot) => ask(() => structuredClone(ev.fact(id, view(snapshot)).fact)),
      factsByIds: (ids, snapshot) =>
        ask(() => {
          if (!Array.isArray(ids)) throw coreError("invalid_query", "ids must be a list of fact ids.");
          const snap = view(snapshot);
          return ids.map((id) => structuredClone(ev.fact(id, snap).fact));
        }),
      metricStates: (q) =>
        ask(() => {
          if (!q || !Array.isArray(q.metrics)) throw coreError("invalid_query", "metrics must be a list of metric ids.");
          const snap = view(q.snapshot);
          if (q.weeks !== undefined && !Array.isArray(q.weeks)) throw coreError("invalid_query", "weeks must be a list of ISO weeks.");
          const weeks = q.weeks ?? [q.week ?? ev.weeks(snap)[0]!];
          return weeks.flatMap((w) => metricStates(statesOf(snap), w, q.metrics));
        }),
      receipt: (id, snapshot) =>
        ask(() => {
          if (typeof id === "string" && id.startsWith("r:engine:")) return engine.receipt(id);
          return ev.receipt(id, view(snapshot));
        }),
      reproduce: (id) =>
        ask(() => {
          if (typeof id === "string" && id.startsWith("r:engine:")) return engine.reproduce(id);
          return ev.reproduce(id, view());
        }),
    },

    briefing: {
      deterministic: (week, snapshot) => ask(() => buildBriefing(ev, week, view(snapshot), vault.settings.baselineDays, vault.clock(), "deterministic").briefing),
      fable: (week, opts2) =>
        createHandle<Briefing, BriefingDelta>(`fable:${week}:${opts2?.effort ?? "medium"}`, async ({ emit, cancelled, signalCancelled }) => {
          const step = async () => {
            await delay((latency + 120) * timeScale);
            if (cancelled()) throw signalCancelled();
          };
          emit({ type: "status", text: "Reading this week's facts" });
          await step();
          const snap = view();
          const b = buildBriefing(ev, week as IsoWeek, snap, vault.settings.baselineDays, vault.clock(), "fable").briefing;
          emit({ type: "status", text: `Checking ${b.changed.length + b.heldUp.length} findings against the facts` });
          await step();
          emit({ type: "headline", text: b.headline });
          for (let i = 0; i < b.changed.length; i++) {
            await step();
            emit({ type: "item", section: "changed", index: i, item: b.changed[i]! });
          }
          for (const r of b.removed) {
            await step();
            emit({ type: "removed", text: r.text, reason: r.reason });
          }
          await step();
          b.ledgerId = recordAi("briefing", week, JSON.stringify({ headline: b.headline, changed: b.changed }), b.removed.length);
          savedBriefings.set(week, b);
          emit({ type: "done", briefing: b });
          return structuredClone(b);
        }),
      saved: (week) =>
        ask(() => {
          ensureSaved();
          const b = savedBriefings.get(week);
          return b ? structuredClone(b) : null;
        }),
      weeks: () => ask(() => ev.weeks(view())),
      react: (r) =>
        ask(() => {
          if (!r || typeof r.week !== "string" || typeof r.item !== "string" || !REACTIONS.includes(r.reaction)) throw coreError("invalid_query", "A reaction needs a week, a card and one of useful, already_knew, wrong, tell_me_more or snooze.");
          if (r.reaction === "snooze" && !r.snooze) throw coreError("invalid_query", "A snooze needs a metric and an end date.");
          if (r.origin !== undefined && r.origin !== "deterministic" && r.origin !== "fable") throw coreError("invalid_query", "origin must be deterministic or fable.");
          if (r.title !== undefined && (typeof r.title !== "string" || r.title.length > 200)) throw coreError("invalid_query", "title is the card's title, 200 characters at most.");
          const saved: BriefingReaction = { ...structuredClone(r), at: vault.clock() };
          const list = (reactions.get(r.week) ?? []).filter((x) => !(x.item === r.item && (x.origin ?? "deterministic") === (r.origin ?? "deterministic")));
          list.push(saved);
          reactions.set(r.week, list);
          return structuredClone(saved);
        }),
      reactions: (week) => ask(() => structuredClone(reactions.get(week) ?? [])),
    },

    ask: {
      ask: (q) =>
        createHandle<AskAnswer, AskDelta>(`ask:${++askSeq}`, async ({ emit, cancelled, signalCancelled }) => {
          if (!q || typeof q.question !== "string" || !q.question.trim()) throw coreError("invalid_query", "Ask needs a question.");
          const snap = view();
          const conversationId = q.conversationId ?? `conv:${askSeq}`;
          if (q.conversationId !== undefined && !conversations.has(q.conversationId)) throw coreError("not_found", `No conversation ${q.conversationId}.`);
          const plan = planAnswer(statesOf(snap), q, ev.weeks(snap)[0]!, { answer: `ask:${askSeq}`, conversation: conversationId }, vault.clock(), { model: "mock", baselineDays: 28 });
          for (const d of plan.deltas) {
            await delay((latency + 60) * timeScale);
            if (cancelled()) throw signalCancelled();
            emit(d);
          }
          if (q.mode !== "offline") plan.answer.ledgerId = recordAi("ask", conversationId, plan.answer.body, plan.answer.removed.length);
          const list = conversations.get(conversationId) ?? [];
          list.push(plan.answer);
          conversations.set(conversationId, list);
          emit({ type: "done", answer: plan.answer });
          return structuredClone(plan.answer);
        }),
      conversations: () =>
        ask(() =>
          [...conversations].map(([id, answers]) => ({ id, title: answers[0]!.question.slice(0, 80), updatedAt: answers[answers.length - 1]!.createdAt })).sort((a, b) => b.updatedAt - a.updatedAt),
        ),
      conversation: (id) =>
        ask(() => {
          const c = conversations.get(id);
          if (!c) throw coreError("not_found", `No conversation ${id}.`);
          return structuredClone(c);
        }),
    },

    ai: {
      status: () => ask(() => ({ claude: opts.claude ?? true, tools: opts.claude ?? true, model: FABLE_MODEL })),
      ledger: (q) =>
        ask(() => {
          if (q?.feature !== undefined && q.feature !== "briefing" && q.feature !== "ask") throw coreError("invalid_query", "feature must be briefing or ask.");
          ensureSaved();
          return aiCalls
            .filter((e) => (!q?.feature || e.feature === q.feature) && (q?.from === undefined || e.at >= q.from) && (q?.to === undefined || e.at < q.to))
            .reverse()
            // newest first by time: the seeded briefings are recorded at their own (earlier) times
            .sort((a, b) => b.at - a.at)
            .map(({ payload, reply, tools, ...rest }) => ({ ...rest, toolCount: tools.length, expired: payload === null && reply === null }));
        }),
      ledgerEntry: (id) =>
        ask(() => {
          ensureSaved();
          const e = aiCalls.find((x) => x.id === id);
          if (!e) throw coreError("not_found", `No Claude call ${id} in the ledger.`);
          return structuredClone(e);
        }),
      forget: (id) =>
        ask(() => {
          const i = aiCalls.findIndex((x) => x.id === id);
          if (i < 0) throw coreError("not_found", `No Claude call ${id} in the ledger.`);
          aiCalls.splice(i, 1);
        }),
    },

    logs: {
      list: (q) =>
        ask(() => {
          const r = rangeOf(q?.range);
          return logs.list(r, q.kinds);
        }),
      add: (e) => ask(() => logs.add(e)),
      edit: (id, patch) => ask(() => logs.edit(id, patch)),
      history: (id) => ask(() => logs.history(id)),
      withdraw: (id) => ask(() => logs.withdraw(id)),
      restore: (id) => ask(() => logs.restore(id)),
      withdrawn: (q) => ask(() => logs.withdrawnList(q?.range === undefined ? undefined : rangeOf(q.range))),
      regionHistory: (q) =>
        ask(() => {
          let asked: { region: string; label?: string };
          try {
            asked = checkRegionQuery(q);
          } catch (e) {
            throw coreError("invalid_query", (e as Error).message);
          }
          const range = q.range === undefined ? { start: -Infinity, end: Infinity } : rangeOf(q.range);
          const pins = logs.list(range, ["soreness"]);
          const span = regionWorkoutRange(pins, asked.region);
          const snap = view(q.snapshot);
          const workouts = span ? data.workoutsIn(span.start, span.end, snap).map(({ raw, unit }) => data.workoutSummary(raw, unit, snap)) : [];
          const logSessions = span ? logs.list(span, ["strength", "climb"]) : [];
          return regionHistory({ ...asked, zone: world.zone, pins, logSessions, workouts });
        }),
      csvInspect: (q) => ask(() => csv.inspect(q)),
      csvImport: (q) => ask(() => csv.import(q)),
      csvMappings: () => ask(() => csv.mappings()),
      csvRemoveMapping: (id) => ask(() => csv.removeMapping(id)),
    },

    engine: {
      run: (method, params, o) => engine.run(method, params, o),
    },

    forecasts: (() => {
      const f = forecastClient({ core: () => core, fs: planFs, now: () => vault.clock() });
      // The mock's snapshots were never imported through a publish step, so each gets its record
      // the first time forecasts are read, oldest first, as if made when it was published.
      const recorded = new Set<string>();
      const ensure = async () => {
        const snaps = (await core.vault.info()).snapshots.filter((x) => x.status === "published" || x.status === "superseded").sort((a, b) => a.exportDate - b.exportDate);
        for (const x of snaps) {
          if (recorded.has(x.id)) continue;
          recorded.add(x.id);
          await f.record(x.id).catch(() => null);
        }
      };
      return {
        next: (q) => ask(() => f.next(q)),
        fan: (q) => ask(() => f.fan(q)),
        calibration: (q) => ask(async () => (await ensure(), f.calibration(q))),
        records: () => ask(async () => (await ensure(), f.records())),
        trends: (q) => ask(() => f.trends(q)),
      };
    })(),

    lab: (() => {
      // the real service on the mock's own contract; its answers run the real engine on the demo's day table
      const x = labClient({ core: () => core });
      return {
        vocabulary: (q) => ask(() => x.vocabulary(q)),
        parse: (q) => ask(() => x.parse(q)),
        describe: (q) => ask(() => x.describe(q)),
        amend: (q) => ask(() => x.amend(q)),
        run: (q) => ask(() => x.run(q)),
      };
    })(),

    medications: (() => {
      // the real service over the demo's invented medicines and Health doses (mock/medications.ts)
      const x = mockMedications({ fs: planFs, logs, world, zone: () => vault.settings.displayZone, now: () => vault.clock(), seed: !opts.empty && opts.medications !== false, health: opts.medicationsHealth !== false }).client;
      return {
        list: (q) => ask(() => x.list(q)),
        add: (m) => ask(() => x.add(m)),
        edit: (id, patch) => ask(() => x.edit(id, patch)),
        archive: (id) => ask(() => x.archive(id)),
        unarchive: (id) => ask(() => x.unarchive(id)),
        history: (id) => ask(() => x.history(id)),
        healthNames: () => ask(() => x.healthNames()),
        addDose: (d) => ask(() => x.addDose(d)),
        doses: (q) => ask(() => x.doses(q)),
        pair: (logId, healthRef) => ask(() => x.pair(logId, healthRef)),
        unpair: (id) => ask(() => x.unpair(id)),
        days: (q) => ask(() => x.days(q)),
      };
    })(),

    experiments: (() => {
      // the real service on the mock's own contract, so both cores behave alike
      const x = experimentsClient({ core: () => core, fs: planFs, now: () => vault.clock() });
      return {
        check: (p) => ask(() => x.check(p)),
        schedule: (p) => ask(() => x.schedule(p)),
        precision: (p, q) => ask(() => x.precision(p, q)),
        lock: (p) => ask(() => x.lock(p)),
        list: () => ask(() => x.list()),
        get: (id) => ask(() => x.get(id)),
        today: (q) => ask(() => x.today(q)),
        shown: (q) => ask(() => x.shown(q)),
        mark: (q) => ask(() => x.mark(q)),
        stop: (q) => ask(() => x.stop(q)),
        readout: (q) => ask(() => x.readout(q)),
        audit: (id) => ask(() => x.audit(id)),
        replication: (q) => ask(() => x.replication(q)),
      };
    })(),

    insights: (() => {
      // the real service on the mock's own contract; the mock's snapshots were never imported, so
      // the first read evaluates the newest few, oldest first, as if each had just been published
      const x = insightsClient({ core: () => core, fs: planFs, now: () => vault.clock(), firstUse: MOCK_INSIGHT_IMPORTS });
      return {
        inbox: () => ask(() => x.inbox()),
        list: (q) => ask(() => x.list(q)),
        get: (id) => ask(() => x.get(id)),
        report: (q) => ask(() => x.report(q)),
        dismiss: (id) => ask(() => x.dismiss(id)),
        snooze: (q) => ask(() => x.snooze(q)),
        restore: (id) => ask(() => x.restore(id)),
        pin: (q) => ask(() => x.pin(q)),
        thresholds: () => ask(() => x.thresholds()),
        setThreshold: (q) => ask(() => x.setThreshold(q)),
        answer: (q) => ask(() => x.answer(q)),
        saveQuestion: (q) => ask(() => x.saveQuestion(q)),
        editQuestion: (q) => ask(() => x.editQuestion(q)),
        questions: () => ask(() => x.questions()),
        question: (id) => ask(() => x.question(id)),
        removeQuestion: (id) => ask(() => x.removeQuestion(id)),
        bookmark: (b) => ask(() => x.bookmark(b)),
        bookmarks: () => ask(() => x.bookmarks()),
        openBookmark: (id) => ask(() => x.openBookmark(id)),
        rerunBookmark: (q) => ask(() => x.rerunBookmark(q)),
        removeBookmark: (id) => ask(() => x.removeBookmark(id)),
      };
    })(),

    planner: (() => {
      const p = plannerClient({ core: () => core, fs: planFs, now: () => vault.clock() });
      return {
        usualWeek: (week, o) => ask(() => p.usualWeek(week, o)),
        arithmetic: (q) => ask(() => p.arithmetic(q)),
        scenarios: () => ask(() => p.scenarios()),
        scenario: (id) => ask(() => p.scenario(id)),
        save: (s) => ask(() => p.save(s)),
        archive: (id) => ask(() => p.archive(id)),
        history: (q) => ask(() => p.history(q)),
        forecast: (q) => ask(() => p.forecast(q)),
        minimumChange: (q) => ask(() => p.minimumChange(q)),
        substitute: (q) => ask(() => p.substitute(q)),
        frontier: (q) => ask(() => p.frontier(q)),
        compare: (q) => ask(() => p.compare(q)),
        saveForWeek: (q) => ask(() => p.saveForWeek(q)),
        savedPlans: (q) => ask(() => p.savedPlans(q)),
        savedPlan: (id) => ask(() => p.savedPlan(id)),
        versusActual: (q) => ask(() => p.versusActual(q)),
        calendarRules: () => ask(() => p.calendarRules()),
        setCalendarRules: (rules) => ask(() => p.setCalendarRules(rules)),
        calendarWeek: (q) => ask(() => p.calendarWeek(q)),
      };
    })(),
  };
  return core;
}

function infoOf(id: string) {
  const c = COLUMN_BY_ID.get(id)!;
  return { id: c.id, label: c.label, unit: c.unit, family: c.family, maturity: c.maturity };
}

const REACTIONS: BriefingReactionKind[] = ["useful", "already_knew", "wrong", "tell_me_more", "snooze"];
