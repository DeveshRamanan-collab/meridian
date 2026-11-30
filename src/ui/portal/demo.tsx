/**
 * Demo for the Portal (preview name "portal").
 *
 * A scripted, invented import drives it: a 600 MB archive with about 1.1 million records in
 * nine families, a 12 second import played back in 6. Nothing here is real health data.
 *
 *   window.demo.run()            play the import
 *   window.demo.drop()           drop a file on the ring, then play
 *   window.demo.progress(0.6)    a still, repeatable frame 60 percent of the way through
 *   window.demo.state("done")    a still of any state: idle, over, importing, review, done,
 *                                identical, failed, cancelled
 */
import { options } from "preact";
import { signal } from "@preact/signals";
import type { ChangeClass, ChangeGroup, ImportPhase, ImportProgress, ImportReceipt } from "@/contracts";
import { DemoSection, markReady, mountDemo } from "@/ui/demo/mount";
import { onFrame } from "@/ui/motion/frame";
import { createRng } from "@/util/random";
import { MB } from "./logic";
import { Portal, PortalPill, ReceiptSummary, type PortalState } from "./Portal";
import "./demo-portal.css";

// ───────────────────────────────────────────────────────────── the scripted import

const TOTAL_BYTES = 600 * MB;
const IMPORT_MS = 12_300;
const SCAN_FROM = 1_200;
const SCAN_TO = 9_200;

const TIMELINE: { phase: ImportPhase; until: number; message?: string }[] = [
  { phase: "digest", until: 500 },
  { phase: "unzip", until: SCAN_FROM },
  { phase: "scan", until: SCAN_TO },
  { phase: "attachments", until: 9_600, message: "Reading 38 workout routes and 4 ECGs" },
  { phase: "diff", until: 10_700, message: "Comparing 1,214 month buckets with your last export" },
  { phase: "stage", until: 11_300 },
  { phase: "derive", until: 11_900, message: "Rebuilding 9 days that changed" },
  { phase: "facts", until: 12_100 },
  { phase: "publish", until: IMPORT_MS },
];

/** Families in the order the scan meets them, each counted over its own stretch of the file. */
const FAMILIES: { id: string; records: number; from: number; to: number }[] = [
  { id: "body", records: 8_930, from: 0, to: 0.16 },
  { id: "nutrition", records: 18_371, from: 0.03, to: 0.3 },
  { id: "sleep", records: 41_205, from: 0.06, to: 0.5 },
  { id: "breathing", records: 96_480, from: 0.1, to: 0.72 },
  { id: "heart", records: 412_300, from: 0.14, to: 0.86 },
  { id: "activity", records: 388_112, from: 0.2, to: 0.94 },
  { id: "mobility", records: 121_744, from: 0.42, to: 0.97 },
  { id: "environment", records: 52_610, from: 0.55, to: 0.99 },
  { id: "mind", records: 7_200, from: 0.74, to: 1 },
];

