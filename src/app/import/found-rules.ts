/**
 * The export found in Downloads, in words (PLAN.md 14, M3): what the card says for each
 * state and which buttons it has. The size and the times are the file system's and the
 * vault's; nothing is worked out here. No DOM and no core calls.
 */
import { formatBytes, formatInstant } from "@/ui/format";
import type { FoundInDownloads } from "../downloads";

export interface FoundWords {
  title: string;
  detail: string;
  /** The main button, or null when there is nothing left to do. */
  primary: string | null;
  /** True while the main button's work is under way. */
  busy: boolean;
  /** The button that puts the card away, or null while work is under way. */
  secondary: string | null;
}

/** The file as one line: its name (shown as text, never as markup), size and when it last changed. */
export function fileWords(found: Pick<FoundInDownloads, "file">, zone: string): string {
  return `${found.file.name} · ${formatBytes(found.file.bytes)} · changed ${formatInstant(found.file.modifiedAt, zone)}`;
}

export function foundWords(found: FoundInDownloads, zone: string): FoundWords {
  switch (found.state) {
    case "new":
      return { title: "A new export is in Downloads", detail: fileWords(found, zone), primary: "Import it", busy: false, secondary: "Not now" };
    case "checking":
      return { title: "A new export is in Downloads", detail: "Checking whether this export has been imported before.", primary: "Import it", busy: true, secondary: null };
    case "reading":
      return { title: "A new export is in Downloads", detail: "Reading the export from Downloads.", primary: "Import it", busy: true, secondary: null };
    case "already":
      return {
        title: "This export is already in your vault",
        detail: `${found.file.name} is the same archive that was imported ${found.importedAt != null ? formatInstant(found.importedAt, zone) : "before"}. Nothing was changed.`,
        primary: null,
        busy: false,
        secondary: "Close",
      };
    case "too_big":
      return { title: "This export is too large to read from Downloads", detail: "It is shown in Finder. Drop it on this window to import it.", primary: "Show it in Finder again", busy: false, secondary: "Close" };
    case "failed":
      return { title: "The export could not be read", detail: found.problem ?? "Try again, or drop the file on this window.", primary: "Try again", busy: false, secondary: "Not now" };
  }
}

/** What the card says when the person asked for the latest export and Downloads held nothing new. `since` is the newest import, UTC seconds, or 0. */
export function nothingWords(since: number, zone: string): { title: string; detail: string } {
  const which = since > 0 ? `that changed after your last import (${formatInstant(since, zone)})` : "in your Downloads folder";
  return { title: "There is no new export in Downloads", detail: `Meridian looks for a ZIP named like export.zip ${which}. You can also drop a file on this window.` };
}
