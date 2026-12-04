/**
 * The Portal: where a weekly Apple Health export enters Meridian (PLAN.md 8 and 12.6).
 *
 *   <Portal state="importing" progress={progress} receipt={null} onFile={…} onCancel={…} />
 *
 * Driven only by props: `ImportProgress` while importing and `ImportReceipt` afterwards. It
 * draws a drop zone that behaves like a gravity well, then particles spiralling into one ring
 * per metric family (scene.ts and particles.ts), with the real step, a phase rail, live
 * counters, throughput and the time remaining around it. With reduced motion on, or without
 * WebGL2, the same words, counters and buttons appear around a plain progress bar.
 *
 * Also exported: `ReceiptSummary` (the receipt's headline and count tiles, for the Week
 * screen) and `PortalPill` (a 28 px progress pill for the top bar).
 *
 * File names, type names and messages come from the export and are rendered as text only.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ImportProgress, ImportReceipt } from "@/contracts";
import { dur, easeOut, reducedMotion, springs } from "@/design/tokens";
import { formatBytes, formatInt, formatNumber, formatPercent, formatSeconds } from "@/ui/format";
import { spring, tween, type Spring } from "@/ui/motion/spring";
import {
  IDENTICAL_HEADLINE,
  PARTICLE_BUDGET,
  Throughput,
  bytesFraction,
  estimateRemainingSeconds,
  familyLabel,
  overallFraction,
  particleTarget,
  phaseIndex,
  phaseLabel,
  phaseSentence,
  railPosition,
  railSteps,
  receiptCounts,
  recordsPerParticle,
  remainingLabel,
  reviewHeadline,
  stepSentence,
  stopCopy,
  topFamilies,
} from "./logic";
import { IDLE_RING_RADIUS, MAX_RINGS, ParticleField } from "./particles";
import { PortalScene, type SceneMode } from "./scene";
import { familyToneVar } from "./tone";
import "./portal.css";

export type PortalState = "idle" | "over" | "importing" | "review" | "done" | "failed" | "cancelled";

export interface PortalProps {
  state: PortalState;
  /** The latest progress event while importing. */
  progress: ImportProgress | null;
  /** The receipt once there is one: review, done, failed, cancelled. */
  receipt: ImportReceipt | null;
  fileName?: string;
  /** Why an import stopped when there is no receipt to say so (a file that is not an export, a broken read). */
  problem?: string;
  /** An export waiting in Downloads: "New Health export found in Downloads (612 MB)". */
  found?: { name: string; bytes: number } | null;
  /** A file was dropped or picked. */
  onFile(file: File): void;
  /** "Choose a file…": the host opens a file dialog. Without it a hidden file input is used. */
  onPick?(): void;
  /** Import the export found in Downloads. */
  onImportFound?(): void;
  /** Always reachable while importing. */
  onCancel(): void;
  /** Done: read the full receipt. */
  onOpenReceipt?(): void;
  /** Review: open the review screen. */
  onReview?(): void;
  onRetry?(): void;
  /**
   * Screenshots and tests: hold the particle clock on the last progress event and skip the
   * count-ups and the collapse, so the same props always draw the same frame.
   */
  frozen?: boolean;
  class?: string;
}

const MODE: Record<PortalState, SceneMode> = {
  idle: "idle",
  over: "idle",
  importing: "importing",
  review: "hold",
  done: "collapsed",
  failed: "collapsed",
  cancelled: "collapsed",
};

const EYEBROW: Record<PortalState, string> = {
  idle: "Import",
  over: "Import",
  importing: "Importing",
  review: "Waiting for review",
  done: "Imported",
  failed: "Not imported",
  cancelled: "Cancelled",
};

let markSerial = 0;

// ───────────────────────────────────────────────────────────── small pieces

/**
 * A number that counts to its value: from zero over `durationMs` when it first appears, then
 * from wherever it is when the value changes. Screen readers get the final value at once.
 */
function RollingNumber(props: { value: number; durationMs?: number; instant?: boolean; format?: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  const format = props.format ?? formatInt;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const to = props.value;
    const from = shown.current;
    if (props.instant || from === to || !Number.isFinite(to)) {
      shown.current = Number.isFinite(to) ? to : 0;
      el.textContent = format(to);
      return;
    }
    el.textContent = format(from);
    return tween(
      props.durationMs ?? 600,
      (t) => {
        shown.current = t >= 1 ? to : from + (to - from) * t;
        el.textContent = format(shown.current);
      },
      { ease: easeOut },
    );
  }, [props.value, props.instant]);
  return (
    <>
      <span class="visually-hidden">{format(props.value)}</span>
      <span ref={ref} aria-hidden="true" />
    </>
  );
}

