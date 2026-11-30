/**
 * Meridian's colours, in one place (PLAN.md 11.1).
 *
 * This file is the source of truth. `build-tokens.ts` turns it into `tokens.css` (custom
 * properties for both themes), and canvas and WebGL code reads the same values through
 * `tokens.ts`, so a chart drawn on a canvas and a label drawn by CSS can never disagree.
 * `tests/ui/palette.test.ts` checks the contrast rules and that `tokens.css` is up to date.
 *
 * "Night" is the default theme; "Daylight" is the light theme. Each key becomes a custom
 * property: `bg0` is `--bg-0`, `lineStrong` is `--line-strong`.
 */

export interface Palette {
  // Surfaces
  bg0: string; // the window
  bg1: string; // glass panels (translucent, sits over bg0 with a backdrop blur)
  bg2: string; // flat panels and cards
  bg3: string; // raised controls, hover fills
  bgFloat: string; // popovers, command palette, tooltips
  scrim: string; // behind modal layers
  line: string;
  lineStrong: string;
  glassHighlight: string; // 1 px inner top edge of glass
  // Text
  text1: string;
  text2: string;
  text3: string;
  textOnBright: string; // text on a bright fill such as the primary button
  // Metric families (PLAN.md 11.1). Data only: never used for chrome.
  heart: string;
  sleep: string;
  move: string;
  recover: string;
  body: string;
  breath: string;
  mind: string;
  env: string;
  fuel: string; // nutrition and hydration
  // Meaning
  good: string; // direction of change, always with an arrow or sign
  watch: string;
  worse: string; // the "worse than your normal" end of diverging scales: desaturated on purpose
  neutral: string; // the middle of diverging scales, and "no family"
  danger: string; // destructive actions and failures only
  plan: string; // planned things: dashed outlines only
  forecast: string; // predictions: fans at 12 to 35 percent opacity
  hatch: string; // missing data
  // Interaction
  focus: string; // focus ring when no family colour applies
  select: string; // fill behind the shared selection
  brandA: string; // the meridian gradient, for brand moments only (never data)
  brandB: string;
  // Atmosphere
  ambientA: string; // two very soft glows behind everything
  ambientB: string;
  shadowFloat: string;
  // The cursor aura (PLAN.md 12.2): a soft light that follows the pointer, and the edge it lights on panels.
  aura: string;
  auraEdge: string;
}

export const night: Palette = {
  bg0: "#05070D",
  bg1: "rgba(16, 20, 32, 0.72)",
  bg2: "#0B0F1A",
  bg3: "#141A2B",
  bgFloat: "rgba(22, 27, 42, 0.94)",
  scrim: "rgba(3, 4, 8, 0.62)",
  line: "rgba(255, 255, 255, 0.08)",
  lineStrong: "rgba(255, 255, 255, 0.16)",
  glassHighlight: "rgba(255, 255, 255, 0.07)",
  text1: "#EEF2FF",
  text2: "#A9B1C7",
  text3: "#8089A8",
  textOnBright: "#05070D",
  heart: "#FF5A6E",
  sleep: "#8B7BFF",
  move: "#B6FF5C",
  recover: "#3EE6E0",
  body: "#FFB547",
  breath: "#4FB8FF",
  mind: "#FF8FD8",
  env: "#7FE0A8",
  fuel: "#D9C6A1",
  good: "#5CF2A0",
  watch: "#FFD166",
  worse: "#C8A27A",
  neutral: "#8089A3",
  danger: "#FF6B5E",
  plan: "#9AA8FF",
  forecast: "#E6E9F5",
  hatch: "rgba(255, 255, 255, 0.10)",
  focus: "#B9C7FF",
  select: "rgba(185, 199, 255, 0.14)",
  brandA: "#3EE6E0",
  brandB: "#8B7BFF",
  ambientA: "rgba(139, 123, 255, 0.10)",
  ambientB: "rgba(62, 230, 224, 0.06)",
  shadowFloat: "0 18px 40px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.35)",
  aura: "rgba(150, 170, 255, 0.10)",
  auraEdge: "rgba(205, 218, 255, 0.55)",
};

export const daylight: Palette = {
  bg0: "#F2F4F9",
  bg1: "rgba(255, 255, 255, 0.72)",
  bg2: "#FFFFFF",
  bg3: "#E8ECF4",
  bgFloat: "rgba(255, 255, 255, 0.96)",
  scrim: "rgba(20, 26, 44, 0.32)",
  line: "rgba(16, 24, 48, 0.10)",
  lineStrong: "rgba(16, 24, 48, 0.22)",
  glassHighlight: "rgba(255, 255, 255, 0.9)",
  text1: "#0E1424",
  text2: "#434E68",
  text3: "#5C6680",
  textOnBright: "#FFFFFF",
  heart: "#CC1F3D",
  sleep: "#5B48E0",
  move: "#3F7A00",
  recover: "#007B78",
  body: "#9A5B00",
  breath: "#0E66BA",
  mind: "#B62D8B",
  env: "#1F7D4B",
  fuel: "#7A6538",
  good: "#0A7D46",
  watch: "#855B00",
  worse: "#8A5E2B",
  neutral: "#646D84",
  danger: "#C8321F",
  plan: "#4F60D0",
  forecast: "#2B3350",
  hatch: "rgba(16, 24, 48, 0.16)",
  focus: "#3D52D5",
  select: "rgba(61, 82, 213, 0.12)",
  brandA: "#0A9E9A",
  brandB: "#5B48E0",
  ambientA: "rgba(91, 72, 224, 0.07)",
  ambientB: "rgba(10, 158, 154, 0.05)",
  shadowFloat: "0 18px 40px rgba(24, 32, 64, 0.18), 0 2px 6px rgba(24, 32, 64, 0.10)",
  aura: "rgba(91, 72, 224, 0.07)",
  auraEdge: "rgba(61, 82, 213, 0.50)",
};

