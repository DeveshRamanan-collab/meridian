/**
 * Top-level elements other than plain records: Workout, Correlation, Audiogram,
 * ClinicalRecord and the planted unknown element, plus the files they point to (GPX routes,
 * ECG CSVs, FHIR JSON). ActivitySummary is built by the renderer from the resolved totals.
 *
 * Like the record emitters, these describe the world, not one export: values that depend on
 * the export (dates, units, device addresses, source names, route file names) are kept as
 * typed attribute values and resolved by the writer.
 */
import { civilFromDays, offsetAt } from "../../src/util/tz";
import { T, type Src } from "./catalog";
import { BASAL_AWAKE, bpReading, effortOf } from "./emit";
import { fixed, fmt6, hex8, isoUtc, uuidFrom } from "./format";
import { Rng, cosTurn, courseDeg, hash4, purpose, sinTurn } from "./rng";
import { HOME_ZONE, type UnitDim } from "./types";
import type { Plan, World, WorkoutPlan } from "./world";

/** An attribute value that depends on the export it is written to. */
export type AV =
  | string
  | { k: "date"; t: number }
  | { k: "dev"; src: Src; t: number }
  | { k: "src"; src: Src }
  | { k: "qty"; dim: UnitDim; v: number }
  | { k: "unit"; dim: UnitDim }
  | { k: "route"; t: number };

/** A generic element: attribute names and values in document order, then children. */
export interface El {
  name: string;
  /** Flat: name, value, name, value. */
  a: (string | AV)[];
  kids: El[];
}

export interface WorkoutInfo {
  type: string;
  durationMinutes: number;
  /** Base units: kilometres and kilojoules. */
  distanceKm: number;
  energyKj: number;
  routeId: number;
  legacy: boolean;
  duplicate: boolean;
  /** For the GPX file: the plan's day and workout index. */
  day: number;
  idx: number;
}

/** A top-level element other than a plain Record. */
export interface TopEl extends El {
  visFrom: number;
  visTo: number;
  start: number;
  end: number;
  /** "Workout:HKWorkoutActivityTypeRunning", "Correlation:HKCorrelationTypeIdentifierBloodPressure", ... */
  typeKey: string;
  src: Src | null;
  /** Unit preferences that change how this element is written. */
  dims: UnitDim[];
  /** End instant that names the route file, or 0 when the element has no route. */
  routeAt: number;
  workout: WorkoutInfo | null;
  /** Files this element brings into the archive. */
  files: AttachmentRef[];
}

/** A file in the archive that belongs to an element or event of the world. */
export interface AttachmentRef {
  kind: "route" | "ecg" | "clinical";
  /** Visible from this instant. */
  at: number;
  /** For routes the path depends on the export offset: resolve with routePath(). */
  path: string;
  day: number;
  idx: number;
}

const P_WK = purpose("el-workout");
const P_GPX = purpose("el-gpx");
const P_ECG = purpose("el-ecg");
const P_CLIN = purpose("el-clinical");
const P_AUD = purpose("el-audiogram");
const P_UNK = purpose("el-unknown");

const WK_TYPE: Record<string, string> = {
  run: "HKWorkoutActivityTypeRunning",
  walk: "HKWorkoutActivityTypeWalking",
  strength: "HKWorkoutActivityTypeTraditionalStrengthTraining",
  tennis: "HKWorkoutActivityTypeTennis",
  cycle: "HKWorkoutActivityTypeCycling",
  swim: "HKWorkoutActivityTypeSwimming",
  multi: "HKWorkoutActivityTypeSwimBikeRun",
};

function el(name: string, a: (string | AV)[], kids: El[] = []): El {
  return { name, a, kids };
}

function meta(key: string, value: string): El {
  return el("MetadataEntry", ["key", key, "value", value]);
}

const date = (t: number): AV => ({ k: "date", t });

/** "route_2025-05-26_3.25pm.gpx": named after the route's end on the export's clock. */
export function routeFileName(end: number, exportOffset: number): string {
  const local = Math.floor(end) + exportOffset;
  const day = Math.floor(local / 86400);
  const sod = local - day * 86400;
  const c = civilFromDays(day);
  const h24 = Math.floor(sod / 3600);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = Math.floor((sod % 3600) / 60);
  const d = `${String(c.year).padStart(4, "0")}-${c.month < 10 ? "0" : ""}${c.month}-${c.day < 10 ? "0" : ""}${c.day}`;
  return `route_${d}_${h12}.${mm < 10 ? "0" : ""}${mm}${h24 < 12 ? "am" : "pm"}.gpx`;
}

/* ------------------------------------------------------------------------------------------ */
/* Workouts                                                                                     */
/* ------------------------------------------------------------------------------------------ */