function smooth(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function buildScript(): ImportProgress[] {
  const rng = createRng("portal-demo");
  const stepMs = 100;
  // Reading speed wanders the way a real disk and parser do; the running total is scaled to end on the archive size.
  const rates: number[] = [];
  for (let t = SCAN_FROM; t < SCAN_TO; t += stepMs) {
    const s = t / 1000;
    rates.push(Math.max(0.35, 1 + 0.2 * Math.sin((s / 2.9) * Math.PI * 2) + 0.1 * Math.sin((s / 0.83) * Math.PI * 2 + 1) + 0.07 * rng.normal()));
  }
  let sum = 0;
  for (const r of rates) sum += r;
  const events: ImportProgress[] = [];
  let read = 0;
  for (let t = 0; t <= IMPORT_MS; t += stepMs) {
    const step = TIMELINE.find((p) => t < p.until) ?? TIMELINE[TIMELINE.length - 1]!;
    if (t > SCAN_FROM && t <= SCAN_TO) read += (rates[Math.round((t - SCAN_FROM) / stepMs) - 1]! / sum) * TOTAL_BYTES;
    if (t >= SCAN_TO) read = TOTAL_BYTES;
    const f = read / TOTAL_BYTES;
    const familyCounts: Record<string, number> = {};
    let records = 0;
    for (const fam of FAMILIES) {
      const n = Math.round(fam.records * smooth((f - fam.from) / (fam.to - fam.from)));
      if (n > 0) familyCounts[fam.id] = n;
      records += n;
    }
    const scanSeconds = Math.max(0.1, (Math.min(t, SCAN_TO) - SCAN_FROM) / 1000);
    events.push({
      importId: "demo",
      phase: step.phase,
      bytesRead: Math.round(read),
      bytesTotal: TOTAL_BYTES,
      records,
      mbPerSecond: t > SCAN_FROM ? read / MB / scanSeconds : 0,
      familyCounts,
      elapsedMs: t,
      message: step.message,
    });
  }
  return events;
}

const SCRIPT = buildScript();
const DAY = 86_400;
const WEEK_START = Date.UTC(2026, 10, 22) / 1000;

function change(cls: ChangeClass, type: string, count: number, summary: string, ambiguous = false): ChangeGroup {
  return { id: `${cls}:${type}`, cls, type, count, range: { start: WEEK_START, end: WEEK_START + 7 * DAY }, sources: ["Apple Watch"], summary, ambiguous };
}

function receipt(outcome: ImportReceipt["outcome"], headline: string, changes: ChangeGroup[], more: Partial<ImportReceipt> = {}): ImportReceipt {
  return {
    importId: "demo",
    snapshot: outcome === "published" ? "s_2026-11-29T08:14:00Z_d3m0" : null,
    previous: "s_2026-11-22T08:02:00Z_pr3v",
    outcome,
    refusalReasons: [],
    archiveDigest: "9f2c41d0",
    archiveName: "export.zip",
    exportDate: WEEK_START + 7 * DAY,
    durationMs: IMPORT_MS,
    mbPerSecond: TOTAL_BYTES / MB / (IMPORT_MS / 1000),
    recordsScanned: SCRIPT[SCRIPT.length - 1]!.records,
    malformedSkipped: 2,
    changes,
    newSources: [],
    thinCoverageDays: [],
    affectedDays: { from: "2026-11-12", to: "2026-11-29", count: 9 },
    versions: { importer: "demo", derive: "demo" },
    headline,
    ...more,
  };
}

const NEW_RECORDS = [
  change("new", "HKQuantityTypeIdentifierHeartRate", 4_902, "4,902 heart rate samples are new"),
  change("new", "HKQuantityTypeIdentifierStepCount", 2_811, "2,811 step counts are new"),
  change("new", "HKQuantityTypeIdentifierRespiratoryRate", 438, "438 respiratory rate samples are new"),
  change("new", "HKQuantityTypeIdentifierEnvironmentalAudioExposure", 200, "200 sound level samples are new"),
  change("new", "HKCategoryTypeIdentifierSleepAnalysis", 61, "61 sleep intervals are new"),
];

const RECEIPTS = {
  done: receipt("published", "8,412 new records since your last import, and 14 sleep intervals on 12 Nov were revised.", [
    ...NEW_RECORDS,
    change("late_addition", "HKQuantityTypeIdentifierHeartRateVariabilitySDNN", 37, "37 heart rate variability samples were added to earlier weeks"),
    change("revision", "HKCategoryTypeIdentifierSleepAnalysis", 14, "14 sleep intervals on 12 Nov were revised"),
    change("possible_removal", "HKQuantityTypeIdentifierStepCount", 3, "3 step counts from 9 Nov are no longer in the export"),
    change("unknown_type", "HKQuantityTypeIdentifierDemoNewMeasure", 29, "29 records of a type Meridian has not seen before"),
    change("unknown_type", "HKCategoryTypeIdentifierDemoNewEvent", 12, "12 records of a type Meridian has not seen before"),
  ]),
  review: receipt(
    "staged_for_review",
    "This export differs from your last one in ways Meridian will not decide for you, so it is staged and waiting.",
    [
      ...NEW_RECORDS,
      change("possible_removal", "HKQuantityTypeIdentifierWalkingSteadiness", 412, "Walking steadiness is missing from this export entirely", true),
      change("unit_change", "HKQuantityTypeIdentifierBodyMass", 96, "Body mass arrived in pounds instead of kilograms", true),
      change("revision", "HKCategoryTypeIdentifierSleepAnalysis", 230, "230 sleep intervals across 6 weeks were revised", true),
    ],
  ),
  identical: receipt("identical", "Nothing changed.", [], { malformedSkipped: 0, durationMs: 1_900, mbPerSecond: 316 }),
  failed: receipt("refused_incomplete", "The export is incomplete, so it was refused.", [], {
    refusalReasons: ["The export ended before the closing tag"],
    durationMs: 7_400,
    recordsScanned: 803_118,
  }),
  cancelled: receipt("cancelled", "Import cancelled.", [], { durationMs: 4_100, recordsScanned: 388_240 }),
} as const;

// ───────────────────────────────────────────────────────────── demo state

interface DemoView {
  state: PortalState;
  progress: ImportProgress | null;
  receipt: ImportReceipt | null;
  frozen: boolean;
  found: { name: string; bytes: number } | null;
  log: string;
}

const FOUND = { name: "export.zip", bytes: 612 * MB };
const view = signal<DemoView>({ state: "idle", progress: null, receipt: null, frozen: false, found: FOUND, log: "" });

function set(patch: Partial<DemoView>): void {
  view.value = { ...view.value, ...patch };
}

/** Renders each change as it is made, so a replayed stream reaches the Portal event by event. */
function inOrder(fn: () => void): void {
  const before = options.debounceRendering;
  options.debounceRendering = (flush) => flush();
  try {
    fn();
  } finally {
    options.debounceRendering = before;
  }
}

let stopRun: (() => void) | null = null;
let serial = 0;

function halt(): void {
  stopRun?.();
  stopRun = null;
}

/** Plays the scripted import. `speed` 2 fits the 12 second import into 6. */
function run(speed = 2): void {
  halt();
  const importId = `demo-run-${++serial}`;
  set({ state: "importing", progress: null, receipt: null, frozen: false, log: "" });
  let ms = 0;
  let at = 0;
  stopRun = onFrame((dt) => {
    ms += dt * speed;
    let due: ImportProgress | null = null;
    while (at < SCRIPT.length && SCRIPT[at]!.elapsedMs <= ms) due = SCRIPT[at++]!;
    if (due) set({ progress: { ...due, importId } });
    if (at >= SCRIPT.length) {
      halt();
      set({ state: "done", receipt: RECEIPTS.done });
    }
  });
}

/** Feeds every scripted event up to `untilMs` at once, with the clock held: the same frame every time. */
function replay(untilMs: number): void {
  halt();
  const importId = `demo-still-${++serial}`;
  inOrder(() => {
    set({ state: "importing", progress: null, receipt: null, frozen: true, log: "" });
    for (const ev of SCRIPT) {
      if (ev.elapsedMs > untilMs) break;
      set({ progress: { ...ev, importId } });
    }
  });
}

function progress(fraction: number): void {
  replay(Math.min(1, Math.max(0, fraction)) * IMPORT_MS);
}

function show(name: string, frozen: boolean): void {
  if (name === "importing") return progress(0.45);
  halt();
  const hasRings = view.value.state === "importing" || view.value.state === "review";
  switch (name) {
    case "idle":
    case "over":
      set({ state: name, progress: null, receipt: null, frozen, found: FOUND });
      break;
    case "review":
      if (!hasRings) replay(12_000);
      inOrder(() => set({ state: "review", receipt: RECEIPTS.review, frozen }));
      break;
    case "done":
    case "identical":
      set({ state: "done", receipt: name === "done" ? RECEIPTS.done : RECEIPTS.identical, frozen });
      break;
    case "failed":
    case "cancelled":
      set({ state: name, receipt: RECEIPTS[name], frozen });
      break;
    default:
      throw new Error(`demo.state: unknown state "${name}"`);
  }
}

/** Drops an invented file on the ring, off-centre so the dissolve has somewhere to travel from. */
function drop(): void {
  show("idle", false);
  requestIdle(() => {
    const root = document.querySelector<HTMLElement>(".portal");
    const stage = root?.querySelector<HTMLElement>(".portal-stage");
    if (!root || !stage) return;
    const r = stage.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["demo"], "export.zip", { type: "application/zip" }));
    const at = { clientX: r.left + r.width * 0.16, clientY: r.top + r.height * 0.2, bubbles: true, cancelable: true, dataTransfer };
    root.dispatchEvent(new DragEvent("dragenter", at));
    root.dispatchEvent(new DragEvent("dragover", at));
    root.dispatchEvent(new DragEvent("drop", at));
  });
}

