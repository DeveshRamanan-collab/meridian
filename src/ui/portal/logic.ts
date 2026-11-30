/**
 * Pure logic for the Portal (the import visualisation): phase order and wording, overall
 * progress, throughput and time remaining, how the particle budget is shared between metric
 * families, the ring layout, and the counts shown on the receipt.
 *
 * No DOM and no drawing here, so everything is tested under Node (tests/ui/portal). Nothing in
 * this file computes a health statistic: it only counts what `ImportProgress` and
 * `ImportReceipt` already report.
 */
import type { ChangeClass, ImportPhase, ImportProgress, ImportReceipt } from "@/contracts";
import { formatInt, formatSeconds } from "@/ui/format";

export const MB = 1024 * 1024;

// ───────────────────────────────────────────────────────────── phases

/** Every phase of the contract, in the order an import passes through them. */
export const PHASES: readonly ImportPhase[] = [
  "digest",
  "unzip",
  "scan",
  "attachments",
  "diff",
  "stage",
  "derive",
  "facts",
  "review",
  "publish",
  "done",
  "failed",
  "cancelled",
];

/** The steps drawn on the phase rail. `review` is a pause between `facts` and `publish`, not a step. */
export const RAIL_PHASES: readonly ImportPhase[] = ["digest", "unzip", "scan", "attachments", "diff", "stage", "derive", "facts", "publish"];

const SENTENCE: Record<ImportPhase, string> = {
  digest: "Checking whether this archive is new",
  unzip: "Reading the archive",
  scan: "Scanning records",
  attachments: "Reading routes, ECGs and clinical records",
  diff: "Comparing with your last export",
  stage: "Writing the staged snapshot",
  derive: "Rebuilding the days that changed",
  facts: "Updating the facts behind your briefing",
  review: "Waiting for your review",
  publish: "Publishing the snapshot",
  done: "Import finished",
  failed: "The import stopped",
  cancelled: "Import cancelled",
};

const LABEL: Record<ImportPhase, string> = {
  digest: "Check",
  unzip: "Unpack",
  scan: "Scan",
  attachments: "Attachments",
  diff: "Compare",
  stage: "Write",
  derive: "Rebuild",
  facts: "Facts",
  review: "Review",
  publish: "Publish",
  done: "Done",
  failed: "Stopped",
  cancelled: "Cancelled",
};

/** Where each phase sits on the 0..1 line of the whole import. Scanning is most of the work. */
const SPAN: Record<ImportPhase, readonly [number, number]> = {
  digest: [0, 0.05],
  unzip: [0.05, 0.1],
  scan: [0.1, 0.7],
  attachments: [0.7, 0.74],
  diff: [0.74, 0.86],
  stage: [0.86, 0.93],
  derive: [0.93, 0.98],
  facts: [0.98, 0.99],
  review: [0.99, 0.99],
  publish: [0.99, 1],
  done: [1, 1],
  failed: [0, 0],
  cancelled: [0, 0],
};

/** Phases whose `bytesRead` measures how far through the phase the import is. */
const BYTE_PHASES: ReadonlySet<ImportPhase> = new Set<ImportPhase>(["digest", "unzip", "scan"]);

export function phaseIndex(phase: ImportPhase): number {
  return PHASES.indexOf(phase);
}

/** A plain sentence for a phase: "Comparing with your last export". */
export function phaseSentence(phase: ImportPhase): string {
  return SENTENCE[phase];
}

/** One word for the rail and the pill: "Compare". */
export function phaseLabel(phase: ImportPhase): string {
  return LABEL[phase];
}

/** The real step when the importer names one, else the sentence for the phase. */
export function stepSentence(progress: Pick<ImportProgress, "phase" | "message"> | null): string {
  if (!progress) return "Starting the import";
  const own = progress.message?.trim();
  return own ? own : SENTENCE[progress.phase];
}

export type RailStatus = "done" | "current" | "todo";

export interface RailStep {
  phase: ImportPhase;
  label: string;
  status: RailStatus;
}

/** The rail for a phase. While waiting for review everything up to `facts` is done and `publish` is still to do. */
export function railSteps(phase: ImportPhase | null): RailStep[] {
  const at = phase === null ? -1 : phaseIndex(phase);
  return RAIL_PHASES.map((p) => {
    const i = phaseIndex(p);
    let status: RailStatus = "todo";
    if (phase === "done") status = "done";
    else if (phase === "failed" || phase === "cancelled" || phase === null) status = "todo";
    else if (i < at) status = "done";
    else if (i === at) status = "current";
    return { phase: p, label: LABEL[p], status };
  });
}

