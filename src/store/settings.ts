/**
 * Settings: defaults, validation of a patch, and storage in `stores/settings.json` (NOTES S20).
 * The mock core and the real core validate with the same function, so a setting the interface
 * can save on the mock can be saved on the real core.
 */
import type { Settings, SourceId } from "../contracts/types";
import type { DeriveSettings } from "../derive/derive";
import { coreError } from "../util/errors";
import { readJson, writeAtomic, type VaultFs } from "./fs";

export const SETTINGS_PATH = "stores/settings.json";

export function defaultSettings(zone: string, sources: SourceId[] = []): Settings {
  return {
    displayZone: zone,
    weekStart: 1,
    sleepDateRule: "wake_date",
    napWindow: { earliestMin: 540, latestMin: 1200, maxHours: 3 },
    units: { weight: "kg", distance: "km", "temp.wrist": "°C", water: "mL", "energy.active": "kcal" },
    sourcePriority: [...sources],
    baselineDays: 28,
    fullDataMode: true,
    goals: ["sleep", "energy_fog", "training"],
    goalsInOwnWords: "",
    briefAfterImport: true,
    reducedMotion: "system",
  };
}

export function validZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

/**
 * Applies a patch, or throws `invalid_query` naming the first bad field. `knownSources` lists the
 * source ids a priority may name; a priority that leaves some out gets them appended in order.
 */
export function applySettingsPatch(current: Settings, patch: Partial<Settings>, knownSources: SourceId[]): Settings {
  if (!patch || typeof patch !== "object") throw coreError("invalid_query", "Settings patch must be an object.");
  const next: Settings = structuredClone(current);
  const bad = (msg: string) => coreError("invalid_query", msg);
  for (const [k, v] of Object.entries(patch)) {
    switch (k) {
      case "displayZone":
        if (typeof v !== "string" || !validZone(v)) throw bad(`Unknown time zone ${String(v)}.`);
        next.displayZone = v;
        break;
      case "weekStart":
        if (v !== 1 && v !== 7) throw bad("weekStart must be 1 (Monday) or 7 (Sunday).");
        next.weekStart = v;
        break;
      case "sleepDateRule":
        if (v !== "wake_date" && v !== "start_date") throw bad("sleepDateRule must be wake_date or start_date.");
        next.sleepDateRule = v;
        break;
      case "napWindow": {
        const n = v as Settings["napWindow"];
        if (!n || !(n.earliestMin >= 0 && n.latestMin <= 1440 && n.earliestMin < n.latestMin && n.maxHours > 0 && n.maxHours <= 12)) throw bad("napWindow needs 0 ≤ earliestMin < latestMin ≤ 1440 and 0 < maxHours ≤ 12.");
        next.napWindow = { earliestMin: n.earliestMin, latestMin: n.latestMin, maxHours: n.maxHours };
        break;
      }
      case "units":
        if (!v || typeof v !== "object") throw bad("units must be an object of metric id to unit.");
        next.units = { ...(v as Record<string, string>) };
        break;
      case "sourcePriority": {
        const ids = v as string[];
        if (!Array.isArray(ids) || ids.some((id) => !knownSources.includes(id)) || new Set(ids).size !== ids.length) throw bad("sourcePriority must list known source ids once each.");
        next.sourcePriority = [...ids, ...knownSources.filter((id) => !ids.includes(id))];
        break;
      }
      case "baselineDays":
        if (v !== 28 && v !== 60 && v !== 90) throw bad("baselineDays must be 28, 60 or 90.");
        next.baselineDays = v;
        break;
      case "fullDataMode":
        if (typeof v !== "boolean") throw bad("fullDataMode must be true or false.");
        next.fullDataMode = v;
        break;
      case "briefAfterImport":
        if (typeof v !== "boolean") throw bad("briefAfterImport must be true or false.");
        next.briefAfterImport = v;
        break;
      case "goals": {
        const g = v as Settings["goals"];
        const ok = ["sleep", "energy_fog", "training"];
        if (!Array.isArray(g) || g.some((x) => !ok.includes(x)) || new Set(g).size !== g.length) throw bad("goals must be a list drawn from sleep, energy_fog and training.");
        next.goals = [...g];
        break;
      }
      case "goalsInOwnWords":
        if (typeof v !== "string" || v.length > 2000) throw bad("goalsInOwnWords must be text of at most 2000 characters.");
        next.goalsInOwnWords = v;
        break;
      case "reducedMotion":
        if (v !== "system" && v !== "on" && v !== "off") throw bad("reducedMotion must be system, on or off.");
        next.reducedMotion = v;
        break;
      default:
        throw bad(`Unknown setting ${k}.`);
    }
  }
  return next;
}

export async function loadSettings(fs: VaultFs, zone: string): Promise<Settings> {
  const saved = await readJson<Partial<Settings>>(fs, SETTINGS_PATH);
  return { ...defaultSettings(zone), ...(saved ?? {}) };
}

export async function saveSettings(fs: VaultFs, s: Settings): Promise<void> {
  await writeAtomic(fs, SETTINGS_PATH, JSON.stringify(s, null, 1));
}

/** True when two sets of settings assemble the days differently, so a change needs a new derivation. */
export function rederives(a: Settings, b: Settings): boolean {
  return JSON.stringify(deriveSettingsOf(a)) !== JSON.stringify(deriveSettingsOf(b));
}

/** The derive settings a set of user settings implies (the derived cache is keyed by them). */
export function deriveSettingsOf(s: Settings): DeriveSettings {
  return {
    zone: s.displayZone,
    firstWeekday: s.weekStart === 7 ? 6 : 0,
    sleepDateRule: s.sleepDateRule,
    napEarliestMin: s.napWindow.earliestMin,
    napLatestMin: s.napWindow.latestMin,
    napMaxHours: s.napWindow.maxHours,
    sourcePriority: [...s.sourcePriority],
    followTravel: true,
  };
}
