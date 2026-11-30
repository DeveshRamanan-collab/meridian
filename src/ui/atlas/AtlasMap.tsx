/**
 * The 2D body map: the front and the back of the same body as flat SVG outlines, with the
 * same washes, hatch, selection and pins as the 3D Atlas. It is what the Atlas shows on a
 * narrow screen or without WebGL2, and it takes the same props (the layer is ignored: the
 * heart and lungs are always drawn on the front view).
 */
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { colors, mix, reducedMotion, rgba, toCssColor, type Rgba } from "@/design/tokens";
import { onFrame } from "@/ui/motion/frame";
import { getBody } from "./body";
import { createLabelFollower, type LabelFollower } from "./label";
import { bodyToMap, getRegionMap, MAP_HEIGHT, MAP_WIDTH, mapToBody, viewOf, type MapShape, type MapView } from "./map2d";
import { regionById, type RegionId } from "./regions";
import { hoverText, washColor, washOf, type AtlasProps } from "./values";

export interface AtlasMapProps extends AtlasProps {
  /** A region to highlight as if hovered (the keyboard cursor of the Atlas). */
  cursor?: RegionId | null;
}

const VIEWS: readonly { view: MapView; title: string }[] = [
  { view: "front", title: "Front" },
  { view: "back", title: "Back" },
];

export function AtlasMap(props: AtlasMapProps) {
  void colors.value; // redraw when the theme changes
  const still = reducedMotion.value;
  const map = useMemo(() => getRegionMap(getBody()), []);
  const wrap = useRef<HTMLDivElement>(null);
  const labelEl = useRef<HTMLDivElement>(null);
  const follower = useRef<LabelFollower | null>(null);
  const [unit, setUnit] = useState(4); // map millimetres per CSS pixel
  const [pointed, setPointed] = useState<RegionId | null>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const hatchId = `atlas-hatch-${uid}`;
  const hovered = pointed ?? props.cursor ?? null;

  const base = mix(rgba("bg2"), rgba("neutral"), 0.24);
  const fills = useMemo(() => {
    const out = new Map<RegionId, { fill: string; hatched: boolean }>();
    for (const shape of [...map.front, ...map.back]) {
      if (out.has(shape.region)) continue;
      const w = washOf(props.values?.[shape.region]);
      const c = washColor(w, rgba);
      const tint: Rgba = [c[0], c[1], c[2], 1];
      out.set(shape.region, { fill: toCssColor(mix(base, tint, c[3] * 0.86)), hatched: w.hatched });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.values, colors.value]);
  const anyHatch = [...fills.values()].some((f) => f.hatched);

  useEffect(() => {
    const el = wrap.current?.querySelector("svg");
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) setUnit(MAP_WIDTH / w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (labelEl.current) follower.current = createLabelFollower(labelEl.current);
    props.onReady?.("2d");
    return () => follower.current?.dispose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The hatch drifts one pixel a second so it never reads as a fill.
  useEffect(() => {
    if (!anyHatch || still) return;
    let clock = 0;
    let shift = 0;
    return onFrame((dt) => {
      clock += dt;
      if (clock < 125) return;
      shift = (shift + (clock / 1000) * Math.SQRT1_2) % 6;
      clock = 0;
      wrap.current?.querySelectorAll("pattern").forEach((p) => p.setAttribute("y", (shift * unit).toFixed(2)));
    });
  }, [anyHatch, still, unit]);

  const pointerAt = (e: MouseEvent, view: MapView) => {
    const r = (e.currentTarget as Element).closest("svg")!.getBoundingClientRect();
    return mapToBody(view, ((e.clientX - r.left) / r.width) * MAP_WIDTH, ((e.clientY - r.top) / r.height) * MAP_HEIGHT);
  };

  const pick = (e: MouseEvent, view: MapView, region: RegionId | null) => {
    e.stopPropagation();
    if (props.pinMode) {
      const hit = pointerAt(e, view);
      if (hit) props.onPin?.(hit.region, hit.point);
      return;
    }
    props.onSelect(region);
  };

  const follow = (e: PointerEvent) => {
    const host = wrap.current;
    if (!host || e.pointerType === "touch") return;
    const r = host.getBoundingClientRect();
    follower.current?.moveTo(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
  };

  const hoverRegion = (id: RegionId | null) => {
    if (id === pointed) return;
    if (pointed === null) follower.current?.reset();
    setPointed(id);
    props.onHover?.(id);
  };

  const drawShape = (shape: MapShape, view: MapView, key: string) => {
    const f = fills.get(shape.region)!;
    return (
      <g key={key}>
        <path
          class={"atlas-map-region" + (shape.organ ? " is-organ" : "")}
          d={shape.d}
          fill={f.fill}
          onPointerEnter={(e) => e.pointerType !== "touch" && hoverRegion(shape.region)}
          onPointerLeave={() => hoverRegion(null)}
          onClick={(e) => pick(e, view, shape.region)}
        />
        {f.hatched ? <path class="atlas-map-hatch" d={shape.d} fill={`url(#${hatchId}-${view})`} /> : null}
      </g>
    );
  };

  const outlineOf = (shapes: MapShape[], id: RegionId | null, cls: string) =>
    id ? shapes.filter((s) => s.region === id).map((s, i) => <path key={cls + i} class={cls} d={s.d} />) : null;

  return (
    <div class={"atlas-map" + (props.class ? " " + props.class : "")} ref={wrap} data-pin={props.pinMode ? "" : undefined} onPointerMove={follow}>
      {VIEWS.map(({ view, title }) => {
        const shapes = map[view];
        return (
          <figure class="atlas-map-figure" key={view}>
            <svg viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} role="img" aria-label={`${title} of the body`} onClick={(e) => pick(e, view, null)}>
              <defs>
                <pattern id={`${hatchId}-${view}`} patternUnits="userSpaceOnUse" width={6 * unit} height={6 * unit} patternTransform="rotate(45)">
                  <rect class="atlas-map-hatch-line" width={6 * unit} height={unit} />
                </pattern>
              </defs>
              <ellipse class="atlas-map-floor" cx={MAP_WIDTH / 2} cy={bodyToMap(view, 0, 0)[1]} rx={300} ry={16} />
              <path class="atlas-map-outline" d={map.outline[view]} />
              {shapes.filter((s) => !s.organ).map((s) => drawShape(s, view, s.region))}
              {shapes.filter((s) => s.organ).map((s) => drawShape(s, view, s.region))}
              {outlineOf(shapes, hovered, "atlas-map-hover")}
              {outlineOf(shapes, props.selected, "atlas-map-selected")}
              {(props.pins ?? [])
                .filter((pin) => viewOf(pin.position) === view)
                .map((pin) => {
                  const [x, y] = bodyToMap(view, pin.position[0], pin.position[1]);
                  const r = (3 + 2.5 * Math.min(1, Math.max(0, pin.intensity))) * unit;
                  return (
                    <g
                      key={pin.id}
                      class={"atlas-map-pin" + (pin.selected ? " is-selected" : "")}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onPinSelect?.(pin.id);
                      }}
                    >
                      <circle class="atlas-map-pin-ring" cx={x} cy={y} r={r * 1.7} />
                      <circle class="atlas-map-pin-dot" cx={x} cy={y} r={r} />
                    </g>
                  );
                })}
            </svg>
            <figcaption class="eyebrow">{title}</figcaption>
          </figure>
        );
      })}
      <div class="atlas-label surface-float t-12" ref={labelEl} data-show={pointed ? "" : undefined} aria-hidden="true">
        {pointed ? hoverText(regionById[pointed], props.values?.[pointed]) : ""}
      </div>
    </div>
  );
}
