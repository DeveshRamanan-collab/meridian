/**
 * Claude's briefing right after an import (src/app/views/week/after-import.ts), under Node on
 * the mock core: it is asked for the newest week once an import has been published, only when
 * the vault's "Brief each import" setting is on and Claude can be asked from this window, and
 * never for an older receipt, a staged import, or while another briefing is being written.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { IsoWeek, MeridianCore } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { switchCore } from "@/app/core";
import { importView, onImportPublished, openReceipt, resetImportState, settleReview, startImport } from "@/app/import/state";
import { briefAfterImportWords } from "@/app/views/prefs/prefs-rules";
import { briefAfterImport, installBriefAfterImport, newestWeek } from "@/app/views/week/after-import";
import { fableDraft, fableWritten, isWriting, resetFable } from "@/app/views/week/fable-state";

const mock = (o: { claude?: boolean; empty?: boolean; timeScale?: number } = {}): MeridianCore => createMockMeridian({ latencyMs: 0, timeScale: 0, ...o });

/** Makes `c` the vault on screen, as the page's start does. */
async function onScreen(c: MeridianCore): Promise<MeridianCore> {
  expect(await switchCore(async () => c)).toBe(true);
  return c;
}

const written = async () => {
  for (let i = 0; i < 600 && isWriting(); i++) await new Promise((r) => setTimeout(r, 5));
};
const imported = async () => {
  for (let i = 0; i < 400 && importView.value.state === "importing"; i++) await new Promise((r) => setTimeout(r, 5));
};
/** Lets the asking after a published import run: it reads the setting and Claude's status first. */
const asked = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const briefings = async (c: MeridianCore) => (await c.ai.ledger({ feature: "briefing" })).length;
const exportFile = () => new File([new Uint8Array(2048)], "export.zip");

let stop: (() => void) | null = null;

afterEach(async () => {
  stop?.();
  stop = null;
  resetFable();
  resetImportState();
  await switchCore(() => Promise.reject({ code: "cancelled", message: "end of test" }));
});

describe("which week is briefed", () => {
  it("is the newest one the core can brief on, in whatever order the list comes", () => {
    expect(newestWeek(["2026-W47", "2026-W48", "2026-W46"] as IsoWeek[])).toBe("2026-W48");
    // Across a year end the later year is newer.
    expect(newestWeek(["2026-W53", "2027-W01"] as IsoWeek[])).toBe("2027-W01");
    expect(newestWeek([])).toBeNull();
  });
});

describe("asking after an import", () => {
  it("asks Claude for the newest week when the setting is on and Claude can be asked, one briefing at a time", async () => {
    const c = await onScreen(mock({ timeScale: 0.05 }));
    expect((await c.vault.settings()).briefAfterImport).toBe(true);
    const before = await briefings(c);
    const newest = newestWeek(await c.briefing.weeks())!;
    expect(await briefAfterImport(c)).toBe(newest);
    expect(isWriting()).toBe(true);
    expect(fableDraft.value?.week).toBe(newest);
    // A second import published meanwhile does not start a second briefing.
    expect(await briefAfterImport(c)).toBe("busy");
    await written();
    expect(fableWritten.value).toMatchObject({ week: newest, origin: "fable" });
    expect(await briefings(c)).toBe(before + 1);
  });

  it("asks nothing when the setting is off", async () => {
    const c = await onScreen(mock());
    await c.vault.updateSettings({ briefAfterImport: false });
    const before = await briefings(c);
    expect(await briefAfterImport(c)).toBe("off");
    expect(isWriting()).toBe(false);
    expect(fableDraft.value).toBeNull();
    expect(await briefings(c)).toBe(before);
  });

  it("asks nothing where Claude cannot be asked from this window", async () => {
    const c = await onScreen(mock({ claude: false }));
    expect(await briefAfterImport(c)).toBe("no_claude");
    expect(isWriting()).toBe(false);
  });

  it("asks nothing for a vault with no week to brief", async () => {
    const c = await onScreen(mock({ empty: true }));
    // The core refuses to list weeks before anything is imported; that is no week, not a failure.
    await expect(c.briefing.weeks()).rejects.toMatchObject({ message: expect.stringMatching(/Nothing has been imported yet/) });
    expect(await briefAfterImport(c)).toBe("no_week");
    expect(isWriting()).toBe(false);
  });

  it("asks nothing for a vault that is no longer the one on screen", async () => {
    const left = mock();
    await onScreen(mock());
    const before = await briefings(left);
    expect(await briefAfterImport(left)).toBe("gone");
    expect(isWriting()).toBe(false);
    expect(await briefings(left)).toBe(before);
  });
});

