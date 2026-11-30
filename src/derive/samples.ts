/**
 * Compact, sorted samples per metric: the input every derive step reads.
 *
 * A stored bucket holds every field of a record. Derive needs five: start, end, value in the
 * metric's canonical unit, source index and, for category types, the category value. Collecting
 * those into typed arrays per metric costs about 30 bytes a record, so a whole export's samples
 * fit in memory at once while the bucket tables are released one by one.
 */

import type { MetricId } from "../contracts/types";
import type { RecordTable } from "../ingest/model";
import { metricFor, type MetricDef } from "./catalog";
import { deviceModel, typeHint, type SourceCollector, type TypeHint } from "./sources";
import { converter } from "./units";
import type { ZoneObservation } from "./clock";

/** One metric's samples, sorted by start, then end, then source. */
export interface Samples {
  def: MetricDef;
  n: number;
  t0: Float64Array;
  t1: Float64Array;
  /** Canonical value; for category metrics, 1. */
  v: Float64Array;
  src: Uint16Array;
  /** Category value as an index into `values` (category and interval metrics only). */
  cat: Uint16Array;
  values: string[];
}

export class SampleBuilder {
  n = 0;
  private cap = 256;
  t0 = new Float64Array(this.cap);
  t1 = new Float64Array(this.cap);
  v = new Float64Array(this.cap);
  src = new Uint16Array(this.cap);
  cat = new Uint16Array(this.cap);
  readonly values: string[] = [];
  private readonly valueIndex = new Map<string, number>();

  constructor(readonly def: MetricDef) {}

  catIndex(value: string): number {
    let k = this.valueIndex.get(value);
    if (k === undefined) {
      k = this.values.length;
      this.values.push(value);
      this.valueIndex.set(value, k);
    }
    return k;
  }

  push(t0: number, t1: number, v: number, src: number, cat = 0): void {
    if (this.n === this.cap) this.grow();
    const i = this.n++;
    this.t0[i] = t0;
    this.t1[i] = t1;
    this.v[i] = v;
    this.src[i] = src;
    this.cat[i] = cat;
  }

  private grow(): void {
    const c = this.cap * 2;
    const f = (a: Float64Array) => {
      const b = new Float64Array(c);
      b.set(a);
      return b;
    };
    const u = (a: Uint16Array) => {
      const b = new Uint16Array(c);
      b.set(a);
      return b;
    };
    this.t0 = f(this.t0);
    this.t1 = f(this.t1);
    this.v = f(this.v);
    this.src = u(this.src);
    this.cat = u(this.cat);
    this.cap = c;
  }

  /** Sorts and trims into a `Samples`. File order is not chronological (NOTES.md E5). */
  finish(): Samples {
    const n = this.n;
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    const { t0, t1, src } = this;
    order.sort((a, b) => t0[a]! - t0[b]! || t1[a]! - t1[b]! || src[a]! - src[b]!);
    const out: Samples = {
      def: this.def,
      n,
      t0: new Float64Array(n),
      t1: new Float64Array(n),
      v: new Float64Array(n),
      src: new Uint16Array(n),
      cat: new Uint16Array(n),
      values: this.values,
    };
    for (let k = 0; k < n; k++) {
      const i = order[k]!;
      out.t0[k] = t0[i]!;
      out.t1[k] = t1[i]!;
      out.v[k] = this.v[i]!;
      out.src[k] = src[i]!;
      out.cat[k] = this.cat[i]!;
    }
    return out;
  }
}

/** Why a record was not used, counted per metric for the receipt and the inspector. */
export interface SkipCounts {
  textValue: number;
  unknownUnit: number;
  badTimes: number;
}

interface TypeUnit {
  builder: SampleBuilder;
  convert: ((v: number) => number) | null;
  category: boolean;
  hint: TypeHint;
}

/** Collects samples from record tables into per-metric builders. */
export class SampleCollector {
  readonly builders = new Map<MetricId, SampleBuilder>();
  readonly skipped = new Map<MetricId, SkipCounts>();
  /** Where the user was, from `HKTimeZone` metadata (sleep, workouts and a few other types). */
  readonly zones: ZoneObservation[] = [];
  records = 0;

  constructor(private readonly sources: SourceCollector) {}

  private skip(id: MetricId): SkipCounts {
    let s = this.skipped.get(id);
    if (!s) this.skipped.set(id, (s = { textValue: 0, unknownUnit: 0, badTimes: 0 }));
    return s;
  }

  /** Adds every row of `t`. String ids are local to the table, so caches are too. */
  addTable(t: RecordTable): void {
    const strings = t.strings;
    const byTypeUnit = new Map<number, TypeUnit>();
    const srcIndex = new Map<number, number>();
    const models = new Map<number, string | null>();
    const zoneOfMeta = new Map<number, string | null>();
    const tzKey = strings.find("HKTimeZone");
    for (let i = 0; i < t.n; i++) {
      const typeId = t.type[i]!;
      const unitId = t.unit[i]!;
      const key = typeId * 0x4000000 + unitId;
      let tu = byTypeUnit.get(key);
      if (!tu) {
        const type = strings.get(typeId);
        const unit = strings.get(unitId);
        const def = metricFor(type, unit);
        let builder = this.builders.get(def.id);
        if (!builder) this.builders.set(def.id, (builder = new SampleBuilder(def)));
        const category = def.kind === "category" || def.kind === "interval";
        tu = { builder, convert: category ? null : converter(unit, def.unit), category, hint: typeHint(type) };
        byTypeUnit.set(key, tu);
      }
      const sid = t.source[i]!;
      let si = srcIndex.get(sid);
      if (si === undefined) srcIndex.set(sid, (si = this.sources.indexOf(strings.get(sid))));
      const did = t.device[i]!;
      let model = models.get(did);
      if (model === undefined) models.set(did, (model = did === 0 ? null : deviceModel(strings.get(did))));
      const start = t.start[i]!;
      const end = t.end[i]!;
      this.records++;
      this.sources.note(si, model, tu.hint, start, end);
      const meta = t.meta[i]!;
      if (meta !== 0 && tzKey !== 0) {
        let zone = zoneOfMeta.get(meta);
        if (zone === undefined) {
          const v = t.metaSets.valueOf(meta, tzKey);
          zoneOfMeta.set(meta, (zone = v === undefined || v === 0 ? null : strings.get(v)));
        }
        if (zone && start === start && end === end) this.zones.push({ start, end, zone });
      }
      if (!(start === start) || !(end === end) || end < start) {
        this.skip(tu.builder.def.id).badTimes++;
        continue;
      }
      const b = tu.builder;
      if (tu.category) {
        const vs = t.vstr[i]!;
        const text = vs !== 0 ? strings.get(vs) : String(t.vnum[i]!);
        b.push(start, end, 1, si, b.catIndex(text));
        continue;
      }
      const raw = t.vnum[i]!;
      if (!(raw === raw)) {
        this.skip(b.def.id).textValue++;
        continue;
      }
      if (!tu.convert) {
        this.skip(b.def.id).unknownUnit++;
        continue;
      }
      b.push(start, end, tu.convert(raw), si);
    }
  }

  /** Sorted samples per metric. */
  finish(): Map<MetricId, Samples> {
    const out = new Map<MetricId, Samples>();
    for (const [id, b] of this.builders) out.set(id, b.finish());
    return out;
  }
}
