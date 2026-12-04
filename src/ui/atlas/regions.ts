/**
 * The Body Atlas region table (PLAN.md 10.3).
 *
 * A region is a named part of the body that the brief can navigate to and that a soreness pin
 * can sit on. The ids are the Atlas's own: the core treats `BodyRegionId` as opaque. The
 * order of `regions` is from head to feet and is the index painted into the 3D mesh, so it
 * must not be reordered without rebuilding the body (it is rebuilt at run time, so in
 * practice: reorder freely, but never rely on a stored index).
 *
 * `evidence` says in plain words what could feed the region (the "region to evidence map" of
 * PLAN.md 10.3). It is shown when a region has nothing measured yet. `metricHints` are
 * metric ids the caller can use to match the engine's metrics to a region: a hint covers that
 * metric and its parts ("hr" covers "hr.resting"), and one written with a leading "=" covers
 * that metric alone ("=water" is drinking water, not "water.temp", the water swum in). They
 * are the core's own ids (src/derive/catalog.ts) and the log's `log.<key>` columns.
 */
import type { MetricFamily } from "@/contracts/types";

type Side = "left" | "right";
type PairedPart =
  | "Ear"
  | "Shoulder"
  | "UpperArm"
  | "Forearm"
  | "Wrist"
  | "Hand"
  | "Hip"
  | "Thigh"
  | "Knee"
  | "Shin"
  | "Calf"
  | "Ankle"
  | "Foot";
type CentralRegion = "head" | "eyes" | "neck" | "chest" | "heart" | "lungs" | "abdomen" | "upperBack" | "lowerBack";

export type RegionId = CentralRegion | `${Side}${PairedPart}`;
export type RegionGroup = "head" | "torso" | "arm" | "leg";

export interface RegionInfo {
  id: RegionId;
  label: string;
  group: RegionGroup;
  side?: Side;
  /** Inside the shell (heart, lungs): drawn as a glowing mesh, not painted on the surface. */
  internal?: boolean;
  evidence: string[];
  families: MetricFamily[];
  metricHints: string[];
}

interface Template {
  label: string;
  group: RegionGroup;
  internal?: boolean;
  evidence: string[];
  families: MetricFamily[];
  metricHints: string[];
}

const SORENESS = "Soreness pins you drop on the body";
const STRENGTH = "Bouldering and strength logs";
const GAIT = [
  "Steps and distance",
  "Walking speed and step length",
  "Walking asymmetry and double support",
  "Walking steadiness",
  "Running mechanics",
  "Workouts by type",
];

const central: Record<CentralRegion, Template> = {
  head: {
    label: "Head",
    group: "head",
    evidence: ["Sleep", "Self-rated focus, fog and energy", "Mindfulness minutes", "Cognitive task results"],
    families: ["sleep", "mind"],
    // Self-rated energy is `log.energy`; "energy" alone would take in the energy burned, which is not the head's.
    metricHints: ["sleep", "mindful", "log.focus", "log.fog", "log.energy", "cognitive"],
  },
  eyes: {
    label: "Eyes",
    group: "head",
    evidence: ["Time in daylight (Apple Watch)"],
    families: ["environment"],
    metricHints: ["daylight"],
  },
  neck: {
    label: "Neck",
    group: "head",
    evidence: [SORENESS, "Strength and mobility logs"],
    families: ["logs"],
    metricHints: ["soreness", "log.strength"],
  },
  chest: {
    label: "Chest",
    group: "torso",
    evidence: [SORENESS, STRENGTH],
    families: ["logs", "workouts"],
    metricHints: ["soreness", "log.strength", "workout.strength"],
  },
  heart: {
    label: "Heart",
    group: "torso",
    internal: true,
    evidence: [
      "Heart rate by context",
      "Resting and walking heart rate",
      "Heart-rate variability (SDNN)",
      "Heart-rate recovery",
      "High, low and irregular rhythm notifications",
      "ECGs",
      "VO2 max",
      "Blood pressure",
    ],
    families: ["heart"],
    metricHints: ["hr", "hrv", "vo2max", "bp", "ecg", "afib"],
  },
  lungs: {
    label: "Lungs",
    group: "torso",
    internal: true,
    evidence: ["Respiratory rate", "Blood oxygen", "Sleep breathing disturbances"],
    families: ["breathing"],
    metricHints: ["resp", "spo2", "breathing"],
  },
  abdomen: {
    label: "Abdomen",
    group: "torso",
    evidence: ["Meals", "Nutrition records", "Glucose, if present"],
    families: ["nutrition"],
    metricHints: ["nutrition", "meal", "glucose", "=water", "energy.dietary", "caffeine", "alcohol"],
  },
  upperBack: {
    label: "Upper back",
    group: "torso",
    evidence: [SORENESS, STRENGTH],
    families: ["logs", "workouts"],
    metricHints: ["soreness", "log.strength", "workout.strength"],
  },
  lowerBack: {
    label: "Lower back",
    group: "torso",
    evidence: [SORENESS, "Strength and mobility logs"],
    families: ["logs", "mobility"],
    metricHints: ["soreness", "log.strength"],
  },
};

