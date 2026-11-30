/**
 * The source registry and default priority (PLAN.md 16.7, A83; NOTES.md D1).
 *
 * A source is one `sourceName` as exported. Health's own Data Sources screen orders sources the
 * same way, and the real export shows why a (source, device) pair is the wrong key: the watch
 * writes most types with a `device` attribute but sleep, stand time and resting heart rate
 * without one, so pairing by device would split one watch into two competing sources.
 *
 * Each source's category comes from the device model most of its records name (`model:Watch`,
 * `model:iPhone`), then from the types it writes (a source writing only weight is a scale, one
 * writing blood pressure is a cuff), and otherwise it is an app. The default priority puts
 * watches first, then phones, then scales and cuffs, then apps, then everything else (fitness
 * machines, headphones); ties go to the source with more records. A user's saved order
 * (`Settings.sourcePriority`) comes first and the rest follow the default.
 */

import type { SourceId, SourceInfo } from "../contracts/types";
import { hashString32 } from "../util/hash";

export type SourceCategory = SourceInfo["category"];

const CATEGORY_ORDER: Record<SourceCategory, number> = { watch: 0, phone: 1, scale: 2, cuff: 2, app: 3, other: 4 };

const SCALE_TYPES = /BodyMass$|BodyFatPercentage$|LeanBodyMass$|BodyMassIndex$/;
const CUFF_TYPES = /BloodPressure(Systolic|Diastolic)?$/;

interface Acc {
  name: string;
  records: number;
  first: number;
  last: number;
  models: Map<string, number>;
  withDevice: number;
  scaleRecords: number;
  cuffRecords: number;
}

/** A source as the derive pipeline sees it: contract fields plus its index and device models. */
export interface SourceEntry extends SourceInfo {
  /** Position in `SourceRegistry.list`; sample arrays store this. */
  index: number;
  /** Device models seen, most common first ("Watch", "iPhone", …), never the device's name. */
  models: string[];
}

/** The device model inside Apple's device text: `model:Watch` → "Watch". */
export function deviceModel(device: string): string {
  const m = /(?:^|[,<\s])model:([^,>]*)/.exec(device);
  return m ? m[1]!.trim() : "";
}

/** The hardware identifier inside Apple's device text: `hardware:Watch7,8` → "Watch7,8". */
export function deviceHardware(device: string): string {
  const m = /hardware:([^,>]*(?:,\d+)?)/.exec(device);
  return m ? m[1]!.trim() : "";
}

/** What a record's type says about its source's category. */
export const TypeHint = { None: 0, Scale: 1, Cuff: 2 } as const;
export type TypeHint = (typeof TypeHint)[keyof typeof TypeHint];

export function typeHint(appleType: string): TypeHint {
  return SCALE_TYPES.test(appleType) ? TypeHint.Scale : CUFF_TYPES.test(appleType) ? TypeHint.Cuff : TypeHint.None;
}

/** Gathers every source while samples are collected, then freezes into a registry. */
export class SourceCollector {
  private readonly accs: Acc[] = [];
  private readonly index = new Map<string, number>();

  /** The collector's index for `name`; stable for the life of the collector. */
  indexOf(name: string): number {
    let i = this.index.get(name);
    if (i === undefined) {
      i = this.accs.length;
      this.index.set(name, i);
      this.accs.push({ name, records: 0, first: Infinity, last: -Infinity, models: new Map(), withDevice: 0, scaleRecords: 0, cuffRecords: 0 });
    }
    return i;
  }

  /**
   * Counts one record for source `i`. `model` is the device model from the record's device
   * text ("" when the record has a device without a model), or null when it has no device.
   */
  note(i: number, model: string | null, hint: TypeHint, start: number, end: number): void {
    const a = this.accs[i]!;
    a.records++;
    if (start < a.first) a.first = start;
    if (end > a.last) a.last = end;
    if (model !== null) {
      a.withDevice++;
      if (model) a.models.set(model, (a.models.get(model) ?? 0) + 1);
    }
    if (hint === TypeHint.Scale) a.scaleRecords++;
    else if (hint === TypeHint.Cuff) a.cuffRecords++;
  }