/** Runs `fn` on the second frame from now, once the idle state has been drawn. */
function requestIdle(fn: () => void): void {
  let frames = 0;
  const stop = onFrame(() => {
    if (++frames < 2) return;
    stop();
    fn();
  });
}

const demo = { state: (name: string) => show(name, true), progress, drop, run };
(window as unknown as { demo: typeof demo }).demo = demo;

// ───────────────────────────────────────────────────────────── the page

const BUTTONS: { label: string; act: () => void }[] = [
  { label: "Idle", act: () => show("idle", false) },
  { label: "Dragging over", act: () => show("over", false) },
  { label: "Drop a file", act: drop },
  { label: "Play import", act: () => run() },
  { label: "Still at 60%", act: () => progress(0.6) },
  { label: "Review", act: () => show("review", false) },
  { label: "Done", act: () => show("done", false) },
  { label: "Identical", act: () => show("identical", false) },
  { label: "Failed", act: () => show("failed", false) },
  { label: "Cancelled", act: () => show("cancelled", false) },
];

const PILL_AT = SCRIPT[58]!;

function View() {
  const v = view.value;
  const said = (log: string) => () => set({ log });
  return (
    <>
      <DemoSection title="Import" wide>
        <div class="portal-demo">
          <Portal
            state={v.state}
            progress={v.progress}
            receipt={v.receipt}
            frozen={v.frozen}
            found={v.found}
            fileName={v.state === "idle" || v.state === "over" ? undefined : "export.zip"}
            onFile={() => run()}
            onPick={said("The host would open a file dialog here.")}
            onImportFound={() => run()}
            onCancel={() => show("cancelled", false)}
            onOpenReceipt={said("The host would open the full receipt here.")}
            onReview={said("The host would open the review screen here.")}
            onRetry={() => run()}
          />
          <div class="portal-demo-controls" role="group" aria-label="Demo states">
            {BUTTONS.map((b) => (
              <button type="button" key={b.label} onClick={b.act}>
                {b.label}
              </button>
            ))}
            <span class="t-12 c-3" role="status">
              {v.log}
            </span>
          </div>
        </div>
      </DemoSection>
      <DemoSection title="Pieces for other screens" note="The top-bar pill while an import runs in the background, and the receipt summary for the Week screen." wide>
        <div class="portal-demo-pieces">
          <PortalPill progress={v.state === "importing" && v.progress ? v.progress : PILL_AT} onCancel={() => show("cancelled", false)} onOpen={said("The host would return to the Portal here.")} />
          <div class="portal-demo-receipt surface-glass">
            <ReceiptSummary receipt={RECEIPTS.done} instant />
          </div>
        </div>
      </DemoSection>
    </>
  );
}

mountDemo("The Portal", View, { ready: false });

// Ready for a screenshot once the particle canvas has drawn a few real frames.
let frames = 0;
const stopReady = onFrame(() => {
  if (++frames < 3) return;
  stopReady();
  markReady();
});
