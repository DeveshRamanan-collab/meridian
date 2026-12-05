/**
 * Meridian's icon set (PLAN.md 11.3): drawn in-house on a 20 px grid with one 1.5 px
 * stroke, round caps and joins, and no fills except tiny dots. Icons take the text colour.
 *
 *   <Icon name="timeline" />            20 px
 *   <Icon name="check" size={16} />     16 px, same stroke weight
 *
 * Icons are decoration unless given a `label`; a button supplies its own accessible name.
 */
import type { JSX } from "preact";

type Shape = JSX.Element;

const dot = (cx: number, cy: number, r = 1) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;

const shapes = {
  // Destinations
  week: (
    <>
      <rect x="3" y="4.5" width="14" height="12.5" rx="2.5" />
      <path d="M3 8.5h14M7 2.75v3M13 2.75v3" />
      <path d="M6.5 12h3M6.5 14.25h6.5" />
    </>
  ),
  body: (
    <>
      <circle cx="10" cy="4.25" r="1.9" />
      <path d="M4.75 8.5c1.6.5 3.4.75 5.25.75s3.65-.25 5.25-.75M10 9.25v4.25M10 13.5l-2.75 4M10 13.5l2.75 4" />
    </>
  ),
  timeline: (
    <>
      <path d="M2.75 14.5l3.2-4.2 2.6 2.2 3.4-6 2.5 3.6 2.8-2.4" />
      <path d="M12 3v14" stroke-dasharray="1.5 2.2" />
    </>
  ),
  whatif: (
    <>
      <path d="M3 10h3.5c3 0 3-5 6-5H16M6.5 10c3 0 3 5 6 5H16" />
      <path d="M13.75 2.75L16 5l-2.25 2.25M13.75 12.75L16 15l-2.25 2.25" />
    </>
  ),
  experiments: (
    <>
      <path d="M7.75 3h4.5M8.5 3v5l-4 7.2A1.5 1.5 0 0 0 5.8 17.5h8.4a1.5 1.5 0 0 0 1.3-2.3L11.5 8V3" />
      <path d="M6.6 12.75h6.8" />
    </>
  ),
  lab: (
    <>
      <path d="M6 13.1l2.2-3.5M10.3 8.6l2.9 1.9M14.6 9.6l.6-2.9" />
      <circle cx="5.1" cy="14.5" r="1.6" />
      <circle cx="9" cy="8.1" r="1.6" />
      <circle cx="14.4" cy="11.2" r="1.6" />
      <circle cx="15.5" cy="5.1" r="1.6" />
    </>
  ),
  canvas: (
    <>
      <rect x="3" y="3.5" width="6" height="5.5" rx="1.5" />
      <rect x="11.5" y="3.5" width="5.5" height="9" rx="1.5" />
      <rect x="3" y="11.5" width="6" height="5" rx="1.5" />
      <path d="M12 16h4.5" />
    </>
  ),
  evidence: (
    <>
      <path d="M5 2.75h10v14.5l-2.5-1.6-2.5 1.6-2.5-1.6L5 17.25z" />
      <path d="M7.6 8.1l1.6 1.6 3.2-3.4M7.75 12.5h4.5" />
    </>
  ),
  log: (
    <>
      <path d="M4 16l.8-3.3 8.6-8.6a1.65 1.65 0 0 1 2.3 0l.2.2a1.65 1.65 0 0 1 0 2.3l-8.6 8.6z" />
      <path d="M12 5.5l2.5 2.5" />
    </>
  ),
  pill: (
    <>
      <rect x="2.75" y="6.75" width="14.5" height="6.5" rx="3.25" transform="rotate(-45 10 10)" />
      <path d="M7.7 7.7l4.6 4.6" />
    </>
  ),
  ask: (
    <>
      <path d="M4 5.75A2.75 2.75 0 0 1 6.75 3h6.5A2.75 2.75 0 0 1 16 5.75v4.5A2.75 2.75 0 0 1 13.25 13H9.4L6 16v-3.1a2.75 2.75 0 0 1-2-2.65z" />
      <path d="M10 5.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z" fill="currentColor" stroke="none" />
    </>
  ),
  prefs: (
    <>
      <path d="M3.5 6h6.25M14.75 6h1.75M3.5 14h1.75M10.25 14h6.25" />
      <circle cx="12.25" cy="6" r="2.25" />
      <circle cx="7.75" cy="14" r="2.25" />
    </>
  ),
  // Actions
  search: (
    <>
      <circle cx="9" cy="9" r="5.25" />
      <path d="M13 13l4 4" />
    </>
  ),
  import: <path d="M10 3v9.5M6.5 9l3.5 3.5L13.5 9M4 16.25h12" />,
  export: <path d="M10 12.5V3M6.5 6.5L10 3l3.5 3.5M4 16.25h12" />,
  close: <path d="M5 5l10 10M15 5L5 15" />,
  check: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  plus: <path d="M10 4v12M4 10h12" />,
  minus: <path d="M4 10h12" />,
  chevronLeft: <path d="M12 5l-5 5 5 5" />,
  chevronRight: <path d="M8 5l5 5-5 5" />,
  chevronDown: <path d="M5 8l5 5 5-5" />,
  chevronUp: <path d="M5 12l5-5 5 5" />,
  arrowUp: <path d="M10 16V4M5 9l5-5 5 5" />,
  arrowDown: <path d="M10 4v12M5 11l5 5 5-5" />,
  arrowRight: <path d="M4 10h12M11 5l5 5-5 5" />,
  open: <path d="M7 13l6.5-6.5M8 6.5h5.5V12" />,
  table: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <path d="M3 8.25h14M3 12.1h14M8 8.25V16" />
    </>
  ),
  fit: <path d="M4 7.5V4h3.5M16 7.5V4h-3.5M4 12.5V16h3.5M16 12.5V16h-3.5" />,
  pin: <path d="M10 17.25v-5M6.5 12.25h7l-1.1-3V4.75h.85V3.25h-6.5v1.5h.85v4.5z" />,
  play: <path d="M7 4.5v11l9-5.5z" />,
  pause: <path d="M7 4.5v11M13 4.5v11" />,
  mic: (
    <>
      <rect x="7.5" y="2.75" width="5" height="9.25" rx="2.5" />
      <path d="M5 9.5a5 5 0 0 0 10 0M10 14.5v2.75" />
    </>
  ),
  speaker: <path d="M4 8v4h3l4 3.25V4.75L7 8zM14 7.4a3.6 3.6 0 0 1 0 5.2" />,
  lock: (
    <>
      <rect x="4.5" y="9" width="11" height="8" rx="2" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </>
  ),
  history: (
    <>
      <path d="M3.25 10a6.75 6.75 0 1 0 2.2-5" />
      <path d="M3 3.5v3.25h3.25M10 6.25V10l2.5 1.75" />
    </>
  ),
  moon: <path d="M16.25 11.6A6.6 6.6 0 1 1 8.4 3.75a5.1 5.1 0 0 0 7.85 7.85z" />,
  sun: (
    <>
      <circle cx="10" cy="10" r="3.1" />
      <path d="M10 2.75v1.75M10 15.5v1.75M2.75 10H4.5M15.5 10h1.75M4.9 4.9l1.2 1.2M13.9 13.9l1.2 1.2M4.9 15.1l1.2-1.2M13.9 6.1l1.2-1.2" />
    </>
  ),
  bookmark: <path d="M6 3.25h8v13.5l-4-3-4 3z" />,
  spark: <path d="M10 3l1.7 4.3L16 9l-4.3 1.7L10 15l-1.7-4.3L4 9l4.3-1.7z" />,
  layers: <path d="M10 3l7 4-7 4-7-4zM3.5 11L10 14.75 16.5 11M3.5 14.25L10 18l6.5-3.75" />,
  filter: <path d="M3.5 5h13M6 10h8M8.5 15h3" />,
  compare: (
    <>
      <rect x="3.5" y="5" width="5.5" height="10" rx="1.5" />
      <rect x="11" y="5" width="5.5" height="10" rx="1.5" stroke-dasharray="2 2" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="9.5" height="9.5" rx="2" />
      <path d="M4.5 12.5h-.25A1.25 1.25 0 0 1 3 11.25v-7A1.25 1.25 0 0 1 4.25 3h7a1.25 1.25 0 0 1 1.25 1.25v.25" />
    </>
  ),
  undo: <path d="M7 4L3.5 7.5 7 11M3.5 7.5h8a4.5 4.5 0 0 1 0 9H8" />,
  // Put away but kept: a box with its lid. Not the trash, which is for things that go.
  archive: <path d="M3.25 4.5h13.5v3.25H3.25zM4.75 7.75v6.5A1.75 1.75 0 0 0 6.5 16h7a1.75 1.75 0 0 0 1.75-1.75v-6.5M8 11h4" />,
  info: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 9.25v4.5" />
      {dot(10, 6.6)}
    </>
  ),
  warning: (
    <>
      <path d="M10 3.25l7.25 12.5H2.75z" />
      <path d="M10 8.25v3.75" />
      {dot(10, 14)}
    </>
  ),
  more: (
    <>
      {dot(4.75, 10, 1.25)}
      {dot(10, 10, 1.25)}
      {dot(15.25, 10, 1.25)}
    </>
  ),
  grip: (
    <>
      {dot(7.5, 5.5)}
      {dot(12.5, 5.5)}
      {dot(7.5, 10)}
      {dot(12.5, 10)}
      {dot(7.5, 14.5)}
      {dot(12.5, 14.5)}
    </>
  ),
  target: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <circle cx="10" cy="10" r="2" />
      <path d="M10 1.75v2.5M10 15.75v2.5M1.75 10h2.5M15.75 10h2.5" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4.5" width="14" height="12.5" rx="2.5" />
      <path d="M3 8.5h14M7 2.75v3M13 2.75v3" />
    </>
  ),
  device: (
    <>
      <rect x="6" y="5.5" width="8" height="9" rx="2.5" />
      <path d="M7.75 5.5l.5-2.75h3.5l.5 2.75M7.75 14.5l.5 2.75h3.5l.5-2.75" />
    </>
  ),
  shield: <path d="M10 2.75l6 2.25v4.6c0 3.6-2.4 6.3-6 7.65-3.6-1.35-6-4.05-6-7.65V5z" />,
  trash: <path d="M4 5.75h12M8 5.75V4.25A1.25 1.25 0 0 1 9.25 3h1.5A1.25 1.25 0 0 1 12 4.25v1.5M5.5 5.75l.6 9.6A1.75 1.75 0 0 0 7.85 17h4.3a1.75 1.75 0 0 0 1.75-1.65l.6-9.6M8.5 8.75v5M11.5 8.75v5" />,
  folder: <path d="M3 6.25A1.75 1.75 0 0 1 4.75 4.5h3l1.75 2h5.75A1.75 1.75 0 0 1 17 8.25v6A1.75 1.75 0 0 1 15.25 16H4.75A1.75 1.75 0 0 1 3 14.25z" />,
  refresh: <path d="M16.5 10a6.5 6.5 0 0 1-11.6 4M3.5 10a6.5 6.5 0 0 1 11.6-4M15.25 2.75V6h-3.25M4.75 17.25V14H8" />,
  keyboard: (
    <>
      <rect x="2.5" y="5" width="15" height="10" rx="2" />
      <path d="M5.5 8.25h.01M8.5 8.25h.01M11.5 8.25h.01M14.5 8.25h.01M6.5 11.75h7" />
    </>
  ),
  // Families (used beside metric names; colour comes from the family, shape from here)
  heart: <path d="M10 16.25S3.5 12.4 3.5 7.9A3.4 3.4 0 0 1 10 6.5a3.4 3.4 0 0 1 6.5 1.4c0 4.5-6.5 8.35-6.5 8.35z" />,
  sleep: <path d="M16.25 11.6A6.6 6.6 0 1 1 8.4 3.75a5.1 5.1 0 0 0 7.85 7.85z" />,
  move: <path d="M11 2.75L5 11h4.25L8.5 17.25 15 9h-4.5z" />,
  breath: <path d="M10 3v6.5M10 9.5c-1.2-1.6-2.4-2.4-3.5-2.4-2 0-3 3-3 6s.9 3.4 2.3 3.4c2 0 4.2-1.4 4.2-4.2M10 9.5c1.2-1.6 2.4-2.4 3.5-2.4 2 0 3 3 3 6s-.9 3.4-2.3 3.4c-2 0-4.2-1.4-4.2-4.2" />,
  mind: (
    <>
      <circle cx="10" cy="10" r="6.75" />
      <path d="M7 11.75c.8 1 1.8 1.5 3 1.5s2.2-.5 3-1.5" />
      {dot(7.6, 8.1)}
      {dot(12.4, 8.1)}
    </>
  ),
  env: <path d="M4 15.5C4 9 8 4.5 16 4c.4 7.5-4 11.75-10 11.75M4 17l5.5-6.5" />,
} satisfies Record<string, Shape>;

export type IconName = keyof typeof shapes;
export const iconNames = Object.keys(shapes) as IconName[];

export function Icon(props: { name: IconName; size?: 16 | 20 | 24; label?: string; class?: string }) {
  const size = props.size ?? 20;
  return (
    <svg
      class={"icon" + (props.class ? " " + props.class : "")}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      // The stroke stays 1.5 px on screen at every size (PLAN.md 11.3).
      stroke-width={(1.5 * 20) / size}
      stroke-linecap="round"
      stroke-linejoin="round"
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
      focusable="false"
    >
      {shapes[props.name]}
    </svg>
  );
}