interface WorkoutNumbers {
  activeSec: number;
  distanceKm: number;
  energyKj: number;
  basalKj: number;
  steps: number;
  hrAvg: number;
  hrMin: number;
  hrMax: number;
}

function workoutNumbers(w: World, p: Plan, wk: WorkoutPlan): WorkoutNumbers {
  let pausedSec = 0;
  for (let i = 0; i < wk.pauses.length; i += 2) pausedSec += wk.pauses[i + 1]! - wk.pauses[i]!;
  let distanceM = 0;
  let energy = 0;
  let steps = 0;
  for (const b of p.bouts) {
    if (b.wk !== wk.idx) continue;
    const len = b.e - b.s;
    if (wk.kind === "run" || wk.kind === "walk" || wk.kind === "tennis") distanceM += b.spd * len;
    energy += b.kj * len;
    steps += b.steps;
  }
  if (wk.kind === "cycle") distanceM = wk.bikeSpd * (wk.e - wk.s - pausedSec);
  const rhr = p.lat.rhr;
  const peak = wk.kind === "run" ? 158 : wk.kind === "walk" ? 112 : wk.kind === "strength" ? 112 : wk.kind === "tennis" ? 138 : wk.kind === "cycle" ? 141 : 134;
  const h = hash4(w.seed, p.d, P_WK, wk.idx);
  return {
    activeSec: wk.e - wk.s - pausedSec,
    distanceKm: distanceM / 1000,
    energyKj: energy,
    basalKj: BASAL_AWAKE * (wk.e - wk.s),
    steps,
    hrAvg: Math.round((peak - 6 - (h % 5)) * 1000) / 1000 + (h % 997) / 1000,
    hrMin: rhr + 28 + ((h >>> 3) % 6),
    hrMax: peak + 6 + ((h >>> 7) % 9),
  };
}

function stat(type: string, s: number, e: number, rest: (string | AV)[]): El {
  return el("WorkoutStatistics", ["type", type, "startDate", date(s), "endDate", date(e), ...rest]);
}

function hrZones(activeSec: number, n: WorkoutNumbers, h: number): El {
  const bounds = [Math.round(n.hrMin + 14), Math.round(n.hrMin + 30), Math.round(n.hrMin + 44), Math.round(n.hrMin + 58)];
  const weights = [0.08 + (h % 7) / 100, 0.22, 0.38, 0.24, 0.08];
  let ws = 0;
  for (const x of weights) ws += x;
  const kids: El[] = [];
  for (let i = 0; i < 5; i++) {
    const mins = fmt6(((activeSec * weights[i]!) / ws) / 60);
    const a: string[] = [];
    if (i > 0) a.push("minimum", String(bounds[i - 1]));
    if (i < 4) a.push("maximum", String(bounds[i]));
    a.push("duration", mins, "durationUnit", "min");
    kids.push(el("WorkoutZone", a));
  }
  return el("WorkoutZoneGroup", ["type", "HKQuantityTypeIdentifierHeartRate", "source", "system", "unit", "count/min"], kids);
}

function nestedEffort(w: World, p: Plan, wk: WorkoutPlan, src: Src): El[] {
  const out: El[] = [];
  const ef = effortOf(w, p, wk.idx);
  const created = wk.e + 26;
  const bare = w.bare(src);
  const rec = (key: string, v: number): El =>
    el("Record", ["type", T(key).id, "sourceName", { k: "src", src: bare }, "sourceVersion", bare.version, "unit", "appleEffortScore", "creationDate", date(created), "startDate", date(wk.s), "endDate", date(wk.e), "value", String(v)]);
  if (ef.rated) out.push(rec("effortScore", ef.score));
  if (wk.kind === "run" || wk.kind === "walk") out.push(rec("effortEstimate", ef.estimate));
  return out;
}