const arm: Template["families"] = ["logs", "workouts"];
const leg: Template["families"] = ["activity", "mobility", "workouts"];
const legHints = ["steps", "distance", "walk", "run", "stair", "flights", "workout"];

const paired: Record<PairedPart, Template> = {
  Ear: {
    label: "ear",
    group: "head",
    evidence: ["Headphone audio exposure (iPhone)", "Environmental sound (Apple Watch)", "Audiograms"],
    families: ["environment"],
    metricHints: ["audio", "audiogram", "hearing"],
  },
  Shoulder: { label: "shoulder", group: "arm", evidence: [SORENESS, STRENGTH], families: arm, metricHints: ["soreness", "log.strength", "log.boulder"] },
  UpperArm: { label: "upper arm", group: "arm", evidence: [SORENESS, STRENGTH], families: arm, metricHints: ["soreness", "log.strength", "log.boulder"] },
  Forearm: { label: "forearm", group: "arm", evidence: [SORENESS, STRENGTH], families: arm, metricHints: ["soreness", "log.strength", "log.boulder"] },
  Wrist: {
    label: "wrist",
    group: "arm",
    evidence: ["Wrist temperature during sleep (an Apple Watch estimate)", SORENESS],
    families: ["body", "logs"],
    metricHints: ["wrist_temp", "temp.wrist", "soreness"],
  },
  Hand: { label: "hand", group: "arm", evidence: [SORENESS, STRENGTH], families: arm, metricHints: ["soreness", "log.boulder", "grip"] },
  Hip: {
    label: "hip",
    group: "leg",
    evidence: ["Walking asymmetry and double support", "Walking steadiness", SORENESS],
    families: ["mobility", "logs"],
    metricHints: ["walk.asymmetry", "walk.double_support", "walk.steadiness", "soreness"],
  },
  Thigh: { label: "thigh", group: "leg", evidence: [...GAIT, SORENESS], families: leg, metricHints: legHints },
  Knee: { label: "knee", group: "leg", evidence: [...GAIT, SORENESS], families: leg, metricHints: legHints },
  Shin: { label: "shin", group: "leg", evidence: [...GAIT, SORENESS], families: leg, metricHints: legHints },
  Calf: { label: "calf", group: "leg", evidence: [...GAIT, SORENESS], families: leg, metricHints: legHints },
  Ankle: { label: "ankle", group: "leg", evidence: [...GAIT, SORENESS], families: leg, metricHints: legHints },
  Foot: { label: "foot", group: "leg", evidence: [...GAIT, SORENESS], families: leg, metricHints: legHints },
};

function one(id: CentralRegion): RegionInfo {
  const t = central[id];
  return { id, ...t, evidence: [...t.evidence], families: [...t.families], metricHints: [...t.metricHints] };
}

function pair(part: PairedPart): RegionInfo[] {
  const t = paired[part];
  return (["left", "right"] as const).map((side) => ({
    id: `${side}${part}` as RegionId,
    label: `${side === "left" ? "Left" : "Right"} ${t.label}`,
    group: t.group,
    side,
    evidence: [...t.evidence],
    families: [...t.families],
    metricHints: [...t.metricHints],
  }));
}

/** Every region, from head to feet. The index in this array is the index painted into the mesh. */
export const regions: readonly RegionInfo[] = [
  one("head"),
  one("eyes"),
  ...pair("Ear"),
  one("neck"),
  ...pair("Shoulder"),
  one("chest"),
  one("heart"),
  one("lungs"),
  one("upperBack"),
  ...pair("UpperArm"),
  one("abdomen"),
  one("lowerBack"),
  ...pair("Forearm"),
  ...pair("Wrist"),
  ...pair("Hand"),
  ...pair("Hip"),
  ...pair("Thigh"),
  ...pair("Knee"),
  ...pair("Shin"),
  ...pair("Calf"),
  ...pair("Ankle"),
  ...pair("Foot"),
];

export const regionById: Readonly<Record<RegionId, RegionInfo>> = Object.fromEntries(regions.map((r) => [r.id, r])) as Record<
  RegionId,
  RegionInfo
>;

/** Position of each region in `regions`. */
export const regionIndex: Readonly<Record<RegionId, number>> = Object.fromEntries(regions.map((r, i) => [r.id, i])) as Record<
  RegionId,
  number
>;

export const regionGroups: readonly { group: RegionGroup; label: string }[] = [
  { group: "head", label: "Head and neck" },
  { group: "torso", label: "Torso" },
  { group: "arm", label: "Arms" },
  { group: "leg", label: "Legs" },
];

/**
 * Measures of the body as a whole (the last row of the map in PLAN.md 10.3). They belong to no
 * one region, so the Body screen shows them while no region is selected.
 */
export const wholeBody: { readonly label: string; readonly metricHints: readonly string[] } = {
  label: "Whole body",
  metricHints: ["weight", "bodyfat", "lean", "bmi", "temp.body", "cycle"],
};

/** The same region on the other side of the body, or the region itself when it has no side. */
export function mirrorRegion(id: RegionId): RegionId {
  if (id.startsWith("left")) return ("right" + id.slice(4)) as RegionId;
  if (id.startsWith("right")) return ("left" + id.slice(5)) as RegionId;
  return id;
}

export function isRegionId(value: unknown): value is RegionId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(regionById, value);
}
