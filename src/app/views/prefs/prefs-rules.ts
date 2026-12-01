/**
 * Settings: the words for each choice and the small pure steps (reordering sources, which
 * changes make the core recompute). No DOM and no core calls.
 */
import type { Settings, SourceId, SourceInfo, VaultInfo } from "@/contracts";

export type PrefsSection = "vault" | "time" | "sources" | "claude" | "look" | "about";

export const PREFS_SECTIONS: { id: PrefsSection; label: string }[] = [
  { id: "vault", label: "Vault and privacy" },
  { id: "time", label: "Time and baselines" },
  { id: "sources", label: "Sources" },
  { id: "claude", label: "Claude" },
  { id: "look", label: "Appearance" },
  { id: "about", label: "About" },
];

const PLACES: Record<VaultInfo["location"], { where: string; note: string }> = {
  desktop: { where: "In a folder on this Mac", note: "Health data never leaves this Mac unless you ask Claude about it." },
  opfs: { where: "In this browser's private storage", note: "It stays on this device. Clearing the browser's site data removes it." },
  indexeddb: { where: "In this browser's database", note: "It stays on this device. Clearing the browser's site data removes it." },
  memory: { where: "In memory only", note: "Nothing is written to disk, so what you import is gone when the window closes." },
};

/** Where the vault is, in words. `demo` is true for the invented data of the demo vault. */
export function placeWords(info: Pick<VaultInfo, "location">, demo: boolean): { where: string; note: string } {
  if (info.location === "memory" && demo) return { where: "In memory only", note: "This is demo data. Nothing is written to disk, and it is gone when the window closes." };
  return PLACES[info.location];
}

export const vaultProtection: Record<VaultInfo["encrypted"], { label: string; note: string; ok: boolean | null }> = {
  filevault: { label: "Protected by FileVault", note: "The disk the vault is on is encrypted by macOS.", ok: true },
  volume: { label: "In an encrypted volume", note: "The vault sits in an encrypted disk image whose passphrase is in your Keychain.", ok: true },
  no: { label: "Not encrypted", note: "Anyone who can read this disk can read the vault.", ok: false },
  unknown: { label: "Not checked", note: "Meridian could not tell whether this storage is encrypted.", ok: null },
};

export const goalWords: Record<Settings["goals"][number], { label: string; note: string }> = {
  sleep: { label: "Sleep", note: "Timing, length and regularity" },
  energy_fog: { label: "Energy and fog", note: "Afternoon dips and clear days" },
  training: { label: "Training", note: "Load, recovery and consistency" },
};

export const GOALS = Object.keys(goalWords) as Settings["goals"][number][];

/** Turn a goal on or off, keeping the list in the fixed order. */
export function toggleGoal(goals: readonly Settings["goals"][number][], goal: Settings["goals"][number]): Settings["goals"] {
  const on = new Set(goals);
  if (on.has(goal)) on.delete(goal);
  else on.add(goal);
  return GOALS.filter((g) => on.has(g));
}

/** Sources in the saved order; any the order does not name follow in their own priority order. */
export function orderSources(sources: readonly SourceInfo[], order: readonly SourceId[]): SourceInfo[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...sources].sort((a, b) => (rank.get(a.id) ?? order.length + a.priority) - (rank.get(b.id) ?? order.length + b.priority));
}

/** Move one id up (-1) or down (+1) in a list; out-of-range moves return the list unchanged. */
export function moveInOrder(order: readonly SourceId[], id: SourceId, by: -1 | 1): SourceId[] {
  const i = order.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= order.length) return [...order];
  const next = [...order];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** The motion choice as the vault stores it, and back. The vault's value is the one that follows you to another window. */
export function motionToSetting(choice: "system" | "reduced" | "full"): Settings["reducedMotion"] {
  return choice === "system" ? "system" : choice === "reduced" ? "on" : "off";
}

export function motionFromSetting(value: Settings["reducedMotion"]): "system" | "reduced" | "full" {
  return value === "on" ? "reduced" : value === "off" ? "full" : "system";
}

/** Settings whose change makes the core work its days, baselines and facts out again. */
const RECOMPUTES: (keyof Settings)[] = ["displayZone", "weekStart", "sleepDateRule", "napWindow", "sourcePriority", "baselineDays"];

export function recomputes(patch: Partial<Settings>): boolean {
  return RECOMPUTES.some((k) => k in patch);
}

