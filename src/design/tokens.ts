/**
 * Live design tokens for code that draws: canvas charts, the Atlas, the Portal.
 *
 * CSS reads custom properties; a canvas cannot. This module follows the same theme rules as
 * tokens.css (the viewer's explicit `data-theme`, otherwise the system setting) and exposes
 * the current palette, the motion preference and the scales as signals and constants.
 *
 * Usage in a drawing loop:
 *
 *   import { colors, rgba } from "@/design/tokens";
 *   ctx.strokeStyle = colors.value.heart;
 *   const [r, g, b] = rgba("sleep");           // 0..1 floats for a shader uniform
 *
 * Reading `colors.value` inside an `effect` or a component re-runs it when the theme changes.
 */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { moreContrast, palettes, parseColor, type Palette, type Rgba, type ThemeName } from "./palette";

const hasDom = typeof window !== "undefined" && typeof document !== "undefined";

function media(query: string): boolean {
  return hasDom && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

function readTheme(): ThemeName {
  if (!hasDom) return "night";
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "light") return "daylight";
  if (explicit === "dark") return "night";
  return media("(prefers-color-scheme: light)") ? "daylight" : "night";
}

function readReducedMotion(): boolean {
  if (!hasDom) return false;
  const own = document.documentElement.getAttribute("data-motion");
  if (own === "reduced") return true;
  if (own === "full") return false;
  return media("(prefers-reduced-motion: reduce)");
}

const themeSignal = signal<ThemeName>(readTheme());
const contrastSignal = signal<boolean>(media("(prefers-contrast: more)"));
const reducedSignal = signal<boolean>(readReducedMotion());
const dprSignal = signal<number>(hasDom ? window.devicePixelRatio || 1 : 1);

if (hasDom) {
  const refresh = () => {
    themeSignal.value = readTheme();
    contrastSignal.value = media("(prefers-contrast: more)");
    reducedSignal.value = readReducedMotion();
    dprSignal.value = window.devicePixelRatio || 1;
  };
  new MutationObserver(refresh).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-motion"],
  });
  if (typeof window.matchMedia === "function") {
    for (const q of ["(prefers-color-scheme: light)", "(prefers-contrast: more)", "(prefers-reduced-motion: reduce)"]) {
      window.matchMedia(q).addEventListener("change", refresh);
    }
  }
  window.addEventListener("resize", refresh);
}

/** "night" or "daylight", following the viewer's choice and the system. */
export const theme: ReadonlySignal<ThemeName> = themeSignal;

/** True when movement should be replaced by 120 ms cross-fades (PLAN.md 12.1). */
export const reducedMotion: ReadonlySignal<boolean> = reducedSignal;

/** Device pixel ratio, updated when the window moves between displays. */
export const pixelRatio: ReadonlySignal<number> = dprSignal;

/** The palette in effect right now, as CSS colour strings. */
export const colors: ReadonlySignal<Palette> = computed(() => {
  const base = palettes[themeSignal.value];
  return contrastSignal.value ? { ...base, ...moreContrast[themeSignal.value] } : base;
});

const parsed = computed(() => {
  const out = {} as Record<keyof Palette, Rgba>;
  const p = colors.value;
  for (const k of Object.keys(p) as (keyof Palette)[]) out[k] = parseColor(p[k]);
  return out;
});

/** One palette colour as 0..1 floats, for shaders. Do not mutate the returned array. */
export function rgba(key: keyof Palette): Rgba {
  return parsed.value[key];
}

/** PLAN.md 12.1 springs: stiffness and damping in the usual units, mass 1 unless given. */
export const springs = {
  snappy: { stiffness: 420, damping: 34, mass: 1 },
  soft: { stiffness: 170, damping: 26, mass: 1 },
  heavy: { stiffness: 120, damping: 22, mass: 1.4 },
} as const;

/** PLAN.md 12.1 durations in milliseconds. */
export const dur = { instant: 90, quick: 160, base: 240, slow: 420, reduced: 120 } as const;

/** `cubic-bezier(0.16, 1, 0.3, 1)`: fast start, long settle. */
export function easeOut(t: number): number {
  return cubicBezier(0.16, 1, 0.3, 1, t);
}

export function easeInOut(t: number): number {
  return cubicBezier(0.65, 0, 0.35, 1, t);
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bez = (a: number, b: number, t: number) => 3 * a * (1 - t) * (1 - t) * t + 3 * b * (1 - t) * t * t + t * t * t;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (bez(x1, x2, mid) < x) lo = mid;
    else hi = mid;
  }
  return bez(y1, y2, (lo + hi) / 2);
}

/** Type sizes in CSS pixels at the default text size, for canvas text. */
export const fontPx = { xs: 11, sm: 12, body: 13, md: 15, lg: 20, xl: 28, xxl: 44, hero: 72 } as const;

export const fonts = {
  ui: 'system-ui, -apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
  mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace',
} as const;

/** Canvas font shorthand: `canvasFont(11, 600)`. */
export function canvasFont(px: number, weight = 400, family: keyof typeof fonts = "ui"): string {
  return `${weight} ${px}px ${fonts[family]}`;
}

export { colorForMetric, familyColor, mix, over, parseColor, toCssColor, withAlpha } from "./palette";
export type { FamilyColor, Palette, Rgba, ThemeName } from "./palette";
