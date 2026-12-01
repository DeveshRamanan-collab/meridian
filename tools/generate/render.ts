/**
 * Renders one export of a world: export.xml as a stream of UTF-8 chunks, the files the
 * archive holds beside it, and the ground truth of exactly those bytes.
 *
 * An export at instant T holds every record and element whose existence interval
 * [visFrom, visTo) contains T, in the form it has then: values in the units chosen at T,
 * source names as they are at T, and every date written with the phone's UTC offset at T
 * (NOTES.md E1). Device strings start with a memory address that changes between exports and
 * takes a few values per device inside one (E2).
 */
import { civilFromDays, offsetAt } from "../../src/util/tz";
import { CUMULATIVE, T, TYPES, convert, type Src, type TypeDef } from "./catalog";
import { APPLE_DTD } from "./dtd";
import { Ctx, emitType, type Rec, type Sink } from "./emit";
import { clinicalJson, ecgCsv, ecgEvents, elementsOfDay, gpx, routeFileName, type AV, type El, type TopEl } from "./elements";
import { AppleDates, beatClockAt, escAttr, fmt6, hex8 } from "./format";
import { hash4, purpose, u01 } from "./rng";
import { Reconciler, TruthBuilder, type MalformedPlanted, type SnapInfo } from "./truth";
import { BASE_UNITS, HOME_ZONE, type FileTruth, type LogEntry, type SnapshotSpec, type Truth, type Units } from "./types";
import type { World } from "./world";

const P_ADDR = purpose("device-address");
const P_MAL = purpose("malformed");
const P_LOG = purpose("logs");

const CHUNK_CHARS = 1 << 18;

/** A file of the archive other than export.xml. */
export interface ArchiveFile {
  /** Path below `apple_health_export/`. */
  path: string;
  chunks: () => Iterable<Uint8Array>;
}

/** The export instant of a snapshot. */
export function exportInstant(world: World, spec: SnapshotSpec): number {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(spec.clock);
  if (!m) throw new Error(`generator: snapshot clock "${spec.clock}" is not HH:MM:SS`);
  return world.homeClock(world.startDay + spec.day, +m[1]! + +m[2]! / 60 + +m[3]! / 3600);
}

export function snapshotUnits(spec: SnapshotSpec): Units {
  return { ...BASE_UNITS, ...spec.units };
}

/** Buffered UTF-8 output that knows its byte and line counts. */
class Out {
  s = "";
  bytes = 0;
  lines = 0;
  private readonly enc = new TextEncoder();
  readonly ready: Uint8Array[] = [];

  flush(): void {
    if (!this.s) return;
    const b = this.enc.encode(this.s);
    this.s = "";
    this.bytes += b.length;
    this.ready.push(b);
  }

  maybeFlush(): void {
    if (this.s.length >= CHUNK_CHARS) this.flush();
  }

  /** Byte offset of the next character written. */
  offset(): number {
    this.flush();
    return this.bytes;
  }
}

const FLAT_ENC = new TextEncoder();
const FLAT_DEC = new TextDecoder();
/**
 * A copy of `s` stored as one flat string. Strings built by `+` are trees of their pieces,
 * so a cached one would otherwise keep every piece alive.
 */
function flat(s: string): string {
  return FLAT_DEC.decode(FLAT_ENC.encode(s));
}

interface Pieces {
  head: string;
  dev: boolean;
  devId: number;
  tail: string;
  dim: TypeDef["dim"];
}

const MALFORMED_KINDS: MalformedPlanted["kind"][] = ["bad-date", "non-numeric-value", "missing-attribute", "unterminated-attribute", "stray-lt"];
const MALFORMED_AFTER = ["heartRate", "steps", "active", "basal", "effort", "distance"];

interface PendingMalformed {
  kind: MalformedPlanted["kind"];
  typeIndex: number;
  after: number;
}

