/**
 * What the Atlas is given and the small rules every Atlas view shares: how a region's value
 * becomes a colour wash, when it is hatched, and the words used for it. The 3D view, the 2D
 * map and the region list all go through this file so they cannot disagree.
 *
 * The Atlas never computes a statistic: `deviation`, `coverage` and `label` arrive ready
 * from the engine.
 */
import type { FamilyColor, Palette, Rgba } from "@/design/tokens";
import type { RegionId, RegionInfo } from "./regions";

export interface RegionValue {
  /** -1 (worse than your normal) … 0 (normal) … +1 (better); null when nothing was measured. */
  deviation: number | null;
  /** 0 to 1. Below 0.5 the region is drawn hatched: "insufficient coverage". */
  coverage: number;
  /** The family colour used when the region is better than normal. */
  colorKey: FamilyColor;
  /** For example "resting 52 bpm, 2 below your normal". Shown in the hover label and the list. */
  label?: string;
}

export interface AtlasPin {
  id: string;
  region: RegionId;
  /** A point on the body's surface, in the body's own metres (see body.ts). */
  position: [number, number, number];
  /** 0 to 1. */
  intensity: number;
  selected?: boolean;
}

export type AtlasMode = "auto" | "3d" | "2d";

/** What the caller can ask a mounted Atlas to do. Obtained through `handle`. */
export interface AtlasHandle {
  /** Turns the body to an absolute angle in degrees (0 front, 90 the person's left, 180 back). */
  rotateTo(degrees: number, opts?: { immediate?: boolean }): void;
  /** Front view, default zoom, nothing in focus. */
  resetView(opts?: { immediate?: boolean }): void;
  /** Moves the camera to a region and dims the others; null returns to the whole body. */
  flyTo(region: RegionId | null, opts?: { immediate?: boolean }): void;
  /** Shows the hover highlight and label for a region as if the pointer were over it. */
  hover(region: RegionId | null): void;
  /** Keeps the body turning (true) or returns to the normal idle rule (false). */
  spin(on: boolean): void;
}

export interface AtlasProps {
  values: Record<RegionId, RegionValue>;
  selected: RegionId | null;
  onSelect(id: RegionId | null): void;
  onHover?(id: RegionId | null): void;
  /** 0 silhouette, 1 cardiovascular, 2 respiratory, 3 musculoskeletal, 4 sensory; fractions cross-fade. */
  layer?: number;
  onLayerChange?(layer: number): void;
  pins?: AtlasPin[];
  /** A click drops a pin instead of selecting. */
  pinMode?: boolean;
  onPin?(region: RegionId, position: [number, number, number]): void;
  onPinSelect?(id: string): void;
  /** auto: the 2D map below 720 px of container width or without WebGL2. */
  mode?: AtlasMode;
  class?: string;
  /** Receives the imperative handle when the 3D view is up, and null when it goes away. */
  handle?(api: AtlasHandle | null): void;
  /** Called once the first frame of whichever view is in use has been drawn. */
  onReady?(view: "3d" | "2d"): void;
}

export const LAYER_NAMES = ["Silhouette", "Cardiovascular", "Respiratory", "Musculoskeletal", "Sensory"] as const;
export const LAYER_MAX = LAYER_NAMES.length - 1;

/** Below this share of expected days a region is hatched. */
export const COVERAGE_FLOOR = 0.5;

export type RegionState = "empty" | "sparse" | "measured";

export function regionState(v: RegionValue | undefined | null): RegionState {
  if (!v || v.deviation === null || !Number.isFinite(v.deviation)) return "empty";
  return v.coverage < COVERAGE_FLOOR ? "sparse" : "measured";
}

export interface Wash {
  /** The colour the region leans towards. */
  key: keyof Palette;
  /** How far from neutral towards `key` the colour is, 0 to 1. */
  tint: number;
  /** How strongly the wash covers the shell, 0 to 1. */
  strength: number;
  hatched: boolean;
}

function smoothstep(lo: number, hi: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

/** Family colour when better than normal, the `worse` colour when worse, neutral near zero. */
export function washOf(v: RegionValue | undefined | null): Wash {
  const state = regionState(v);
  if (state === "empty" || !v || v.deviation === null) return { key: "neutral", tint: 0, strength: 0, hatched: true };
  const d = Math.min(1, Math.max(-1, v.deviation));
  const size = Math.abs(d);
  const strength = (0.24 + 0.76 * size) * (state === "sparse" ? 0.6 : 1);
  return { key: d >= 0 ? v.colorKey : "worse", tint: smoothstep(0.06, 0.24, size), strength, hatched: state === "sparse" };
}

/** The wash as a colour and a strength, mixed from palette colours already parsed to floats. */
export function washColor(wash: Wash, pick: (key: keyof Palette) => Rgba): [number, number, number, number] {
  const n = pick("neutral");
  const c = pick(wash.key);
  const t = wash.tint;
  return [n[0] + (c[0] - n[0]) * t, n[1] + (c[1] - n[1]) * t, n[2] + (c[2] - n[2]) * t, wash.strength];
}

/** "▲" better than normal, "▼" worse, "●" about normal, "" nothing measured: never colour alone. */
export function directionGlyph(v: RegionValue | undefined | null): string {
  if (regionState(v) === "empty" || !v || v.deviation === null) return "";
  if (v.deviation > 0.06) return "▲";
  if (v.deviation < -0.06) return "▼";
  return "●";
}

/** The words for a region's value: the engine's label when there is one, plain words otherwise. */
export function valueText(v: RegionValue | undefined | null): string {
  const state = regionState(v);
  if (state === "empty" || !v || v.deviation === null) return "nothing measured yet";
  if (v.label) return v.label;
  if (v.deviation > 0.06) return "better than your normal";
  if (v.deviation < -0.06) return "worse than your normal";
  return "about your normal";
}

/** The note that goes with a value, or an empty string. */
export function coverageNote(v: RegionValue | undefined | null): string {
  const state = regionState(v);
  if (state === "empty") return "nothing measured";
  if (state === "sparse") return "insufficient coverage";
  return "";
}

/** The hover label: "Heart · resting 52 bpm, 2 below your normal". */
export function hoverText(info: RegionInfo, v: RegionValue | undefined | null): string {
  const base = `${info.label} · ${valueText(v)}`;
  return regionState(v) === "sparse" ? `${base} · insufficient coverage` : base;
}

/** The layer value as its two neighbouring names and the share of the upper one. */
export function layerName(layer: number): string {
  const l = Math.min(LAYER_MAX, Math.max(0, layer));
  return LAYER_NAMES[Math.round(l)]!;
}

export function clampLayer(layer: number | undefined): number {
  if (layer === undefined || !Number.isFinite(layer)) return 0;
  return Math.min(LAYER_MAX, Math.max(0, layer));
}