/** Changes applied on top of a theme when the system asks for more contrast. */
export const moreContrast: { night: Partial<Palette>; daylight: Partial<Palette> } = {
  night: {
    bg1: "#0B0F1A",
    line: "rgba(255, 255, 255, 0.30)",
    lineStrong: "rgba(255, 255, 255, 0.55)",
    text2: "#D5DAE8",
    text3: "#B4BCD0",
    hatch: "rgba(255, 255, 255, 0.28)",
  },
  daylight: {
    bg1: "#FFFFFF",
    line: "rgba(16, 24, 48, 0.36)",
    lineStrong: "rgba(16, 24, 48, 0.62)",
    text2: "#232C42",
    text3: "#3B4660",
    hatch: "rgba(16, 24, 48, 0.36)",
  },
};

export type ThemeName = "night" | "daylight";
export const palettes: Record<ThemeName, Palette> = { night, daylight };

/** Keys of `Palette` that are metric-family colours. */
export type FamilyColor = "heart" | "sleep" | "move" | "recover" | "body" | "breath" | "mind" | "env" | "fuel" | "neutral";

/**
 * Which colour a metric family from the contract uses. HRV metrics sit in the "heart" family
 * in the contract but use the recovery colour: see `colorForMetric`.
 */
export const familyColor: Record<string, FamilyColor> = {
  activity: "move",
  workouts: "move",
  heart: "heart",
  sleep: "sleep",
  breathing: "breath",
  body: "body",
  mobility: "body",
  environment: "env",
  nutrition: "fuel",
  mind: "mind",
  logs: "mind",
  reproductive: "mind",
  other: "neutral",
};

/** Colour key for one metric: the family colour, except that HRV and recovery use `recover`. */
export function colorForMetric(metricId: string, family: string): FamilyColor {
  if (metricId.startsWith("hrv") || metricId.startsWith("recovery") || metricId.includes(".recovery")) return "recover";
  return familyColor[family] ?? "neutral";
}

/** `bgFloat` becomes `--bg-float`, `text1` becomes `--text-1`. */
export function cssName(key: string): string {
  return "--" + key.replace(/([a-z])([A-Z0-9])/g, "$1-$2").toLowerCase();
}

// ───────────────────────────────────────────────────────────── colour arithmetic

export type Rgba = [r: number, g: number, b: number, a: number]; // 0..1 each

/** Parses `#RGB`, `#RRGGBB`, `#RRGGBBAA`, `rgb()` and `rgba()`. Anything else is transparent black. */
export function parseColor(input: string): Rgba {
  const s = input.trim();
  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (h.length === 3) {
      return [parseInt(h[0]! + h[0]!, 16) / 255, parseInt(h[1]! + h[1]!, 16) / 255, parseInt(h[2]! + h[2]!, 16) / 255, 1];
    }
    if (h.length === 6 || h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16) / 255,
        parseInt(h.slice(2, 4), 16) / 255,
        parseInt(h.slice(4, 6), 16) / 255,
        h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      ];
    }
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m) {
    const p = m[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
    if (p.length >= 3 && p.every(Number.isFinite)) return [p[0]! / 255, p[1]! / 255, p[2]! / 255, p[3] ?? 1];
  }
  return [0, 0, 0, 0];
}

export function toCssColor([r, g, b, a]: Rgba): string {
  const c = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 255);
  return a >= 1 ? `rgb(${c(r)}, ${c(g)}, ${c(b)})` : `rgba(${c(r)}, ${c(g)}, ${c(b)}, ${+a.toFixed(3)})`;
}

/** The same colour with a different opacity, as a CSS string for canvas `fillStyle`. */
export function withAlpha(color: string, alpha: number): string {
  const [r, g, b, a] = parseColor(color);
  return toCssColor([r, g, b, a * alpha]);
}

/** `top` drawn over `bottom`, both possibly translucent. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3] + bottom[3] * (1 - top[3]);
  if (a === 0) return [0, 0, 0, 0];
  const ch = (i: 0 | 1 | 2) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a;
  return [ch(0), ch(1), ch(2), a];
}

/** Linear interpolation between two colours in sRGB, for diverging scales. */
export function mix(a: Rgba, b: Rgba, t: number): Rgba {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t];
}

/** WCAG relative luminance of an opaque colour. */
export function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of `fg` on `bg`. A translucent `fg` is composited onto `bg` first. */
export function contrast(fg: string, bg: string, under?: string): number {
  let b = parseColor(bg);
  if (b[3] < 1 && under) b = over(b, parseColor(under));
  const f = over(parseColor(fg), b);
  const l1 = luminance(f);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