export class SnapshotRender {
  readonly T: number;
  readonly offset: number;
  readonly units: Units;
  readonly prevT: number | null;
  readonly prevOffset: number;
  readonly prevUnits: Units;
  readonly order: "byType" | "chunked";
  readonly firstDay: number;
  readonly lastDay: number;
  /** Filled while `xml()` runs; complete when it returns. */
  readonly files: ArchiveFile[] = [];
  private truthValue: Truth | null = null;

  private readonly dates: AppleDates;
  private readonly prevDates: AppleDates | null;
  private readonly out = new Out();
  private readonly pieces = new Map<number, Pieces>();
  private readonly addrs = new Map<number, string[]>();
  private readonly addrSalt: number;
  private readonly tb: TruthBuilder;
  private readonly tbPrev: TruthBuilder | null;
  private readonly recon: Reconciler | null;
  private readonly snap: SnapInfo;

  private stopped = false;
  private cutAt = -1;
  private written = 0;
  private readonly perType = new Float64Array(TYPES.length);
  private readonly malformedQueue: PendingMalformed[] = [];
  private readonly malformedFile: FileTruth["malformed"] = [];
  private readonly sink: Sink;

  constructor(
    readonly world: World,
    readonly spec: SnapshotSpec,
    readonly prev: SnapshotSpec | null = null,
  ) {
    this.T = exportInstant(world, spec);
    this.offset = offsetAt(HOME_ZONE, this.T);
    this.units = snapshotUnits(spec);
    this.dates = new AppleDates(this.offset);
    this.prevT = prev ? exportInstant(world, prev) : null;
    if (this.prevT !== null && this.prevT >= this.T) throw new Error(`generator: snapshot "${spec.label}" must come after "${prev!.label}"`);
    this.prevOffset = this.prevT === null ? this.offset : offsetAt(HOME_ZONE, this.prevT);
    this.prevUnits = prev ? snapshotUnits(prev) : this.units;
    this.prevDates = prev ? new AppleDates(this.prevOffset) : null;
    this.firstDay = world.startDay;
    this.lastDay = world.homeDayOf(this.T);
    this.order = spec.order ?? (this.lastDay - this.firstDay > 800 ? "chunked" : "byType");
    // Grouping by type over the whole history revisits every day once per type, so it keeps
    // every day's plan; 28-day chunks need only the chunk and its neighbours, which keeps
    // memory flat however long the history is.
    world.planCap = this.order === "chunked" ? 72 : 900;
    world.dayCap = this.order === "chunked" ? 400 : 6000;
    this.addrSalt = hash4(world.seed, Math.floor(this.T / 60), P_ADDR, 1);
    this.snap = {
      label: spec.label,
      T: this.T,
      offset: this.offset,
      units: this.units,
      exportDateText: this.dates.fmt(this.T),
      order: this.order,
    };
    this.tb = new TruthBuilder(world, this.snap);
    if (prev) {
      const ps: SnapInfo = { label: prev.label, T: this.prevT!, offset: this.prevOffset, units: this.prevUnits, exportDateText: this.prevDates!.fmt(this.prevT!), order: this.order };
      this.tbPrev = new TruthBuilder(world, ps, true);
      this.recon = new Reconciler(ps, this.snap);
    } else {
      this.tbPrev = null;
      this.recon = null;
    }
    const m = spec.malformed ?? 0;
    for (let j = 0; j < m; j++) {
      MALFORMED_KINDS.forEach((kind, k) => {
        const key = MALFORMED_AFTER[(k + j) % MALFORMED_AFTER.length]!;
        this.malformedQueue.push({ kind, typeIndex: T(key).i, after: 3 + (hash4(world.seed, j, P_MAL, k) % 40) + 50 * j });
      });
    }
    this.sink = { record: (r) => this.onRecord(r) };
  }

