/**
 * The seven evidence kinds of PLAN.md 11.5 as the chart kit shows them. Each kind has its own
 * line style on the canvas (see `strokeSeries` in paint.ts) and its own glyph shape in the
 * legend and readout (drawn with CSS in charts.css, so it does not depend on a font having
 * the character), which keeps the difference visible without colour.
 */
import type { Maturity } from "@/contracts";

export interface MaturityInfo {
  /** The glyph of PLAN.md 11.5, for plain-text places such as a copied table. */
  glyph: string;
  label: string;
  /** The word that goes with a value of this kind in a readout. Empty for a plain recording. */
  word: string;
  /** How a line of this kind is drawn, in words, for legends and for screen readers. */
  line: string;
}

export const MATURITY: Record<Maturity, MaturityInfo> = {
  recorded_event: { glyph: "●", label: "Recorded event", word: "", line: "solid line" },
  device_estimate: { glyph: "◐", label: "Device estimate", word: "estimate", line: "solid line with a fine dotted halo" },
  exact_arithmetic: { glyph: "=", label: "Exact arithmetic", word: "exact", line: "stepped line, no glow" },
  calculated: { glyph: "◇", label: "Calculated quantity", word: "calculated", line: "thin line with outlined diamonds" },
  association: { glyph: "↔", label: "Retrospective association", word: "linked with", line: "dashed connector" },
  experiment_result: { glyph: "✦", label: "Experiment result", word: "experiment result", line: "solid line with stars and a badge" },
  forecast: { glyph: "◌", label: "Forecast", word: "forecast", line: "translucent dotted line, never solid" },
};

export const MATURITY_ORDER: Maturity[] = [
  "recorded_event",
  "device_estimate",
  "exact_arithmetic",
  "calculated",
  "association",
  "experiment_result",
  "forecast",
];
