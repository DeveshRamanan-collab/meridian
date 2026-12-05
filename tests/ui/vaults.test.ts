import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoreError, MeridianCore } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { askQuestion, resetAsk, turns } from "@/app/ask/state";
import { core, onVaultSwitch, startProblem, switchCore } from "@/app/core";
import { importOpen, importView, openImport, openReceipt, receiptShown, resetImportState, startImport } from "@/app/import/state";
import { NO_WEEK, crumbs, isNarrowed, propose, setViewSnapshot, setWeek, setWeeks, viewSnapshot, week, weeks } from "@/app/selection";
import { evidenceShown, evidenceTarget, openEvidence } from "@/app/ui";
import { hasDemo, hasOwnVault, leaveDemo, offersDemo, onDemo, openDemoVault, openOwnVault, setVaultStarters, startWords } from "@/app/vaults";
import { closeOnboarding, onboardingOpen, openOnboarding, wasOnboarded } from "@/app/views/prefs/onboarding-state";

const mock = (empty = false): MeridianCore => createMockMeridian({ empty, latencyMs: 0, timeScale: 0 });
const refusal: CoreError = { code: "storage_unavailable", message: "The vault folder could not be read." };

/** A start that resolves or rejects when the test says so. */
function held(): { start: () => Promise<MeridianCore>; open(c: MeridianCore): void; fail(e: unknown): void } {
  let open!: (c: MeridianCore) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<MeridianCore>((res, rej) => {
    open = res;
    fail = rej;
  });
  return { start: () => promise, open, fail };
}

afterEach(async () => {
  setVaultStarters(null);
  // Leave no core and no problem behind for the next test.
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
  startProblem.value = null;
  resetImportState();
  resetAsk();
  closeOnboarding(false);
  vi.unstubAllGlobals();
});

describe("switching the core on screen", () => {
  it("has no core while the next one starts, then shows it", async () => {
    await switchCore(async () => mock());
    const first = core.value;
    expect(first).not.toBeNull();
    const next = held();
    const done = switchCore(next.start);
    expect(core.value).toBeNull();
    expect(startProblem.value).toBeNull();
    const second = mock();
    next.open(second);
    await expect(done).resolves.toBe(true);
    expect(core.value).toBe(second);
  });

  it("says why when the start fails, keeps no core, and a second try can succeed", async () => {
    await expect(switchCore(() => Promise.reject(refusal))).resolves.toBe(false);
    expect(core.value).toBeNull();
    expect(startProblem.value).toEqual(refusal);
    const c = mock();
    await expect(switchCore(async () => c)).resolves.toBe(true);
    expect(startProblem.value).toBeNull();
    expect(core.value).toBe(c);
  });

  it("turns anything thrown into a core error with a message", async () => {
    await switchCore(() => Promise.reject(new Error("worker crashed")));
    expect(startProblem.value).toEqual({ code: "internal", message: "worker crashed" });
  });

  it("ignores a start that a later one overtook, whether it then opens or fails", async () => {
    const slow = held();
    const slowDone = switchCore(slow.start);
    const winner = mock();
    await expect(switchCore(async () => winner)).resolves.toBe(true);
    slow.open(mock());
    await expect(slowDone).resolves.toBe(false);
    expect(core.value).toBe(winner);

    const failing = held();
    const failingDone = switchCore(failing.start);
    const second = mock();
    await switchCore(async () => second);
    failing.fail(refusal);
    await expect(failingDone).resolves.toBe(false);
    expect(startProblem.value).toBeNull();
    expect(core.value).toBe(second);
  });

  it("tells everything that registered to forget the vault that left, until it stops listening", async () => {
    let calls = 0;
    const stop = onVaultSwitch(() => calls++);
    await switchCore(async () => mock());
    expect(calls).toBe(1);
    stop();
    await switchCore(async () => mock());
    expect(calls).toBe(1);
  });
});