  /** Freezes the sources into a registry with ids, categories, labels and priorities. */
  freeze(savedPriority: readonly SourceId[] = []): SourceRegistry {
    const entries: SourceEntry[] = this.accs.map((a, index) => {
      const name = a.name;
      const models = [...a.models].sort((x, y) => y[1] - x[1]).map(([m]) => m);
      return {
        id: sourceIdFor(name),
        label: name,
        category: categorise(a, models),
        name,
        device: models[0],
        priority: 0,
        first: a.first === Infinity ? 0 : a.first,
        last: a.last === -Infinity ? 0 : a.last,
        recordCount: a.records,
        index,
        models,
      };
    });
    uniqueIds(entries);
    labelEntries(entries);
    const saved = new Map(savedPriority.map((id, k) => [id, k]));
    const ranked = [...entries].sort((x, y) => {
      const sx = saved.get(x.id) ?? Infinity;
      const sy = saved.get(y.id) ?? Infinity;
      if (sx !== sy) return sx - sy;
      const cx = CATEGORY_ORDER[x.category];
      const cy = CATEGORY_ORDER[y.category];
      if (cx !== cy) return cx - cy;
      if (x.recordCount !== y.recordCount) return y.recordCount - x.recordCount;
      return x.name < y.name ? -1 : x.name > y.name ? 1 : 0;
    });
    ranked.forEach((e, k) => (e.priority = k));
    return new SourceRegistry(entries);
  }
}

function categorise(a: Acc, models: string[]): SourceCategory {
  const top = models[0] ?? "";
  if (/^Watch/i.test(top)) return "watch";
  if (/^iPhone/i.test(top)) return "phone";
  if (a.records > 0 && a.scaleRecords / a.records > 0.8) return "scale";
  if (a.records > 0 && a.cuffRecords / a.records > 0.5) return "cuff";
  if (a.withDevice === 0) {
    // No device on any record: an app, unless the name says it is the watch or phone itself.
    if (/apple\s*watch/i.test(a.name)) return "watch";
    if (/iphone/i.test(a.name)) return "phone";
    return "app";
  }
  return "other";
}

/** `src:` plus eight hex digits of the source name: stable across imports and settings. */
export function sourceIdFor(name: string): SourceId {
  return `src:${(hashString32(name, 0x5eed) >>> 0).toString(16).padStart(8, "0")}`;
}

function uniqueIds(entries: SourceEntry[]): void {
  const seen = new Map<string, number>();
  for (const e of entries) {
    const n = seen.get(e.id) ?? 0;
    seen.set(e.id, n + 1);
    if (n > 0) e.id = `${e.id}.${n}`;
  }
}

const GENERIC: Partial<Record<SourceCategory, string>> = { watch: "Apple Watch", phone: "iPhone" };

/** "Apple Watch" and "iPhone" for the devices; an app keeps its own name. */
function labelEntries(entries: SourceEntry[]): void {
  for (const cat of ["watch", "phone"] as const) {
    const of = entries.filter((e) => e.category === cat).sort((x, y) => y.recordCount - x.recordCount);
    of.forEach((e, k) => (e.label = of.length === 1 || k === 0 ? GENERIC[cat]! : `${GENERIC[cat]} ${k + 1}`));
  }
}

export class SourceRegistry {
  /** Rank of each source by index: 0 wins. */
  readonly rank: Uint16Array;

  constructor(readonly list: SourceEntry[]) {
    this.rank = new Uint16Array(list.length);
    for (const e of list) this.rank[e.index] = e.priority;
  }

  get size(): number {
    return this.list.length;
  }

  byIndex(i: number): SourceEntry {
    return this.list[i]!;
  }

  byId(id: SourceId): SourceEntry | undefined {
    return this.list.find((e) => e.id === id);
  }

  /** Contract view, highest priority first. */
  infos(): SourceInfo[] {
    return [...this.list]
      .sort((a, b) => a.priority - b.priority)
      .map(({ id, label, category, name, device, priority, first, last, recordCount }) => {
        const info: SourceInfo = { id, label, category, name, priority, first, last, recordCount };
        if (device) info.device = device;
        return info;
      });
  }
}
