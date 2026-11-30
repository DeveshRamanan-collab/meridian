/**
 * Demo page for the Body Atlas. Preview name: "atlas".
 *
 * The Atlas sits in a 720 by 760 px area beside a 420 px panel, as on the Body screen, with
 * invented values: some regions better than normal, some worse, some hatched, some empty.
 * Below it the 2D map is shown on its own. For screenshots the page exposes
 *
 *   window.demo = { select(id), hover(id), rotate(deg), layer(n), mode(m), fly(id), pin(on), spin(on) }
 *
 * and marks itself ready after the Atlas has drawn its first frame.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { markReady, mountDemo } from "@/ui/demo/mount";
import { createRng } from "@/util/random";
import type { FamilyColor } from "@/design/tokens";
import { Atlas } from "./Atlas";
import { raycastBody, type Vec3 } from "./body";
import { RegionList } from "./RegionList";
import { isRegionId, regionById, regions, type RegionId } from "./regions";
import { coverageNote, LAYER_MAX, LAYER_NAMES, valueText, type AtlasHandle, type AtlasMode, type AtlasPin, type RegionValue } from "./values";
import "./atlas-demo.css";

/** Invented values. Nothing here comes from anyone's health data. */
function inventValues(): Record<RegionId, RegionValue> {
  const rng = createRng("atlas-demo");
  const out = {} as Record<RegionId, RegionValue>;
  const set = (id: RegionId, deviation: number | null, coverage: number, colorKey: FamilyColor, label?: string, verdict?: RegionValue["verdict"]) => {
    out[id] = { deviation, coverage, colorKey, label, verdict };
  };
  for (const r of regions) set(r.id, null, 0, "neutral");
  const steps = 9400 + rng.int(900);
  const stepsUp = 900 + rng.int(500);
  for (const part of ["Thigh", "Shin", "Calf", "Foot", "Ankle"]) {
    for (const side of ["left", "right"]) {
      set(`${side}${part}` as RegionId, 0.55 + rng.next() * 0.3, 0.9, "move", `${steps.toLocaleString("en-GB")} steps a day, ${stepsUp.toLocaleString("en-GB")} above your normal`, "better");
    }
  }
  set("rightKnee", 0.04, 0.9, "move", "walking steady, about your normal");
  set("leftKnee", -0.7, 0.85, "body", "step length 4 cm shorter on this side", "worse");
  set("leftHip", 0.3, 0.32, "body", "double support 1.4 points above your normal", "worse");
  set("rightHip", 0.05, 0.8, "body", "walking asymmetry about your normal");
  set("heart", -0.6, 0.97, "heart", `resting ${50 + rng.int(4)} bpm, 2 below your normal`, "better");
  set("lungs", 0.04, 0.9, "breath", "14.2 breaths a minute asleep, about your normal");
  set("head", -0.5, 0.93, "sleep", "6 h 12 min asleep, 48 min below your normal", "worse");
  set("eyes", 0.4, 0.38, "env", "41 min in daylight, 9 above your normal", "better");
  set("leftWrist", -0.35, 0.88, "body", "wrist temperature 0.1 °C below your normal");
  set("abdomen", 0.2, 0.41, "fuel", "meals logged on 3 of 7 days");
  set("leftShoulder", 0.4, 0.75, "mind", "soreness logged twice this week", "worse");
  set("upperBack", 0.2, 0.7, "mind", "soreness logged once this week", "worse");
  set("chest", 0.02, 0.8, "move", "strength sessions about your normal");
  return out;
}

const values = inventValues();
/** Two pins placed the way a click places them: where a ray meets the skin. */
function inventPins(): AtlasPin[] {
  const rays: [Vec3, Vec3, number][] = [
    [[0.215, 1.44, 1], [0, 0, -1], 0.7],
    [[-0.06, 1.33, -1], [0, 0, 1], 0.35],
  ];
  const out: AtlasPin[] = [];
  rays.forEach(([origin, direction, intensity], i) => {
    const hit = raycastBody(origin, direction);
    if (hit) out.push({ id: `pin-${i + 1}`, region: hit.region, position: hit.point, intensity });
  });
  return out;
}

const firstPins = inventPins();

interface DemoApi {
  select(id: string | null): void;
  hover(id: string | null): void;
  rotate(degrees: number): void;
  layer(n: number): void;
  mode(m: AtlasMode): void;
  fly(id: string | null): void;
  pin(on: boolean): void;
  spin(on: boolean): void;
}

