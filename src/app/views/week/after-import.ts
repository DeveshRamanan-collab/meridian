/**
 * Claude's briefing right after an import (PLAN.md 8 step 5, NOTES W14): the computed
 * briefing is on screen first, and when "Brief each import" is on and Claude can be asked
 * from this window, Claude is asked for the newest week once the import has been published.
 * The Week screen shows it being written and can stop it, as when the person asks.
 *
 * Nothing is sent for the demo vault's stand-in of an import unless its own Claude is on,
 * for an import that only staged or failed, or while another briefing is being written.
 */
import type { IsoWeek, MeridianCore } from "@/contracts";
import { core } from "../../core";
import { onImportPublished } from "../../import/state";
import { isWriting, writeWithClaude } from "./fable-state";

/** The week to brief after an import: the newest one the core can brief on. Null when there is none. */
export function newestWeek(weeks: readonly IsoWeek[]): IsoWeek | null {
  return weeks.reduce<IsoWeek | null>((a, b) => (a === null || b > a ? b : a), null);
}

/**
 * Asks Claude for the newest week's briefing if the vault's setting says so and Claude can be
 * asked. Resolves the week that was asked for, or why nothing was: the setting is off, Claude
 * cannot be asked here, there is no week to brief, another briefing is being written, or the
 * vault left the screen meanwhile.
 */
export async function briefAfterImport(c: MeridianCore): Promise<IsoWeek | "off" | "no_claude" | "no_week" | "busy" | "gone"> {
  const [settings, status] = await Promise.all([c.vault.settings(), c.ai.status()]);
  if (core.peek() !== c) return "gone";
  if (!settings.briefAfterImport) return "off";
  if (!status.claude) return "no_claude";
  // A vault with nothing published in it has no weeks, and the core says so by refusing.
  const week = newestWeek(await c.briefing.weeks().catch(() => [] as IsoWeek[]));
  if (core.peek() !== c) return "gone";
  if (!week) return "no_week";
  if (isWriting()) return "busy";
  return writeWithClaude(week, c) ? week : "busy";
}

/** Starts asking after each published import. The page's frame calls this once; returns what stops it. */
export function installBriefAfterImport(): () => void {
  return onImportPublished((_receipt, c) => void briefAfterImport(c).catch(() => undefined));
}
