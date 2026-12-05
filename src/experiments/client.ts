/**
 * The experiments service (PLAN.md 22, `contracts/experiments.ts`; NOTES T1 to T7).
 *
 * Each trial is a folder `stores/experiments/<id>/` with `protocol.json` (the locked protocol,
 * its hash and when it was locked), written once, and `audit.jsonl`, appended to. Everything
 * else (the schedule, adherence, status) is worked out again from those two files and the seed,
 * so nothing can drift from the audit trail. Outcomes are read through the core's own contract:
 * the day table of a snapshot for measures, the log for ratings, read in the display zone.
 */
import type { MeridianCore, SnapshotId } from "../contracts";
import type {
  Adherence,
  AuditCheck,
  AuditRecord,
  Experiment,
  ExperimentId,
  ExperimentsClient,
  ExperimentStatus,
  ExperimentSummary,
  ProtocolCheck,
  ProtocolInput,
  Readout,
  ReadoutEstimate,
  Replication,
} from "../contracts/experiments";
import type { CanonicalUnit, DayTable } from "../contracts/types";
import { EngineData } from "../engine/data";
import { formatDelta, plural } from "../engine/format";
import { addLogColumns, frameFromDayTable, logKeyWords, RATING_LABELS } from "../engine/frame";
import { readJson, readText, writeAtomic, type VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { dayMonthYear, lowerLabel } from "../util/format";
import { createRng } from "../util/random";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate } from "../util/tz";
import { checkTrail, encodeRecord, nextRecord, parseTrail } from "./audit";
import { fitAr1, FIT_DAYS, precisionPreview } from "./precision";
import { checkProtocol, isLogColumn, lockedProtocol, protocolHash } from "./protocol";
import { adherenceLine, adherenceSummary, basisLine, carryoverLine, combine, estimateDifference, verdictLine, verdictOf, type Obs, type ReadoutWords } from "./readout";
import { drawSchedule, markCarryover, newSeed, toAssignments, weekdayBalance } from "./schedule";

export const EXPERIMENTS_DIR = "stores/experiments";
const ID = /^exp-[0-9a-f]{12}$/;

type Locked = Experiment["protocol"];

interface Stored {
  id: ExperimentId;
  protocol: Locked;
  protocolHash: string;
  lockedAt: number;
}

export interface ExperimentDeps {
  core: () => Pick<MeridianCore, "vault" | "query" | "logs">;
  fs: VaultFs;
  now: () => number;
}

