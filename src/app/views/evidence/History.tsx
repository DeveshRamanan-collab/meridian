/**
 * Snapshots (A84) and Imports. A snapshot is the whole vault as it stood after one import;
 * earlier ones are kept, so the app can be looked at as of any of them and brought back to
 * the latest with one click. Imports lists every archive that was offered, including the
 * ones that were refused or changed nothing, each with its receipt.
 */
import type { ImportReceipt, SnapshotInfo, VaultInfo } from "@/contracts";
import { formatBytes, formatDay, formatInstant, formatInt, formatSeconds } from "@/ui/format";
import { Button, Chip, EmptyState, Skeleton, type IconName, type Tone } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { openReceipt } from "../../import/state";
import { displayZone, setViewSnapshot, viewSnapshot } from "../../selection";
import { announce } from "../../ui";
import { snapshotWords, viewable } from "./evidence-rules";

const snapshotTone: Partial<Record<SnapshotInfo["status"], Tone>> = { published: "good", ambiguous: "watch", incomplete: "worse" };

export function Snapshots(props: { vault: VaultInfo }) {
  const zone = displayZone.value;
  const viewing = viewSnapshot.value;
  const { vault } = props;
  const day = (t: number) => formatDay(isoDate(localDayOf(zone, t)), { year: true, weekday: false });
  const list = [...vault.snapshots].sort((a, b) => b.importedAt - a.importedAt);
  return (
    <div class="ev-history">
      <p class="t-13 c-2 prose">
        Each import that was published left a complete snapshot. Nothing in an earlier one is deleted, so you can look at every screen as it was after that import and come back.
        {vault.bytesUsed != null ? ` The vault holds ${formatBytes(vault.bytesUsed)}.` : ""}
      </p>
      <ol class="ev-timeline">
        {list.map((s) => {
          const words = snapshotWords[s.status];
          const here = s.id === viewing;
          return (
            <li key={s.id} class={"ev-snap surface-glass lit" + (here ? " is-here" : "")} aria-current={here ? "true" : undefined}>
              <div class="ev-snap-main">
                <div class="ev-snap-title">
                  <h2 class="t-15 w-600">Imported {formatInstant(s.importedAt, zone)}</h2>
                  <Chip tone={snapshotTone[s.status]} dot={!!snapshotTone[s.status]} tip={words.tip}>
                    {words.label}
                  </Chip>
                  {here ? (
                    <Chip icon="check" dot={false} selected>
                      On screen now
                    </Chip>
                  ) : null}
                </div>
                <p class="t-12 c-3">
                  Export made {formatInstant(s.exportDate, zone)} · <span class="num">{formatInt(s.recordCount)}</span> records of <span class="num">{formatInt(s.typeCount)}</span> kinds · {day(s.firstRecord)} to {day(s.lastRecord)}
                </p>
                <p class="ev-digest t-12 c-3 mono" data-tip="The fingerprint of the archive's bytes (SHA-256)">
                  {s.archiveDigest.slice(0, 16)}…
                </p>
              </div>
              <div class="ev-snap-actions">
                {here ? null : viewable(s) ? (
                  <Button
                    size="sm"
                    icon={s.id === vault.head ? "undo" : "history"}
                    onClick={() => {
                      setViewSnapshot(s.id);
                      announce(s.id === vault.head ? "Back to the latest snapshot" : `Showing the app as of the import on ${formatInstant(s.importedAt, zone)}`);
                    }}
                  >
                    {s.id === vault.head ? "Back to the latest" : "Look at the app as of this import"}
                  </Button>
                ) : (
                  <span class="t-12 c-3">Never published, so there is nothing to look at.</span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const outcome: Record<ImportReceipt["outcome"], { label: string; icon: IconName; tone?: Tone }> = {
  published: { label: "Published", icon: "check", tone: "good" },
  identical: { label: "Nothing new", icon: "copy" },
  staged_for_review: { label: "Waiting for review", icon: "filter", tone: "watch" },
  refused_incomplete: { label: "Refused", icon: "warning", tone: "worse" },
  failed: { label: "Failed", icon: "warning", tone: "worse" },
  cancelled: { label: "Cancelled", icon: "close" },
};

export function Imports(props: { receipts: ImportReceipt[] | undefined; loading: boolean; snapshots: SnapshotInfo[] }) {
  const zone = displayZone.value;
  if (!props.receipts) return props.loading ? <Skeleton shape="block" height={320} label="Loading the imports" /> : null;
  if (props.receipts.length === 0) {
    return (
      <EmptyState icon="import" hatch={false} title="No imports yet">
        Every archive you import is listed here with its receipt.
      </EmptyState>
    );
  }
  const importedAt = new Map(props.snapshots.map((s) => [s.id, s.importedAt]));
  return (
    <div class="ev-history">
      <p class="t-13 c-2 prose">Every archive that was offered, newest first, including the ones that were refused or changed nothing. A receipt lists exactly what an import added, revised or left alone.</p>
      <ul class="ev-imports surface-glass lit">
        {props.receipts.map((r) => {
          const o = outcome[r.outcome];
          const when = (r.snapshot ? importedAt.get(r.snapshot) : undefined) ?? r.exportDate;
          const review = r.outcome === "staged_for_review";
          return (
            <li key={r.importId} class="ev-import">
              <div class="ev-import-main">
                <div class="ev-import-title">
                  <Chip tone={o.tone} icon={o.icon} dot={false}>
                    {o.label}
                  </Chip>
                  <span class="t-12 c-3 num">{when != null ? formatInstant(when, zone) : "date unknown"}</span>
                </div>
                <p class="t-13">{r.headline}</p>
                <p class="t-12 c-3">
                  {r.archiveName} · <span class="num">{formatInt(r.recordsScanned)}</span> records scanned in {formatSeconds(r.durationMs / 1000)}
                  {r.malformedSkipped > 0 ? ` · ${formatInt(r.malformedSkipped)} malformed and skipped` : ""}
                </p>
              </div>
              <Button size="sm" variant={review ? "primary" : "secondary"} iconRight="arrowRight" onClick={() => openReceipt(r.importId)}>
                {review ? "Review" : "Receipt"}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