/** "Step 3 of 9", or null outside the working phases. */
export function railPosition(phase: ImportPhase | null): { step: number; of: number } | null {
  if (phase === null) return null;
  const i = RAIL_PHASES.indexOf(phase);
  if (i >= 0) return { step: i + 1, of: RAIL_PHASES.length };
  if (phase === "review") return { step: RAIL_PHASES.length - 1, of: RAIL_PHASES.length };
  return null;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Bytes read as a fraction of the total, or null when the total is not known. */
export function bytesFraction(progress: Pick<ImportProgress, "bytesRead" | "bytesTotal">): number | null {
  const total = progress.bytesTotal;
  if (total == null || !(total > 0) || !Number.isFinite(progress.bytesRead)) return null;
  return clamp01(progress.bytesRead / total);
}

/** How far the whole import is, 0..1, from the phase and (in the reading phases) the bytes read. */
export function overallFraction(progress: Pick<ImportProgress, "phase" | "bytesRead" | "bytesTotal"> | null): number {
  if (!progress) return 0;
  const [a, b] = SPAN[progress.phase];
  const within = BYTE_PHASES.has(progress.phase) ? (bytesFraction(progress) ?? 0) : 0;
  return clamp01(a + (b - a) * within);
}

/**
 * How much of the particle budget should be on screen: nothing before the scan, the bytes
 * fraction during it (or a curve over the record count when the total is unknown), all of it
 * afterwards.
 */
export function particleFraction(progress: Pick<ImportProgress, "phase" | "bytesRead" | "bytesTotal" | "records">): number {
  const at = phaseIndex(progress.phase);
  const scan = phaseIndex("scan");
  if (progress.phase === "failed" || progress.phase === "cancelled") return 0;
  if (at < scan) return 0;
  if (at > scan) return 1;
  const f = bytesFraction(progress);
  if (f !== null) return f;
  return clamp01(1 - Math.exp(-Math.max(0, progress.records) / 1_500_000));
}

// ───────────────────────────────────────────────────────────── throughput and time remaining

/**
 * Seconds until `bytesTotal` is reached at `bytesPerSecond`. Null when the total is unknown
 * or nothing is moving, so the screen can say "estimating" instead of inventing a number.
 */
export function estimateRemainingSeconds(bytesRead: number, bytesTotal: number | null, bytesPerSecond: number | null): number | null {
  if (bytesTotal == null || !(bytesTotal > 0)) return null;
  if (!Number.isFinite(bytesRead) || bytesRead < 0) return null;
  if (bytesRead >= bytesTotal) return 0;
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return null;
  return (bytesTotal - bytesRead) / bytesPerSecond;
}

/** "About 5 s", "About 2 min 05 s", "Less than a second", or "Estimating" for null. */
export function remainingLabel(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "Estimating";
  if (seconds < 1) return "Less than a second";
  if (seconds < 10) return `About ${formatInt(Math.round(seconds))} s`;
  const rounded = seconds < 60 ? Math.round(seconds) : Math.round(seconds / 5) * 5;
  return `About ${formatSeconds(rounded)}`;
}

export interface ThroughputOptions {
  /** A point is added to the series at most this often. */
  binMs?: number;
  /** The recent rate is measured over this much of the import. */
  windowMs?: number;
  /** Points kept for the sparkline. */
  keep?: number;
}

/**
 * Turns successive progress events into megabytes per second: a short series for the
 * sparkline and a recent rate for the time remaining. Time is the importer's own
 * `elapsedMs`, so the same events always give the same numbers.
 */
export class Throughput {
  private readonly binMs: number;
  private readonly windowMs: number;
  private readonly keep: number;
  private samples: { t: number; bytes: number }[] = [];
  private bin: { t: number; bytes: number } | null = null;
  private rates: number[] = [];
  private reported: number | null = null;

  constructor(opts: ThroughputOptions = {}) {
    this.binMs = opts.binMs ?? 200;
    this.windowMs = opts.windowMs ?? 3000;
    this.keep = opts.keep ?? 48;
  }

  reset(): void {
    this.samples = [];
    this.bin = null;
    this.rates = [];
    this.reported = null;
  }

  push(elapsedMs: number, bytesRead: number, reportedMbPerSecond?: number): void {
    if (!Number.isFinite(elapsedMs) || !Number.isFinite(bytesRead)) return;
    const last = this.samples[this.samples.length - 1];
    if (last && elapsedMs < last.t) this.reset(); // a new import
    else if (last && bytesRead < last.bytes) {
      // The byte counter started again (a new reading phase): keep the series, restart the baseline.
      this.samples = [];
      this.bin = null;
    }
    if (reportedMbPerSecond != null && Number.isFinite(reportedMbPerSecond) && reportedMbPerSecond >= 0) {
      this.reported = reportedMbPerSecond;
    }
    this.samples.push({ t: elapsedMs, bytes: bytesRead });
    while (this.samples.length > 2 && elapsedMs - this.samples[0]!.t > this.windowMs) this.samples.shift();
    if (!this.bin) {
      this.bin = { t: elapsedMs, bytes: bytesRead };
      return;
    }
    const dt = elapsedMs - this.bin.t;
    if (dt >= this.binMs) {
      this.rates.push((bytesRead - this.bin.bytes) / MB / (dt / 1000));
      if (this.rates.length > this.keep) this.rates.shift();
      this.bin = { t: elapsedMs, bytes: bytesRead };
    }
  }

  /** Megabytes per second, oldest first. */
  get series(): readonly number[] {
    return this.rates;
  }

  /** Bytes per second over the recent window; the importer's own figure until two events have arrived. */
  get bytesPerSecond(): number | null {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (first && last && last.t - first.t >= 250) return ((last.bytes - first.bytes) / (last.t - first.t)) * 1000;
    return this.reported === null ? null : this.reported * MB;
  }

  get mbPerSecond(): number | null {
    const b = this.bytesPerSecond;
    return b === null ? null : b / MB;
  }
}

// ───────────────────────────────────────────────────────────── particles

/** Data particles on screen when an import has been fully scanned. */
export const PARTICLE_BUDGET = 20_000;

/** How many particles to show for this progress: the budget times the fraction, never more than one per record. */
export function particleTarget(progress: Pick<ImportProgress, "phase" | "bytesRead" | "bytesTotal" | "records">, budget = PARTICLE_BUDGET): number {
  const byFraction = Math.round(budget * particleFraction(progress));
  return Math.max(0, Math.min(byFraction, Math.floor(Math.max(0, progress.records))));
}

/**
 * Shares `budget` particles between families in proportion to their record counts.
 *
 * The result always sums to `budget` (when any count is positive), every family with records
 * gets at least one particle while the budget allows, and the answer does not depend on the
 * order of the keys: remainders go to the largest fractions, ties to the larger count and
 * then to the name.
 */
export function allocateParticles(counts: Readonly<Record<string, number>>, budget: number): Record<string, number> {
  const out: Record<string, number> = {};
  const keys = Object.keys(counts)
    .filter((k) => Number.isFinite(counts[k]) && counts[k]! > 0)
    .sort();
  const whole = Math.floor(budget);
  if (keys.length === 0 || !(whole > 0)) return out;
  let total = 0;
  for (const k of keys) total += counts[k]!;

  // With fewer particles than families, the largest families get one each.
  if (whole < keys.length) {
    const ranked = [...keys].sort((a, b) => counts[b]! - counts[a]! || (a < b ? -1 : 1));
    for (const k of keys) out[k] = 0;
    for (let i = 0; i < whole; i++) out[ranked[i]!] = 1;
    return out;
  }

  const spare = whole - keys.length; // after one each
  const parts = keys.map((k) => {
    const exact = (counts[k]! / total) * spare;
    const floor = Math.floor(exact);
    return { k, floor, frac: exact - floor, count: counts[k]! };
  });
  let given = 0;
  for (const p of parts) {
    out[p.k] = 1 + p.floor;
    given += p.floor;
  }
  const byRemainder = [...parts].sort((a, b) => b.frac - a.frac || b.count - a.count || (a.k < b.k ? -1 : 1));
  for (let i = 0; i < spare - given; i++) out[byRemainder[i % byRemainder.length]!.k]! += 1;
  return out;
}

/** Records one particle stands for, rounded to two significant figures: 55, 1,200, 10,000. */
export function recordsPerParticle(records: number, particles: number): number | null {
  if (!(particles > 0) || !(records > 0)) return null;
  const raw = records / particles;
  if (raw <= 1) return 1;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(raw)) - 1);
  return Math.round(raw / mag) * mag;
}

