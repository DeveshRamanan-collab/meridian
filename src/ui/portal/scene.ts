/**
 * Drives the particle field for the Portal: turns progress events into spawned particles,
 * keeps one ring per metric family, and owns the clock, the gravity well, the collapse into
 * the receipt and the frame subscription.
 *
 * The clock is the only thing that moves the picture. Live, it follows real time and each
 * event's new particles are born over the next short interval, so the stream stays smooth
 * however unevenly events arrive. Frozen, it sits exactly on the last event's `elapsedMs`
 * and particles are born across the stretch of import time the event covers, so the same
 * events always draw the same frame (screenshots, and joining an import already under way).
 */
import { effect } from "@preact/signals";
import type { ImportProgress } from "@/contracts";
import { colors, easeInOut, pixelRatio, rgba, springs, theme } from "@/design/tokens";
import { onFrame } from "@/ui/motion/frame";
import { spring, tween, type Spring } from "@/ui/motion/spring";
import { createRng, type Rng } from "@/util/random";
import { allocateParticles, particleTarget, ringLayout } from "./logic";
import { MAX_RINGS, ParticleField } from "./particles";
import { familyTone } from "./tone";

export type SceneMode = "idle" | "importing" | "hold" | "collapsed";

export interface SceneElements {
  canvas: HTMLCanvasElement;
  /** The square the rings are centred in. One ring unit is 40 percent of its width. */
  stage: HTMLElement;
  /** One circle per ring slot inside the stage's SVG, where 100 user units are one ring unit. */
  guides: readonly (SVGCircleElement | null)[];
}

/** Ring unit as a fraction of the stage's width: the outermost ring edge sits at 80 percent of the half width. */
export const UNIT_OF_STAGE = 0.4;

const COLLAPSE_MS = 1100;

export class PortalScene {
  /** Gravity well, 0..1: set by the Portal from its pointer spring. */
  well = 0;

  private mode: SceneMode = "idle";
  private time = 0;
  private phase = 0;
  private frozen = false;
  private collapse = 0;
  private idle = 1;
  private readonly idleSpring: Spring;
  private stopCollapse: (() => void) | null = null;
  private stopLoop: (() => void) | null = null;
  private readonly stopSignals: () => void;
  private readonly observer: ResizeObserver | null;

  private importId: string | null = null;
  private rng: Rng = createRng("portal");
  private seenEvent = false;
  private lastElapsed = 0;
  private lastEventTime = 0;
  private readonly slots: string[] = [];
  private readonly slotOf = new Map<string, number>();
  private readonly spawned: number[] = [];
  private readonly radius: Spring[] = [];
  private readonly width: Spring[] = [];
  private readonly guideShown: number[] = new Array<number>(MAX_RINGS).fill(-1);
  private unitPx = 1;
  private burstUntil = 0;
  private disposed = false;