  /** The ground truth of the rendered export. Available once `xml()` has been consumed. */
  get truth(): Truth {
    if (!this.truthValue) throw new Error("generator: read the truth after consuming xml()");
    return this.truthValue;
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Values that depend on the export                                                          */
  /* ---------------------------------------------------------------------------------------- */

  /** The memory address in a device string: five values per device, different in every export. */
  private addr(devId: number, t: number): string {
    let a = this.addrs.get(devId);
    if (!a) {
      a = [];
      for (let k = 0; k < 5; k++) a.push(`7a${hex8(hash4(this.world.seed, this.addrSalt, P_ADDR, devId * 8 + k)).slice(0, 7)}0`);
      this.addrs.set(devId, a);
    }
    return a[Math.floor(t / 997) % 5]!;
  }

  private valueText(r: Rec, units: Units): string {
    if (r.cat !== null) return r.cat;
    const dim = r.type.dim;
    return fmt6(dim ? convert(dim, units, r.num) : r.num);
  }

  private piecesOf(type: TypeDef, src: Src): Pieces {
    const key = type.i * 65536 + src.i;
    let p = this.pieces.get(key);
    if (p) return p;
    const name = escAttr(this.world.nameAt(src, this.T));
    const head = ` <Record type="${type.id}" sourceName="${name}" sourceVersion="${escAttr(src.version)}"`;
    const unit = type.unit === null ? "" : ` unit="${type.dim ? this.units[type.dim] : type.unit}"`;
    const dev = src.deviceTail !== null;
    const tail = (dev ? `&gt;${escAttr(src.deviceTail!)}"` : "") + `${unit} creationDate="`;
    p = { head: flat(dev ? `${head} device="&lt;&lt;HKDevice: 0x` : head), dev, devId: src.deviceId, tail: flat(tail), dim: type.dim };
    // A decade brings dozens of software versions, each a new source: keep the cache bounded.
    if (this.pieces.size >= 4096) this.pieces.clear();
    this.pieces.set(key, p);
    return p;
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Records                                                                                   */
  /* ---------------------------------------------------------------------------------------- */

  private onRecord(r: Rec): void {
    if (this.stopped) return;
    const T0 = this.T;
    const inS = r.visFrom <= T0 && T0 < r.visTo;
    const pT = this.prevT;
    const inP = pT !== null && r.visFrom <= pT && pT < r.visTo;
    if (r.flag) this.tb.plantedRecord(r, this.world.nameAt(r.src, T0), this.valueText(r, this.units), inS);
    if (!inS && !inP) return;
    if (this.recon) {
      const nameS = this.world.nameAt(r.src, T0);
      const nameP = this.world.nameAt(r.src, pT!);
      this.recon.record(r, inS, inP, nameS, nameP);
      if (inP) {
        const tp = r.type.i;
        if (tp === TI_STAND || tp === TI_ACTIVE || tp === TI_EXERCISE) this.tbPrev!.record(r, nameP, r.cat !== null ? NaN : Number(this.valueText(r, this.prevUnits)));
      }
    }
    if (!inS) return;
    this.writeRecord(r);
  }

  private writeRecord(r: Rec): void {
    const out = this.out;
    const p = this.piecesOf(r.type, r.src);
    const D = this.dates;
    const value = this.valueText(r, this.units);
    let s = p.head;
    if (p.dev) s += this.addr(p.devId, r.start) + p.tail;
    else s += p.tail;
    s += `${D.fmt(r.created)}" startDate="${D.fmt(r.start)}" endDate="${D.fmt(r.end)}" value="${value}"`;
    let lines = 1;
    if (r.metaN || r.beatsN) {
      s += ">\n";
      for (let i = 0; i < r.metaN; i++) s += `  <MetadataEntry key="${escAttr(r.metaK[i]!)}" value="${escAttr(r.metaV[i]!)}"/>\n`;
      lines += r.metaN;
      if (r.beatsN) {
        s += "  <HeartRateVariabilityMetadataList>\n";
        const off = r.beatOff;
        for (let i = 0; i < r.beatsN; i++) s += `   <InstantaneousBeatsPerMinute bpm="${r.beatBpm[i]}" time="${beatClockAt(off, r.beatT[i]!)}"/>\n`;
        s += "  </HeartRateVariabilityMetadataList>\n";
        lines += r.beatsN + 2;
      }
      s += " </Record>\n";
      lines++;
    } else s += "/>\n";

    if (this.written === this.cutAt) {
      // The planted truncation: half of this element, then nothing.
      out.s += s.slice(0, Math.max(8, Math.floor(s.length * 0.55)));
      this.stopped = true;
      return;
    }
    out.s += s;
    out.lines += lines;
    this.written++;
    this.tb.record(r, this.world.nameAt(r.src, this.T), r.cat !== null ? NaN : Number(value));
    const ti = r.type.i;
    const n = ++this.perType[ti];
    if (this.malformedQueue.length) this.injectMalformed(ti, n, false);
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Planted damage                                                                            */
  /* ---------------------------------------------------------------------------------------- */

  private injectMalformed(typeIndex: number, count: number, endOfType: boolean): void {
    for (let i = 0; i < this.malformedQueue.length; i++) {
      const m = this.malformedQueue[i]!;
      if (m.typeIndex !== typeIndex || (!endOfType && m.after !== count)) continue;
      this.malformedQueue.splice(i--, 1);
      const text = this.malformedText(m.kind, count);
      const byteOffset = this.out.offset();
      const line = this.out.lines + 1;
      this.out.s += text;
      this.out.lines += 1;
      this.malformedFile.push({ kind: m.kind, line, byteOffset });
      this.tb.malformed.push({
        kind: m.kind,
        text,
        afterType: TYPES[typeIndex]!.id,
        afterCount: count,
        recordKept: m.kind === "non-numeric-value",
        elementLost: m.kind !== "non-numeric-value" && m.kind !== "stray-lt",
        line,
        byteOffset,
      });
    }
  }

  private malformedText(kind: MalformedPlanted["kind"], k: number): string {
    const w = this.world;
    const t = w.homeStart(w.startDay) + 10 * 3600 + 37 * k;
    const D = this.dates;
    const name = escAttr(w.nameAt(w.srcWatch(0, t), this.T));
    const head = ` <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="${name}" sourceVersion="${w.srcWatch(0, t).version}" unit="count/min"`;
    switch (kind) {
      case "bad-date":
        return `${head} creationDate="${D.fmt(t + 90)}" startDate="${D.fmt(t).replace(/:(\d)(\d):/, ":$1x:")}" endDate="${D.fmt(t)}" value="64"/>\n`;
      case "non-numeric-value":
        return `${head} creationDate="${D.fmt(t + 90)}" startDate="${D.fmt(t)}" endDate="${D.fmt(t)}" value="n/a"/>\n`;
      case "missing-attribute":
        return `${head} creationDate="${D.fmt(t + 90)}" endDate="${D.fmt(t)}" value="66"/>\n`;
      case "unterminated-attribute":
        return `${head} creationDate="${D.fmt(t + 90)}" startDate="${D.fmt(t)}" endDate="${D.fmt(t)}" value="6\n`;
      default:
        return ` 120 < 140 count/min\n`;
    }
  }

  /* ---------------------------------------------------------------------------------------- */
  /* Elements                                                                                  */
  /* ---------------------------------------------------------------------------------------- */

  /** Resolves a typed attribute value for an export (`canonical`: dates as UTC seconds, no address, no route file name). */
  private av(v: string | AV, which: "S" | "P", canonical: boolean): string {
    if (typeof v === "string") return canonical ? v : escAttr(v);
    const S = which === "S";
    const at = S ? this.T : this.prevT!;
    switch (v.k) {
      case "date":
        return canonical ? String(v.t) : (S ? this.dates : this.prevDates!).fmt(v.t);
      case "dev":
        if (canonical) return v.src.deviceTail ?? "";
        return `&lt;&lt;HKDevice: 0x${this.addr(v.src.deviceId, v.t)}&gt;${escAttr(v.src.deviceTail ?? ">")}`;
      case "src": {
        const n = this.world.nameAt(v.src, at);
        return canonical ? n : escAttr(n);
      }
      case "qty":
        return fmt6(convert(v.dim, S ? this.units : this.prevUnits, v.v));
      case "unit":
        return (S ? this.units : this.prevUnits)[v.dim];
      case "route":
        // The file name is the route's end in the export's offset, so it changes with the
        // offset (NOTES.md E1); the canonical text leaves it out, as it does the offset.
        if (canonical) return "(route file)";
        return `/workout-routes/${routeFileName(v.t, S ? this.offset : this.prevOffset)}`;
    }
  }

  private elText(el: El, depth: number, which: "S" | "P", canonical: boolean): string {
    let s = `${" ".repeat(depth)}<${el.name}`;
    for (let i = 0; i < el.a.length; i += 2) s += ` ${el.a[i] as string}="${this.av(el.a[i + 1]!, which, canonical)}"`;
    if (!el.kids.length) return `${s}/>\n`;
    s += ">\n";
    for (const k of el.kids) s += this.elText(k, depth + 1, which, canonical);
    return `${s}${" ".repeat(depth)}</${el.name}>\n`;
  }

  private countLines(el: El): number {
    let n = el.kids.length ? 2 : 1;
    for (const k of el.kids) n += this.countLines(k);
    return n;
  }

  private writeElement(el: TopEl): void {
    const text = this.elText(el, 1, "S", false);
    this.out.s += text;
    this.out.lines += this.countLines(el);
    const srcName = el.src ? this.world.nameAt(el.src, this.T) : "";
    this.tb.element(el, srcName, this.units);
    this.tb.countTree(el.name, el.kids as never, (k) => {
      const a = k.a as (string | AV)[];
      return a[1] as string;
    });
    if (el.routeAt) {
      const path = routeFileName(el.routeAt, this.offset);
      this.tb.setRoutePath(this.world.homeDayOf(el.start), el.start, `/workout-routes/${path}`);
      const f = el.files[0]!;
      this.files.push({ path: `workout-routes/${path}`, chunks: () => gpx(this.world, f.day, f.idx) });
      this.tb.attachments.routes++;
    }
    for (const f of el.files) {
      if (f.kind !== "clinical") continue;
      this.files.push({ path: f.path, chunks: () => [clinicalJson(this.world, f.day, f.idx)] });
      this.tb.attachments.clinical++;
    }
  }

  /** Feeds one element of the world to the export and the reconciliation. */
  private onElement(el: TopEl, group: TopEl[]): void {
    const inS = el.visFrom <= this.T && this.T < el.visTo;
    const pT = this.prevT;
    const inP = pT !== null && el.visFrom <= pT && pT < el.visTo;
    if (this.recon && (inS || inP)) {
      const canonS = inS ? this.elText(el, 0, "S", true) : null;
      const canonP = inP ? this.elText(el, 0, "P", true) : null;
      const nameS = el.src ? this.world.nameAt(el.src, this.T) : "";
      const nameP = el.src ? this.world.nameAt(el.src, pT!) : "";
      const unitDep = el.dims.some((d) => this.units[d] !== this.prevUnits[d]);
      const routeChanged = el.routeAt !== 0 && routeFileName(el.routeAt, this.offset) !== routeFileName(el.routeAt, this.prevOffset);
      this.recon.element(el.typeKey, `${el.typeKey}|${inS ? nameS : nameP}|${el.start}|${el.end}`, el.start, el.end, canonS, canonP, unitDep, nameS !== nameP, routeChanged);
    }
    if (inS) group.push(el);
  }

  private activitySummary(d: number, values: { activeEnergy: number; exerciseMinutes: number; standHours: number }, units: Units): El {
    const goal = Math.round(convert("energy", units, 880));
    const c = civilFromDays(d);
    return {
      name: "ActivitySummary",
      a: [
        "dateComponents", `${c.year}-${c.month < 10 ? "0" : ""}${c.month}-${c.day < 10 ? "0" : ""}${c.day}`,
        "activeEnergyBurned", fmt6(values.activeEnergy),
        "activeEnergyBurnedGoal", String(goal),
        "activeEnergyBurnedUnit", units.energy,
        "appleMoveTime", "0",
        "appleMoveTimeGoal", "0",
        "appleExerciseTime", String(Math.round(values.exerciseMinutes)),
        "appleExerciseTimeGoal", "30",
        "appleStandHours", String(values.standHours),
        "appleStandHoursGoal", "12",
      ],
      kids: [],
    };
  }

  /** Writes ActivitySummary elements for days [from, to] and feeds them to the reconciliation. */
  private summaries(from: number, to: number): void {
    for (let d = from; d <= to; d++) {
      const v = this.tb.resolvedOf(d);
      if (!v) continue;
      const shown = { activeEnergy: Number(fmt6(v.activeEnergy)), exerciseMinutes: Math.round(v.exerciseMinutes), standHours: v.standHours };
      const el = this.activitySummary(d, v, this.units);
      this.out.s += this.elText(el, 1, "S", false);
      this.out.lines += 1;
      this.tb.activitySummary(d, shown);
      if (this.recon) {
        const key = `ActivitySummary|${d}`;
        const canonS = this.elText(el, 0, "S", true);
        const pv = this.tbPrev!.resolvedOf(d);
        const prevHas = pv !== null && d <= this.world.homeDayOf(this.prevT!);
        const canonP = prevHas ? this.elText(this.activitySummary(d, pv, this.prevUnits), 0, "P", true) : null;
        // A unit change only when the day's totals are otherwise the same; a day whose totals a
        // late sync also changed is a revision.
        const kJ = (x: number, u: Units) => x / convert("energy", u, 1);
        const sameTotals =
          pv !== null &&
          Math.round(pv.exerciseMinutes) === shown.exerciseMinutes &&
          pv.standHours === shown.standHours &&
          Math.abs(kJ(pv.activeEnergy, this.prevUnits) - kJ(v.activeEnergy, this.units)) <= 1e-4 * Math.max(1, kJ(v.activeEnergy, this.units));
        this.recon.element("ActivitySummary", key, this.world.homeStart(d), this.world.homeStart(d), canonS, canonP, this.units.energy !== this.prevUnits.energy && sameTotals, false, false);
      }
    }
  }

  private writeElementGroups(fromDay: number, toDay: number, summaryTo: number, summaryFrom: number): void {
    const groups: Record<string, TopEl[]> = { Correlation: [], Workout: [], ClinicalRecord: [], Audiogram: [], other: [] };
    for (let d = fromDay; d <= toDay; d++) {
      for (const el of elementsOfDay(this.world, d)) {
        const g = groups[el.name] ?? groups.other!;
        this.onElement(el, g);
      }
    }
    for (const el of groups.Correlation!) this.writeElement(el);
    for (const el of groups.Workout!) this.writeElement(el);
    this.out.maybeFlush();
    this.summaries(summaryFrom, summaryTo);
    for (const el of groups.ClinicalRecord!) this.writeElement(el);
    for (const el of groups.Audiogram!) this.writeElement(el);
    for (const el of groups.other!) this.writeElement(el);
  }

  /* ---------------------------------------------------------------------------------------- */
  /* The document                                                                              */
  /* ---------------------------------------------------------------------------------------- */

  /** Counts the records this export will hold (for a planted truncation). */
  private countRecords(): number {
    let n = 0;
    const ctx = new Ctx(this.world);
    const T0 = this.T;
    const sink: Sink = {
      record: (r) => {
        if (r.visFrom <= T0 && T0 < r.visTo) n++;
      },
    };
    for (let ti = 0; ti < TYPES.length; ti++) for (let d = this.firstDay; d <= this.lastDay + 1; d++) emitType(ctx, d, ti, sink);
    return n;
  }

  *xml(): Generator<Uint8Array> {
    const w = this.world;
    const out = this.out;
    if (this.spec.truncateXml !== undefined) this.cutAt = Math.floor(this.countRecords() * this.spec.truncateXml);
    out.s += APPLE_DTD;
    out.lines += APPLE_DTD.split("\n").length - 1;
    out.s += `<HealthData locale="en_AU">\n <ExportDate value="${this.snap.exportDateText}"/>\n`;
    out.s +=
      ` <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexMale"` +
      ` HKCharacteristicTypeIdentifierBloodType="HKBloodTypeNotSet" HKCharacteristicTypeIdentifierFitzpatrickSkinType="HKFitzpatrickSkinTypeNotSet"` +
      ` HKCharacteristicTypeIdentifierCardioFitnessMedicationsUse="None"/>\n`;
    out.lines += 3;

    const ctx = new Ctx(w);
    const last = this.lastDay + 1;
    const typePass = function* (this: SnapshotRender, ti: number, from: number, to: number): Generator<Uint8Array> {
      for (let d = from; d <= to && !this.stopped; d++) {
        emitType(ctx, d, ti, this.sink);
        this.tb.closeDay(ti, w.dayStart(d));
        this.tbPrev?.closeDay(ti, w.dayStart(d));
        if (out.s.length >= CHUNK_CHARS) {
          out.flush();
          yield* drain(out);
        }
      }
    };
    if (this.order === "byType") {
      for (let ti = 0; ti < TYPES.length && !this.stopped; ti++) {
        yield* typePass.call(this, ti, this.firstDay, last);
        if (this.malformedQueue.length && !this.stopped) this.injectMalformed(ti, this.perType[ti]!, true);
      }
      this.tb.closeRecords();
      this.tbPrev?.closeRecords();
      if (!this.stopped) this.writeElementGroups(this.firstDay, last, this.lastDay, this.firstDay);
    } else {
      const CH = 28;
      let summaryFrom = this.firstDay;
      for (let c0 = this.firstDay; c0 <= last && !this.stopped; c0 += CH) {
        const c1 = Math.min(last, c0 + CH - 1);
        for (let ti = 0; ti < TYPES.length && !this.stopped; ti++) {
          yield* typePass.call(this, ti, c0, c1);
          if (c1 === last && this.malformedQueue.length && !this.stopped) this.injectMalformed(ti, this.perType[ti]!, true);
        }
        if (this.stopped) break;
        const final = c1 === last;
        if (final) {
          this.tb.closeRecords();
          this.tbPrev?.closeRecords();
        }
        // Bins of the chunk's last two days may still receive records from the next chunk.
        const summaryTo = final ? this.lastDay : c1 - 2;
        this.writeElementGroups(c0, c1, summaryTo, summaryFrom);
        summaryFrom = summaryTo + 1;
        out.flush();
        yield* drain(out);
      }
    }
    if (!this.stopped) {
      out.s += "</HealthData>\n";
      out.lines += 1;
    }
    out.flush();
    yield* drain(out);

    /* Files beside export.xml. */
    for (const ev of ecgEvents(w)) {
      if (ev.at > this.T) continue;
      this.files.push({ path: `electrocardiograms/${ev.name}`, chunks: () => ecgCsv(w, ev, this.offset, (t) => this.dates.fmt(t)) });
      this.tb.attachments.ecgs++;
    }
    this.files.sort((a, b) => order(a.path) - order(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    const file: FileTruth = { bytes: out.bytes, lines: out.lines, malformed: this.malformedFile };
    this.truthValue = this.tb.finish({
      reconciliation: this.recon && !this.stopped ? this.recon.finish() : null,
      logs: w.opt.logs ? buildLogs(w, this.firstDay, this.lastDay, this.T) : [],
      patterns: patternFacts(w),
      file,
    });
    if (this.stopped) file.truncated = { completeTopLevel: this.truthValue.counts.topLevel.total, byType: this.truthValue.counts.records.byType };
  }
}

const TI_STAND = T("standHour").i;
const TI_ACTIVE = CUMULATIVE[3]!.type.i;
const TI_EXERCISE = CUMULATIVE[4]!.type.i;

function order(path: string): number {
  return path.startsWith("electrocardiograms/") ? 0 : path.startsWith("workout-routes/") ? 1 : 2;
}

function* drain(out: Out): Generator<Uint8Array> {
  while (out.ready.length) yield out.ready.shift()!;
}

/* ------------------------------------------------------------------------------------------ */
/* Logs and planted patterns                                                                    */
/* ------------------------------------------------------------------------------------------ */

/** Tags and ratings the person logged in Meridian (not Apple data), up to the export instant. */
export function buildLogs(w: World, first: number, last: number, T0: number): LogEntry[] {
  const logs: LogEntry[] = [];
  const pat = w.opt.patterns;
  for (let d = first; d <= last; d++) {
    const p = w.plan(d);
    const L = p.lat;
    const b0 = w.dayStart(d);
    if (L.alcohol) logs.push({ time: b0 + 19 * 3600 + (hash4(w.seed, d, P_LOG, 1) % 5400), kind: "tag", name: "alcohol", value: 1 });
    if (L.lateCaffeine && !p.transit) logs.push({ time: b0 + 16 * 3600 + (hash4(w.seed, d, P_LOG, 2) % 3600), kind: "tag", name: "late-caffeine", value: 1 });
    if (!p.transit) {
      const n = w.night(d);
      const hours = n ? (n.wake - n.bed) / 3600 : 8;
      const u = u01(w.seed, d, P_LOG, 3);
      let fog: number;
      if (pat.fog) {
        const high = u < (hours < 6 ? pat.fog.pShort : pat.fog.pLong);
        fog = high ? 5 + (hash4(w.seed, d, P_LOG, 4) % 3) : 1 + (hash4(w.seed, d, P_LOG, 4) % 3);
      } else fog = 1 + (hash4(w.seed, d, P_LOG, 4) % 7);
      logs.push({ time: b0 + 15 * 3600 + (hash4(w.seed, d, P_LOG, 5) % 1200), kind: "rating", name: "fog", value: fog });
      const bias = pat.recordingBias;
      const pLog = bias ? (L.mood <= 3 ? bias.pBad : bias.pGood) : 0.85;
      if (u01(w.seed, d, P_LOG, 6) < pLog) logs.push({ time: b0 + 21 * 3600 + (hash4(w.seed, d, P_LOG, 7) % 2400), kind: "rating", name: "mood", value: L.mood });
    }
  }
  return logs.filter((l) => l.time <= T0).sort((a, b) => a.time - b.time);
}

/** What each planted pattern is and where it lives, for statistics tests. */
export function patternFacts(w: World): Record<string, unknown> {
  const p = w.opt.patterns;
  const out: Record<string, unknown> = {};
  if (p.rhrChange) out.rhrChange = { ...p.rhrChange, date: dateOf(w.startDay + p.rhrChange.day), note: "RestingHeartRate steps up by delta from this day" };
  if (p.alcoholHrv) out.alcoholHrv = { ...p.alcoholHrv, note: "the night after an alcohol tag, the nightly HRV median moves by effect ms" };
  if (p.lag2) out.lag2 = { ...p.lag2, note: "deep sleep minutes move by slope per standard deviation of TimeInDaylight two days earlier" };
  if (p.reversal) out.reversal = { ...p.reversal, note: "within a period, more steps go with lower WalkingHeartRateAverage; odd periods have more steps and higher walking heart rate" };
  if (p.recordingBias) out.recordingBias = { ...p.recordingBias, note: "the mood rating is logged with probability pBad on days rated 3 or lower, pGood otherwise" };
  if (p.fog) out.fog = { ...p.fog, note: "the 3 pm fog rating is 5 to 7 with probability pShort after nights under six hours, pLong otherwise; 1 to 3 otherwise" };
  if (p.weekShifts?.length) out.weekShifts = p.weekShifts.map((x) => ({ ...x, from: dateOf(w.startDay + x.day), to: dateOf(w.startDay + x.day + (x.days ?? 7) - 1) }));
  return out;
}

function dateOf(d: number): string {
  const c = civilFromDays(d);
  return `${c.year}-${c.month < 10 ? "0" : ""}${c.month}-${c.day < 10 ? "0" : ""}${c.day}`;
}

