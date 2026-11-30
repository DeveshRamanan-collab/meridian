/**
 * A tiny stand-in for the core, for UI previews only, until the full mock
 * (`createMockMeridian` in src/contracts/mock) is merged. It answers the handful of calls
 * the app frame makes and rejects everything else with a clear error, so a screen that
 * reaches further shows its error state instead of hanging.
 *
 * All values are invented. Delete this file when the previews use the real mock.
 */
import type { CoreError, IsoWeek, MeridianCore, MetricInfo, Settings, SnapshotInfo, VaultInfo } from "@/contracts";

const NOW = Date.UTC(2026, 10, 30, 3, 12) / 1000;
const DAY = 86400;

const snapshot = (id: string, importedAt: number, records: number): SnapshotInfo => ({
  id,
  status: "published",
  exportDate: importedAt - 600,
  importedAt,
  archiveDigest: "0".repeat(64),
  recordCount: records,
  typeCount: 41,
  firstRecord: NOW - 900 * DAY,
  lastRecord: importedAt - 900,
  versions: { importer: "stub", derive: "stub" },
});

const metric = (id: string, label: string, family: MetricInfo["family"], unit: MetricInfo["unit"], kind: MetricInfo["kind"] = "discrete"): MetricInfo => ({
  id,
  label,
  family,
  kind,
  unit,
  displayUnits: [unit],
  maturity: "device_estimate",
  appleTypes: [],
  first: NOW - 900 * DAY,
  last: NOW - 3600,
  sources: ["src:1"],
  coverage90: 0.9,
  resolutions: [60, 3600, 86400],
});

export function createStubCore(opts: { empty?: boolean; weeks?: number } = {}): MeridianCore {
  const snaps = opts.empty ? [] : [snapshot("s_stub_1", NOW - 7 * DAY, 1_204_311), snapshot("s_stub_2", NOW - 2 * 3600, 1_212_870)];
  const info: VaultInfo = { location: "memory", persistent: false, head: snaps[snaps.length - 1]?.id ?? null, snapshots: snaps, encrypted: "unknown" };
  const settings: Settings = {
    displayZone: "Australia/Sydney",
    weekStart: 1,
    sleepDateRule: "wake_date",
    napWindow: { earliestMin: 600, latestMin: 1080, maxHours: 3 },
    units: {},
    sourcePriority: [],
    baselineDays: 28,
    fullDataMode: true,
    goals: ["sleep", "energy_fog", "training"],
    reducedMotion: "system",
  };
  const weeks: IsoWeek[] = [];
  if (!opts.empty) for (let w = 49 - (opts.weeks ?? 30); w <= 48; w++) weeks.push(`2026-W${String(w).padStart(2, "0")}`);
  const metrics: MetricInfo[] = opts.empty
    ? []
    : [
        metric("hr.resting", "Resting heart rate", "heart", "count/min"),
        metric("hrv.sdnn", "Heart rate variability", "heart", "ms"),
        metric("sleep.asleep", "Time asleep", "sleep", "s", "interval"),
        metric("sleep.onset", "Sleep onset", "sleep", "s", "derived"),
        metric("steps", "Steps", "activity", "count", "cumulative"),
        metric("resp.rate", "Respiratory rate", "breathing", "count/min"),
      ];

  const implemented: Record<string, Record<string, unknown>> = {
    vault: {
      info: async () => info,
      settings: async () => settings,
      updateSettings: async (patch: Partial<Settings>) => Object.assign(settings, patch),
      setViewSnapshot: async () => {},
      onChange: () => () => {},
    },
    briefing: { weeks: async () => weeks },
    query: { metrics: async () => metrics },
  };

  const section = (name: string) =>
    new Proxy(implemented[name] ?? {}, {
      get(target, key) {
        if (typeof key !== "string") return undefined;
        if (key in target) return target[key];
        return () => Promise.reject({ code: "internal", message: `The preview stub has no ${name}.${key}` } satisfies CoreError);
      },
    });

  return {
    mode: "mock",
    ingest: section("ingest"),
    vault: section("vault"),
    query: section("query"),
    evidence: section("evidence"),
    briefing: section("briefing"),
    logs: section("logs"),
    engine: section("engine"),
  } as unknown as MeridianCore;
}
