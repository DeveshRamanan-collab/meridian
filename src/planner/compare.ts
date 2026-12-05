/**
 * Side by side (PLAN.md 10.5, A52): the usual week and up to two alternatives in columns, under
 * one shared set of rules. Pinned blocks (by default the first plan's locked blocks, plus every
 * block under a "keep" rule) are placed exactly as the first plan that has them in every column,
 * so a locked class is identical in all three and a column can only differ where you changed it.
 * A plan that had a pinned block elsewhere or not at all says so; nothing is put back silently.
 *
 * Pure: every number is the planner's exact arithmetic (`planArithmetic`), each later column
 * measured against the first. History and forecast stay per plan (`history`, `forecast`).
 */
import type { BlockKind, IsoWeek, PlanBlock, PlanCompareColumn, PlanCompareInput, PlanComparison, PlanConstraint, PlanPinChange } from "../contracts";
import { BLOCK_KINDS, blockName, breakdown, checkBlocks, checkConstraints, planArithmetic, span } from "./arithmetic";
import { mondayOf, planChange, planDuration } from "./time";

export const MAX_COMPARED = 3;

export interface CompareQuery {
  week: IsoWeek;
  zone: string;
  plans: PlanCompareInput[];
  constraints?: PlanConstraint[];
  pinned?: string[];
}

const KIND_WORD: Record<BlockKind, string> = {
  sleep: "sleep opportunity",
  class: "classes",
  shift: "shifts",
  study: "study",
  meal: "meals",
  workout: "workouts",
  commute: "commuting",
  commitment: "commitments",
  free: "free-time blocks",
};

/** The same block in time: kind, start, end and both buffers. */
function sameTime(a: PlanBlock, b: PlanBlock): boolean {
  return a.kind === b.kind && a.start === b.start && a.end === b.end && (a.bufferBefore ?? 0) === (b.bufferBefore ?? 0) && (a.bufferAfter ?? 0) === (b.bufferAfter ?? 0);
}

const quoted = (title: string) => `“${title}”`;

function checkPlans(plans: unknown): string | null {
  if (!Array.isArray(plans) || plans.length < 2 || plans.length > MAX_COMPARED) return `Compare two or three plans: the first and up to two alternatives.`;
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i] as PlanCompareInput;
    if (!p || typeof p !== "object") return `Plan ${i + 1} is not an object.`;
    if (typeof p.title !== "string" || !p.title.trim() || p.title.length > 80) return `Plan ${i + 1}'s title must be text of 1 to 80 characters.`;
    if (p.scenarioId !== undefined && typeof p.scenarioId !== "string") return `Plan ${i + 1}'s scenario id must be text.`;
    const problem = checkBlocks(p.blocks);
    if (problem) return `Plan ${i + 1}: ${problem}`;
  }
  return null;
}

/** The blocks to pin, each as the first plan that has it, in time order. */
function pinnedOf(plans: PlanCompareInput[], constraints: PlanConstraint[], pinned: string[] | undefined): PlanBlock[] {
  const kept = constraints.flatMap((c) => (c.type === "keep" ? [c.blockId] : []));
  const ids = [...new Set([...(pinned ?? plans[0]!.blocks.filter((b) => b.locked).map((b) => b.id)), ...kept])];
  const out: PlanBlock[] = [];
  for (const id of ids) {
    const block = plans.map((p) => p.blocks.find((b) => b.id === id)).find((b) => b !== undefined);
    if (block) out.push(block);
    // a kept id no plan has is reported by each column's arithmetic as a broken rule
    else if (pinned?.includes(id)) throw new Error(`No plan has a block with the id ${id} to pin.`);
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : 1));
}

/** A plan with every pinned block in place, and what had to be put back. */
function withPins(p: PlanCompareInput, n: number, pins: PlanBlock[], owners: Map<string, string>): { blocks: PlanBlock[]; restored: PlanPinChange[] } {
  const blocks = [...p.blocks];
  const restored: PlanPinChange[] = [];
  const pinIds = new Set(pins.map((b) => b.id));
  const where = (pin: PlanBlock) => `${blockName(pin)} at ${span(pin)}, as ${owners.get(pin.id)} has it`;
  for (const pin of pins) {
    const i = blocks.findIndex((b) => b.id === pin.id);
    if (i >= 0) {
      const own = blocks[i]!;
      if (own.kind !== pin.kind) throw new Error(`Plan ${n} uses the id ${pin.id} for a different kind of block than the pinned one.`);
      if (!sameTime(own, pin)) {
        const was = own.end - own.start === pin.end - pin.start && (own.bufferBefore ?? 0) === (pin.bufferBefore ?? 0) && (own.bufferAfter ?? 0) === (pin.bufferAfter ?? 0) ? "moved" : "changed";
        restored.push({ id: pin.id, was, from: own, text: `${quoted(p.title)} had ${blockName(own)} at ${span(own)}; it is compared with ${where(pin)}.` });
      }
      blocks[i] = pin;
      continue;
    }
    // the same block under another id (a calendar's and the usual week's class) is not a second one
    const twin = blocks.findIndex((b) => !pinIds.has(b.id) && sameTime(b, pin));
    if (twin >= 0) {
      blocks[twin] = pin;
      continue;
    }
    restored.push({ id: pin.id, was: "missing", from: null, text: `${quoted(p.title)} had no ${blockName(pin)} at ${span(pin)}; it is compared with ${where(pin)}.` });
    blocks.push(pin);
  }
  return { blocks: blocks.sort((a, b) => a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : 1)), restored };
}

