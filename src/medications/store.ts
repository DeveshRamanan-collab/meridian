/**
 * Your medicines (`stores/medications.jsonl`, NOTES Rx1). Append-only: every add, edit, archive
 * and link writes a new version with the time it was recorded, so a schedule's history is kept
 * and adherence on a past day uses the schedule in force then. Names, strengths and Health names
 * are your text: stored as given, rendered with `textContent`.
 */
import type { Medication, MedicationForm, MedicationId, NewMedication } from "../contracts/medications";
import type { UtcSeconds } from "../contracts/types";
import { readText, type VaultFs } from "../store/fs";
import { coreError } from "../util/errors";
import { isoDate, localDayOf, parseIsoDate } from "../util/tz";
import { sameHealthName } from "./doses";

export const MEDICATIONS_PATH = "stores/medications.jsonl";

export const FORMS: MedicationForm[] = ["tablet", "capsule", "liquid", "inhaler", "injection", "drops", "cream", "other"];
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A stored version: the medicine as it was from `recordedAt`. */
export type MedicationVersion = Medication & { recordedAt: UtcSeconds };

/** Throws `invalid_query` with a plain sentence when a medicine breaks the contract's rules. */
export function validateMedication(m: Partial<Medication>): void {
  if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 80) throw coreError("invalid_query", "A medicine's name is 1 to 80 characters.");
  if (m.strength !== undefined && (typeof m.strength !== "string" || !m.strength.trim() || m.strength.length > 40)) throw coreError("invalid_query", "A strength is 1 to 40 characters.");
  if (m.form !== undefined && !FORMS.includes(m.form)) throw coreError("invalid_query", `Unknown form: ${String(m.form)}.`);
  if (m.healthName !== undefined && (typeof m.healthName !== "string" || !m.healthName.trim() || m.healthName.length > 120)) throw coreError("invalid_query", "A Health name is 1 to 120 characters.");
  if (typeof m.since !== "string" || !Number.isFinite(parseIsoDate(m.since))) throw coreError("invalid_query", "since is a date written YYYY-MM-DD.");
  const s = m.schedule;
  if (s !== undefined) {
    if (!s || !Array.isArray(s.times) || !s.times.length || s.times.length > 8) throw coreError("invalid_query", "A schedule has 1 to 8 times.");
    if (!s.times.every((t) => typeof t === "string" && CLOCK.test(t))) throw coreError("invalid_query", 'Schedule times are written "08:00", from "00:00" to "23:59".');
    if (new Set(s.times).size !== s.times.length) throw coreError("invalid_query", "Each schedule time appears once.");
    if (s.weekdays !== undefined && (!Array.isArray(s.weekdays) || !s.weekdays.length || !s.weekdays.every((d) => Number.isInteger(d) && d >= 1 && d <= 7) || new Set(s.weekdays).size !== s.weekdays.length)) {
      throw coreError("invalid_query", "Schedule weekdays are 1 (Monday) to 7 (Sunday), each once.");
    }
  }
}

/** The medicine with unset optional fields left out, so stored lines stay small and stable. */
function tidy(m: MedicationVersion): MedicationVersion {
  const out = { ...m } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  if (m.schedule) {
    const times = [...m.schedule.times].sort();
    out.schedule = m.schedule.weekdays ? { times, weekdays: [...m.schedule.weekdays].sort((a, b) => a - b) } : { times };
  }
  return out as MedicationVersion;
}

export class MedicationStore {
  private readonly versions = new Map<MedicationId, MedicationVersion[]>();
  private seq = 0;
  /** Bumped on every write. */
  version = 0;

  private constructor(
    private readonly fs: VaultFs,
    private readonly clock: () => number,
    private readonly zone: () => string,
  ) {}

  static async open(fs: VaultFs, clock: () => number, zone: () => string): Promise<MedicationStore> {
    const s = new MedicationStore(fs, clock, zone);
    const text = await readText(fs, MEDICATIONS_PATH);
    for (const line of (text ?? "").split("\n")) {
      if (!line.trim()) continue;
      let m: MedicationVersion;
      try {
        m = JSON.parse(line) as MedicationVersion;
      } catch {
        continue; // a torn last line from a crash: the version before it stands
      }
      const vs = s.versions.get(m.id);
      if (vs) vs.push(m);
      else s.versions.set(m.id, [m]);
      const n = /^med:(\d+)$/.exec(m.id);
      if (n) s.seq = Math.max(s.seq, Number(n[1]));
    }
    return s;
  }