describe("when an import counts as published", () => {
  it("is the moment an import ends published, with the receipt and the vault it went into", async () => {
    const c = await onScreen(mock());
    const seen: Array<{ outcome: string; same: boolean }> = [];
    stop = onImportPublished((receipt, into) => seen.push({ outcome: receipt.outcome, same: into === c }));
    startImport(exportFile());
    expect(seen).toEqual([]);
    await imported();
    expect(importView.value.receipt?.outcome).toBe("published");
    expect(seen).toEqual([{ outcome: "published", same: true }]);
    // Reading the same receipt again later publishes nothing.
    openReceipt(importView.value.receipt!.importId);
    expect(seen).toHaveLength(1);
  });

  it("is not an import waiting for review, until the review publishes it", async () => {
    const c = await onScreen(mock());
    const seen: string[] = [];
    stop = onImportPublished((receipt) => seen.push(receipt.importId));
    const staged = (await c.ingest.receipts()).find((r) => r.outcome === "staged_for_review");
    if (!staged) throw new Error("the mock has no import waiting for review");
    openReceipt(staged.importId);
    settleReview(staged);
    expect(seen).toEqual([]);
    // Leaving the review without a decision says nothing either.
    settleReview(null);
    expect(seen).toEqual([]);
    settleReview({ ...staged, outcome: "published" });
    expect(seen).toEqual([staged.importId]);
  });

  it("starts Claude's briefing from the import itself once the page has installed it", async () => {
    const c = await onScreen(mock({ timeScale: 0.05 }));
    stop = installBriefAfterImport();
    const before = await briefings(c);
    startImport(exportFile());
    await imported();
    await asked();
    const newest = newestWeek(await c.briefing.weeks())!;
    expect(fableDraft.value?.week ?? fableWritten.value?.week).toBe(newest);
    await written();
    expect(fableWritten.value).toMatchObject({ week: newest, origin: "fable" });
    expect(await briefings(c)).toBe(before + 1);
  });

  it("leaves Claude alone after an import when the setting is off", async () => {
    const c = await onScreen(mock());
    await c.vault.updateSettings({ briefAfterImport: false });
    stop = installBriefAfterImport();
    const before = await briefings(c);
    startImport(exportFile());
    await imported();
    await asked();
    expect(importView.value.receipt?.outcome).toBe("published");
    expect(isWriting()).toBe(false);
    expect(fableWritten.value).toBeNull();
    expect(await briefings(c)).toBe(before);
  });
});

describe("the setting in words", () => {
  it("says what happens after an import, and exactly when something is sent, for each position of the switch", () => {
    const on = briefAfterImportWords(true, true);
    expect(on.title).toBe("Brief each import");
    expect(on.note).toMatch(/^After an import is published, Claude is asked to write the newest week's briefing\./);
    expect(on.note).toMatch(/computed on this Mac shows first/);
    expect(on.sends).toMatch(/after each import you publish while “Brief each import” is on\.$/);

    const off = briefAfterImportWords(false, true);
    expect(off.note).toBe("Claude writes a briefing only when you ask for one.");
    expect(off.sends).toBe("Nothing is sent until you ask a question or ask Claude to write a briefing.");
    // The promise that nothing is sent unasked is made only where it is true.
    expect(on.sends).not.toMatch(/^Nothing is sent until/);
  });

  it("says so where Claude cannot be asked from this window, and nothing about it before that is known", () => {
    expect(briefAfterImportWords(true, false).note).toMatch(/Claude cannot be asked from this window, so nothing is sent from here either way\.$/);
    expect(briefAfterImportWords(false, false).note).toMatch(/Claude cannot be asked from this window/);
    expect(briefAfterImportWords(true, null).note).toBe(briefAfterImportWords(true, true).note);
  });
});