function Sparkline(props: { values: readonly number[]; slots: number; label: string }) {
  const w = 200;
  const h = 40;
  const { values, slots } = props;
  let max = 1;
  for (const v of values) if (v > max) max = v;
  max *= 1.12;
  const step = w / Math.max(1, slots - 1);
  const pts = values.map((v, i) => [w - (values.length - 1 - i) * step, h - 2 - (Math.max(0, v) / max) * (h - 5)] as const);
  const line = pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const first = pts[0];
  const area = first ? `${line} L${w} ${h} L${first[0].toFixed(1)} ${h} Z` : "";
  return (
    <svg class="portal-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={props.label}>
      <line class="portal-spark-base" x1="0" y1={h - 0.5} x2={w} y2={h - 0.5} vector-effect="non-scaling-stroke" />
      {pts.length > 1 ? (
        <>
          <path class="portal-spark-area" d={area} />
          <path class="portal-spark-line" d={line} vector-effect="non-scaling-stroke" />
        </>
      ) : null}
    </svg>
  );
}

function Icon(props: { name: "drop" | "check" | "same" | "stop" | "alert" | "close" }) {
  const paths: Record<typeof props.name, string> = {
    drop: "M12 3.5v11.5M7.5 10.5 12 15l4.5-4.5M4.5 19.5h15",
    check: "M5 12.5l4.5 4.5L19 7.5",
    same: "M6 9.5h12M6 14.5h12",
    stop: "M7 7h10v10H7z",
    alert: "M12 7v6.5M12 17v.2",
    close: "M7 7l10 10M17 7 7 17",
  };
  return (
    <svg class="portal-icon" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <path d={paths[props.name]} />
    </svg>
  );
}

function Button(props: { primary?: boolean; onClick?: () => void; children: ComponentChildren; class?: string }) {
  return (
    <button type="button" class={`portal-btn${props.primary ? " is-primary" : ""}${props.class ? ` ${props.class}` : ""}`} onClick={props.onClick}>
      {props.children}
    </button>
  );
}

// ───────────────────────────────────────────────────────────── receipt summary

export interface ReceiptSummaryProps {
  receipt: ImportReceipt;
  /** Show the final counts at once instead of counting up over 600 ms. */
  instant?: boolean;
  class?: string;
}

/** The receipt in brief: its headline, six counts, and how long the import took. */
export function ReceiptSummary(props: ReceiptSummaryProps) {
  const { receipt } = props;
  const c = receiptCounts(receipt);
  const meta = (
    <p class="receipt-meta t-12 c-3">
      <span>{formatSeconds(receipt.durationMs / 1000)}</span>
      <span>{formatNumber(receipt.mbPerSecond, receipt.mbPerSecond < 10 ? 1 : 0)} MB/s</span>
      <span>{formatInt(c.recordsScanned)} records scanned</span>
    </p>
  );
  if (receipt.outcome === "identical") {
    return (
      <div class={`receipt-summary is-identical${props.class ? ` ${props.class}` : ""}`}>
        <p class="receipt-headline t-20">{IDENTICAL_HEADLINE}</p>
        {meta}
      </div>
    );
  }
  const tiles: { label: string; value: number; note?: string }[] = [
    // Every new entry: records, and also workouts, daily activity summaries and the like (NOTES S53), so not "records".
    { label: "New entries", value: c.byClass.new },
    { label: "Late additions", value: c.byClass.late_addition },
    { label: "Revisions", value: c.byClass.revision },
    { label: "Possible removals", value: c.byClass.possible_removal },
    { label: "Unknown types", value: c.unknownTypes },
    { label: "Malformed skipped", value: c.malformedSkipped },
  ];
  if (c.byClass.unit_change > 0) tiles.push({ label: "Unit changes", value: c.byClass.unit_change });
  if (c.byClass.source_rename > 0) tiles.push({ label: "Renamed sources", value: c.byClass.source_rename });
  return (
    <div class={`receipt-summary${props.class ? ` ${props.class}` : ""}`}>
      <p class="receipt-headline t-20">{receipt.headline}</p>
      <dl class="receipt-tiles">
        {tiles.map((t) => (
          <div class={`receipt-tile surface-flat${t.value === 0 ? " is-zero" : ""}`} key={t.label}>
            <dt class="t-12 c-3">{t.label}</dt>
            <dd class="t-28">
              <RollingNumber value={t.value} instant={props.instant} />
            </dd>
          </div>
        ))}
      </dl>
      {meta}
    </div>
  );
}