  constructor(
    private readonly field: ParticleField,
    private readonly els: SceneElements,
  ) {
    field.seedDust(createRng("portal-dust"));
    for (let i = 0; i < MAX_RINGS; i++) {
      this.radius.push(spring(0.7, springs.soft));
      this.width.push(spring(0.01, springs.soft));
      this.spawned.push(0);
    }
    this.idleSpring = spring(1, springs.soft, (v) => {
      this.idle = v;
    });
    this.stopSignals = effect(() => {
      // Read so a theme, contrast or display change re-applies the look and the size.
      void theme.value;
      void colors.value;
      void pixelRatio.value;
      this.applyLook();
      this.measure();
    });
    this.observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => this.measure()) : null;
    this.observer?.observe(els.canvas);
    this.observer?.observe(els.stage);
    this.wake();
  }

  /** Data particles on screen. */
  get particles(): number {
    return this.field.count;
  }

  /** Reads where the stage is inside the canvas. Cheap; call after anything that may move the layout. */
  measure(): void {
    if (this.disposed) return;
    const c = this.els.canvas.getBoundingClientRect();
    const s = this.els.stage.getBoundingClientRect();
    if (c.width < 1 || c.height < 1) return;
    this.field.resize(c.width, c.height, Math.min(2, Math.max(1, pixelRatio.peek())));
    this.unitPx = Math.max(1, s.width * UNIT_OF_STAGE);
    this.field.setGeometry(s.left - c.left + s.width / 2, s.top - c.top + s.height / 2, this.unitPx);
  }

  private applyLook(): void {
    const night = theme.peek() === "night";
    const ringColors: (readonly number[])[] = [];
    for (let i = 0; i < MAX_RINGS; i++) ringColors.push(rgba(familyTone(this.slots[i] ?? "other")));
    this.field.setLook({ ringColors, brandA: rgba("brandA"), brandB: rgba("brandB"), additive: night ? 0.8 : 0, halo: night ? 0.42 : 0.1 });
  }

  setMode(mode: SceneMode, instant = false): void {
    if (this.disposed || mode === this.mode) return;
    this.mode = mode;
    if (mode === "collapsed") {
      this.idleSpring.set(0);
      this.stopCollapse?.();
      if (instant || this.field.count === 0) {
        this.collapse = 1;
        this.field.clearData();
      } else {
        const from = this.collapse;
        this.stopCollapse = tween(COLLAPSE_MS, (t) => (this.collapse = from + (1 - from) * t), {
          ease: easeInOut,
          onDone: () => {
            this.stopCollapse = null;
            this.field.clearData();
          },
        });
      }
    } else {
      this.stopCollapse?.();
      this.stopCollapse = null;
      this.collapse = 0;
      if (mode === "idle") {
        this.resetData();
        this.frozen = false;
        this.idleSpring.set(1);
      } else {
        this.idleSpring.set(this.field.count > 0 ? 0 : 0.6);
      }
    }
    if (instant) this.idleSpring.jump(this.idleSpring.target);
    this.wake();
  }

  /**
   * A new import begins: old particles go, and the dropped file dissolves from where it was
   * let go (client coordinates), or from the centre when it was chosen with a button.
   */
  begin(dropAt: { x: number; y: number } | null): void {
    if (this.disposed) return;
    this.resetData();
    this.frozen = false;
    let ox = 0;
    let oy = 0;
    if (dropAt) {
      const s = this.els.stage.getBoundingClientRect();
      ox = (dropAt.x - (s.left + s.width / 2)) / this.unitPx;
      oy = (dropAt.y - (s.top + s.height / 2)) / this.unitPx;
      const far = Math.hypot(ox, oy);
      if (far > 1.7) {
        ox *= 1.7 / far;
        oy *= 1.7 / far;
      }
    }
    this.field.burst(ox, oy, this.time, this.rng);
    this.burstUntil = this.time + 2.2;
    this.wake();
  }

  /** Takes one progress event. `frozen` holds the clock on the event's own time. */
  ingest(p: ImportProgress, frozen: boolean): void {
    if (this.disposed) return;
    if (p.importId !== this.importId) {
      this.resetData();
      this.importId = p.importId;
      this.rng = createRng(`portal:${p.importId}`);
    }
    this.frozen = frozen;
    const elapsed = Math.max(0, p.elapsedMs) / 1000;
    let t0: number;
    let t1: number;
    if (frozen) {
      t0 = this.seenEvent ? Math.min(this.lastElapsed, elapsed) : 0;
      t1 = elapsed;
      this.time = elapsed;
    } else if (!this.seenEvent && elapsed > 1.5) {
      // Joining an import already under way: what was counted earlier is already on its ring.
      t0 = this.time - Math.min(elapsed, 20);
      t1 = this.time;
    } else {
      const gap = this.seenEvent ? Math.min(0.8, Math.max(0.03, this.time - this.lastEventTime)) : 0.2;
      t0 = this.time;
      t1 = this.time + gap;
    }
    this.seenEvent = true;
    this.lastElapsed = elapsed;
    this.lastEventTime = this.time;

    const counts = p.familyCounts ?? {};
    const target = allocateParticles(counts, particleTarget(p, this.field.capacity));
    const fresh = Object.keys(target)
      .filter((k) => !this.slotOf.has(k))
      .sort((a, b) => counts[a]! - counts[b]! || (a < b ? -1 : 1));
    const firstNew = this.slots.length;
    for (const k of fresh) {
      if (this.slots.length < MAX_RINGS) {
        this.slotOf.set(k, this.slots.length);
        this.slots.push(k);
      } else {
        this.slotOf.set(k, MAX_RINGS - 1); // more families than rings: the last ring takes the rest
      }
    }
    if (fresh.length > 0) this.applyLook();

    const want = new Array<number>(MAX_RINGS).fill(0);
    for (const k of Object.keys(target)) want[this.slotOf.get(k)!] += target[k]!;
    for (let s = 0; s < this.slots.length; s++) {
      const need = want[s]! - this.spawned[s]!;
      if (need > 0) this.spawned[s] += this.field.spawn(s, need, t0, t1, this.rng);
    }

    let total = 0;
    for (let s = 0; s < this.slots.length; s++) total += this.spawned[s]!;
    const layout = ringLayout(this.slots.map((_, s) => (total > 0 ? this.spawned[s]! / total : 0)));
    layout.forEach((ring, s) => {
      if (frozen || s >= firstNew) {
        this.radius[s]!.jump(ring.radius);
        this.width[s]!.jump(ring.width);
      } else {
        this.radius[s]!.set(ring.radius);
        this.width[s]!.set(ring.width);
      }
    });
    if (this.mode !== "idle" && this.mode !== "collapsed" && this.field.count > 0) {
      if (frozen) this.idleSpring.jump(0);
      else this.idleSpring.set(0);
    }
    this.wake();
  }

  private resetData(): void {
    this.field.clearData();
    this.importId = null;
    this.seenEvent = false;
    this.slots.length = 0;
    this.slotOf.clear();
    this.spawned.fill(0);
  }

  private wake(): void {
    if (this.disposed || this.stopLoop) return;
    this.stopLoop = onFrame(this.frame);
  }

  private sleep(): void {
    this.stopLoop?.();
    this.stopLoop = null;
    this.field.blank();
  }

  private readonly frame = (dtMs: number): void => {
    const dt = dtMs / 1000;
    if (!this.frozen) this.time += dt;
    this.phase += dt * (0.2 + 1.5 * this.well);

    const guidesOn = this.mode === "importing" || this.mode === "hold";
    for (let s = 0; s < MAX_RINGS; s++) {
      const live = s < this.slots.length;
      const r = this.radius[s]!.value;
      const w = this.width[s]!.value;
      // Dense rings would burn out to white when light is added, so each ring dims with its own crowding.
      const area = 2 * Math.PI * r * (2.5 * w) * this.unitPx * this.unitPx;
      const crowding = area > 0 ? (this.spawned[s]! * 7) / area : 0;
      this.field.setRing(s, r, w, live ? Math.min(1, Math.max(0.2, 1.1 / (1 + 0.5 * crowding))) : 0);
      const guide = this.els.guides[s];
      const shown = live && guidesOn ? Math.round(r * 1000) / 10 : 0;
      if (guide && this.guideShown[s] !== shown) {
        this.guideShown[s] = shown;
        guide.setAttribute("r", String(shown));
        guide.style.opacity = shown > 0 ? String(1 - this.collapse) : "0";
      }
    }

    this.field.draw({ time: this.time, phase: this.phase, idle: this.idle, well: this.well, collapse: this.collapse });

    // Nothing left to show once the rings have collapsed and the burst has faded: stop drawing.
    if (this.mode === "collapsed" && this.collapse >= 1 && this.idle < 0.004 && this.time > this.burstUntil) this.sleep();
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopLoop?.();
    this.stopLoop = null;
    this.stopCollapse?.();
    this.stopSignals();
    this.observer?.disconnect();
    this.idleSpring.dispose();
    for (const s of this.radius) s.dispose();
    for (const s of this.width) s.dispose();
    this.field.dispose();
  }
}
