/**
 * Everything that happens over time in the 3D Atlas: the orbit camera and its springs, hover
 * and picking, the keyboard, fly-to, idle rotation, the drifting hatch, and deciding when a
 * frame needs drawing. It owns the scene (scene.ts) and listens only on the Atlas's own
 * element: nothing is attached to the window or the document.
 *
 * Drawing is on demand. `invalidate()` subscribes to the shared frame loop; the subscription
 * ends as soon as nothing is moving. Two things keep it alive on purpose: the idle rotation
 * and the hatch drift (redrawn eight times a second, which is plenty for one pixel a second).
 * Both stop while the Atlas is off screen and never start under reduced motion.
 */
import { effect } from "@preact/signals";
import { colors, pixelRatio, reducedMotion, rgba, springs } from "@/design/tokens";
import { onFrame } from "@/ui/motion/frame";
import { spring, springVec } from "@/ui/motion/spring";
import { getBody, raycastBody, type Vec3 } from "./body";
import { createLabelFollower } from "./label";
import {
  clamp,
  clampPitch,
  createVelocityTracker,
  DEG,
  facingYaw,
  fitDistance,
  nearestTurn,
  PITCH_HOME,
  releaseTarget,
  snapYaw,
  stepYaw,
  viewName,
  wrapAngle,
  ZOOM_MAX,
  ZOOM_MIN,
} from "./orbit";
import { regionIndex, regions, type RegionId } from "./regions";
import { createAtlasScene, REGION_SLOTS } from "./scene";
import { clampLayer, LAYER_MAX, washColor, washOf, type AtlasHandle, type AtlasPin, type AtlasProps } from "./values";

export interface ControllerHooks {
  /** The component's current props. */
  props(): AtlasProps;
  /** The highlighted region or pin changed. `spoken` is true when the keyboard moved it. */
  onHover(region: RegionId | null, pinId: string | null, spoken: boolean): void;
  /** The name of the view changed ("Front", "Back left"). */
  onView(name: string): void;
  /** The WebGL context was lost: fall back to the 2D map. */
  onLost(): void;
  onFirstFrame(): void;
}

export interface AtlasController extends AtlasHandle {
  /** Call after every change of props. */
  update(): void;
  resize(width: number, height: number): void;
  /** Handles a key press on the Atlas; returns true when the key was used. */
  key(event: KeyboardEvent): boolean;
  dispose(): void;
}

const HOME: Vec3 = [0, 0.855, 0];
const FIT_WIDTH = 1.08;
const FIT_HEIGHT = 2.0;
const ROTATE_PER_PIXEL = 0.0085;
const PITCH_PER_PIXEL = 0.005;
const IDLE_AFTER_MS = 4000;
const IDLE_SPEED = 0.12; // radians a second
const SPIN_SPEED = 0.6;
const HOVER_MS = 120;
const DIM_MS = 420;
const DIMMED = 0.35;
const DRIFT_EVERY_MS = 125;