export interface RingSpec {
  /** Radius of the ring's centre line, in ring units (the outermost edge is `outer`). */
  radius: number;
  /** Standard deviation of the particles about the centre line. */
  width: number;
}

/**
 * One ring per family, inner to outer in the order given. A family with a larger share of
 * the records gets a wider band; bands never overlap and the set stays centred between
 * `inner` and `outer` when there are only a few.
 */
export function ringLayout(shares: readonly number[], inner = 0.42, outer = 1): RingSpec[] {
  const n = shares.length;
  if (n === 0) return [];
  const extent = outer - inner;
  const weights = shares.map((s) => 1 + 2.4 * Math.sqrt(clamp01(Number.isFinite(s) ? s : 0)));
  let sum = 0;
  for (const w of weights) sum += w;
  const maxBand = 0.17;
  const bands = weights.map((w) => Math.min(maxBand, (extent * w) / sum));
  let used = 0;
  for (const b of bands) used += b;
  let at = inner + (extent - used) / 2;
  return bands.map((band) => {
    const spec = { radius: at + band / 2, width: band * 0.2 };
    at += band;
    return spec;
  });
}

// ───────────────────────────────────────────────────────────── families

const FAMILY_LABEL: Record<string, string> = {
  activity: "Activity",
  heart: "Heart",
  sleep: "Sleep",
  breathing: "Breathing",
  body: "Body",
  mobility: "Mobility",
  environment: "Environment",
  nutrition: "Nutrition",
  mind: "Mind",
  reproductive: "Cycle",
  workouts: "Workouts",
  logs: "Logs",
  other: "Other",
};