/** Side by side. Throws a plain `Error` naming the first problem with the input. */
export function comparePlans(q: CompareQuery): PlanComparison {
  const monday = mondayOf(q.week);
  if (monday === null) throw new Error(`"${String(q.week)}" is not an ISO week like 2026-W49.`);
  const problem = checkPlans(q.plans) ?? checkConstraints(q.constraints ?? []);
  if (problem) throw new Error(problem);
  if (q.pinned !== undefined && (!Array.isArray(q.pinned) || q.pinned.length > 400 || q.pinned.some((id) => typeof id !== "string"))) throw new Error("Pinned must be a list of at most 400 block ids.");
  const constraints = q.constraints ?? [];
  const pins = pinnedOf(q.plans, constraints, q.pinned);
  const owners = new Map(pins.map((pin) => [pin.id, quoted(q.plans.find((p) => p.blocks.some((b) => b.id === pin.id))!.title)]));

  const placed = q.plans.map((p, i) => withPins(p, i + 1, pins, owners));
  const firstBlocks = placed[0]!.blocks;
  const columns: PlanCompareColumn[] = q.plans.map((p, i) => {
    const { blocks, restored } = placed[i]!;
    const arithmetic = planArithmetic({ week: q.week, zone: q.zone, blocks, base: i === 0 ? undefined : firstBlocks, constraints });
    return { title: p.title, scenarioId: p.scenarioId ?? null, blocks, restored, arithmetic, totalsChange: null, lines: [] };
  });

  const first = columns[0]!;
  for (const c of columns.slice(1)) {
    const a = c.arithmetic;
    c.totalsChange = Object.fromEntries(BLOCK_KINDS.map((k) => [k, a.totals[k] - first.arithmetic.totals[k]])) as Record<BlockKind, number>;
    const parts = [`sleep opportunity ${planChange(a.sleepOpportunityMin - first.arithmetic.sleepOpportunityMin)}${breakdown(monday, a.nights)}`, `free time ${planChange(a.freeMin - first.arithmetic.freeMin)}`];
    for (const k of BLOCK_KINDS) if (k !== "sleep" && k !== "free" && c.totalsChange[k] !== 0) parts.push(`${KIND_WORD[k]} ${planChange(c.totalsChange[k])}`);
    c.lines.push(`Against ${quoted(first.title)}: ${parts.join(", ")}.`);
  }

  const lines: string[] = [];
  for (const c of columns) {
    const n = c.arithmetic.conflicts.length;
    const v = c.arithmetic.violations.length;
    if (n || v) lines.push(`${quoted(c.title)} has ${count(n, "conflict")}${v ? ` and breaks ${count(v, "rule")}` : ""}.`);
  }
  for (const c of columns) for (const r of c.restored) lines.push(r.text);
  lines.push(best(columns, (c) => c.arithmetic.sleepOpportunityMin, "sleep opportunity"));
  lines.push(best(columns, (c) => c.arithmetic.freeMin, "free time"));
  if (pins.length) lines.push(`${count(pins.length, "pinned block")} ${pins.length === 1 ? "is" : "are"} the same in every plan.`);

  return {
    week: q.week,
    zone: q.zone,
    pinned: pins,
    constraints,
    columns,
    scale: {
      inBedMaxMin: Math.max(0, ...columns.flatMap((c) => c.arithmetic.nights.map((x) => x.inBedMin))),
      freeMaxMin: Math.max(0, ...columns.flatMap((c) => c.arithmetic.days.map((d) => d.freeMin))),
    },
    blocked: columns.some((c) => c.arithmetic.blocked),
    lines,
  };
}

function count(n: number, word: string): string {
  return `${n === 0 ? "no" : n} ${word}${n === 1 ? "" : "s"}`;
}

/** "Most sleep opportunity: “Earlier nights” (51 h 00 min)." or the same in every plan. */
function best(columns: PlanCompareColumn[], of: (c: PlanCompareColumn) => number, what: string): string {
  const values = columns.map(of);
  const top = Math.max(...values);
  if (values.every((v) => v === top)) return `${what[0]!.toUpperCase()}${what.slice(1)} is the same in every plan: ${planDuration(top)}.`;
  const leaders = columns.filter((_, i) => values[i] === top).map((c) => quoted(c.title));
  return `Most ${what}: ${leaders.join(" and ")} (${planDuration(top)}).`;
}