// ───────────────────────────────────────────────────────────── pill

export interface PortalPillProps {
  progress: ImportProgress | null;
  onCancel(): void;
  /** Go back to the Portal. Without it the pill is a status, not a button. */
  onOpen?(): void;
  class?: string;
}

/** Import progress for the top bar while the user is elsewhere: phase, percent and Cancel, 28 px high. */
export function PortalPill(props: PortalPillProps) {
  const p = props.progress;
  const fraction = overallFraction(p);
  const sentence = p ? phaseSentence(p.phase) : "Starting the import";
  const inner = (
    <>
      <span class="portal-pill-ring" style={{ "--p": String(fraction) } as JSX.CSSProperties} aria-hidden="true" />
      <span class="portal-pill-phase truncate">{p ? phaseLabel(p.phase) : "Starting"}</span>
      <span class="portal-pill-pct num">{formatPercent(fraction)}</span>
    </>
  );
  return (
    <div class={`portal-pill${props.class ? ` ${props.class}` : ""}`} role="group" aria-label="Import in progress">
      <span
        class="visually-hidden"
        role="progressbar"
        aria-label="Import progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuetext={`${formatPercent(fraction)}, ${sentence}`}
      />
      {props.onOpen ? (
        <button type="button" class="portal-pill-main" onClick={props.onOpen} title={sentence}>
          {inner}
        </button>
      ) : (
        <span class="portal-pill-main" title={sentence}>
          {inner}
        </span>
      )}
      <button type="button" class="portal-pill-cancel" onClick={props.onCancel} aria-label="Cancel import" title="Cancel import">
        <Icon name="close" />
      </button>
    </div>
  );
}

// ───────────────────────────────────────────────────────────── the Portal

function hasFiles(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  return !!types && Array.from(types).includes("Files");
}