const COMMON_ZONES = ["Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth", "Pacific/Auckland", "Asia/Tokyo", "Asia/Singapore", "Asia/Kolkata", "Europe/London", "Europe/Paris", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC"];

/** Every time zone the platform knows, always including the one in use. */
export function zoneChoices(current: string, supported?: readonly string[]): string[] {
  const list = supported && supported.length ? [...supported] : [...COMMON_ZONES];
  if (!list.includes(current)) list.push(current);
  return list.sort((a, b) => a.localeCompare(b));
}

/** "Australia/Sydney" as "Sydney (Australia)". */
export function zoneWords(zone: string): string {
  const parts = zone.split("/");
  if (parts.length < 2) return zone;
  const city = parts[parts.length - 1]!.replace(/_/g, " ");
  return `${city} (${parts.slice(0, -1).join(", ").replace(/_/g, " ")})`;
}

/**
 * Time zones grouped by region for a menu, cities in alphabetical order inside each region,
 * so typing the start of a city's name finds it. Zones without a region ("UTC") come last.
 */
export function zoneGroups(zones: readonly string[]): { region: string; zones: { id: string; city: string }[] }[] {
  const groups = new Map<string, { id: string; city: string }[]>();
  for (const id of zones) {
    const parts = id.split("/");
    const region = parts.length > 1 ? parts[0]!.replace(/_/g, " ") : "Other";
    const city = parts.length > 1 ? [parts[parts.length - 1]!, ...parts.slice(1, -1)].join(", ").replace(/_/g, " ") : id;
    if (!groups.has(region)) groups.set(region, []);
    groups.get(region)!.push({ id, city });
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === "Other" ? 1 : b === "Other" ? -1 : a.localeCompare(b)))
    .map(([region, list]) => ({ region, zones: list.sort((a, b) => a.city.localeCompare(b.city)) }));
}

/**
 * What the protection row says. A vault held in memory is not "unencrypted": nothing is on
 * a disk, so there is nothing to protect yet, and the row says that instead of a warning.
 */
export function protectionWords(info: Pick<VaultInfo, "location" | "encrypted">, demo: boolean): { label: string; note: string; ok: boolean | null; chip: string } {
  if (info.location === "memory") {
    return { label: "Nothing on disk to protect", note: `${demo ? "Demo data" : "This vault"} is held in memory. Once a vault is kept on this device, this row says what encrypts it.`, ok: null, chip: demo ? "Demo data" : "In memory" };
  }
  const p = vaultProtection[info.encrypted];
  return { ...p, chip: p.ok === true ? "Encrypted" : p.ok === false ? "Open" : "Unknown" };
}

// ───────────────────────────────────────────────────────────── first run

/** The first-run steps, in order (PLAN.md 8, "First run"). */
export const ONBOARDING_STEPS = ["welcome", "vault", "time", "goals", "claude", "ready"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const stepWords: Record<OnboardingStep, { short: string; title: string; lede: string }> = {
  welcome: { short: "Welcome", title: "Your Apple Health data, explained each week", lede: "Meridian reads the export your iPhone makes, keeps it in a vault on this device, and tells you what changed, how sure that is and what it is based on." },
  vault: { short: "Your vault", title: "Where your data is kept", lede: "The vault is the one place your health data lives. This is where it is, and what protects it." },
  time: { short: "Time", title: "How days and weeks are counted", lede: "These decide how records become days, nights and weeks. You can change them later in Settings." },
  goals: { short: "Goals", title: "What you want from it", lede: "Choose any that matter to you, or none. Briefings lean towards them and hide nothing." },
  claude: { short: "Claude", title: "What Claude receives", lede: "Meridian explains your data with Claude Fable 5.2. The numbers themselves are always computed on this device." },
  ready: { short: "First export", title: "Ready for your first export", lede: "Three steps bring your data across. After the first time, a weekly export takes about a minute." },
};

/** The step after (+1) or before (-1) a step; the ends stay where they are. */
export function stepFrom(step: OnboardingStep, by: -1 | 1): OnboardingStep {
  const i = ONBOARDING_STEPS.indexOf(step);
  return ONBOARDING_STEPS[Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, i + by))]!;
}

export function isOnboardingStep(v: unknown): v is OnboardingStep {
  return typeof v === "string" && (ONBOARDING_STEPS as readonly string[]).includes(v);
}

/** First run is offered once, to a vault that has never had an import. */
export function shouldOnboard(info: Pick<VaultInfo, "head">, alreadySeen: boolean): boolean {
  return !info.head && !alreadySeen;
}

/**
 * "Brief each import" (PLAN.md 8 step 5, `Settings.briefAfterImport`): the row's words, and
 * the sentence that says when anything is sent to Claude, which has to stay true whichever
 * way the switch stands. `canAsk` is whether Claude can be asked from this window; null
 * while that is not known yet.
 */
export function briefAfterImportWords(on: boolean, canAsk: boolean | null): { title: string; note: string; sends: string } {
  const here = canAsk === false ? " Claude cannot be asked from this window, so nothing is sent from here either way." : "";
  return {
    title: "Brief each import",
    note: (on ? "After an import is published, Claude is asked to write the newest week's briefing. The briefing computed on this Mac shows first, and you can stop Claude's while it is being written." : "Claude writes a briefing only when you ask for one.") + here,
    sends: on ? "Something is sent to Claude when you ask a question, when you ask Claude to write a briefing, and after each import you publish while \u201cBrief each import\u201d is on." : "Nothing is sent until you ask a question or ask Claude to write a briefing.",
  };
}