export function createController(host: HTMLElement, canvas: HTMLCanvasElement, labelEl: HTMLElement, hooks: ControllerHooks): AtlasController | null {
  const body = getBody();
  const made = createAtlasScene(canvas, body);
  if (!made) return null;
  const scene = made;

  const cam = { yaw: 0, pitch: PITCH_HOME, zoom: 1, tx: HOME[0], ty: HOME[1], tz: HOME[2] };
  let width = host.clientWidth || 1;
  let height = host.clientHeight || 1;
  let fit = 4;
  let disposed = false;

  // What needs doing on the next frame.
  let stopFrame: (() => void) | null = null;
  let dirty = true;
  let cameraDirty = true;
  let regionDirty = true;
  let firstFrame = false;
  let onScreen = true;

  // Per-region state. fx is hatch, opacity, hover, selected; the last three ease towards `goal`.
  const count = regions.length;
  const wash = new Float32Array(REGION_SLOTS * 4);
  const fx = new Float32Array(REGION_SLOTS * 4);
  const goal = new Float32Array(REGION_SLOTS * 4);
  let othersOpacity = 1;
  let fxMoving = false;
  let hasHatch = false;
  let hatchShift = 0;
  let driftClock = 0;

  let focus: RegionId | null = null;
  let hoverRegion: RegionId | null = null;
  let hoverPin = -1;
  let shownPins: readonly AtlasPin[] | undefined;
  let hoverByKey = false;
  let cursor = -1; // keyboard cursor: an index into `regions`
  let yawGoal = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let idling = false;
  let spinning = false;
  let lastView = "";

  const label = createLabelFollower(labelEl);

  // ── camera springs: one writer at a time, see haltCamera()
  const yawSpring = spring(cam.yaw, springs.soft, (v) => {
    cam.yaw = v;
    cameraChanged();
  });
  const pitchSpring = spring(cam.pitch, springs.soft, (v) => {
    cam.pitch = v;
    cameraChanged();
  });
  const zoomSpring = spring(cam.zoom, springs.snappy, (v) => {
    cam.zoom = v;
    cameraChanged();
  });
  // springVec reports on a microtask, so a report can arrive after something else has taken
  // the camera over; `flying` says whether the fly spring is still the one in charge.
  let flying = false;
  const fly = springVec([cam.yaw, cam.pitch, cam.zoom, cam.tx, cam.ty, cam.tz], springs.heavy, (v) => {
    if (!flying) return;
    cam.yaw = v[0]!;
    cam.pitch = v[1]!;
    cam.zoom = v[2]!;
    cam.tx = v[3]!;
    cam.ty = v[4]!;
    cam.tz = v[5]!;
    cameraChanged();
  });
  const layerSpring = spring(clampLayer(hooks.props().layer), springs.soft, (v) => {
    scene.setLayer(v);
    invalidate();
  });

  function haltCamera(): void {
    const at = [cam.yaw, cam.pitch, cam.zoom, cam.tx, cam.ty, cam.tz];
    flying = false;
    fly.jump(at);
    yawSpring.jump(at[0]!);
    pitchSpring.jump(at[1]!);
    zoomSpring.jump(at[2]!);
    cam.yaw = at[0]!;
    cam.pitch = at[1]!;
    cam.zoom = at[2]!;
    cam.tx = at[3]!;
    cam.ty = at[4]!;
    cam.tz = at[5]!;
    yawGoal = cam.yaw;
  }

  function cameraChanged(): void {
    cameraDirty = true;
    invalidate();
  }

  function invalidate(): void {
    dirty = true;
    if (!stopFrame && !disposed) stopFrame = onFrame(tick);
  }

  // ── regions
  function syncRegions(): void {
    const p = hooks.props();
    hasHatch = false;
    for (let i = 0; i < count; i++) {
      const id = regions[i]!.id;
      const w = washOf(p.values?.[id]);
      const c = washColor(w, rgba);
      wash.set(c, i * 4);
      fx[i * 4] = w.hatched ? 1 : 0;
      if (w.hatched && !regions[i]!.internal) hasHatch = true;
      goal[i * 4 + 1] = focus === null || focus === id ? 1 : DIMMED;
      goal[i * 4 + 2] = hoverRegion === id ? 1 : 0;
      goal[i * 4 + 3] = p.selected === id ? 1 : 0;
    }
    goal[(REGION_SLOTS - 1) * 4 + 1] = focus === null ? 1 : DIMMED;
    if (!firstFrame) {
      for (let i = 0; i < REGION_SLOTS; i++) for (let c = 1; c < 4; c++) fx[i * 4 + c] = goal[i * 4 + c]!;
      othersOpacity = goal[(REGION_SLOTS - 1) * 4 + 1]!;
    }
    fxMoving = true;
    regionDirty = true;
    invalidate();
  }

  /** Eases opacity, hover and selection towards their goals. Returns true while anything still moves. */
  function stepFx(dt: number): boolean {
    const quick = reducedMotion.peek();
    let moving = false;
    const ease = (at: number, ms: number) => {
      const from = fx[at]!;
      const to = goal[at]!;
      if (from === to) return;
      const step = dt / (quick ? HOVER_MS : ms);
      fx[at] = Math.abs(to - from) <= step ? to : from + Math.sign(to - from) * step;
      if (fx[at] !== to) moving = true;
    };
    for (let i = 0; i < REGION_SLOTS; i++) {
      ease(i * 4 + 1, DIM_MS);
      ease(i * 4 + 2, HOVER_MS);
      ease(i * 4 + 3, HOVER_MS);
    }
    othersOpacity = fx[(REGION_SLOTS - 1) * 4 + 1]!;
    return moving;
  }

  // ── the frame
  function drifting(): boolean {
    return hasHatch && onScreen && !reducedMotion.peek();
  }

  function tick(dt: number): void {
    if (disposed) return;
    let busy = false;
    if (spinning || idling) {
      cam.yaw += ((spinning ? SPIN_SPEED : IDLE_SPEED) * dt) / 1000;
      yawGoal = cam.yaw;
      cameraDirty = true;
      busy = onScreen;
    }
    if (drifting()) {
      driftClock += dt;
      if (driftClock >= DRIFT_EVERY_MS) {
        hatchShift = (hatchShift + (driftClock / 1000) * Math.SQRT1_2) % 6;
        driftClock = 0;
        scene.setHatchShift(hatchShift);
        dirty = true;
      }
      busy = true;
    }
    if (fxMoving) {
      fxMoving = stepFx(dt);
      regionDirty = true;
      busy = busy || fxMoving;
    }
    if (cameraDirty) {
      cameraDirty = false;
      scene.setCamera({ yaw: cam.yaw, pitch: cam.pitch, distance: fit * cam.zoom, target: [cam.tx, cam.ty, cam.tz] });
      const name = viewName(cam.yaw);
      if (name !== lastView) {
        lastView = name;
        hooks.onView(name);
      }
      if (hoverByKey && hoverRegion) placeLabelAtRegion(hoverRegion);
      dirty = true;
    }
    if (regionDirty) {
      regionDirty = false;
      scene.setRegionData(wash, fx, othersOpacity);
      dirty = true;
    }
    if (dirty) {
      dirty = false;
      scene.render();
      if (!firstFrame) {
        firstFrame = true;
        hooks.onFirstFrame();
      }
    }
    if (!busy && stopFrame) {
      stopFrame();
      stopFrame = null;
    }
  }

  // ── hover and the label
  function setHover(region: RegionId | null, pin: number, byKey: boolean): void {
    if (region === hoverRegion && pin === hoverPin && byKey === hoverByKey) return;
    const shown = hoverRegion !== null || hoverPin >= 0;
    hoverRegion = region;
    hoverPin = pin;
    hoverByKey = byKey;
    if (!shown) label.reset();
    for (let i = 0; i < count; i++) goal[i * 4 + 2] = regions[i]!.id === region ? 1 : 0;
    fxMoving = true;
    const pins = hooks.props().pins ?? [];
    hooks.onHover(region, pin >= 0 ? (pins[pin]?.id ?? null) : null, byKey);
    invalidate();
  }

  function placeLabelAtRegion(id: RegionId): void {
    const a = body.anchors[id];
    const [x, y] = scene.project(a.center);
    label.moveTo(x, y - 30, width, height);
  }

  function pointerPosition(e: PointerEvent | MouseEvent | WheelEvent): [number, number] {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  // ── idle rotation
  function stopIdle(): void {
    idling = false;
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
  }

  function armIdle(): void {
    stopIdle();
    if (disposed || reducedMotion.peek()) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      const p = hooks.props();
      if (disposed || reducedMotion.peek() || drag || focus !== null || p.selected !== null || p.pinMode || !onScreen) return;
      if (host.matches(":focus-within")) return;
      haltCamera();
      setHover(null, -1, false);
      idling = true;
      invalidate();
    }, IDLE_AFTER_MS);
  }

  function activity(): void {
    stopIdle();
    armIdle();
  }

  // ── pointer
  let drag: { id: number; x: number; y: number; startX: number; startY: number; moved: boolean } | null = null;
  const touches = new Map<number, [number, number]>();
  let pinch: { distance: number; zoom: number } | null = null;
  const tracker = createVelocityTracker();

  function onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    activity();
    haltCamera();
    const [x, y] = pointerPosition(e);
    touches.set(e.pointerId, [x, y]);
    canvas.setPointerCapture?.(e.pointerId);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      pinch = { distance: Math.hypot(a![0] - b![0], a![1] - b![1]) || 1, zoom: cam.zoom };
      drag = null;
      return;
    }
    drag = { id: e.pointerId, x, y, startX: x, startY: y, moved: false };
    tracker.reset();
    tracker.push(e.timeStamp, cam.yaw);
  }

  function onPointerMove(e: PointerEvent): void {
    const [x, y] = pointerPosition(e);
    activity();
    if (touches.has(e.pointerId)) touches.set(e.pointerId, [x, y]);
    if (pinch && touches.size >= 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a![0] - b![0], a![1] - b![1]) || 1;
      cam.zoom = clamp((pinch.zoom * pinch.distance) / d, ZOOM_MIN, ZOOM_MAX);
      cameraChanged();
      return;
    }
    if (drag && drag.id === e.pointerId) {
      if (!drag.moved && Math.hypot(x - drag.startX, y - drag.startY) > 4) {
        drag.moved = true;
        setHover(null, -1, false);
        host.dataset.dragging = "";
      }
      if (drag.moved) {
        cam.yaw -= (x - drag.x) * ROTATE_PER_PIXEL;
        cam.pitch = clampPitch(cam.pitch + (y - drag.y) * PITCH_PER_PIXEL);
        yawGoal = cam.yaw;
        tracker.push(e.timeStamp, cam.yaw);
        cameraChanged();
      }
      drag.x = x;
      drag.y = y;
      return;
    }
    if (e.pointerType === "touch") return;
    const hit = scene.pick(x, y);
    setHover(hit.region, hit.pin, false);
    if (hit.region || hit.pin >= 0) label.moveTo(x, y, width, height);
  }

  function onPointerUp(e: PointerEvent): void {
    touches.delete(e.pointerId);
    if (pinch) {
      if (touches.size < 2) pinch = null;
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    drag = null;
    delete host.dataset.dragging;
    if (e.type === "pointercancel") return;
    if (d.moved) {
      const quick = reducedMotion.peek();
      const v = quick ? 0 : tracker.velocity(e.timeStamp);
      yawGoal = quick ? snapYaw(cam.yaw) : releaseTarget(cam.yaw, v);
      yawSpring.jump(cam.yaw);
      yawSpring.set(yawGoal, v);
      return;
    }
    click(d.x, d.y);
  }

  function click(x: number, y: number): void {
    const p = hooks.props();
    const hit = scene.pick(x, y);
    // A click on a pin is about that pin, in pin mode too: the caller decides what it means there.
    if (hit.pin >= 0) {
      const pin = (p.pins ?? [])[hit.pin];
      if (pin) p.onPinSelect?.(pin.id);
      return;
    }
    if (p.pinMode) {
      const ray = scene.ray(x, y);
      const found = raycastBody(ray.origin, ray.direction);
      if (found) p.onPin?.(found.region, found.point);
      return;
    }
    if (hit.region) cursor = regionIndex[hit.region];
    p.onSelect(hit.region);
  }

  function onDoubleClick(e: MouseEvent): void {
    const p = hooks.props();
    if (p.pinMode) return;
    const [x, y] = pointerPosition(e);
    const hit = scene.pick(x, y);
    api.flyTo(hit.region);
    if (hit.region) p.onSelect(hit.region);
  }

  function onWheel(e: WheelEvent): void {
    const from = zoomSpring.resting ? cam.zoom : zoomSpring.target;
    const scale = e.deltaMode === 1 ? 16 : 1;
    const to = clamp(from * Math.exp(e.deltaY * scale * 0.0016), ZOOM_MIN, ZOOM_MAX);
    // At either end of the zoom range the wheel is left alone, so the page can scroll past the body.
    if (Math.abs(to - from) < 1e-4) return;
    e.preventDefault();
    activity();
    if (zoomSpring.resting) {
      haltCamera();
    }
    zoomSpring.set(to);
  }

  function onPointerLeave(): void {
    if (!drag && !hoverByKey) setHover(null, -1, false);
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("dblclick", onDoubleClick);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  const onLost = (e: Event) => {
    e.preventDefault();
    hooks.onLost();
  };
  canvas.addEventListener("webglcontextlost", onLost);

  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          onScreen = entries[entries.length - 1]?.isIntersecting ?? true;
          if (onScreen) invalidate();
        })
      : null;
  observer?.observe(host);

  // ── keyboard cursor
  function moveCursor(step: number): void {
    const start = cursor >= 0 ? cursor : (hooks.props().selected ? regionIndex[hooks.props().selected!] : step > 0 ? -1 : 0);
    cursor = (start + step + count) % count;
    const id = regions[cursor]!.id;
    const a = body.anchors[id];
    // Turn the body when the region faces away from the viewer.
    const sideways = Math.hypot(a.normal[0], a.normal[2]);
    if (sideways > 0.35) {
      const facing = facingYaw(a.normal[0], a.normal[2]);
      if (Math.abs(wrapAngle(facing - yawGoal)) > 80 * DEG) turnTo(nearestTurn(cam.yaw, Math.round(facing / (Math.PI / 4)) * (Math.PI / 4)));
    }
    setHover(id, -1, true);
    placeLabelAtRegion(id);
  }

  function turnTo(yaw: number): void {
    haltCamera();
    yawGoal = yaw;
    yawSpring.set(yaw);
  }

  function regionDistance(id: RegionId): number {
    const r = body.anchors[id].radius;
    return clamp((2.5 * r) / Math.tan((scene.fov * DEG) / 2) / fit, ZOOM_MIN, 1);
  }

  const api: AtlasController = {
    update() {
      const p = hooks.props();
      syncRegions();
      layerSpring.set(clampLayer(p.layer));
      // The pins' buffers are rebuilt only when the caller hands over a different list.
      if (p.pins !== shownPins) {
        shownPins = p.pins;
        scene.setPins(p.pins ?? []);
      }
      if (p.pinMode) host.dataset.pin = "";
      else delete host.dataset.pin;
      if (p.selected !== null || p.pinMode) stopIdle();
      else if (!idling && idleTimer === null) armIdle();
      invalidate();
    },

    resize(w, h) {
      width = Math.max(1, Math.round(w));
      height = Math.max(1, Math.round(h));
      scene.setSize(width, height, Math.min(pixelRatio.peek(), 2));
      fit = fitDistance(FIT_WIDTH, FIT_HEIGHT, scene.fov, width / height);
      cameraChanged();
    },

    key(e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return false;
      const p = hooks.props();
      activity();
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowRight": {
          const from = yawGoal;
          turnTo(stepYaw(from, e.key === "ArrowRight" ? 1 : -1));
          return true;
        }
        case "ArrowUp":
        case "ArrowDown": {
          const next = clamp(Math.round(clampLayer(p.layer)) + (e.key === "ArrowUp" ? 1 : -1), 0, LAYER_MAX);
          p.onLayerChange?.(next);
          return true;
        }
        case "r":
        case "R":
          api.resetView();
          return true;
        case "f":
        case "F": {
          const id = cursor >= 0 ? regions[cursor]!.id : p.selected;
          if (id) api.flyTo(id);
          return true;
        }
        case "]":
        case "[":
          moveCursor(e.key === "]" ? 1 : -1);
          return true;
        case "Enter":
        case " ": {
          const id = hoverRegion ?? (cursor >= 0 ? regions[cursor]!.id : null);
          if (id) p.onSelect(id);
          return true;
        }
        case "Escape":
          cursor = -1;
          setHover(null, -1, false);
          if (focus !== null) api.flyTo(null);
          p.onSelect(null);
          return true;
        case "+":
        case "=":
        case "-": {
          const from = zoomSpring.resting ? cam.zoom : zoomSpring.target;
          if (zoomSpring.resting) haltCamera();
          zoomSpring.set(clamp(from * (e.key === "-" ? 1.2 : 1 / 1.2), ZOOM_MIN, ZOOM_MAX));
          return true;
        }
        default:
          return false;
      }
    },

    rotateTo(degrees, opts) {
      stopIdle();
      const to = nearestTurn(cam.yaw, degrees * DEG);
      haltCamera();
      yawGoal = to;
      if (opts?.immediate) {
        cam.yaw = to;
        yawSpring.jump(to);
        cameraChanged();
      } else yawSpring.set(to);
    },

    resetView(opts) {
      api.flyTo(null, opts);
      const yaw = nearestTurn(cam.yaw, 0);
      const to = [yaw, PITCH_HOME, 1, HOME[0], HOME[1], HOME[2]];
      yawGoal = yaw;
      flying = true;
      if (opts?.immediate) fly.jump(to);
      else fly.set(to);
    },

    flyTo(region, opts) {
      stopIdle();
      focus = region;
      syncRegions();
      haltCamera();
      let to: number[];
      if (region) {
        const a = body.anchors[region];
        const sideways = Math.hypot(a.normal[0], a.normal[2]);
        const yaw = sideways > 0.35 ? nearestTurn(cam.yaw, facingYaw(a.normal[0], a.normal[2])) : cam.yaw;
        to = [yaw, PITCH_HOME, regionDistance(region), a.center[0], a.center[1], a.center[2]];
      } else to = [cam.yaw, cam.pitch, 1, HOME[0], HOME[1], HOME[2]];
      yawGoal = to[0]!;
      flying = true;
      if (opts?.immediate) fly.jump(to);
      else fly.set(to);
      cameraChanged();
    },

    hover(region) {
      cursor = region ? regionIndex[region] : -1;
      setHover(region, -1, region !== null);
      if (region) {
        // Make sure the camera matrices are current before projecting the label's anchor.
        scene.setCamera({ yaw: cam.yaw, pitch: cam.pitch, distance: fit * cam.zoom, target: [cam.tx, cam.ty, cam.tz] });
        placeLabelAtRegion(region);
      }
    },

    spin(on) {
      spinning = on;
      if (on) {
        stopIdle();
        haltCamera();
      } else armIdle();
      invalidate();
    },

    dispose() {
      disposed = true;
      stopIdle();
      stopFrame?.();
      stopFrame = null;
      stopTheme();
      stopMotion();
      stopRatio();
      observer?.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("dblclick", onDoubleClick);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("webglcontextlost", onLost);
      yawSpring.dispose();
      pitchSpring.dispose();
      zoomSpring.dispose();
      layerSpring.dispose();
      fly.dispose();
      label.dispose();
      scene.dispose();
    },
  };

  // ── follow the design tokens
  const stopTheme = effect(() => {
    void colors.value;
    scene.applyTheme();
    syncRegions();
  });
  const stopMotion = effect(() => {
    if (reducedMotion.value) {
      stopIdle();
      haltCamera();
    } else armIdle();
    invalidate();
  });
  const stopRatio = effect(() => {
    void pixelRatio.value;
    api.resize(width, height);
  });

  scene.setLayer(clampLayer(hooks.props().layer));
  api.resize(width, height);
  api.update();
  return api;
}