function workoutElement(w: World, p: Plan, wk: WorkoutPlan): TopEl {
  const created = wk.e + 26;
  const src = w.srcWatch(wk.worn, created);
  const n = workoutNumbers(w, p, wk);
  const h = hash4(w.seed, p.d, P_WK, wk.idx + 100);
  const r = new Rng(w.seed, p.d, P_WK, wk.idx + 200);
  const type = WK_TYPE[wk.kind]!;
  const durationMin = (n.activeSec + (h % 1000) / 1000) / 60;
  const zone = w.zoneAt(wk.s);
  const kids: El[] = [];
  kids.push(meta("HKIndoorWorkout", wk.indoor ? "1" : "0"));
  kids.push(meta("HKTimeZone", zone));
  if (!wk.indoor) {
    kids.push(meta("HKWeatherHumidity", `${(40 + (h % 50)) * 100} %`));
    kids.push(meta("HKWeatherTemperature", `${fmt6(55 + r.range(0, 25))} degF`));
  }
  const met = wk.kind === "run" ? 9.2 : wk.kind === "walk" ? 4.1 : wk.kind === "cycle" ? 7.4 : wk.kind === "tennis" ? 6.6 : wk.kind === "swim" ? 6.8 : wk.kind === "multi" ? 8.1 : 4.6;
  kids.push(meta("HKAverageMETs", `${fmt6(met * r.range(0.93, 1.07))} kcal/hr·kg`));
  if (wk.kind === "run" || wk.kind === "walk" || wk.kind === "cycle") kids.push(meta("HKElevationAscended", `${r.int(800, 9000)} cm`));
  if (wk.kind === "swim") {
    kids.push(meta("HKSwimmingLocationType", "1"));
    kids.push(meta("HKLapLength", "25 m"));
  }
  for (let i = 0; i < wk.pauses.length; i += 2) {
    kids.push(el("WorkoutEvent", ["type", "HKWorkoutEventTypePause", "date", date(wk.pauses[i]!)]));
    kids.push(el("WorkoutEvent", ["type", "HKWorkoutEventTypeResume", "date", date(wk.pauses[i + 1]!)]));
  }
  if ((wk.kind === "run" || wk.kind === "walk") && n.distanceKm >= 1) {
    const perKm = n.activeSec / n.distanceKm;
    for (let k = 0; k < Math.floor(n.distanceKm); k++) {
      kids.push(el("WorkoutEvent", ["type", "HKWorkoutEventTypeSegment", "date", date(wk.s + Math.round(k * perKm)), "duration", fmt6((perKm * r.range(0.97, 1.03)) / 60), "durationUnit", "min"]));
    }
  }
  if (wk.kind === "swim") {
    const laps = Math.max(2, Math.floor((wk.e - wk.s) / 300));
    for (let k = 0; k < laps; k++) {
      kids.push(el("WorkoutEvent", ["type", "HKWorkoutEventTypeLap", "date", date(wk.s + 60 + k * 290), "duration", fmt6(4.6 + r.range(0, 0.4)), "durationUnit", "min"]));
    }
  }
  kids.push(stat("HKQuantityTypeIdentifierHeartRate", wk.s, wk.e, ["average", fmt6(n.hrAvg), "minimum", String(n.hrMin), "maximum", String(n.hrMax), "unit", "count/min"]));
  if (n.distanceKm > 0 && wk.kind !== "cycle") {
    kids.push(stat("HKQuantityTypeIdentifierDistanceWalkingRunning", wk.s, wk.e, ["sum", { k: "qty", dim: "distance", v: n.distanceKm }, "unit", { k: "unit", dim: "distance" }]));
  }
  if (wk.kind === "cycle") kids.push(stat("HKQuantityTypeIdentifierDistanceCycling", wk.s, wk.e, ["sum", { k: "qty", dim: "distance", v: n.distanceKm }, "unit", { k: "unit", dim: "distance" }]));
  kids.push(stat("HKQuantityTypeIdentifierActiveEnergyBurned", wk.s, wk.e, ["sum", { k: "qty", dim: "energy", v: n.energyKj }, "unit", { k: "unit", dim: "energy" }]));
  kids.push(stat("HKQuantityTypeIdentifierBasalEnergyBurned", wk.s, wk.e, ["sum", { k: "qty", dim: "energy", v: n.basalKj }, "unit", { k: "unit", dim: "energy" }]));
  if (n.steps > 0) kids.push(stat("HKQuantityTypeIdentifierStepCount", wk.s, wk.e, ["sum", String(n.steps), "unit", "count"]));
  if (wk.kind === "swim") {
    const lengths = Math.floor((wk.e - wk.s - 90) / 34);
    kids.push(stat("HKQuantityTypeIdentifierDistanceSwimming", wk.s, wk.e, ["sum", String(lengths * 25), "unit", "m"]));
    kids.push(stat("HKQuantityTypeIdentifierSwimmingStrokeCount", wk.s, wk.e, ["sum", String(lengths * 18), "unit", "count"]));
  }
  if (wk.kind === "run") {
    kids.push(stat("HKQuantityTypeIdentifierRunningPower", wk.s, wk.e, ["average", fmt6(245 + r.range(-10, 10)), "minimum", String(r.int(120, 170)), "maximum", String(r.int(300, 380)), "unit", "W"]));
  }
  if (wk.kind === "multi") {
    const legs: [string, number, number][] = [
      ["HKWorkoutActivityTypeSwimming", wk.s, wk.legs[0]!],
      ["HKWorkoutActivityTypeCycling", wk.legs[0]!, wk.legs[1]!],
      ["HKWorkoutActivityTypeRunning", wk.legs[1]!, wk.e],
    ];
    legs.forEach(([lt, s, e], i) => {
      kids.push(
        el(
          "WorkoutActivity",
          ["uuid", uuidFrom(hash4(w.seed, p.d, P_WK, 300 + i), hash4(w.seed, p.d, P_WK, 310 + i), hash4(w.seed, p.d, P_WK, 320 + i), 7), "startDate", date(s), "endDate", date(e), "duration", fmt6((e - s) / 60), "durationUnit", "min"],
          [meta("HKWorkoutActivityType", lt), stat("HKQuantityTypeIdentifierHeartRate", s, e, ["average", fmt6(n.hrAvg - 4 + 4 * i), "minimum", String(n.hrMin), "maximum", String(n.hrMax - 6 + 3 * i), "unit", "count/min"])],
        ),
      );
    });
  }
  if (wk.kind === "strength") {
    const ex: El[] = [];
    const names = ["Barbell Back Squat", "Bench Press", "Romanian Deadlift"];
    let t = wk.s + 180;
    for (let i = 0; i < 3; i++) {
      const sets: El[] = [];
      const exS = t;
      for (let k = 0; k < 3; k++) {
        const s = t;
        t += r.int(35, 60);
        sets.push(
          el("StrengthSet", ["index", String(k + 1), "startDate", date(s), "endDate", date(t)], [
            el("StrengthMetric", ["type", "repetitions", "value", String(r.int(6, 10)), "unit", "count"]),
            el("StrengthMetric", ["type", "weight", "value", String(40 + 5 * r.int(0, 8)), "unit", "kg"]),
          ]),
        );
        const rest = r.int(60, 120);
        sets.push(el("Rest", ["duration", String(rest), "durationUnit", "s"]));
        t += rest;
      }
      ex.push(el("StrengthExercise", ["name", names[i]!, "startDate", date(exS), "endDate", date(t)], sets));
      t += 120;
    }
    kids.push(el("WorkoutStrengthTraining", [], ex));
  }
  let routeAt = 0;
  const files: AttachmentRef[] = [];
  if (wk.routeId >= 0 && !wk.indoor && wk.kind !== "multi") {
    routeAt = wk.e;
    kids.push(
      el("WorkoutRoute", ["sourceName", { k: "src", src }, "sourceVersion", src.version, "creationDate", date(wk.e + 70), "startDate", date(wk.s), "endDate", date(wk.e)], [
        meta("HKMetadataKeySyncVersion", "2"),
        el("FileReference", ["path", { k: "route", t: wk.e }]),
      ]),
    );
    files.push({ kind: "route", at: created, path: "", day: p.d, idx: wk.idx });
  }
  kids.push(hrZones(n.activeSec, n, h));
  for (const x of nestedEffort(w, p, wk, src)) kids.push(x);
  return {
    name: "Workout",
    a: ["workoutActivityType", type, "duration", String(durationMin), "durationUnit", "min", "sourceName", { k: "src", src }, "sourceVersion", src.version, "device", { k: "dev", src, t: wk.s }, "creationDate", date(created), "startDate", date(wk.s), "endDate", date(wk.e)],
    kids,
    visFrom: created,
    visTo: Infinity,
    start: wk.s,
    end: wk.e,
    typeKey: `Workout:${type}`,
    src,
    dims: ["energy", "distance"],
    routeAt,
    workout: { type, durationMinutes: durationMin, distanceKm: n.distanceKm, energyKj: n.energyKj, routeId: routeAt ? wk.routeId : -1, legacy: false, duplicate: false, day: p.d, idx: wk.idx },
    files,
  };
}

