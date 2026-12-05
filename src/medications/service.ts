/**
 * The medications client (`contracts/medications.ts`), shared by the real core and the mock: the
 * medicine store, the log (for entered doses), Health's doses from the newest snapshot and the
 * hand pairings in, the contract's answers out (NOTES Rx1 to Rx5).
 */
import { MATCH_MINUTES, NEAR_MINUTES, SLOT_MINUTES, type Dose, type DoseDays, type HealthMedication, type MedicationsClient, type NewDose } from "../contracts/medications";
import type { LogEntry, LogKind, TimeRange, UtcSeconds } from "../contracts/types";
import type { NewLogEntry } from "../store/logs";
import { readText, type VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { dayStartUtc, isoDate, localDayOf, parseIsoDate } from "../util/tz";
import { countDoses, doseDays, dosesSentence, foldName, linkedMedication, type HealthDose, type PairChoice } from "./doses";
import type { MedicationStore } from "./store";

export const DOSE_PAIRS_PATH = "stores/dose-pairs.jsonl";

/** What the service needs from the log: the real `LogStore` and the mock's both fit. */
export interface DoseLog {
  list(range: TimeRange, kinds?: LogKind[]): LogEntry[];
  current(id: string): LogEntry | null;
  add(e: NewLogEntry): Promise<LogEntry> | LogEntry;
}

/** Hand pairings, append-only (`stores/dose-pairs.jsonl`). */
export class PairStore {
  private constructor(
    private readonly fs: VaultFs,
    private readonly choices: PairChoice[],
  ) {}

  static async open(fs: VaultFs): Promise<PairStore> {
    const text = await readText(fs, DOSE_PAIRS_PATH);
    const choices: PairChoice[] = [];
    for (const line of (text ?? "").split("\n")) {
      if (!line.trim()) continue;
      try {
        choices.push(JSON.parse(line) as PairChoice);
      } catch {
        // a torn last line from a crash: the choices before it stand
      }
    }
    return new PairStore(fs, choices);
  }

  all(): PairChoice[] {
    return [...this.choices];
  }

  async push(c: PairChoice): Promise<void> {
    await this.fs.appendFile(DOSE_PAIRS_PATH, new TextEncoder().encode(`${JSON.stringify(c)}\n`));
    this.choices.push(c);
  }
}

export interface MedicationsDeps {
  meds: () => Promise<MedicationStore>;
  pairs: () => Promise<PairStore>;
  logs: () => Promise<DoseLog>;
  /** Health's doses in the newest snapshot (empty when it has none). */
  health: () => Promise<HealthDose[]>;
  zone: () => string;
  now: () => UtcSeconds;
}

const FUTURE_SLACK = 300;
const MAX_DAYS = 400;

export function medicationsService(d: MedicationsDeps): MedicationsClient {
  /** Doses counted once around `range`, widened so pairs across its edges are seen. */
  async function counted(range: TimeRange): Promise<Dose[]> {
    const pad = MATCH_MINUTES * 60;
    const wide = { start: range.start - pad, end: range.end + pad };
    const [meds, pairs, logs, health] = await Promise.all([d.meds(), d.pairs(), d.logs(), d.health()]);
    const entries = logs.list(wide, ["dose"]);
    const theirs = health.filter((h) => h.at >= wide.start && h.at < wide.end);
    return countDoses(entries, theirs, meds.list(true), pairs.all());
  }

  function checkRange(range: TimeRange): void {
    if (!range || !Number.isFinite(range.start) || !Number.isFinite(range.end) || range.end < range.start) throw coreError("invalid_query", "A range needs a start and an end, with end >= start.");
  }

  async function doseAround(id: string, at: UtcSeconds): Promise<Dose> {
    const found = (await counted({ start: at - 1, end: at + 1 })).find((x) => x.id === id);
    if (!found) throw coreError("not_found", `No dose ${id}.`);
    return found;
  }

  return {
    async list(q) {
      return (await d.meds()).list(q?.includeArchived === true);
    },
    async add(m) {
      return (await d.meds()).add(m);
    },
    async edit(id, patch) {
      return (await d.meds()).edit(id, patch);
    },
    async archive(id) {
      return (await d.meds()).setArchived(id, true);
    },
    async unarchive(id) {
      return (await d.meds()).setArchived(id, false);
    },
    async history(id) {
      return (await d.meds()).history(id);
    },

    async healthNames(): Promise<HealthMedication[]> {
      const [meds, health] = await Promise.all([d.meds(), d.health()]);
      const zone = d.zone();
      const byName = new Map<string, { name: string; n: number; first: number; last: number }>();
      for (const h of health) {
        const key = foldName(h.healthName);
        const g = byName.get(key);
        if (g) {
          g.n++;
          g.first = Math.min(g.first, h.at);
          g.last = Math.max(g.last, h.at);
        } else byName.set(key, { name: h.healthName, n: 1, first: h.at, last: h.at });
      }
      const all = meds.list(true);
      return [...byName.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((g) => ({ healthName: g.name, doses: g.n, first: isoDate(localDayOf(zone, g.first)), last: isoDate(localDayOf(zone, g.last)), linkedTo: linkedMedication(all, g.name) }));
    },

    async addDose(n: NewDose) {
      const meds = await d.meds();
      if (!n || typeof n !== "object") throw coreError("invalid_query", "A dose needs a medicine, a time and taken or skipped.");
      if (typeof n.medication !== "string" || !meds.current(n.medication)) throw coreError("not_found", `No medicine ${String(n.medication)}.`);
      if (!Number.isFinite(n.at)) throw coreError("invalid_query", "A dose needs a time.");
      if (n.at > d.now() + FUTURE_SLACK) throw coreError("invalid_query", "A dose can't be recorded for a time that hasn't come yet.", { reason: "future" });
      if (n.amount !== undefined && !(typeof n.amount === "number" && Number.isFinite(n.amount) && n.amount > 0)) throw coreError("invalid_query", "A dose amount is a number above 0.");
      if (n.note !== undefined && typeof n.note !== "string") throw coreError("invalid_query", "A note is text.");
      if (n.allowNear !== true) {
        const pad = NEAR_MINUTES * 60;
        const near = (await counted({ start: n.at - pad, end: n.at + pad + 1 })).filter((x) => x.logId && x.medication === n.medication && Math.abs(x.at - n.at) <= pad);
        near.sort((a, b) => Math.abs(a.at - n.at) - Math.abs(b.at - n.at) || a.at - b.at);
        if (near.length) return { entry: null, near: near[0]! };
      }
      const e: NewLogEntry = { kind: "dose", key: n.medication, value: n.amount ?? null, refersTo: { start: n.at, end: n.at }, lane: "app", dose: { status: n.status } };
      if (n.unit !== undefined) e.dose!.unit = typeof n.unit === "string" ? n.unit.trim() : n.unit;
      if (n.note !== undefined) e.note = n.note;
      const entry = await (await d.logs()).add(e);
      return { entry };
    },

    async doses(q) {
      checkRange(q?.range);
      if (q.medication !== undefined && !(await d.meds()).current(q.medication)) throw coreError("not_found", `No medicine ${q.medication}.`);
      return (await counted(q.range)).filter((x) => x.at >= q.range.start && x.at < q.range.end && (q.medication === undefined || x.medication === q.medication));
    },

    async pair(logId, healthRef) {
      const logs = await d.logs();
      const e = logs.current(logId);
      if (!e || e.kind !== "dose") throw coreError("not_found", `No dose ${logId}.`);
      if (e.withdrawn) throw coreError("invalid_query", "This dose was withdrawn; restore it before pairing it.");
      const h = (await d.health()).find((x) => x.ref === healthRef);
      if (!h) throw coreError("not_found", "That dose from Health is not in the newest export.");
      await (await d.pairs()).push({ action: "pair", logId, healthRef, recordedAt: d.now() });
      return doseAround(logId, e.refersTo.start);
    },

    async unpair(id) {
      const logs = await d.logs();
      const e = logs.current(id);
      if (!e || e.kind !== "dose") throw coreError("not_found", `No dose ${id}.`);
      const pairDose = await doseAround(id, e.refersTo.start);
      if (!pairDose.healthRef) throw coreError("invalid_query", "This dose is not paired with one from Health.");
      await (await d.pairs()).push({ action: "unpair", logId: id, healthRef: pairDose.healthRef, recordedAt: d.now() });
      const lo = Math.min(e.refersTo.start, pairDose.healthAt ?? e.refersTo.start);
      const hi = Math.max(e.refersTo.start, pairDose.healthAt ?? e.refersTo.start);
      return (await counted({ start: lo, end: hi + 1 })).filter((x) => x.id === id || x.healthRef === pairDose.healthRef);
    },

    async days(q): Promise<DoseDays> {
      const from = parseIsoDate(q?.from);
      const to = parseIsoDate(q?.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw coreError("invalid_query", "from and to are dates written YYYY-MM-DD, with to on or after from.");
      if (to - from + 1 > MAX_DAYS) throw coreError("invalid_query", `At most ${MAX_DAYS} days at a time.`);
      const meds = await d.meds();
      let versions = meds.all();
      let name: string | null = null;
      if (q.medication !== undefined) {
        const cur = meds.current(q.medication);
        if (!cur) throw coreError("not_found", `No medicine ${q.medication}.`);
        versions = versions.filter((vs) => vs[0]!.id === q.medication);
        name = cur.name;
      }
      const zone = d.zone();
      const pad = 2 * SLOT_MINUTES * 60;
      const doses = await counted({ start: dayStartUtc(zone, from) - pad, end: dayStartUtc(zone, to + 1) + pad });
      const { days, totals } = doseDays(versions, doses, from, to, zone, d.now());
      return { days, totals, summary: dosesSentence(name, days.length, totals) };
    },
  };
}