function Demo() {
  const [selected, setSelected] = useState<RegionId | null>(null);
  const [hovered, setHovered] = useState<RegionId | null>(null);
  const [layer, setLayer] = useState(0);
  const [mode, setMode] = useState<AtlasMode>("auto");
  const [pinMode, setPinMode] = useState(false);
  const [pins, setPins] = useState<AtlasPin[]>(firstPins);
  const handle = useRef<AtlasHandle | null>(null);

  useEffect(() => {
    const region = (id: string | null) => (isRegionId(id) ? id : null);
    const api: DemoApi = {
      select: (id) => setSelected(region(id)),
      hover: (id) => handle.current?.hover(region(id)),
      rotate: (degrees) => handle.current?.rotateTo(degrees, { immediate: true }),
      layer: (n) => setLayer(Math.min(LAYER_MAX, Math.max(0, n))),
      mode: setMode,
      fly: (id) => handle.current?.flyTo(region(id), { immediate: true }),
      pin: setPinMode,
      spin: (on) => handle.current?.spin(on),
    };
    (window as unknown as { demo: DemoApi }).demo = api;
  }, []);

  const info = selected ? regionById[selected] : null;
  const value = selected ? values[selected] : null;
  const shownPins = pins.map((p) => ({ ...p, selected: p.selected }));

  return (
    <main class="atlas-demo">
      <header class="atlas-demo-head">
        <p class="eyebrow">Meridian preview</p>
        <h1 class="t-20">Body Atlas</h1>
      </header>

      <div class="atlas-demo-stage">
        <section class="atlas-demo-view surface-flat" aria-label="Atlas">
          <Atlas
            values={values}
            selected={selected}
            onSelect={setSelected}
            onHover={setHovered}
            layer={layer}
            onLayerChange={setLayer}
            pins={shownPins}
            pinMode={pinMode}
            onPin={(region, position) => setPins((old) => [...old, { id: `pin-${old.length + 1}`, region, position, intensity: 0.5 }])}
            onPinSelect={(id) => setPins((old) => old.map((p) => ({ ...p, selected: p.id === id })))}
            mode={mode}
            handle={(api) => (handle.current = api)}
            onReady={markReady}
          />
        </section>

        <aside class="atlas-demo-panel">
          <div class="atlas-demo-controls surface-flat">
            <label class="atlas-demo-field">
              <span class="eyebrow">Layer</span>
              <span class="t-12 c-2">{LAYER_NAMES[Math.round(layer)]}</span>
              <input
                type="range"
                min={0}
                max={LAYER_MAX}
                step={0.01}
                value={layer}
                aria-valuetext={LAYER_NAMES[Math.round(layer)]}
                onInput={(e) => {
                  const v = Number((e.currentTarget as HTMLInputElement).value);
                  setLayer(Math.abs(v - Math.round(v)) < 0.06 ? Math.round(v) : v);
                }}
              />
            </label>
            <button type="button" role="switch" aria-checked={pinMode} class="atlas-demo-switch t-12" onClick={() => setPinMode(!pinMode)}>
              <span class="atlas-demo-knob" aria-hidden="true" />
              Drop soreness pins
            </button>
          </div>

          <div class="atlas-demo-detail surface-flat" aria-live="polite">
            {info ? (
              <>
                <p class="eyebrow">Selected</p>
                <h2 class="t-15 w-600">{info.label}</h2>
                <p class="t-13 c-2">
                  {valueText(value)}
                  {coverageNote(value) && value?.deviation !== null ? ` · ${coverageNote(value)}` : ""}
                </p>
                <p class="eyebrow atlas-demo-sub">What can feed this region</p>
                <ul class="atlas-demo-evidence t-12 c-2">
                  {info.evidence.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <p class="eyebrow">Nothing selected</p>
                <p class="t-12 c-3">Click a region, or use the list. Drag to turn the body; double-click flies to a region.</p>
              </>
            )}
          </div>

          <RegionList
            class="atlas-demo-list surface-flat"
            values={values}
            selected={selected}
            onSelect={setSelected}
            highlighted={hovered}
            onHover={(id) => handle.current?.hover(id)}
          />
        </aside>
      </div>

      <section class="atlas-demo-flat">
        <header>
          <h2 class="t-15 w-600">2D map</h2>
          <p class="t-12 c-3">The same body, values and selection, as shown on narrow screens and without WebGL2.</p>
        </header>
        <div class="atlas-demo-flat-box surface-flat">
          <Atlas values={values} selected={selected} onSelect={setSelected} pins={shownPins} mode="2d" />
        </div>
      </section>
    </main>
  );
}

mountDemo("Body Atlas", () => <Demo />, { ready: false, bare: true });