export function Portal(props: PortalProps) {
  const reduced = reducedMotion.value;
  const [glFailed, setGlFailed] = useState(false);
  const plain = reduced || glFailed;
  const frozen = props.frozen === true;
  const { state, receipt } = props;
  const p = props.progress;

  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const guideRefs = useRef<(SVGCircleElement | null)[]>([]);
  const sceneRef = useRef<PortalScene | null>(null);
  const wellRef = useRef<Spring | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [dragging, setDragging] = useState(false);
  const live = useRef({ dragging: false, depth: 0, near: 0, hover: 0, drop: null as { x: number; y: number; at: number } | null, prevState: state });
  const markId = useMemo(() => `portal-mark-${++markSerial}`, []);

  // Progress events feed the throughput series as they are seen, in order, once each.
  const meter = useMemo(() => ({ throughput: new Throughput(), last: null as ImportProgress | null, importId: null as string | null, fraction: 0 }), []);
  if (p !== meter.last) {
    if (p) {
      if (p.importId !== meter.importId) {
        meter.throughput.reset();
        meter.importId = p.importId;
        meter.fraction = 0;
      }
      meter.throughput.push(p.elapsedMs, p.bytesRead, p.mbPerSecond);
      meter.fraction = Math.max(meter.fraction, overallFraction(p)); // never runs backwards
    }
    meter.last = p;
  }

  // The particle scene exists only when motion is allowed and WebGL2 is there.
  useLayoutEffect(() => {
    if (reduced || glFailed) return;
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const field = ParticleField.create(canvas, PARTICLE_BUDGET);
    if (!field) {
      setGlFailed(true);
      return;
    }
    const scene = new PortalScene(field, { canvas, stage, guides: guideRefs.current });
    scene.setMode(MODE[propsRef.current.state], true);
    sceneRef.current = scene;
    const lost = (e: Event) => {
      e.preventDefault();
      setGlFailed(true);
    };
    canvas.addEventListener("webglcontextlost", lost);
    return () => {
      canvas.removeEventListener("webglcontextlost", lost);
      sceneRef.current = null;
      scene.dispose();
    };
  }, [reduced, glFailed]);

  // State changes: a fresh import dissolves the dropped file; finishing collapses the rings.
  useLayoutEffect(() => {
    const scene = sceneRef.current;
    const prev = live.current.prevState;
    live.current.prevState = state;
    if (!scene) return;
    scene.measure();
    if (state === "importing" && prev !== "importing" && prev !== "review" && !frozen) {
      const d = live.current.drop;
      scene.begin(d && performance.now() - d.at < 5000 ? d : null);
      live.current.drop = null;
    }
    scene.setMode(MODE[state], frozen);
  }, [state, frozen, plain]);

  useLayoutEffect(() => {
    if (p) sceneRef.current?.ingest(p, frozen);
  }, [p, frozen, plain]);

  // The gravity well: a spring that the ring (CSS) and the dust (WebGL) both follow.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const well = spring(0, springs.soft, (v) => {
      root.style.setProperty("--well", v.toFixed(3));
      if (sceneRef.current) sceneRef.current.well = v;
    });
    wellRef.current = well;

    const droppable = () => {
      const s = propsRef.current.state;
      return s !== "importing" && s !== "review";
    };
    const retarget = () => {
      const l = live.current;
      const over = droppable() && (propsRef.current.state === "over" || l.dragging);
      well.set(over ? 0.38 + 0.62 * l.near : droppable() ? 0.24 * l.hover : 0);
    };
    const nearness = (x: number, y: number) => {
      const stage = stageRef.current;
      if (!stage) return 0;
      const r = stage.getBoundingClientRect();
      const reach = Math.max(260, r.width) * 1.25;
      const t = Math.min(1, Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2)) / reach);
      return 1 - t * t * (3 - 2 * t);
    };
    const setDrag = (on: boolean) => {
      live.current.dragging = on;
      setDragging(on);
    };
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      live.current.depth++;
      if (droppable()) setDrag(true);
      retarget();
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // without this the browser refuses the drop
      if (e.dataTransfer) e.dataTransfer.dropEffect = droppable() ? "copy" : "none";
      live.current.near = nearness(e.clientX, e.clientY);
      retarget();
    };
    const onLeave = () => {
      live.current.depth = Math.max(0, live.current.depth - 1);
      if (live.current.depth > 0) return;
      live.current.near = 0;
      setDrag(false);
      retarget();
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // never let the browser navigate to the dropped file
      const file = e.dataTransfer?.files?.[0];
      live.current.depth = 0;
      live.current.near = 0;
      const ok = droppable();
      setDrag(false);
      if (file && ok) {
        live.current.drop = { x: e.clientX, y: e.clientY, at: performance.now() };
        propsRef.current.onFile(file);
      }
      retarget();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      live.current.hover = nearness(e.clientX, e.clientY);
      retarget();
    };
    const onOut = () => {
      live.current.hover = 0;
      retarget();
    };
    root.addEventListener("dragenter", onEnter);
    root.addEventListener("dragover", onOver);
    root.addEventListener("dragleave", onLeave);
    root.addEventListener("drop", onDrop);
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onOut);
    live.current.dragging = false;
    retarget();
    return () => {
      root.removeEventListener("dragenter", onEnter);
      root.removeEventListener("dragover", onOver);
      root.removeEventListener("dragleave", onLeave);
      root.removeEventListener("drop", onDrop);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onOut);
      wellRef.current = null;
      well.dispose();
    };
  }, []);

  // The host can say a file is over the window (`state="over"`) before it reaches the Portal.
  useEffect(() => {
    const well = wellRef.current;
    if (!well) return;
    const l = live.current;
    const droppable = state !== "importing" && state !== "review";
    const over = droppable && (state === "over" || l.dragging);
    well.set(over ? 0.38 + 0.62 * l.near : droppable ? 0.24 * l.hover : 0);
  }, [state, dragging]);

  const pick = () => {
    if (props.onPick) props.onPick();
    else inputRef.current?.click();
  };
  const picked = (e: JSX.TargetedEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (file) props.onFile(file);
  };

  // ── words and numbers
  const over = (state === "idle" || state === "over") && (state === "over" || dragging);
  const working = state === "importing";
  const fraction = working ? meter.fraction : state === "review" ? 0.99 : state === "done" ? 1 : 0;
  const percent = formatPercent(fraction);
  const sentence = stepSentence(p);
  const counts = receipt ? receiptCounts(receipt) : null;
  const identical = receipt?.outcome === "identical";
  const fileName = props.fileName ?? receipt?.archiveName ?? "";
  const totalBytes = p?.bytesTotal ?? null;
  const bytesLine = p ? (totalBytes ? `${formatBytes(p.bytesRead)} of ${formatBytes(totalBytes)}` : `${formatBytes(p.bytesRead)} read`) : "";
  // Without a receipt the host's own explanation is the whole story: the import never started.
  const stop =
    state === "failed" && !receipt && props.problem
      ? { title: "This file was not imported", lines: [props.problem, "Your data is unchanged."], next: "" }
      : state === "failed" || state === "cancelled"
        ? stopCopy(state, receipt)
        : null;

  let announce = "";
  if (working) announce = p ? phaseSentence(p.phase) : "Starting the import";
  else if (state === "review") announce = reviewHeadline(counts?.needsReview ?? 0);
  else if (state === "done") announce = identical ? IDENTICAL_HEADLINE : (receipt?.headline ?? "Import finished");
  else if (stop) announce = `${stop.title}. ${stop.lines.join(" ")} ${stop.next}`;

  const steps = railSteps(working ? (p?.phase ?? null) : state === "review" ? "review" : null);
  const position = railPosition(working ? (p?.phase ?? null) : state === "review" ? "review" : null);

  // ── the stage: the ring mark, the family ring guides, and what sits in the centre
  const ringR = IDLE_RING_RADIUS * 100;
  const showArc = plain && (working || state === "review");
  let core: ComponentChildren = null;
  if (working) {
    core = (
      <>
        <span class="portal-core-big">{percent}</span>
        <span class="t-12 c-2">{p ? `${formatBytes(p.bytesRead)} read` : "Starting"}</span>
      </>
    );
  } else if (state === "review") {
    core = (
      <>
        <span class="portal-core-big">{formatInt(counts?.needsReview ?? 0)}</span>
        <span class="t-12 c-2">to review</span>
      </>
    );
  } else if (state === "done") {
    core = (
      <>
        <Icon name={identical ? "same" : "check"} />
        <span class="t-12 c-2">{identical ? "Identical" : "Published"}</span>
      </>
    );
  } else if (state === "failed") {
    core = (
      <>
        <Icon name="alert" />
        <span class="t-12 c-2">Unchanged</span>
      </>
    );
  } else if (state === "cancelled") {
    core = (
      <>
        <Icon name="stop" />
        <span class="t-12 c-2">Unchanged</span>
      </>
    );
  } else {
    core = (
      <>
        <Icon name="drop" />
        <span class="t-12 c-2">{over ? "Release" : "export.zip"}</span>
      </>
    );
  }

  const stage = (
    <div class="portal-stage" ref={stageRef}>
      <svg class="portal-mark" viewBox="-125 -125 250 250" aria-hidden="true">
        <defs>
          <linearGradient id={markId} gradientUnits="userSpaceOnUse" x1="-70" y1="-70" x2="70" y2="70">
            <stop offset="0" class="portal-stop-a" />
            <stop offset="1" class="portal-stop-b" />
          </linearGradient>
          <filter id={`${markId}-glow`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>
        <g class="portal-guides">
          {Array.from({ length: MAX_RINGS }, (_, i) => (
            <circle
              key={i}
              r="0"
              ref={(el: SVGCircleElement | null) => {
                guideRefs.current[i] = el;
              }}
            />
          ))}
        </g>
        <g class="portal-ring">
          <circle class="portal-well-ring" r={ringR * 0.74} />
          <circle class="portal-well-ring" r={ringR * 0.53} />
          <circle class="portal-well-ring" r={ringR * 0.37} />
          <path class="portal-meridian" d={`M0 ${-ringR} A ${ringR * 0.44} ${ringR} 0 0 1 0 ${ringR}`} />
          <path class="portal-meridian is-far" d={`M0 ${-ringR} A ${ringR * 0.44} ${ringR} 0 0 0 0 ${ringR}`} />
          <circle class="portal-ring-track" r={ringR} />
          <circle class="portal-ring-glow" r={ringR} stroke={`url(#${markId})`} filter={`url(#${markId}-glow)`} />
          <circle
            class="portal-ring-line"
            r={ringR}
            stroke={`url(#${markId})`}
            pathLength={1}
            transform="rotate(-90)"
            style={showArc ? { strokeDasharray: `${fraction.toFixed(4)} 1` } : undefined}
          />
        </g>
      </svg>
      <div class="portal-core" aria-hidden={working ? "true" : undefined}>
        {core}
      </div>
    </div>
  );

  // ── the words beside it
  let info: ComponentChildren;
  if (working) {
    const families = topFamilies(p?.familyCounts, 5);
    const largest = families[0]?.count ?? 0;
    const rate = meter.throughput.mbPerSecond;
    const reading = p ? phaseIndex(p.phase) <= phaseIndex("scan") : true;
    const remaining = p && reading ? estimateRemainingSeconds(p.bytesRead, p.bytesTotal, meter.throughput.bytesPerSecond) : null;
    const perPoint = p && !plain ? recordsPerParticle(p.records, particleTarget(p)) : null;
    const bytesPct = p ? bytesFraction(p) : null;
    info = (
      <div class="portal-info">
        <div class="portal-step-box">
          <h2 class="portal-step t-20">{sentence}</h2>
        </div>
        <div
          class="portal-meter"
          role="progressbar"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
          aria-valuetext={`${percent}, ${p ? phaseSentence(p.phase) : "Starting the import"}`}
        >
          {plain ? (
            <div class="portal-bar">
              <span style={{ width: `${(fraction * 100).toFixed(2)}%` }} />
            </div>
          ) : null}
          <ol class="portal-rail" aria-hidden="true">
            {steps.map((s) => (
              <li key={s.phase} data-status={s.status} title={s.label} />
            ))}
          </ol>
          <p class="portal-rail-caption t-12 c-3" aria-hidden="true">
            <span>{position ? `Step ${formatInt(position.step)} of ${formatInt(position.of)}` : "Starting"}</span>
            <span class="c-2">
              {p ? phaseLabel(p.phase) : ""}
              {plain ? ` · ${percent}` : ""}
            </span>
          </p>
        </div>
        <div class="portal-counters">
          <div class="portal-records">
            <p class="eyebrow">Records so far</p>
            <p class="portal-hero">
              <RollingNumber value={p?.records ?? 0} durationMs={dur.base} instant={frozen} />
            </p>
            <p class="t-12 c-3">{perPoint ? `Each point is about ${formatInt(perPoint)} ${perPoint === 1 ? "record" : "records"}` : " "}</p>
          </div>
          <ul class="portal-families" aria-label="Largest families so far">
            {Array.from({ length: 5 }, (_, i) => {
              const f = families[i];
              if (!f) return <li class="portal-family is-empty" key={`empty-${i}`} aria-hidden="true" />;
              return (
                <li class="portal-family" key={f.id} style={{ "--tone": familyToneVar(f.id) } as JSX.CSSProperties}>
                  <span class="portal-dot" aria-hidden="true" />
                  <span class="portal-family-name t-13 truncate">{familyLabel(f.id)}</span>
                  <span class="portal-family-bar" aria-hidden="true">
                    <span style={{ width: `${largest > 0 ? ((f.count / largest) * 100).toFixed(1) : 0}%` }} />
                  </span>
                  <span class="portal-family-count t-13 num">{formatInt(f.count)}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <div class="portal-flow">
          <div class="portal-flow-cell">
            <p class="eyebrow">Throughput</p>
            <p class="portal-flow-value">
              <span class="t-20">{rate === null ? "—" : formatNumber(rate, rate < 10 ? 1 : 0)}</span>
              <span class="t-12 c-3"> MB/s</span>
            </p>
            <Sparkline values={meter.throughput.series} slots={48} label={rate === null ? "Throughput" : `Throughput, now ${formatNumber(rate, 0)} megabytes a second`} />
          </div>
          <div class="portal-flow-cell">
            <p class="eyebrow">Time remaining</p>
            <p class="portal-flow-value t-20">{reading ? remainingLabel(remaining) : "Finishing up"}</p>
            <p class="t-12 c-3">{bytesPct !== null && reading ? `${bytesLine} read` : bytesLine || " "}</p>
          </div>
        </div>
      </div>
    );
  } else if (state === "review") {
    info = (
      <div class="portal-info">
        <h2 class="portal-title t-28">{reviewHeadline(counts?.needsReview ?? 0)}</h2>
        {receipt?.headline ? <p class="portal-lede t-15 c-2">{receipt.headline}</p> : null}
        <div class="portal-meter" aria-hidden="true">
          <ol class="portal-rail">
            {steps.map((s) => (
              <li key={s.phase} data-status={s.status} title={s.label} />
            ))}
          </ol>
          <p class="portal-rail-caption t-12 c-3">
            <span>Staged, not yet published</span>
            <span class="c-2">Review</span>
          </p>
        </div>
        <div class="portal-actions">
          {props.onReview ? (
            <Button primary onClick={props.onReview}>
              Review
            </Button>
          ) : null}
        </div>
      </div>
    );
  } else if (state === "done" && receipt) {
    info = (
      <div class="portal-info">
        <ReceiptSummary receipt={receipt} instant={frozen} />
        <div class="portal-actions">
          {props.onOpenReceipt ? (
            <Button primary onClick={props.onOpenReceipt}>
              Read the receipt
            </Button>
          ) : null}
          <Button onClick={pick}>Import another…</Button>
        </div>
      </div>
    );
  } else if (state === "done") {
    info = (
      <div class="portal-info">
        <h2 class="portal-title t-28">Import finished</h2>
        <div class="portal-actions">
          {props.onOpenReceipt ? (
            <Button primary onClick={props.onOpenReceipt}>
              Read the receipt
            </Button>
          ) : null}
        </div>
      </div>
    );
  } else if (stop) {
    info = (
      <div class="portal-info">
        <h2 class="portal-title t-28">{stop.title}</h2>
        <div class="portal-lede t-15 c-2">
          {stop.lines.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {stop.next ? <p class="c-1">{stop.next}</p> : null}
        </div>
        <div class="portal-actions">
          {props.onRetry ? (
            <Button primary onClick={props.onRetry}>
              {state === "cancelled" ? "Import again" : "Try again"}
            </Button>
          ) : null}
          <Button primary={!props.onRetry} onClick={pick}>
            Choose a file…
          </Button>
        </div>
      </div>
    );
  } else {
    const found = props.found ?? null;
    info = (
      <div class="portal-info">
        <h2 class="portal-title t-28">{over ? "Release to import" : "Drop your Health export here"}</h2>
        {found ? (
          <div class="portal-found surface-flat">
            <div class="portal-found-text">
              <p class="t-13 w-500">New Health export found in Downloads ({formatBytes(found.bytes)})</p>
              <p class="t-12 c-3 mono truncate">{found.name}</p>
            </div>
            {props.onImportFound ? (
              <Button primary onClick={props.onImportFound}>
                Import it
              </Button>
            ) : null}
          </div>
        ) : null}
        <div class="portal-actions">
          <Button primary={!found || !props.onImportFound} onClick={pick}>
            Choose a file…
          </Button>
        </div>
      </div>
    );
  }

  const quiet =
    working ? "Nothing changes until you publish. You can keep browsing while this runs." : state === "review" || state === "idle" || state === "over" ? "Nothing changes until you publish." : "";

  return (
    <section
      ref={rootRef}
      class={`portal surface-glass${props.class ? ` ${props.class}` : ""}`}
      data-state={state}
      data-mode={plain ? "plain" : "particles"}
      data-over={over ? "" : undefined}
      aria-label="Import a Health export"
    >
      {reduced ? null : <canvas class="portal-canvas" ref={canvasRef} aria-hidden="true" />}
      <header class="portal-head">
        <div class="portal-head-text">
          <p class="eyebrow">{EYEBROW[state]}</p>
          <p class="portal-file t-13 c-2 truncate">
            {fileName || (working ? "Health export" : " ")}
            {fileName && totalBytes && working ? ` · ${formatBytes(totalBytes)}` : ""}
          </p>
        </div>
        {working ? (
          <Button class="portal-cancel" onClick={props.onCancel}>
            Cancel
          </Button>
        ) : null}
      </header>
      <div class="portal-body">
        {stage}
        {info}
      </div>
      <p class="portal-quiet t-12 c-3">{quiet || " "}</p>
      <p class="visually-hidden" role="status" aria-live="polite">
        {announce}
      </p>
      {props.onPick ? null : <input ref={inputRef} class="visually-hidden" type="file" accept=".zip,.xml,application/zip,text/xml" tabIndex={-1} aria-hidden="true" onChange={picked} />}
    </section>
  );
}