describe("what is dropped when another vault takes over", () => {
  it("forgets the week, the list of weeks, the snapshot and the narrowed selection", async () => {
    setWeeks(["2026-W47", "2026-W48"]);
    setViewSnapshot("snap:old");
    setWeek("2026-W48");
    propose({ metrics: ["hr.resting"] }, { view: "week", gesture: "click" }, "Resting heart rate");
    expect(isNarrowed.value).toBe(true);
    await switchCore(async () => mock());
    expect(week.value).toBe(NO_WEEK);
    expect(weeks.value).toEqual([]);
    expect(viewSnapshot.value).toBe("");
    expect(crumbs.value).toEqual([]);
    expect(isNarrowed.value).toBe(false);
  });

  it("starts a new conversation, and an answer still on its way does not land in it", async () => {
    const old = mock();
    askQuestion("How did I sleep this week?", { core: old });
    expect(turns.value).toHaveLength(1);
    await switchCore(async () => mock());
    expect(turns.value).toEqual([]);
    await new Promise((r) => setTimeout(r, 30));
    expect(turns.value).toEqual([]);
  });

  it("clears the import layer and closes the evidence drawer", async () => {
    openReceipt("imp:old");
    openEvidence({ kind: "fact", id: "f:old" } as never);
    await switchCore(async () => mock());
    expect(importOpen.value).toBe(false);
    expect(receiptShown.value).toBeNull();
    expect(importView.value.state).toBe("idle");
    expect(evidenceTarget.value).toBeNull();
    expect(evidenceShown.value).toBeNull();
  });

  it("stops an import into the vault that left and shows nothing of it afterwards", async () => {
    const old = mock();
    startImport(new File([new Uint8Array(2048)], "export.zip"), old);
    expect(importView.value.state).toBe("importing");
    await switchCore(async () => mock());
    expect(importView.value.state).toBe("idle");
    await new Promise((r) => setTimeout(r, 40));
    expect(importView.value.state).toBe("idle");
    expect(importView.value.receipt).toBeNull();
  });

  it("closes the first-run setup without counting it as finished", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    openOnboarding("time");
    await switchCore(async () => mock());
    expect(onboardingOpen.value).toBe(false);
    expect(wasOnboarded()).toBe(false);
  });
});

