/**
 * The list of body regions: the keyboard and VoiceOver mirror of the Atlas (PLAN.md 27).
 *
 * One listbox, grouped by body area. Up and Down move between regions, Home and End jump to
 * the ends, Enter or Space selects, Escape clears the selection. Each row gives the region's
 * name, its value in words, an arrow for the direction of change (never colour alone) and a
 * note when there is too little data or none.
 */
import { useId, useRef, useState } from "preact/hooks";
import { colors } from "@/design/tokens";
import "./atlas.css";
import { regionById, regionGroups, regions, type RegionId } from "./regions";
import { coverageNote, directionGlyph, regionState, valueText, washOf, type RegionValue } from "./values";

export interface RegionListProps {
  values: Record<RegionId, RegionValue>;
  selected: RegionId | null;
  onSelect(id: RegionId | null): void;
  /** Called as the keyboard or pointer moves over a row, so the Atlas can highlight the region. */
  onHover?(id: RegionId | null): void;
  /** A region to show as highlighted (for example the one under the pointer in the Atlas). */
  highlighted?: RegionId | null;
  class?: string;
  label?: string;
}

const order: RegionId[] = regionGroups.flatMap((g) => regions.filter((r) => r.group === g.group).map((r) => r.id));

export function RegionList(props: RegionListProps) {
  const palette = colors.value;
  const uid = useId();
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<RegionId | null>(null);
  const current = active ?? props.selected ?? order[0]!;
  const optionId = (id: RegionId) => `${uid}-${id}`;

  const moveTo = (id: RegionId) => {
    setActive(id);
    props.onHover?.(id);
    list.current?.querySelector(`[data-region="${id}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const at = order.indexOf(current);
    switch (e.key) {
      case "ArrowDown":
        moveTo(order[Math.min(order.length - 1, at + 1)]!);
        break;
      case "ArrowUp":
        moveTo(order[Math.max(0, at - 1)]!);
        break;
      case "Home":
        moveTo(order[0]!);
        break;
      case "End":
        moveTo(order[order.length - 1]!);
        break;
      case "Enter":
      case " ":
        props.onSelect(current);
        break;
      case "Escape":
        props.onSelect(null);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div
      ref={list}
      class={"atlas-list" + (props.class ? " " + props.class : "")}
      role="listbox"
      tabIndex={0}
      aria-label={props.label ?? "Body regions"}
      aria-activedescendant={optionId(current)}
      onKeyDown={onKeyDown}
      onBlur={() => {
        setActive(null);
        props.onHover?.(null);
      }}
    >
      {regionGroups.map((g) => (
        <div role="group" aria-labelledby={`${uid}-g-${g.group}`} class="atlas-list-group" key={g.group}>
          <p class="eyebrow atlas-list-heading" id={`${uid}-g-${g.group}`}>
            {g.label}
          </p>
          {regions
            .filter((r) => r.group === g.group)
            .map((r) => {
              const v = props.values?.[r.id];
              const state = regionState(v);
              const wash = washOf(v);
              const note = coverageNote(v);
              const tone = state === "empty" ? palette.text3 : wash.tint > 0.5 ? palette[wash.key] : palette.neutral;
              return (
                <div
                  key={r.id}
                  id={optionId(r.id)}
                  role="option"
                  aria-selected={props.selected === r.id}
                  class="atlas-list-row"
                  data-region={r.id}
                  data-state={state}
                  data-active={active === r.id || props.highlighted === r.id ? "" : undefined}
                  onClick={() => props.onSelect(r.id)}
                  onPointerEnter={(e) => e.pointerType !== "touch" && props.onHover?.(r.id)}
                  onPointerLeave={() => props.onHover?.(null)}
                >
                  <span class={"atlas-list-mark" + (wash.hatched ? " hatch" : "")} style={{ color: tone }} aria-hidden="true">
                    {directionGlyph(v)}
                  </span>
                  <span class="atlas-list-name t-13 w-500">{regionById[r.id].label}</span>
                  {state === "empty" ? null : <span class="atlas-list-value t-12 c-2">{valueText(v)}</span>}
                  {note ? <span class="atlas-list-note t-11 c-3">{note}</span> : null}
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );
}