  private async append(m: MedicationVersion): Promise<Medication> {
    await this.fs.appendFile(MEDICATIONS_PATH, new TextEncoder().encode(`${JSON.stringify(m)}\n`));
    const vs = this.versions.get(m.id);
    if (vs) vs.push(m);
    else this.versions.set(m.id, [m]);
    this.version++;
    return publicOf(m);
  }

  current(id: MedicationId): MedicationVersion | null {
    const vs = this.versions.get(id);
    return vs ? vs[vs.length - 1]! : null;
  }

  /** Every version of every medicine, for adherence and linking. */
  all(): MedicationVersion[][] {
    return [...this.versions.values()].map((vs) => [...vs]);
  }

  list(includeArchived = false): Medication[] {
    return [...this.versions.values()]
      .map((vs) => vs[vs.length - 1]!)
      .filter((m) => includeArchived || !m.archived)
      .sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
      .map(publicOf);
  }

  /** Refuses a Health name another active medicine is already linked to. */
  private checkLink(id: MedicationId | null, healthName: string | undefined): void {
    if (healthName === undefined) return;
    for (const vs of this.versions.values()) {
      const m = vs[vs.length - 1]!;
      if (m.id !== id && !m.archived && m.healthName !== undefined && sameHealthName(m.healthName, healthName)) {
        throw coreError("invalid_query", "Another of your medicines is already linked to that Health name.");
      }
    }
  }

  async add(n: NewMedication): Promise<Medication> {
    const now = this.clock();
    const m = tidy({
      id: `med:${this.seq + 1}`,
      version: 1,
      name: typeof n.name === "string" ? n.name.trim() : n.name,
      strength: typeof n.strength === "string" ? n.strength.trim() : n.strength,
      form: n.form,
      schedule: n.schedule,
      healthName: typeof n.healthName === "string" ? n.healthName.trim() : n.healthName,
      createdAt: now,
      since: n.since ?? isoDate(localDayOf(this.zone(), now)),
      recordedAt: now,
    });
    validateMedication(m);
    this.checkLink(null, m.healthName);
    this.seq++;
    return this.append(m);
  }

  async edit(id: MedicationId, patch: Partial<Omit<NewMedication, "healthName">> & { healthName?: string | null }): Promise<Medication> {
    const cur = this.current(id);
    if (!cur) throw coreError("not_found", `No medicine ${id}.`);
    if (!patch || typeof patch !== "object") throw coreError("invalid_query", "An edit is an object of fields to change.");
    const allowed = ["name", "strength", "form", "schedule", "healthName", "since"];
    for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw coreError("invalid_query", `A medicine has no field ${k} to edit.`);
    const next: MedicationVersion = { ...structuredClone(cur), version: cur.version + 1, recordedAt: this.clock() };
    for (const [k, v] of Object.entries(patch)) {
      const value = typeof v === "string" ? v.trim() : v;
      if (value === null || value === undefined) delete (next as Record<string, unknown>)[k];
      else (next as Record<string, unknown>)[k] = structuredClone(value);
    }
    const m = tidy(next);
    validateMedication(m);
    this.checkLink(id, m.healthName);
    return this.append(m);
  }

  async setArchived(id: MedicationId, archived: boolean): Promise<Medication> {
    const cur = this.current(id);
    if (!cur) throw coreError("not_found", `No medicine ${id}.`);
    if (!!cur.archived === archived) return publicOf(cur);
    if (!archived) this.checkLink(id, cur.healthName);
    const next: MedicationVersion = { ...structuredClone(cur), version: cur.version + 1, recordedAt: this.clock() };
    if (archived) next.archived = true;
    else delete next.archived;
    return this.append(next);
  }

  history(id: MedicationId): Medication[] {
    const vs = this.versions.get(id);
    if (!vs) throw coreError("not_found", `No medicine ${id}.`);
    return vs.map(publicOf);
  }
}

/** A stored version without its recording time, as the contract gives it. */
function publicOf(m: MedicationVersion): Medication {
  const { recordedAt: _r, ...rest } = structuredClone(m);
  return rest;
}