describe("the person's own vault and the demo vault", () => {
  it("offers neither until the entry point says how they are started", async () => {
    expect(hasDemo.value).toBe(false);
    expect(hasOwnVault.value).toBe(false);
    await expect(openOwnVault()).resolves.toBe(false);
    await expect(openDemoVault()).resolves.toBe(false);
    setVaultStarters({ own: async () => mock(true) });
    expect(hasOwnVault.value).toBe(true);
    expect(hasDemo.value).toBe(false);
    await expect(openDemoVault()).resolves.toBe(false);
  });

  it("is on the demo only while the demo vault is open, and leaving it opens the own vault", async () => {
    const own = mock(true);
    const demo = mock();
    setVaultStarters({ own: async () => own, demo: async () => demo });
    await expect(openOwnVault()).resolves.toBe(true);
    expect(core.value).toBe(own);
    expect(onDemo.value).toBe(false);
    await expect(openDemoVault()).resolves.toBe(true);
    expect(core.value).toBe(demo);
    expect(onDemo.value).toBe(true);
    await expect(leaveDemo()).resolves.toBe(true);
    expect(core.value).toBe(own);
    expect(onDemo.value).toBe(false);
  });

  it("is not on the demo when the demo fails to open, and says why", async () => {
    setVaultStarters({ own: async () => mock(true), demo: () => Promise.reject({ code: "internal", message: "The demo worker failed." }) });
    await openOwnVault();
    await expect(openDemoVault()).resolves.toBe(false);
    expect(onDemo.value).toBe(false);
    expect(core.value).toBeNull();
    expect(startProblem.value?.message).toBe("The demo worker failed.");
  });

  it("has nothing open when the way back from the demo fails, and trying again can then succeed", async () => {
    let refuse = true;
    const own = mock(true);
    setVaultStarters({ own: () => (refuse ? Promise.reject(refusal) : Promise.resolve(own)), demo: async () => mock() });
    await openDemoVault();
    await expect(leaveDemo()).resolves.toBe(false);
    expect(core.value).toBeNull();
    expect(onDemo.value).toBe(false);
    expect(startProblem.value).toEqual(refusal);
    expect(hasOwnVault.value).toBe(true);
    refuse = false;
    await expect(openOwnVault()).resolves.toBe(true);
    expect(core.value).toBe(own);
    expect(startProblem.value).toBeNull();
  });

  it("offers the demo over an empty vault or one kept on disk, never over unsaved data or a running import", () => {
    expect(offersDemo({ head: null, persistent: false }, false)).toBe(true);
    expect(offersDemo({ head: "snap:1", persistent: true }, false)).toBe(true);
    expect(offersDemo({ head: "snap:1", persistent: false }, false)).toBe(false);
    expect(offersDemo({ head: null, persistent: false }, true)).toBe(false);
    expect(offersDemo(undefined, false)).toBe(false);
  });

  it("does not offer the demo from inside the demo, whose data is in memory", async () => {
    const demo = mock();
    expect(offersDemo(await demo.vault.info(), false)).toBe(false);
    expect(offersDemo(await mock(true).vault.info(), false)).toBe(true);
  });

  it("says what happened in the core's own words, with a plainer heading for a vault that cannot be reached", () => {
    const storage = startWords(refusal);
    expect(storage.title).toBe("Your vault could not be opened");
    expect(storage.body).toContain("The vault folder could not be read.");
    const other = startWords({ code: "internal", message: "  " });
    expect(other.title).toBe("Meridian could not start");
    expect(other.body.endsWith("did not start.")).toBe(true);
    expect(other.next.length).toBeGreaterThan(0);
    expect([storage.retry, other.retry]).toEqual([true, true]);
  });

  it("lets the core's sentence stand alone for a vault saved by a newer Meridian, and does not offer to try again", () => {
    const message = "This vault was saved by a newer version of Meridian. Update Meridian to open it; nothing in the vault was changed.";
    const newer = startWords({ code: "storage_unavailable", message, detail: { kind: "newer_format", found: 2, supported: 1 } });
    expect(newer).toEqual({ title: "This vault needs a newer Meridian", body: message, next: "The demo is invented data, kept apart from your vault.", retry: false });
    // A damaged format file has no kind: it is a vault that could not be opened, as before.
    const damaged = startWords({ code: "storage_unavailable", message: "The vault's format file is damaged, so Meridian did not open the vault. Nothing in the vault was changed." });
    expect(damaged.title).toBe("Your vault could not be opened");
    expect(damaged.retry).toBe(true);
    // A detail of another shape changes nothing.
    for (const detail of [null, "newer_format", { kind: 3 }, { kind: "upgrade_failed" }]) expect(startWords({ code: "storage_unavailable", message, detail }).retry, JSON.stringify(detail)).toBe(true);
  });
});

describe("importing while the demo is on screen", () => {
  const exportFile = () => new File([new Uint8Array(2048)], "export.zip");
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

  it("leaves the demo first, then opens the import layer over the person's own vault", async () => {
    const own = mock(true);
    setVaultStarters({ own: async () => own, demo: async () => mock() });
    await openDemoVault();
    openImport();
    expect(importOpen.value).toBe(false);
    await tick();
    expect(onDemo.value).toBe(false);
    expect(core.value).toBe(own);
    expect(importOpen.value).toBe(true);
  });

  it("imports a dropped file into the person's own vault, not the demo", async () => {
    const own = mock(true);
    const demo = mock();
    setVaultStarters({ own: async () => own, demo: async () => demo });
    await openDemoVault();
    const before = (await demo.ingest.receipts()).length;
    startImport(exportFile());
    await tick();
    expect(core.value).toBe(own);
    expect(importOpen.value).toBe(true);
    for (let i = 0; i < 400 && importView.value.state === "importing"; i++) await tick(5);
    expect(importView.value.state).toBe("done");
    expect((await own.vault.info()).head).not.toBeNull();
    expect((await demo.ingest.receipts()).length).toBe(before);
  });

  it("opens the layer straight away when the demo is not on screen", async () => {
    setVaultStarters({ own: async () => mock(true), demo: async () => mock() });
    await openOwnVault();
    openImport();
    expect(importOpen.value).toBe(true);
  });

  it("does not open the layer when the person's own vault cannot be opened", async () => {
    setVaultStarters({ own: () => Promise.reject(refusal), demo: async () => mock() });
    await openDemoVault();
    openImport();
    await tick();
    expect(importOpen.value).toBe(false);
    expect(startProblem.value).toEqual(refusal);
  });
});
