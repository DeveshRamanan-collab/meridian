/**
 * The scales that do not change with the theme: type, spacing, radii, motion and layout.
 * Plain data with no DOM or Node access, so both the stylesheet generator and the page can
 * import it.
 */

/** Type sizes of PLAN.md 11.2 in pixels, written as rem so they follow the viewer's text size. */
export const typeScale = [11, 12, 13, 15, 20, 28, 44, 72] as const;

export const staticTokens: Record<string, string> = {
  "--font-ui": 'system-ui, -apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
  "--font-display": 'system-ui, -apple-system, "SF Pro Display", "Segoe UI", Roboto, sans-serif',
  "--font-mono": 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace',
  ...Object.fromEntries(typeScale.map((px) => [`--fs-${px}`, `${px / 16}rem`])),
  // Spacing on a 4 px grid.
  "--s-1": "4px",
  "--s-2": "8px",
  "--s-3": "12px",
  "--s-4": "16px",
  "--s-5": "20px",
  "--s-6": "24px",
  "--s-8": "32px",
  "--s-10": "40px",
  "--s-12": "48px",
  "--s-16": "64px",
  // Corner radii (PLAN.md 11.3), plus a small one for keys and chips.
  "--r-0": "6px",
  "--r-1": "10px",
  "--r-2": "14px",
  "--r-3": "20px",
  "--r-pill": "999px",
  // Motion (PLAN.md 12.1). Springs live in src/ui/motion; these are for CSS transitions.
  "--dur-1": "90ms",
  "--dur-2": "160ms",
  "--dur-3": "240ms",
  "--dur-4": "420ms",
  "--ease-out": "cubic-bezier(0.16, 1, 0.3, 1)",
  "--ease-in-out": "cubic-bezier(0.65, 0, 0.35, 1)",
  // Layout.
  "--rail-w": "64px",
  "--hud-h": "44px",
  "--tabbar-h": "56px",
  "--glass-blur": "20px",
  "--gutter": "16px",
};