/** A family id as people read it. An id the contract does not list is shown as it came (as text). */
export function familyLabel(id: string): string {
  return Object.prototype.hasOwnProperty.call(FAMILY_LABEL, id) ? FAMILY_LABEL[id]! : id;
}

export interface FamilyCount {
  id: string;
  count: number;
  /** Share of all records counted so far, 0..1. */
  share: number;
}

/** The families with the most records, largest first; ties go to the name. */
export function topFamilies(counts: Readonly<Record<string, number>> | undefined, n: number): FamilyCount[] {
  if (!counts) return [];
  const rows = Object.keys(counts)
    .filter((k) => Number.isFinite(counts[k]) && counts[k]! > 0)
    .map((k) => ({ id: k, count: counts[k]! }));
  let total = 0;
  for (const r of rows) total += r.count;
  rows.sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1));
  return rows.slice(0, Math.max(0, n)).map((r) => ({ ...r, share: total > 0 ? r.count / total : 0 }));
}

// ───────────────────────────────────────────────────────────── receipt

export interface ReceiptCounts {
  /** Records in each class of change, summed over the receipt's change groups. */
  byClass: Record<ChangeClass, number>;
  /** Distinct Apple types that were not known before. */
  unknownTypes: number;
  malformedSkipped: number;
  /** Change groups still waiting for a decision. */
  needsReview: number;
  recordsScanned: number;
}

export function receiptCounts(receipt: Pick<ImportReceipt, "changes" | "malformedSkipped" | "recordsScanned">): ReceiptCounts {
  const byClass: Record<ChangeClass, number> = { new: 0, late_addition: 0, revision: 0, possible_removal: 0, unknown_type: 0, unit_change: 0, source_rename: 0 };
  const unknown = new Set<string>();
  let needsReview = 0;
  for (const g of receipt.changes) {
    const n = Number.isFinite(g.count) && g.count > 0 ? g.count : 0;
    if (Object.prototype.hasOwnProperty.call(byClass, g.cls)) byClass[g.cls] += n;
    if (g.cls === "unknown_type") unknown.add(g.type);
    if (g.ambiguous && g.decision === undefined) needsReview++;
  }
  return {
    byClass,
    unknownTypes: unknown.size,
    malformedSkipped: Math.max(0, receipt.malformedSkipped || 0),
    needsReview,
    recordsScanned: Math.max(0, receipt.recordsScanned || 0),
  };
}

/** "3 differences need your review", "1 difference needs your review". */
export function reviewHeadline(needsReview: number): string {
  if (!(needsReview > 0)) return "This import is waiting for your review";
  return needsReview === 1 ? "1 difference needs your review" : `${formatInt(needsReview)} differences need your review`;
}

export const IDENTICAL_HEADLINE = "Nothing changed: this archive is identical to your last import";

export interface StopCopy {
  title: string;
  /** Sentences shown in order. Reasons come from the importer and are rendered as text. */
  lines: string[];
  next: string;
}

function withoutFullStop(s: string): string {
  return s.trim().replace(/[.\s]+$/u, "");
}

/** What to say when an import was refused, failed or was cancelled: what happened, that the data is safe, what to do next. */
export function stopCopy(kind: "failed" | "cancelled", receipt: Pick<ImportReceipt, "outcome" | "refusalReasons"> | null): StopCopy {
  if (kind === "cancelled") {
    return {
      title: "Import cancelled",
      lines: ["Nothing was published. Your data is unchanged."],
      next: "Import the same file again whenever you like.",
    };
  }
  const reasons = (receipt?.refusalReasons ?? []).map(withoutFullStop).filter((r) => r.length > 0);
  const refused = receipt?.outcome === "refused_incomplete";
  const lines: string[] = [];
  if (refused) {
    if (reasons.length === 1) lines.push(`${reasons[0]}, so it was refused.`);
    else if (reasons.length > 1) for (const r of reasons) lines.push(`${r}.`);
    else lines.push("The export was incomplete, so it was refused.");
  } else if (reasons.length > 0) {
    for (const r of reasons) lines.push(`${r}.`);
  } else {
    lines.push("The import stopped before it finished.");
  }
  lines.push("Your data is unchanged.");
  return {
    title: refused ? "This export was refused" : "The import did not finish",
    lines,
    next: refused ? "Export again from your iPhone and retry." : "Try again. If it stops in the same place, export again from your iPhone.",
  };
}
