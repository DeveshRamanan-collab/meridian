/**
 * The small building blocks every screen uses: buttons, chips, keys, segmented control,
 * switch, panels, deltas and empty states. Styles are in kit.css.
 *
 * A "tone" is a metric-family colour applied to one element: pass `tone="heart"` and the
 * element's dot, focus ring and selected state take that colour (never its text).
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { FamilyColor, Palette } from "@/design/tokens";
import { cssName } from "@/design/palette";
import { Icon, type IconName } from "./icons";
import { magnetic } from "./magnetic";

export type Tone = FamilyColor | Extract<keyof Palette, "good" | "watch" | "worse" | "danger" | "plan" | "forecast" | "focus">;

/** `style` fragment that sets `--tone` to a palette colour. */
export function toneStyle(tone: Tone | undefined): JSX.CSSProperties | undefined {
  return tone ? ({ "--tone": `var(${cssName(tone)})` } as JSX.CSSProperties) : undefined;
}

function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

// ───────────────────────────────────────────────────────────── buttons

type ButtonBase = Omit<JSX.HTMLAttributes<HTMLButtonElement>, "size" | "icon">;

export interface ButtonProps extends ButtonBase {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  icon?: IconName;
  iconRight?: IconName;
  /** Keyboard hint shown after the label, e.g. "⌘I". */
  keys?: string;
  disabled?: boolean;
  type?: "button" | "submit";
  children?: ComponentChildren;
}

/**
 * A button. `primary` is the one bright fill on a screen; it leans up to 3 px towards the
 * pointer from 48 px away (PLAN.md 12.2), which no other control does.
 */
export function Button(props: ButtonProps) {
  const { variant = "secondary", size = "md", icon, iconRight, keys, children, class: cls, ...rest } = props;
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (variant !== "primary" || !ref.current) return;
    return magnetic(ref.current);
  }, [variant]);
  return (
    <button ref={ref} type="button" {...rest} class={cx("btn", `btn-${variant}`, size !== "md" && `btn-${size}`, cls as string)}>
      {icon ? <Icon name={icon} size={size === "lg" ? 20 : 16} /> : null}
      {children != null ? <span class="btn-label">{children}</span> : null}
      {iconRight ? <Icon name={iconRight} size={16} /> : null}
      {keys ? <span class="btn-keys">{keys}</span> : null}
    </button>
  );
}

export interface IconButtonProps extends ButtonBase {
  icon: IconName;
  /** Required: the accessible name, also shown as the tooltip. */
  label: string;
  /** A tooltip that says more than the name, for a control whose name is long or specific to one row. */
  tip?: string;
  keys?: string;
  size?: "sm" | "md" | "lg";
  variant?: "ghost" | "secondary";
  pressed?: boolean;
  disabled?: boolean;
}

export function IconButton(props: IconButtonProps) {
  const { icon, label, tip, keys, size = "md", variant = "ghost", pressed, class: cls, ...rest } = props;
  return (
    <button
      type="button"
      {...rest}
      class={cx("btn", "btn-icon", `btn-${variant}`, size !== "md" && `btn-${size}`, cls as string)}
      aria-label={label}
      aria-pressed={pressed}
      data-tip={tip ?? label}
      data-keys={keys}
    >
      <Icon name={icon} size={size === "sm" ? 16 : 20} />
    </button>
  );
}

// ───────────────────────────────────────────────────────────── chips and keys

export interface ChipProps {
  tone?: Tone;
  /** A leading dot in the tone colour. Defaults to true when a tone is given. */
  dot?: boolean;
  icon?: IconName;
  selected?: boolean;
  onClick?: (e: MouseEvent) => void;
  onRemove?: () => void;
  tip?: string;
  class?: string;
  children: ComponentChildren;
}

/** A pill. With `onClick` it is a button, and `selected` makes it a toggle. */
export function Chip(props: ChipProps) {
  const body = (
    <>
      {props.icon ? <Icon name={props.icon} size={16} /> : (props.dot ?? !!props.tone) ? <span class="chip-dot" /> : null}
      <span class="chip-label">{props.children}</span>
      {props.onRemove ? (
        <button
          type="button"
          class="chip-x"
          aria-label="Remove"
          onClick={(e) => {
            e.stopPropagation();
            props.onRemove?.();
          }}
        >
          <Icon name="close" size={16} />
        </button>
      ) : null}
    </>
  );
  const cls = cx("chip", props.selected && "is-selected", props.class);
  if (props.onClick) {
    return (
      <button type="button" class={cls} style={toneStyle(props.tone)} aria-pressed={props.selected} onClick={props.onClick} data-tip={props.tip}>
        {body}
      </button>
    );
  }
  return (
    <span class={cls} style={toneStyle(props.tone)} data-tip={props.tip}>
      {body}
    </span>
  );
}

