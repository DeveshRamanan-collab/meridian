/**
 * The export found in Downloads, offered on the import layer (PLAN.md 14, M3). Nothing is
 * imported until the person presses the button. The file's name comes from Downloads and is
 * shown as text.
 */
import { Button, Icon } from "@/ui/kit";
import { dismissFound, dismissNothing, foundExport, importFound, nothingInDownloads, revealFound } from "../downloads";
import { displayZone } from "../selection";
import { foundWords, nothingWords } from "./found-rules";

export function FoundCard() {
  const found = foundExport.value;
  const zone = displayZone.value;
  const nothing = nothingInDownloads.value;
  if (!found) {
    if (!nothing) return null;
    const n = nothingWords(nothing.since, zone);
    return (
      <aside class="import-found surface-glass lit" aria-label="Nothing new in Downloads">
        <span class="import-found-icon" aria-hidden="true">
          <Icon name="import" size={20} />
        </span>
        <div class="import-found-text" role="status">
          <p class="t-13 w-600">{n.title}</p>
          <p class="t-12 c-3">{n.detail}</p>
        </div>
        <div class="import-found-actions">
          <Button variant="ghost" size="sm" onClick={dismissNothing}>
            Close
          </Button>
        </div>
      </aside>
    );
  }
  const w = foundWords(found, zone);
  return (
    <aside class="import-found surface-glass lit" aria-label="Export found in Downloads">
      <span class="import-found-icon" aria-hidden="true">
        <Icon name="import" size={20} />
      </span>
      <div class="import-found-text" role="status">
        <p class="t-13 w-600">{w.title}</p>
        <p class="t-12 c-3">{w.detail}</p>
      </div>
      <div class="import-found-actions">
        {w.primary ? (
          <Button variant="primary" size="sm" disabled={w.busy} onClick={found.state === "too_big" ? revealFound : () => void importFound()}>
            {w.primary}
          </Button>
        ) : null}
        {w.secondary ? (
          <Button variant="ghost" size="sm" onClick={dismissFound}>
            {w.secondary}
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
