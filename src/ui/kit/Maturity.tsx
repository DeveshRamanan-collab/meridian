/**
 * The seven evidence kinds of PLAN.md 11.5. Every value, mark and sentence carries one, and
 * each has its own glyph and wording so the difference survives colour blindness and print.
 *
 *   <MaturityGlyph kind="device_estimate" />
 *   <MaturityBadge kind="association" />        glyph plus "Linked with"
 */
import type { Maturity } from "@/contracts";

export const maturityInfo: Record<Maturity, { label: string; short: string; explain: string }> = {
  recorded_event: {
    label: "Recorded",
    short: "Recorded",
    explain: "Something that was logged or recorded as it happened, such as a workout or a rating.",
  },
  device_estimate: {
    label: "Device estimate",
    short: "Estimate",
    explain: "A value your watch or phone estimated, such as sleep stages or energy burned. Estimates can be off.",
  },
  exact_arithmetic: {
    label: "Exact arithmetic",
    short: "Exact",
    explain: "Plain arithmetic on times or totals, with no uncertainty.",
  },
  calculated: {
    label: "Calculated",
    short: "Calculated",
    explain: "A quantity Meridian calculated from your records with a stated formula.",
  },
  association: {
    label: "Linked with",
    short: "Linked",
    explain: "Two things that moved together in your history. This is not proof that one caused the other.",
  },
  experiment_result: {
    label: "Experiment result",
    short: "Experiment",
    explain: "The readout of an experiment you ran on your own routine, with its outcome locked in advance.",
  },
  forecast: {
    label: "Forecast",
    short: "Forecast",
    explain: "A prediction with a range. It is saved as shown and checked against what happens.",
  },
};

export function MaturityGlyph(props: { kind: Maturity; size?: number; title?: boolean }) {
  const s = props.size ?? 12;
  const common = {
    class: "maturity-glyph",
    width: s,
    height: s,
    viewBox: "0 0 12 12",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.25,
    "stroke-linecap": "round" as const,
    "stroke-linejoin": "round" as const,
    role: props.title ? ("img" as const) : undefined,
    "aria-label": props.title ? maturityInfo[props.kind].label : undefined,
    "aria-hidden": props.title ? undefined : ("true" as const),
  };
  switch (props.kind) {
    case "recorded_event":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "device_estimate":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3.9" />
          <path d="M6 2.1a3.9 3.9 0 0 0 0 7.8z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "exact_arithmetic":
      return (
        <svg {...common} stroke-width={1.5}>
          <path d="M2.5 4.4h7M2.5 7.6h7" />
        </svg>
      );
    case "calculated":
      return (
        <svg {...common}>
          <path d="M6 1.6L10.4 6 6 10.4 1.6 6z" />
        </svg>
      );
    case "association":
      return (
        <svg {...common}>
          <path d="M1.5 6h9M3.6 3.9L1.5 6l2.1 2.1M8.4 3.9L10.5 6 8.4 8.1" />
        </svg>
      );
    case "experiment_result":
      return (
        <svg {...common}>
          <path d="M6 1l1.3 3.7L11 6 7.3 7.3 6 11 4.7 7.3 1 6l3.7-1.3z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "forecast":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3.9" stroke-dasharray="1.1 1.95" />
        </svg>
      );
  }
}

export function MaturityBadge(props: { kind: Maturity; short?: boolean; class?: string }) {
  const info = maturityInfo[props.kind];
  return (
    <span class={"maturity maturity-" + props.kind + (props.class ? " " + props.class : "")} data-tip={info.explain}>
      <MaturityGlyph kind={props.kind} />
      <span>{props.short ? info.short : info.label}</span>
    </span>
  );
}