/** Keyboard keys: `<Keys>⌘K</Keys>` draws one cap per character group separated by spaces. */
export function Keys(props: { children: string; class?: string }) {
  return (
    <span class={cx("keys", props.class)} aria-label={props.children}>
      {props.children.split(" ").map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

// ───────────────────────────────────────────────────────────── segmented control and switch

export interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string; icon?: IconName; tip?: string }[];
  /** `NoInfer` keeps a `useState` setter passed here from confusing the type of `T`. */
  onChange(value: NoInfer<T>): void;
  label: string;
  size?: "sm" | "md";
  class?: string;
}

export function Segmented<T extends string>(props: SegmentedProps<T>) {
  // A value that is not one of the options means nothing is chosen yet: no thumb, and the first option takes the tab stop.
  const found = props.options.findIndex((o) => o.value === props.value);
  const index = Math.max(0, found);
  const onKey = (e: KeyboardEvent) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = props.options[(index + d + props.options.length) % props.options.length];
    if (next) props.onChange(next.value);
    const row = e.currentTarget as HTMLElement;
    queueMicrotask(() => row.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };
  return (
    <div
      class={cx("segmented", props.size === "sm" && "segmented-sm", found < 0 && "segmented-unset", props.class)}
      role="radiogroup"
      aria-label={props.label}
      style={{ "--n": props.options.length, "--i": index } as JSX.CSSProperties}
      onKeyDown={onKey}
    >
      <span class="segmented-thumb" aria-hidden="true" />
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === props.value}
          tabIndex={o.value === props.value || (found < 0 && o === props.options[0]) ? 0 : -1}
          data-tip={o.tip}
          onClick={() => props.onChange(o.value)}
        >
          {o.icon ? <Icon name={o.icon} size={16} /> : null}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function Switch(props: { checked: boolean; onChange(checked: boolean): void; label: string; tone?: Tone; disabled?: boolean }) {
  return (
    <button
      type="button"
      class="switch"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      style={toneStyle(props.tone)}
      onClick={() => props.onChange(!props.checked)}
    >
      <span class="switch-thumb" />
    </button>
  );
}

// ───────────────────────────────────────────────────────────── panels

export interface PanelProps extends Omit<JSX.HTMLAttributes<HTMLElement>, "title"> {
  as?: "section" | "div" | "article" | "aside";
  /** Small capital label at the top. */
  eyebrow?: string;
  title?: ComponentChildren;
  actions?: ComponentChildren;
  /** Flat panels sit on the page; glass panels blur what is behind them. */
  surface?: "glass" | "flat";
  pad?: boolean;
  children?: ComponentChildren;
}

/** A panel whose border is lit by the cursor aura (class `lit`, see aura.ts). */
export function Panel(props: PanelProps) {
  const { as: Tag = "section", eyebrow, title, actions, surface = "glass", pad = true, children, class: cls, ...rest } = props;
  const El = Tag as "section";
  return (
    <El {...rest} class={cx("panel", "lit", surface === "glass" ? "surface-glass" : "surface-flat", pad && "panel-pad", cls as string)}>
      {eyebrow || title || actions ? (
        <header class="panel-head">
          <div class="panel-titles">
            {eyebrow ? <p class="eyebrow">{eyebrow}</p> : null}
            {title ? <h2 class="t-15 w-600">{title}</h2> : null}
          </div>
          {actions ? <div class="panel-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </El>
  );
}

// ───────────────────────────────────────────────────────────── meaning

/**
 * A change with its direction: an arrow, the amount, and optionally whether that direction is
 * good for this metric. Colour only repeats what the arrow already says.
 */
export function Delta(props: { direction: "up" | "down" | "flat"; children: ComponentChildren; meaning?: "good" | "watch" | "neutral"; class?: string }) {
  const arrow = props.direction === "up" ? "arrowUp" : props.direction === "down" ? "arrowDown" : "arrowRight";
  const word = props.direction === "up" ? "up" : props.direction === "down" ? "down" : "unchanged";
  return (
    <span class={cx("delta", `delta-${props.meaning ?? "neutral"}`, props.class)}>
      <Icon name={arrow} size={16} label={word} />
      <span>{props.children}</span>
    </span>
  );
}

/** A coloured dot for a metric family, with the family's name for screen readers. */
export function FamilyDot(props: { tone: Tone; label?: string }) {
  return <span class="family-dot" style={toneStyle(props.tone)} role={props.label ? "img" : undefined} aria-label={props.label} />;
}

/**
 * What a view shows when it has nothing to draw. It always says what is missing and the
 * smallest thing that would fill it (PLAN.md 6, principles 4 and 7). The hatch marks
 * "not measured", never "nothing happened".
 */
export function EmptyState(props: { title: string; children?: ComponentChildren; action?: ComponentChildren; icon?: IconName; hatch?: boolean; compact?: boolean; class?: string }) {
  return (
    <div class={cx("empty", props.compact && "empty-compact", props.class)}>
      {props.hatch !== false ? <div class="empty-hatch hatch" aria-hidden="true" /> : null}
      <div class="empty-body">
        {props.icon ? <Icon name={props.icon} /> : null}
        <p class="t-13 w-600">{props.title}</p>
        {props.children ? <p class="t-12 c-2 prose">{props.children}</p> : null}
        {props.action ? <div class="empty-action">{props.action}</div> : null}
      </div>
    </div>
  );
}

/** A label and its value on one row, for receipts and settings. */
export function Field(props: { label: string; children: ComponentChildren; mono?: boolean }) {
  return (
    <div class="field">
      <dt class="t-12 c-3">{props.label}</dt>
      <dd class={cx("t-13", props.mono && "mono")}>{props.children}</dd>
    </div>
  );
}