/** The running app's second log of a Watch run, in the older style with totals as attributes. */
function legacyWorkout(w: World, p: Plan, wk: WorkoutPlan): TopEl | null {
  if (!w.opt.content.runApp || wk.kind !== "run") return null;
  const h = hash4(w.seed, p.d, P_WK, wk.idx + 400);
  if (h % 100 >= 55) return null;
  const n = workoutNumbers(w, p, wk);
  const src = w.srcRunApp;
  const s = wk.s + 3 + (h % 9);
  const e = wk.e - 2 - ((h >>> 5) % 7);
  const created = wk.e + 600 + ((h >>> 9) % 2400);
  const durationMin = (e - s) / 60;
  const distanceKm = n.distanceKm * 1.012;
  const energyKj = n.energyKj * 0.94;
  return {
    name: "Workout",
    a: [
      "workoutActivityType", WK_TYPE.run!, "duration", String(durationMin), "durationUnit", "min",
      "totalDistance", { k: "qty", dim: "distance", v: distanceKm }, "totalDistanceUnit", { k: "unit", dim: "distance" },
      "totalEnergyBurned", { k: "qty", dim: "energy", v: energyKj }, "totalEnergyBurnedUnit", { k: "unit", dim: "energy" },
      "sourceName", { k: "src", src }, "sourceVersion", src.version, "creationDate", date(created), "startDate", date(s), "endDate", date(e),
    ],
    kids: [meta("HKIndoorWorkout", "0"), meta("HKMetadataKeySyncIdentifier", `stridewell-${hex8(h)}`), meta("HKMetadataKeySyncVersion", "1")],
    visFrom: created,
    visTo: Infinity,
    start: s,
    end: e,
    typeKey: `Workout:${WK_TYPE.run}`,
    src,
    dims: ["energy", "distance"],
    routeAt: 0,
    workout: { type: WK_TYPE.run!, durationMinutes: durationMin, distanceKm, energyKj, routeId: -1, legacy: true, duplicate: true, day: p.d, idx: wk.idx },
    files: [],
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Other elements                                                                               */
/* ------------------------------------------------------------------------------------------ */

function plainTop(name: string, typeKey: string, a: (string | AV)[], kids: El[], created: number, start: number, end: number, src: Src | null): TopEl {
  return { name, a, kids, visFrom: created, visTo: Infinity, start, end, typeKey, src, dims: [], routeAt: 0, workout: null, files: [] };
}

function bpCorrelation(w: World, d: number): TopEl | null {
  const bp = bpReading(w, d);
  if (!bp) return null;
  const src = w.srcCuff;
  const rec = (type: string, v: number): El =>
    el("Record", ["type", type, "sourceName", { k: "src", src }, "sourceVersion", src.version, "unit", "mmHg", "creationDate", date(bp.created), "startDate", date(bp.t), "endDate", date(bp.t), "value", String(v)]);
  return plainTop(
    "Correlation",
    "Correlation:HKCorrelationTypeIdentifierBloodPressure",
    ["type", "HKCorrelationTypeIdentifierBloodPressure", "sourceName", { k: "src", src }, "sourceVersion", src.version, "creationDate", date(bp.created), "startDate", date(bp.t), "endDate", date(bp.t)],
    [rec(T("bpSys").id, bp.sys), rec(T("bpDia").id, bp.dia)],
    bp.created,
    bp.t,
    bp.t,
    src,
  );
}

function audiogram(w: World, p: Plan): TopEl | null {
  if (!w.opt.content.audiogram || p.d - w.startDay !== 9 || p.transit) return null;
  const r = new Rng(w.seed, p.d, P_AUD);
  const s = p.dayS + 7200 + r.int(0, 3600);
  const e = s + 300 + r.int(0, 200);
  const src = w.srcSettings(e);
  const kids: El[] = [meta("HKAlgorithmVersion", "1")];
  for (const f of [250, 500, 1000, 2000, 4000, 8000]) {
    const l = fmt6(Math.round((3 + r.range(0, 12) + (f >= 4000 ? 6 : 0)) * 10) / 10);
    const rr = fmt6(Math.round((2 + r.range(0, 12) + (f >= 4000 ? 5 : 0)) * 10) / 10);
    kids.push(
      el("SensitivityPoint", [
        "frequencyValue", String(f), "frequencyUnit", "Hz",
        "leftEarValue", l, "leftEarUnit", "dBHL", "leftEarMasked", "NO", "leftEarClampingRangeLowerBound", l,
        "rightEarValue", rr, "rightEarUnit", "dBHL", "rightEarMasked", "NO", "rightEarClampingRangeLowerBound", rr,
      ]),
    );
  }
  return plainTop(
    "Audiogram",
    "Audiogram:HKDataTypeIdentifierAudiogram",
    ["type", "HKDataTypeIdentifierAudiogram", "sourceName", { k: "src", src }, "sourceVersion", src.version, "device", { k: "dev", src, t: s }, "creationDate", date(e + 4), "startDate", date(s), "endDate", date(e)],
    kids,
    e + 4,
    s,
    e,
    src,
  );
}

/** Lab results: days (offsets from the first day) and the analyte reported. */
const LABS: { rel: number; code: string; display: string; text: string; unit: string; base: number; spread: number; low: number; high: number }[] = [
  { rel: 4, code: "2093-3", display: "Cholesterol [Moles/volume] in Serum or Plasma", text: "Total cholesterol", unit: "mmol/L", base: 4.8, spread: 0.5, low: 0, high: 5.5 },
  { rel: 4, code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", text: "HbA1c", unit: "%", base: 5.3, spread: 0.2, low: 4, high: 6 },
  { rel: 33, code: "2160-0", display: "Creatinine [Mass/volume] in Serum or Plasma", text: "Creatinine", unit: "umol/L", base: 82, spread: 8, low: 60, high: 110 },
  { rel: 95, code: "2093-3", display: "Cholesterol [Moles/volume] in Serum or Plasma", text: "Total cholesterol", unit: "mmol/L", base: 4.6, spread: 0.5, low: 0, high: 5.5 },
  { rel: 180, code: "1989-3", display: "25-hydroxyvitamin D3 [Mass/volume] in Serum or Plasma", text: "Vitamin D", unit: "nmol/L", base: 74, spread: 12, low: 50, high: 150 },
];

function clinicalTime(w: World, p: Plan, i: number): { collected: number; received: number } {
  const collected = p.dayS + 3600 + (hash4(w.seed, p.d, P_CLIN, i) % 5400);
  return { collected, received: collected + 26 * 3600 + (hash4(w.seed, p.d, P_CLIN, i + 50) % 7200) };
}

function clinicalId(w: World, i: number): string {
  return uuidFrom(hash4(w.seed, i, P_CLIN, 1), hash4(w.seed, i, P_CLIN, 2), hash4(w.seed, i, P_CLIN, 3), hash4(w.seed, i, P_CLIN, 4));
}

function clinicalRecords(w: World, p: Plan): TopEl[] {
  if (!w.opt.content.clinical) return [];
  const out: TopEl[] = [];
  LABS.forEach((lab, i) => {
    if (lab.rel !== p.d - w.startDay) return;
    const { collected, received } = clinicalTime(w, p, i);
    const id = clinicalId(w, i);
    const path = `/clinical-records/Observation-${id}.json`;
    const src = w.srcLab;
    const t = plainTop(
      "ClinicalRecord",
      "ClinicalRecord:HKClinicalTypeIdentifierLabResultRecord",
      ["type", "HKClinicalTypeIdentifierLabResultRecord", "identifier", id, "sourceName", { k: "src", src }, "sourceURL", `https://fhir.harbour-pathology.example/r4/Observation/${id}`, "fhirVersion", "4.0.1", "receivedDate", date(received), "resourceFilePath", path],
      [],
      received,
      received,
      received,
      src,
    );
    t.files.push({ kind: "clinical", at: received, path: `clinical-records/Observation-${id}.json`, day: p.d, idx: i });
    out.push(t);
  });
  return out;
}

/** The planted unknown element: a medication dose log, an element no registry knows. */
function unknownElement(w: World, p: Plan): TopEl | null {
  const rel = p.d - w.startDay;
  if (!w.opt.content.unknownTypes || (rel !== 1 && rel !== 2) || p.transit) return null;
  const t = p.dayS + 1800 + (hash4(w.seed, p.d, P_UNK) % 3600);
  const src = w.srcHealth(t);
  return plainTop(
    "MedicationDoseEvent",
    "MedicationDoseEvent:HKMedicationDoseEventTypeIdentifierMedicationDoseEvent",
    ["type", "HKMedicationDoseEventTypeIdentifierMedicationDoseEvent", "sourceName", { k: "src", src }, "sourceVersion", src.version, "creationDate", date(t + 12), "startDate", date(t), "endDate", date(t), "medicationConceptIdentifier", "RxNorm:198440", "scheduleType", "asNeeded", "doseQuantity", "1", "logStatus", "taken"],
    [meta("HKMetadataKeySyncVersion", "1")],
    t + 12,
    t,
    t,
    src,
  );
}

/** Every top-level element other than records and activity summaries that belongs to day `d`. */
export function elementsOfDay(w: World, d: number): TopEl[] {
  if (!w.hasData(d)) return [];
  const p = w.plan(d);
  const out: TopEl[] = [];
  for (const wk of p.workouts) {
    out.push(workoutElement(w, p, wk));
    const dup = legacyWorkout(w, p, wk);
    if (dup) out.push(dup);
  }
  const bp = bpCorrelation(w, d);
  if (bp) out.push(bp);
  const au = audiogram(w, p);
  if (au) out.push(au);
  for (const c of clinicalRecords(w, p)) out.push(c);
  const un = unknownElement(w, p);
  if (un) out.push(un);
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* ECGs                                                                                         */
/* ------------------------------------------------------------------------------------------ */

export interface EcgEvent {
  at: number;
  day: number;
  idx: number;
  /** File name without directory; `_1`, `_2` suffixes when several fall on one day. */
  name: string;
  classification: string;
  hardware: string;
  heartRate: number;
}

/** The ECG recordings of the world, in time order. */
export function ecgEvents(w: World): EcgEvent[] {
  const out: EcgEvent[] = [];
  const n = w.opt.content.ecgs;
  const perDay = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    // The third recording shares the second one's day, to plant the `_1` suffix.
    let rel = i === 2 ? 1 + 11 : 1 + 11 * i;
    while (!w.hasData(w.startDay + rel) && rel < 20000) rel++;
    const d = w.startDay + rel;
    const p = w.plan(d);
    const at = p.dayS + 5400 + i * 1800 + (hash4(w.seed, d, P_ECG, i) % 3600);
    const k = perDay.get(d) ?? 0;
    perDay.set(d, k + 1);
    const local = w.homeStart(d);
    const c = civilFromDays(w.homeDayOf(local));
    const ds = `${c.year}-${c.month < 10 ? "0" : ""}${c.month}-${c.day < 10 ? "0" : ""}${c.day}`;
    out.push({
      at,
      day: d,
      idx: i,
      name: k === 0 ? `ecg_${ds}.csv` : `ecg_${ds}_${k}.csv`,
      classification: i % 4 === 3 ? "Inconclusive" : "Sinus Rhythm",
      hardware: w.srcWatch(w.watchIdxAt(at), at).hardware,
      heartRate: 58 + (hash4(w.seed, d, P_ECG, i + 9) % 14),
    });
  }
  return out;
}

/** A quartic bump of half-width 1, for the ECG waveform (no transcendental functions). */
function bump(x: number): number {
  if (x <= -1 || x >= 1) return 0;
  const y = 1 - x * x;
  return y * y;
}

/** The CSV of one ECG, as Apple writes it (512 samples a second for 30 seconds). */
export function* ecgCsv(w: World, ev: EcgEvent, exportOffset: number, formatDate: (t: number) => string): Generator<Uint8Array> {
  const enc = new TextEncoder();
  let s =
    `Name,Alex Example\nDate of Birth,"1 Jan 1990"\nRecorded Date,${formatDate(ev.at)}\nClassification,${ev.classification}\nSymptoms,\n` +
    `Software Version,2\nDevice,"${ev.hardware}"\nSample Rate,512 hertz\n\n\nLead,Lead I\nUnit,µV\n\n`;
  void exportOffset;
  const r = new Rng(w.seed, ev.day, P_ECG, 100 + ev.idx);
  const beat = 60 / ev.heartRate;
  let wander = 0;
  for (let i = 0; i < 15360; i++) {
    const t = i / 512;
    const ph = (t % beat) / beat; // 0..1 through one beat
    wander = 0.995 * wander + 0.8 * r.n4();
    const v =
      70 * bump((ph - 0.16) / 0.05) -
      60 * bump((ph - 0.255) / 0.012) +
      880 * bump((ph - 0.28) / 0.014) -
      190 * bump((ph - 0.305) / 0.014) +
      180 * bump((ph - 0.52) / 0.08) +
      wander +
      3 * r.n4();
    s += `${fixed(v, 3)}\n`;
    if (s.length > 1 << 16) {
      yield enc.encode(s);
      s = "";
    }
  }
  yield enc.encode(s);
}

/* ------------------------------------------------------------------------------------------ */
/* Routes                                                                                       */
/* ------------------------------------------------------------------------------------------ */

const ZONE_ORIGIN: Record<string, [number, number]> = {
  "Australia/Sydney": [-33.8987, 151.2346],
  "Pacific/Auckland": [-36.8642, 174.7765],
  "Asia/Tokyo": [35.6717, 139.6949],
  "Asia/Singapore": [1.2836, 103.8607],
  "Europe/London": [51.5072, -0.1657],
  "America/Los_Angeles": [34.0736, -118.4004],
};

/** One point a second while the workout runs, in UTC, along the course `routeId`. */
export function* gpx(w: World, day: number, idx: number): Generator<Uint8Array> {
  const p = w.plan(day);
  const wk = p.workouts[idx]!;
  const enc = new TextEncoder();
  const zone = w.zoneAt(wk.s);
  const [lat0, lon0] = ZONE_ORIGIN[zone] ?? [((hash4(w.seed, 1, P_GPX, 1) % 1000) / 1000) * 60 - 30, ((hash4(w.seed, 1, P_GPX, 2) % 1000) / 1000) * 300 - 150];
  const r = new Rng(w.seed, day, P_GPX, idx);
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * cosTurn(lat0 / 360);
  // Speed along the course comes from the plan's bouts.
  const speedAt = (t: number): number => {
    if (wk.kind === "cycle") return wk.bikeSpd;
    for (const b of p.bouts) if (b.wk === idx && t >= b.s && t < b.e) return b.spd;
    return 0;
  };
  // The repeated park loop (course 0) is a fixed closed curve of 3.6 km; any other course wanders.
  const loop = wk.routeId === 0;
  const seedCourse = hash4(w.seed, wk.routeId, P_GPX, 7);
  let dist = 0;
  let east = 0;
  let north = 0;
  let heading = (seedCourse % 360) / 360;
  let s =
    `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Apple Health Export" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">\n` +
    ` <metadata>\n  <time>${isoUtc(wk.e + 70)}</time>\n </metadata>\n <trk>\n  <name>Route ${routeFileName(wk.e, offsetAt(HOME_ZONE, wk.e)).slice(6, -4).replace("_", " ")}</name>\n  <trkseg>\n`;
  let prevE = 0;
  let prevN = 0;
  for (let t = wk.s; t <= wk.e; t++) {
    let paused = false;
    for (let i = 0; i < wk.pauses.length; i += 2) if (t >= wk.pauses[i]! && t < wk.pauses[i + 1]!) paused = true;
    if (paused) continue;
    const v = speedAt(t);
    dist += v;
    if (loop) {
      const u = dist / 3600;
      east = 520 * sinTurn(u) + 90 * sinTurn(2 * u);
      north = 380 * (1 - cosTurn(u)) - 60 * sinTurn(3 * u);
    } else {
      heading += r.n4() * 0.004;
      east += v * sinTurn(heading);
      north += v * cosTurn(heading);
    }
    const lat = lat0 + north / mPerDegLat;
    const lon = lon0 + east / mPerDegLon;
    const course = courseDeg(east - prevE, north - prevN);
    prevE = east;
    prevN = north;
    const ele = 30 + 12 * sinTurn(dist / 2400) + 0.3 * r.n4();
    s +=
      `   <trkpt lon="${fixed(lon, 6)}" lat="${fixed(lat, 6)}"><ele>${fixed(ele, 6)}</ele><time>${isoUtc(t)}</time>` +
      `<extensions><speed>${fixed(v + 0.05 * r.n4() > 0 ? v + 0.05 * r.n4() : 0, 6)}</speed><course>${fixed(course, 6)}</course><hAcc>${fixed(1.2 + 0.6 * r.u(), 6)}</hAcc><vAcc>${fixed(1 + 0.5 * r.u(), 6)}</vAcc></extensions></trkpt>\n`;
    if (s.length > 1 << 16) {
      yield enc.encode(s);
      s = "";
    }
  }
  s += "  </trkseg>\n </trk>\n</gpx>\n";
  yield enc.encode(s);
}

/* ------------------------------------------------------------------------------------------ */
/* Clinical JSON                                                                                */
/* ------------------------------------------------------------------------------------------ */

function isoAtOffset(t: number, offsetSec: number): string {
  const z = isoUtc(t + offsetSec).slice(0, 19);
  const sign = offsetSec < 0 ? "-" : "+";
  const a = Math.abs(offsetSec);
  const hh = Math.floor(a / 3600);
  const mm = Math.floor((a % 3600) / 60);
  return `${z}${sign}${hh < 10 ? "0" : ""}${hh}:${mm < 10 ? "0" : ""}${mm}`;
}

/** A small FHIR R4 Observation for lab result `i`. */
export function clinicalJson(w: World, day: number, i: number): Uint8Array {
  const lab = LABS[i]!;
  const p = w.plan(day);
  const { collected, received } = clinicalTime(w, p, i);
  const id = clinicalId(w, i);
  const r = new Rng(w.seed, day, P_CLIN, 60 + i);
  const value = Math.round((lab.base + lab.spread * r.n4()) * 10) / 10;
  const off = offsetAt(HOME_ZONE, collected);
  const obs = {
    resourceType: "Observation",
    id,
    meta: { lastUpdated: isoAtOffset(received, off) },
    status: "final",
    category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory", display: "Laboratory" }] }],
    code: { coding: [{ system: "http://loinc.org", code: lab.code, display: lab.display }], text: lab.text },
    subject: { display: "Alex Example" },
    effectiveDateTime: isoAtOffset(collected, off),
    issued: isoAtOffset(received - 3600, off),
    valueQuantity: { value, unit: lab.unit, system: "http://unitsofmeasure.org", code: lab.unit },
    referenceRange: [{ low: { value: lab.low, unit: lab.unit }, high: { value: lab.high, unit: lab.unit } }],
  };
  return new TextEncoder().encode(JSON.stringify(obs, null, 2) + "\n");
}