function newId(): ExperimentId {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return `exp-${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

const dir = (id: string) => `${EXPERIMENTS_DIR}/${id}`;

export function experimentsClient(d: ExperimentDeps): ExperimentsClient {
  const zone = async () => (await d.core().vault.settings()).displayZone;
  const today = async () => localDayOf(await zone(), d.now());

  /** A column's label and unit: the day table's, or a rating's from the log rules. */
  const columnInfo = async (snapshot?: SnapshotId | null) => {
    const core = d.core();
    const head = snapshot ?? (await core.vault.info()).head;
    const known = new Map<string, { label: string; unit: CanonicalUnit }>();
    if (head) for (const c of await core.query.dayColumns(head).catch(() => [])) known.set(c.id, { label: c.label, unit: c.unit });
    return (id: string): { label: string; unit: CanonicalUnit } | null => {
      const k = known.get(id);
      if (k) return k;
      if (isLogColumn(id)) {
        const key = id.slice(4);
        return { label: RATING_LABELS[key] ?? `${logKeyWords(key)} (0–10)`, unit: "score" };
      }
      return null;
    };
  };

  const checked = async (p: ProtocolInput): Promise<ProtocolCheck> => checkProtocol(p, { column: await columnInfo(), today: await today() });
  const mustCheck = async (p: ProtocolInput) => {
    const c = await checked(p);
    if (!c.ok) throw coreError("invalid_query", c.refused ?? c.problems[0] ?? "The protocol does not check.");
    return c;
  };

  const load = async (id: ExperimentId): Promise<{ stored: Stored; trail: (AuditRecord | null)[] }> => {
    if (typeof id !== "string" || !ID.test(id)) throw coreError("not_found", `No experiment ${String(id)}.`);
    const stored = await readJson<Stored>(d.fs, `${dir(id)}/protocol.json`);
    if (!stored) throw coreError("not_found", `No experiment ${id}.`);
    const trail = parseTrail((await readText(d.fs, `${dir(id)}/audit.jsonl`)) ?? "");
    return { stored, trail };
  };

  const append = async (id: ExperimentId, kind: AuditRecord["kind"], data: Record<string, unknown>) => {
    const { stored, trail } = await load(id);
    const last = [...trail].reverse().find((r): r is AuditRecord => r !== null) ?? null;
    const r = nextRecord(last, stored.protocolHash, d.now(), kind, data);
    await d.fs.appendFile(`${dir(id)}/audit.jsonl`, new TextEncoder().encode(encodeRecord(r)));
  };

  /** Each trial day's outcome, exploratory values and steps, from a snapshot's day table and the log. */
  const observe = async (p: Locked, snapshot?: SnapshotId) => {
    const core = d.core();
    const z = await zone();
    const start = parseIsoDate(p.design.start);
    const end = start + p.design.days - 1;
    const dates = Array.from({ length: p.design.days }, (_, i) => isoDate(start + i));
    const sid = snapshot ?? (await core.vault.info()).head;
    const info = await columnInfo(sid);
    const wanted = [p.outcome.column, ...p.exploratory];
    const columns: Record<string, Float64Array> = {};
    const tableInfo: DayTable["info"] = [];
    if (sid) {
      const available = new Set((await core.query.dayColumns(sid).catch(() => [])).map((c) => c.id));
      const cols = [...new Set([...wanted.filter((c) => !isLogColumn(c)), "steps", "cov.sleep"])].filter((c) => available.has(c));
      const t = cols.length ? await core.query.days({ from: dates[0]!, to: dates.at(-1)!, columns: cols, snapshot: sid }).catch(() => null) : null;
      if (t) {
        const row = new Map(t.dates.map((dt, i) => [dt, i]));
        for (const c of cols) {
          const src = t.columns[c];
          if (!src) continue;
          columns[c] = Float64Array.from(dates, (dt) => (row.has(dt) ? src[row.get(dt)!]! : NaN));
        }
        tableInfo.push(...t.info.filter((c) => cols.includes(c.id)));
      }
    }
    const logs = await core.logs.list({ range: { start: dayStartUtc(z, start), end: dayStartUtc(z, end + 1) } });
    const frame = addLogColumns(
      frameFromDayTable({ snapshot: sid ?? "", dates, columns, info: tableInfo }),
      logs.filter((e) => typeof e.value === "number" && Number.isFinite(e.value)).map((e) => ({ at: e.refersTo.start, kind: e.kind, key: e.key, value: e.value as number })),
      z,
    );
    const data = new EngineData(frame);
    const series = (c: string) => (frame.columns[c] ? data.series(c) : () => NaN);
    return { start, end, sid, info, series, zone: z };
  };

  const build = async (stored: Stored, trail: (AuditRecord | null)[], snapshot?: SnapshotId): Promise<Experiment & { obs: Awaited<ReturnType<typeof observe>> }> => {
    const p = stored.protocol;
    const start = parseIsoDate(p.design.start);
    const schedule = drawSchedule(start, p.design.days, p.design.blocking, p.design.carryoverDays, p.seed);
    const marks = new Map<number, Adherence>();
    const shown = new Set<number>();
    let stopped: Experiment["stopped"] = null;
    for (const r of trail) {
      if (!r) continue;
      const day = typeof r.data.date === "string" ? parseIsoDate(r.data.date) : NaN;
      if (r.kind === "adherence" && (r.data.adherence === "done" || r.data.adherence === "not_done")) marks.set(day, r.data.adherence);
      else if (r.kind === "assignment_shown") shown.add(day);
      else if (r.kind === "stopped" && !stopped) stopped = { at: r.at, reason: typeof r.data.reason === "string" ? r.data.reason : null };
    }
    const now = await today();
    const end = start + p.design.days - 1;
    const status: ExperimentStatus = stopped ? "stopped" : now < start ? "scheduled" : now > end ? "finished" : "running";
    const obs = await observe(p, snapshot);
    const outcome = obs.series(p.outcome.column);
    const steps = obs.series("steps");
    const stopDay = stopped ? localDayOf(obs.zone, stopped.at) : Infinity;
    const adherence = adherenceSummary(
      schedule
        .filter((s) => s.day <= stopDay)
        .map((s) => ({ day: s.day, condition: s.condition, adherence: marks.get(s.day) ?? null, recorded: Number.isFinite(outcome(s.day)), steps: steps(s.day), past: s.day < now })),
      p.conditions,
      obs.info(p.outcome.column)?.label ?? p.outcome.column,
    );
    return {
      id: stored.id,
      protocol: p,
      protocolHash: stored.protocolHash,
      lockedAt: stored.lockedAt,
      status,
      assignments: toAssignments(schedule).map((a, i) => ({ ...a, adherence: marks.get(schedule[i]!.day) ?? null, shown: shown.has(schedule[i]!.day) })),
      stopped,
      adherence,
      obs,
    };
  };

  const strip = ({ obs: _obs, ...e }: Experiment & { obs: unknown }): Experiment => e;

  const get = async (id: ExperimentId) => {
    const { stored, trail } = await load(id);
    return strip(await build(stored, trail));
  };

  const readout = async (id: ExperimentId, snapshot?: SnapshotId): Promise<Readout> => {
    const { stored, trail } = await load(id);
    const e = await build(stored, trail, snapshot);
    const p = stored.protocol;
    const { obs } = e;
    if (!obs.sid) throw coreError("no_snapshot", "There is no import yet, so there is nothing to read the trial from.");
    const info = obs.info(p.outcome.column) ?? { label: p.outcome.column, unit: "none" as CanonicalUnit };
    const words: ReadoutWords = { labels: p.conditions, outcome: { column: p.outcome.column, ...info }, m: p.meaningfulDifference, better: p.better };
    const now = await today();
    const stopDay = e.stopped ? localDayOf(obs.zone, e.stopped.at) : Infinity;
    const conditions = e.assignments.map((a) => a.condition);
    const days = e.assignments.map((a) => parseIsoDate(a.date));
    const estimateFor = (col: string, carry: number): ReadoutEstimate | null => {
      const s = obs.series(col);
      const analysed = markCarryover(conditions, carry);
      const rows: Obs[] = [];
      days.forEach((day, i) => {
        const v = s(day);
        if (day <= now && day <= stopDay && analysed[i] && Number.isFinite(v)) rows.push({ day, condition: conditions[i]!, value: v });
      });
      return estimateDifference(rows, p.design.blocking, createRng(`readout|${stored.id}|${obs.sid}|${col}|${carry}`));
    };
    const primary = estimateFor(p.outcome.column, p.design.carryoverDays);
    if (!primary) throw coreError("not_found", `There are not yet two analysed days of each condition with ${lowerLabel(info.label)} recorded, so there is no readout.`);
    const verdict = verdictOf(primary, p.meaningfulDifference, p.better);
    const carryover = [0, 1, 2].map((k) => ({ days: k, estimate: k === p.design.carryoverDays ? primary : estimateFor(p.outcome.column, k) }));
    const outcome = obs.series(p.outcome.column);
    const observations = e.assignments.map((a, i) => {
      const v = outcome(days[i]!);
      return { date: a.date, condition: a.condition, value: days[i]! <= now && Number.isFinite(v) ? v : null, analysed: a.analysed, adherence: a.adherence };
    });
    const exploratory = p.exploratory.map((col) => ({ column: col, label: obs.info(col)?.label ?? col, estimate: estimateFor(col, p.design.carryoverDays) }));
    const end = parseIsoDate(p.design.start) + p.design.days - 1;
    const interim = !e.stopped && now <= end;
    const lines = [verdictLine(verdict, primary, words), basisLine(primary, words)];
    const bootVerdict = Number.isFinite(primary.bootstrap.low) && Number.isFinite(primary.bootstrap.high) ? verdictOf(primary.bootstrap, p.meaningfulDifference, p.better) : null;
    if (bootVerdict && bootVerdict !== verdict) lines.push(`Resampling whole weeks instead gives a 95% interval of ${rangeWords(words, primary.bootstrap)}, under which the verdict would be ${VERDICT_WORDS[bootVerdict]}; with few weeks that check is rough, so treat the verdict with care.`);
    lines.push(carryoverLine(carryover, words));
    const al = adherenceLine(e.adherence, words, interim);
    if (al) lines.push(al);
    if (e.adherence.warning) lines.push(e.adherence.warning);
    if (e.stopped) lines.push(`The trial was stopped on ${dayMonthYear(stopDay)}; days after that are not counted.`);
    else if (interim) lines.push(end > now ? `The trial has ${plural(end - now, "day")} to go, so this is an interim reading.` : "Today is the trial's last day, so this is an interim reading.");
    if (exploratory.length) lines.push(`Exploratory outcomes (${exploratory.map((x) => lowerLabel(x.label)).join(", ")}) are reported separately and get no verdict.`);
    return {
      id: stored.id,
      snapshot: obs.sid,
      outcome: words.outcome,
      primary,
      verdict,
      meaningfulDifference: p.meaningfulDifference,
      better: p.better,
      carryover,
      observations,
      exploratory,
      adherence: e.adherence,
      lines,
      interim,
    };
  };

  const ids = async (): Promise<ExperimentId[]> => (await d.fs.list(EXPERIMENTS_DIR).catch(() => [])).map((n) => n.replace(/\/$/, "").split("/").pop()!).filter((n) => ID.test(n));

  const statusOf = async (stored: Stored, trail: (AuditRecord | null)[]): Promise<ExperimentStatus> => {
    const now = await today();
    const start = parseIsoDate(stored.protocol.design.start);
    if (trail.some((r) => r?.kind === "stopped")) return "stopped";
    return now < start ? "scheduled" : now > start + stored.protocol.design.days - 1 ? "finished" : "running";
  };

  return {
    check: (p) => checked(p),

    schedule: async (p) => {
      await mustCheck(p);
      const seed = p.seed ?? newSeed();
      const s = drawSchedule(parseIsoDate(p.design.start), p.design.days, p.design.blocking, p.design.carryoverDays, seed);
      const analysed = { a: s.filter((x) => x.analysed && x.condition === "a").length, b: s.filter((x) => x.analysed && x.condition === "b").length };
      return { seed, assignments: toAssignments(s), balance: weekdayBalance(s), analysed, warning: scheduleWarning(s.length, analysed, p.design.carryoverDays) };
    },

    precision: async (p, opts) => {
      const c = await mustCheck(p);
      const core = d.core();
      const sid = opts?.snapshot ?? (await core.vault.info()).head;
      if (!sid) throw coreError("no_snapshot", "There is no import yet, so there is no history to judge precision from.");
      const snap = (await core.vault.info()).snapshots.find((s) => s.id === sid);
      if (!snap) throw coreError("not_found", `No snapshot ${sid}.`);
      const z = await zone();
      const last = localDayOf(z, snap.exportDate) - 1;
      const first = last - FIT_DAYS + 1;
      // the past FIT_DAYS days of the outcome, read like a trial's
      const past = await observe({ ...lockedProtocol(p, p.seed ?? "preview"), design: { ...p.design, start: isoDate(first), days: FIT_DAYS } }, sid);
      const fit = fitAr1(past.series(p.outcome.column), first, last);
      return precisionPreview(fit, p.design.days, {
        start: parseIsoDate(p.design.start),
        blocking: p.design.blocking,
        carryoverDays: p.design.carryoverDays,
        seed: p.seed ?? "preview",
        m: p.meaningfulDifference,
        column: p.outcome.column,
        unit: c.outcome!.unit,
      });
    },

    lock: async (p) => {
      await mustCheck(p);
      const id = newId();
      const protocol = lockedProtocol(p, p.seed ?? newSeed());
      const stored: Stored = { id, protocol, protocolHash: protocolHash(protocol), lockedAt: d.now() };
      await writeAtomic(d.fs, `${dir(id)}/protocol.json`, JSON.stringify(stored));
      const first = nextRecord(null, stored.protocolHash, stored.lockedAt, "locked", { id, start: protocol.design.start, days: protocol.design.days });
      await d.fs.appendFile(`${dir(id)}/audit.jsonl`, new TextEncoder().encode(encodeRecord(first)));
      return get(id);
    },

    list: async () => {
      const out: ExperimentSummary[] = [];
      for (const id of await ids()) {
        const { stored, trail } = await load(id).catch(() => ({ stored: null, trail: [] }));
        if (!stored) continue;
        const start = parseIsoDate(stored.protocol.design.start);
        out.push({ id, question: stored.protocol.question, status: await statusOf(stored, trail), start: stored.protocol.design.start, end: isoDate(start + stored.protocol.design.days - 1) });
      }
      return out.sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : a.id < b.id ? -1 : 1));
    },

    get: (id) => get(id),

    today: async (q) => {
      const day = q?.date !== undefined ? parseIsoDate(q.date) : await today();
      if (!Number.isFinite(day)) throw coreError("invalid_query", `"${String(q?.date)}" is not a date like 2026-12-07.`);
      const out = [];
      for (const id of await ids()) {
        const { stored, trail } = await load(id);
        if (trail.some((r) => r?.kind === "stopped")) continue;
        const p = stored.protocol;
        const start = parseIsoDate(p.design.start);
        if (day < start || day > start + p.design.days - 1) continue;
        const condition = drawSchedule(start, p.design.days, p.design.blocking, p.design.carryoverDays, p.seed)[day - start]!.condition;
        out.push({ id, question: p.question, date: isoDate(day), condition, label: p.conditions[condition === "a" ? 0 : 1] });
      }
      return out;
    },

    shown: async (q) => {
      const { stored, trail } = await load(q.id);
      const day = trialDay(stored, q.date);
      if (trail.some((r) => r?.kind === "assignment_shown" && r.data.date === isoDate(day))) return;
      await append(q.id, "assignment_shown", { date: isoDate(day) });
    },

    mark: async (q) => {
      const { stored } = await load(q.id);
      const day = trialDay(stored, q.date);
      if (day > (await today())) throw coreError("invalid_query", "A day can be marked once it has started, not before.");
      if (q.adherence !== "done" && q.adherence !== "not_done") throw coreError("invalid_query", 'Adherence is "done" or "not_done".');
      await append(q.id, "adherence", { date: isoDate(day), adherence: q.adherence });
      return get(q.id);
    },

    stop: async (q) => {
      const { trail } = await load(q.id);
      if (q.reason !== undefined && !(typeof q.reason === "string" && q.reason.length <= 200)) throw coreError("invalid_query", "A reason is text of at most 200 characters.");
      if (!trail.some((r) => r?.kind === "stopped")) await append(q.id, "stopped", q.reason ? { reason: q.reason } : {});
      return get(q.id);
    },

    readout: (q) => readout(q.id, q.snapshot),

    audit: async (id) => {
      const { stored, trail } = await load(id);
      const hash = protocolHash(stored.protocol);
      const res = hash !== stored.protocolHash ? { intact: false, brokenAt: 0 } : checkTrail(trail, stored.protocolHash);
      const line = res.intact
        ? `${trail.length === 1 ? "The audit trail's one record holds" : `All ${plural(trail.length, "record")} of the audit trail hold`}: nothing has changed since the trial was locked.`
        : `The audit trail does not hold from record ${res.brokenAt! + 1} of ${trail.length}: the protocol or a record was changed after it was written.`;
      return { id, records: trail.length, intact: res.intact, brokenAt: res.brokenAt, line } satisfies AuditCheck;
    },

    replication: async (q) => {
      if (!Array.isArray(q.ids) || q.ids.length < 2) throw coreError("invalid_query", "A replication combines at least two trials.");
      const rs = [];
      for (const id of q.ids) rs.push({ id, r: await readout(id, q.snapshot), start: (await load(id)).stored.protocol.design.start });
      const col = rs[0]!.r.outcome.column;
      if (rs.some((x) => x.r.outcome.column !== col)) throw coreError("invalid_query", "Trials can be combined only when they share their primary outcome.");
      const c = combine(rs.map((x) => x.r.primary));
      const o = rs[0]!.r.outcome;
      const f = (v: number) => (Number.isFinite(v) ? formatSigned(o.column, o.unit, v) : "no limit");
      const out: Replication = {
        outcome: col,
        trials: rs.map((x, i) => ({ id: x.id, start: x.start, difference: x.r.primary.difference, low: x.r.primary.low, high: x.r.primary.high, weight: c.weights[i]! })),
        combined: { difference: c.difference, low: c.low, high: c.high },
        lines: [
          ...rs.map((x) => `The trial from ${dayMonthYear(parseIsoDate(x.start))} found ${f(x.r.primary.difference)} (95% interval ${f(x.r.primary.low)} to ${f(x.r.primary.high)}).`),
          `Combined, weighting each by its precision: ${f(c.difference)} (95% interval ${f(c.low)} to ${f(c.high)}).`,
        ],
      };
      return out;
    },
  };
}

/** A warning when leaving out the days after each switch leaves fewer than half of the trial's days counting. */
export function scheduleWarning(days: number, analysed: { a: number; b: number }, carryoverDays: number): string | null {
  const n = analysed.a + analysed.b;
  if (carryoverDays === 0 || 2 * n >= days) return null;
  const after = carryoverDays === 1 ? "the day after each switch" : `the ${carryoverDays} days after each switch`;
  return `Only ${n} of the ${days} days count once ${after} ${carryoverDays === 1 ? "is" : "are"} left out, so the readout will be less precise than the trial's length suggests. A longer trial, or leaving out fewer days after a switch, counts more of them.`;
}

/** The day number of a trial date; `invalid_query` outside the trial. */
function trialDay(stored: Stored, date: unknown): number {
  const day = typeof date === "string" ? parseIsoDate(date) : NaN;
  const start = parseIsoDate(stored.protocol.design.start);
  if (!Number.isFinite(day) || day < start || day > start + stored.protocol.design.days - 1) throw coreError("invalid_query", `${String(date)} is not a day of this trial.`);
  return day;
}

const VERDICT_WORDS: Record<string, string> = { better: "better", worse: "worse", no_meaningful_difference: "no meaningful difference", inconclusive: "inconclusive" };

const formatSigned = (col: string, unit: CanonicalUnit, v: number) => formatDelta(col, unit, v);
const rangeWords = (w: ReadoutWords, e: { low: number; high: number }) => `${formatSigned(w.outcome.column, w.outcome.unit, e.low)} to ${formatSigned(w.outcome.column, w.outcome.unit, e.high)}`;

