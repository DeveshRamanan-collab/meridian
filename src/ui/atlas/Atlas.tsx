/**
 * The Body Atlas (PLAN.md 10.3, 11.7): a rotatable body whose regions are washed with how
 * each one compares with the person's own normal.
 *
 *   <Atlas values={values} selected={region} onSelect={setRegion} layer={layer} onLayerChange={setLayer} />
 *
 * The component owns one canvas and nothing global. It fills its parent, so give the parent
 * a size (the Body screen uses about 720 by 760 px). In `auto` mode it draws the 3D body
 * when its own width is at least `MIN_3D_WIDTH` and WebGL2 works, and the 2D map otherwise;
 * a lost WebGL context also falls back to the map.
 *
 * Pointer: drag to turn (it coasts and settles on front, back, left or right when released
 * within 8 degrees), wheel or pinch to zoom, click to select, double-click to fly to a
 * region. Keyboard, when the Atlas has focus: Left and Right turn 45 degrees, Up and Down
 * step the layer, [ and ] move a cursor from region to region, Enter selects it, F flies to
 * it, R resets the view, Escape clears. `RegionList` is the screen-reader mirror.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import "./atlas.css";
import { AtlasMap } from "./AtlasMap";
import { createController, type AtlasController } from "./controller";
import { regionById, regionIndex, regions, type RegionId } from "./regions";
import { clampLayer, hoverText, layerName, type AtlasProps } from "./values";

/** Below this width of the Atlas's own box, `auto` mode shows the 2D map. */
export const MIN_3D_WIDTH = 560;

interface Hover {
  region: RegionId | null;
  pin: string | null;
  spoken: boolean;
}

const NOTHING: Hover = { region: null, pin: null, spoken: false };

export function Atlas(props: AtlasProps) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labelEl = useRef<HTMLDivElement>(null);
  const controller = useRef<AtlasController | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<Hover>(NOTHING);
  const [view, setView] = useState("Front");
  const [cursor, setCursor] = useState<RegionId | null>(null); // keyboard cursor of the 2D map
  const helpId = useId();

  const mode = props.mode ?? "auto";
  const measured = width > 0;
  const show3d = measured && !failed && mode !== "2d" && (mode === "3d" || width >= MIN_3D_WIDTH);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      controller.current?.resize(el.clientWidth, el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!show3d || !host.current || !canvas.current || !labelEl.current) return;
    const made = createController(host.current, canvas.current, labelEl.current, {
      props: () => latest.current,
      onHover: (region, pin, spoken) => {
        setHover({ region, pin, spoken });
        latest.current.onHover?.(region);
      },
      onView: setView,
      onLost: () => setFailed(true),
      onFirstFrame: () => latest.current.onReady?.("3d"),
    });
    if (!made) {
      setFailed(true);
      return;
    }
    controller.current = made;
    latest.current.handle?.(made);
    return () => {
      latest.current.handle?.(null);
      controller.current = null;
      made.dispose();
      setHover(NOTHING);
    };
  }, [show3d]);

  // Hand every change of props to the controller.
  useEffect(() => {
    controller.current?.update();
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (controller.current) {
      if (controller.current.key(e)) e.preventDefault();
      return;
    }
    // The 2D map: the same cursor keys, no camera.
    if (e.key === "]" || e.key === "[") {
      const at = cursor ? regionIndex[cursor] : props.selected ? regionIndex[props.selected] : e.key === "]" ? -1 : 0;
      const next = regions[(at + (e.key === "]" ? 1 : -1) + regions.length) % regions.length]!.id;
      setCursor(next);
      props.onHover?.(next);
      e.preventDefault();
    } else if ((e.key === "Enter" || e.key === " ") && cursor) {
      props.onSelect(cursor);
      e.preventDefault();
    } else if (e.key === "Escape") {
      setCursor(null);
      props.onSelect(null);
      e.preventDefault();
    }
  };

  const pin = hover.pin ? (props.pins ?? []).find((p) => p.id === hover.pin) : undefined;
  const labelText = pin
    ? `Soreness pin · ${regionById[pin.region].label}`
    : hover.region
      ? hoverText(regionById[hover.region], props.values?.[hover.region])
      : "";
  const spoken = show3d ? (hover.spoken ? labelText : "") : cursor ? hoverText(regionById[cursor], props.values?.[cursor]) : "";

  return (
    <div
      ref={host}
      class={"atlas" + (props.class ? " " + props.class : "")}
      data-view={show3d ? "3d" : "2d"}
      tabIndex={0}
      role="application"
      aria-label="Body atlas"
      aria-describedby={helpId}
      onKeyDown={onKeyDown}
    >
      {show3d ? (
        <>
          <canvas ref={canvas} class="atlas-canvas" aria-hidden="true" />
          <div class="atlas-label surface-float t-12" ref={labelEl} data-show={labelText ? "" : undefined} aria-hidden="true">
            {labelText}
          </div>
          <p class="atlas-caption t-11 c-3" aria-hidden="true">
            {view} · {layerName(clampLayer(props.layer))}
          </p>
        </>
      ) : measured ? (
        <AtlasMap {...props} class={undefined} cursor={cursor} />
      ) : null}
      <p id={helpId} class="visually-hidden">
        {show3d
          ? "A rotatable body. Left and right arrows turn it, up and down arrows change the layer, the bracket keys move from region to region, Enter selects, F zooms to the region, R resets the view and Escape clears. The list of regions gives the same information."
          : "A front and back map of the body. The bracket keys move from region to region, Enter selects and Escape clears. The list of regions gives the same information."}
      </p>
      <p class="visually-hidden" aria-live="polite">
        {spoken}
      </p>
    </div>
  );
}
