import { afterEach, describe, expect, it, vi } from "vitest";
import type { SourceInfo } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { closeOnboarding, goToStep, onboardingOpen, onboardingStep, openOnboarding, wasOnboarded } from "@/app/views/prefs/onboarding-state";
import { GOALS, ONBOARDING_STEPS, PREFS_SECTIONS, isOnboardingStep, motionFromSetting, motionToSetting, moveInOrder, orderSources, placeWords, protectionWords, recomputes, shouldOnboard, stepFrom, stepWords, toggleGoal, zoneChoices, zoneGroups, zoneWords } from "@/app/views/prefs/prefs-rules";

const source = (id: string, priority: number): SourceInfo => ({ id, label: id, category: "other", name: id, priority, first: 0, last: 1, recordCount: 1 });

describe("Settings: the small rules", () => {
  it("has six sections, each named", () => {
    expect(PREFS_SECTIONS.map((s) => s.id)).toEqual(["vault", "time", "sources", "claude", "look", "about"]);
    expect(PREFS_SECTIONS.every((s) => s.label.length > 0)).toBe(true);
  });

  it("turns a goal on or off and keeps the goals in one fixed order", () => {
    expect(GOALS).toEqual(["sleep", "energy_fog", "training"]);
    expect(toggleGoal([], "training")).toEqual(["training"]);
    expect(toggleGoal(["training"], "sleep")).toEqual(["sleep", "training"]);
    expect(toggleGoal(["sleep", "training"], "sleep")).toEqual(["training"]);
    expect(toggleGoal(["training", "sleep"], "energy_fog")).toEqual(["sleep", "energy_fog", "training"]);
  });

  it("lists sources in the saved order, with any the order does not name after them", () => {
    const list = [source("scale", 2), source("watch", 0), source("phone", 1), source("new", 3)];
    expect(orderSources(list, ["phone", "watch", "scale"]).map((s) => s.id)).toEqual(["phone", "watch", "scale", "new"]);
    expect(orderSources(list, []).map((s) => s.id)).toEqual(["watch", "phone", "scale", "new"]);
  });

  it("moves a source one place and leaves the list alone at either end", () => {
    const order = ["a", "b", "c"];
    expect(moveInOrder(order, "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveInOrder(order, "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveInOrder(order, "a", -1)).toEqual(order);
    expect(moveInOrder(order, "c", 1)).toEqual(order);
    expect(moveInOrder(order, "missing", 1)).toEqual(order);
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("knows which changes make every screen recompute", () => {
    for (const patch of [{ displayZone: "UTC" }, { weekStart: 7 as const }, { sleepDateRule: "start_date" as const }, { baselineDays: 90 as const }, { sourcePriority: ["a"] }]) expect(recomputes(patch)).toBe(true);
    for (const patch of [{ goals: [] }, { fullDataMode: false }, { reducedMotion: "on" as const }, {}]) expect(recomputes(patch)).toBe(false);
  });

  it("offers the platform's time zones, always with the one in use, and names them by city", () => {
    expect(zoneChoices("Australia/Sydney", ["Europe/Paris", "Asia/Tokyo"])).toEqual(["Asia/Tokyo", "Australia/Sydney", "Europe/Paris"]);
    expect(zoneChoices("Europe/Paris", ["Europe/Paris"])).toEqual(["Europe/Paris"]);
    expect(zoneChoices("Antarctica/Troll")).toContain("Antarctica/Troll");
    expect(zoneChoices("UTC").length).toBeGreaterThan(10);
    expect(zoneWords("Australia/Sydney")).toBe("Sydney (Australia)");
    expect(zoneWords("America/Argentina/Buenos_Aires")).toBe("Buenos Aires (America, Argentina)");
    expect(zoneWords("UTC")).toBe("UTC");
  });

  it("groups time zones by region with cities in order, so typing a city's name finds it", () => {
    const groups = zoneGroups(["UTC", "Europe/Paris", "Australia/Sydney", "America/Argentina/Buenos_Aires", "Australia/Adelaide", "Europe/Berlin"]);
    expect(groups.map((g) => g.region)).toEqual(["America", "Australia", "Europe", "Other"]);
    expect(groups[1]!.zones).toEqual([
      { id: "Australia/Adelaide", city: "Adelaide" },
      { id: "Australia/Sydney", city: "Sydney" },
    ]);
    expect(groups[0]!.zones[0]).toEqual({ id: "America/Argentina/Buenos_Aires", city: "Buenos Aires, Argentina" });
    expect(groups[3]!.zones).toEqual([{ id: "UTC", city: "UTC" }]);
    expect(zoneGroups([])).toEqual([]);
  });

  it("stores the motion choice in the vault's words and reads it back", () => {
    for (const choice of ["system", "reduced", "full"] as const) expect(motionFromSetting(motionToSetting(choice))).toBe(choice);
    expect(motionToSetting("reduced")).toBe("on");
    expect(motionToSetting("full")).toBe("off");
  });

  it("does not call a vault in memory unencrypted, and warns only about a real unencrypted disk", () => {
    const demo = protectionWords({ location: "memory", encrypted: "no" }, true);
    expect(demo.ok).toBeNull();
    expect(demo.chip).toBe("Demo data");
    expect(demo.label).not.toMatch(/not encrypted/i);
    expect(protectionWords({ location: "desktop", encrypted: "no" }, false)).toMatchObject({ ok: false, chip: "Open", label: "Not encrypted" });
    expect(protectionWords({ location: "desktop", encrypted: "filevault" }, false)).toMatchObject({ ok: true, chip: "Encrypted" });
    expect(protectionWords({ location: "desktop", encrypted: "volume" }, false).ok).toBe(true);
    expect(protectionWords({ location: "opfs", encrypted: "unknown" }, false)).toMatchObject({ ok: null, chip: "Unknown" });
  });

  it("calls data in memory demo data only when it is the demo vault", () => {
    expect(placeWords({ location: "memory" }, true).note).toMatch(/demo data/i);
    const real = placeWords({ location: "memory" }, false);
    expect(real.note).not.toMatch(/demo/i);
    expect(real.note).toMatch(/gone when the window closes/);
    const guard = protectionWords({ location: "memory", encrypted: "unknown" }, false);
    expect(guard.chip).toBe("In memory");
    expect(guard.note).not.toMatch(/demo/i);
    for (const location of ["desktop", "opfs", "indexeddb"] as const) expect(placeWords({ location }, false).where.length).toBeGreaterThan(0);
  });
});

describe("First run: the steps", () => {
  it("has six steps in the plan's order, each with a heading and a sentence", () => {
    expect([...ONBOARDING_STEPS]).toEqual(["welcome", "vault", "time", "goals", "claude", "ready"]);
    for (const s of ONBOARDING_STEPS) {
      expect(stepWords[s].short.length).toBeGreaterThan(0);
      expect(stepWords[s].title.length).toBeGreaterThan(0);
      expect(stepWords[s].lede.endsWith(".")).toBe(true);
    }
  });

  it("steps forward and back and stops at both ends", () => {
    expect(stepFrom("welcome", 1)).toBe("vault");
    expect(stepFrom("claude", 1)).toBe("ready");
    expect(stepFrom("ready", 1)).toBe("ready");
    expect(stepFrom("vault", -1)).toBe("welcome");
    expect(stepFrom("welcome", -1)).toBe("welcome");
    expect(isOnboardingStep("goals")).toBe(true);
    expect(isOnboardingStep("nonsense")).toBe(false);
    expect(isOnboardingStep(undefined)).toBe(false);
  });

  it("is offered only to a vault that has never had an import, and only once", () => {
    expect(shouldOnboard({ head: null }, false)).toBe(true);
    expect(shouldOnboard({ head: null }, true)).toBe(false);
    expect(shouldOnboard({ head: "snap:1" }, false)).toBe(false);
  });
});

describe("First run: opening and closing", () => {
  afterEach(() => {
    closeOnboarding(false);
    vi.unstubAllGlobals();
  });

  function withStorage(): Map<string, string> {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    return kept;
  }

  it("opens at the welcome step, or at a named one, and ignores a step that does not exist", () => {
    openOnboarding();
    expect(onboardingOpen.value).toBe(true);
    expect(onboardingStep.value).toBe("welcome");
    goToStep("goals");
    expect(onboardingStep.value).toBe("goals");
    openOnboarding("claude");
    expect(onboardingStep.value).toBe("claude");
    openOnboarding("nonsense" as never);
    expect(onboardingStep.value).toBe("welcome");
  });

  it("remembers that setup was finished or skipped, but not that demo data was looked at first", () => {
    const kept = withStorage();
    expect(wasOnboarded()).toBe(false);
    openOnboarding();
    closeOnboarding(false);
    expect(onboardingOpen.value).toBe(false);
    expect(wasOnboarded()).toBe(false);
    openOnboarding();
    closeOnboarding();
    expect(wasOnboarded()).toBe(true);
    expect([...kept.keys()]).toEqual(["meridian.onboarded"]);
  });

  it("works without storage: setup is simply offered again", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    openOnboarding();
    expect(() => closeOnboarding()).not.toThrow();
    expect(wasOnboarded()).toBe(false);
  });

  it("does nothing when closed twice", () => {
    const kept = withStorage();
    closeOnboarding();
    expect(kept.size).toBe(0);
  });
});

describe("Settings and first run: against the mock core", () => {
  it("offers setup on an empty vault, whose settings can already be changed", async () => {
    const c = createMockMeridian({ empty: true, latencyMs: 0, timeScale: 0 });
    const info = await c.vault.info();
    expect(shouldOnboard(info, false)).toBe(true);
    expect(protectionWords(info, c.mode === "mock").chip).toBe("Demo data");
    const before = await c.vault.settings();
    const after = await c.vault.updateSettings({ weekStart: 7, sleepDateRule: "start_date", goals: toggleGoal(before.goals, "training"), fullDataMode: false });
    expect(after).toMatchObject({ weekStart: 7, sleepDateRule: "start_date", fullDataMode: false });
    expect(after.goals).not.toContain("training");
    expect(await c.vault.settings()).toEqual(after);
  });

  it("does not offer setup once the vault has data", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    expect(shouldOnboard(await c.vault.info(), false)).toBe(false);
  });

  it("moves a source up, and the core then ranks it first", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const settings = await c.vault.settings();
    const shown = orderSources(await c.query.sources(), settings.sourcePriority);
    const second = shown[1]!;
    const next = moveInOrder(shown.map((s) => s.id), second.id, -1);
    const saved = await c.vault.updateSettings({ sourcePriority: next });
    expect(saved.sourcePriority[0]).toBe(second.id);
    const again = await c.query.sources();
    expect(again.find((s) => s.id === second.id)!.priority).toBe(0);
    expect(orderSources(again, saved.sourcePriority).map((s) => s.id)).toEqual(next);
  });

  it("refuses a time zone that does not exist and keeps the old one", async () => {
    const c = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const before = await c.vault.settings();
    await expect(c.vault.updateSettings({ displayZone: "Mars/Olympus" })).rejects.toMatchObject({ code: "invalid_query" });
    expect((await c.vault.settings()).displayZone).toBe(before.displayZone);
    for (const zone of zoneChoices(before.displayZone).slice(0, 4)) await expect(c.vault.updateSettings({ displayZone: zone })).resolves.toMatchObject({ displayZone: zone });
  });
});
