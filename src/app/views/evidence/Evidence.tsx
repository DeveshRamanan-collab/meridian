/**
 * Evidence (PLAN.md 7, destination 8): "Can I trust this?"
 *
 * Six sections over the snapshot in view: what kinds of record the vault holds (B2, B6),
 * when each was and was not recorded (A81), where the records came from, how overlapping
 * records became one total (A83), the earlier snapshots you can step back into (A84), and
 * every import with its receipt. A seventh lists every call made to Claude with what it was
 * given (M8). Every count, date and total is read from the core; the screen arranges them
 * and computes nothing.
 */
import { useEffect, useMemo, useRef } from "preact/hooks";
import type { AiCallSummary, ImportReceipt, MetricInfo, SourceInfo, VaultInfo } from "@/contracts";
import { formatDay, formatInstant, formatInt } from "@/ui/format";
import { Button, Chip, EmptyState, Skeleton } from "@/ui/kit";
import { isoDate, localDayOf } from "@/util/tz";
import { core, invalidateResources, useResource } from "../../core";
import { openImport } from "../../import/state";
import { displayZone, setViewSnapshot, viewSnapshot } from "../../selection";
import { Coverage } from "./Coverage";
import { Duplicates } from "./Duplicates";
import { Imports, Snapshots } from "./History";
import { Ledger } from "./Ledger";
import { Inventory } from "./Inventory";
import { Sources } from "./Sources";
import { EVIDENCE_TABS, recordedMetrics, type EvidenceTab } from "./evidence-rules";
import { evidenceTab, setEvidenceTab } from "./state";
import "./evidence-view.css";

function Tabs(props: { value: EvidenceTab; counts: Partial<Record<EvidenceTab, number>> }) {
  const row = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const i = EVIDENCE_TABS.findIndex((t) => t.id === props.value);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? EVIDENCE_TABS.length - 1 : -1;
    if (next < 0 || next >= EVIDENCE_TABS.length || next === i) return;
    e.preventDefault();
    setEvidenceTab(EVIDENCE_TABS[next]!.id);
    row.current?.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
  };
  // On a narrow screen the row of sections scrolls sideways: the open one is brought into it, without moving the page.
  // The counts arrive after the row is first drawn and widen it, so it is checked again when they do.
  const widths = EVIDENCE_TABS.map((t) => props.counts[t.id] ?? "").join("|");
  useEffect(() => {
    const strip = row.current;
    const tab = strip?.querySelector<HTMLElement>(".ev-tab.is-on");
    if (!strip || !tab) return;
    const left = tab.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft || left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = Math.max(0, left - 16);
  }, [props.value, widths]);
  return (
    <div class="ev-tabs" role="tablist" aria-label="Evidence sections" ref={row} onKeyDown={onKey}>
      {EVIDENCE_TABS.map((t) => {
        const on = t.id === props.value;
        const count = props.counts[t.id];
        return (
          <button key={t.id} type="button" role="tab" id={`ev-tab-${t.id}`} aria-selected={on} aria-controls="ev-panel" tabIndex={on ? 0 : -1} class={"ev-tab" + (on ? " is-on" : "")} data-tip={t.purpose} onClick={() => setEvidenceTab(t.id)}>
            {t.label}
            {count != null ? <span class="ev-tab-count num">{formatInt(count)}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function Evidence() {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const zone = displayZone.value;
  const tab = evidenceTab.value;
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  const hasData = !!vault.data?.head;
  const metrics = useResource<MetricInfo[]>(c && hasData ? `metrics:${snapshot}` : null, () => c!.query.metrics(snapshot || undefined));
  // Evidence is about what was recorded: what the core works out once a day from the recordings is left to the Timeline.
  const recorded = useMemo(() => (metrics.data ? recordedMetrics(metrics.data) : undefined), [metrics.data]);
  const sources = useResource<SourceInfo[]>(c && hasData ? `sources:${snapshot}` : null, () => c!.query.sources(snapshot || undefined));
  const receipts = useResource<ImportReceipt[]>(c && hasData ? `receipts:${snapshot}` : null, () => c!.ingest.receipts());
  // The same list the "Sent to Claude" section reads, so its count is not a second request.
  const sent = useResource<AiCallSummary[]>(c && hasData ? "ai.ledger:all" : null, () => c!.ai.ledger());

  // Changing section starts it from its top, not from where the last one was scrolled to.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    document.getElementById("ev-panel")?.scrollIntoView({ block: "nearest" });
  }, [tab]);

  if (!c || (vault.loading && !vault.data)) {
    return (
      <div class="ev">
        <Skeleton shape="text" lines={3} label="Loading the evidence" />
        <Skeleton shape="block" height={360} />
      </div>
    );
  }
  if (!hasData) {
    return (
      <div class="ev ev-empty">
        <EmptyState
          icon="evidence"
          title="Nothing to check yet"
          action={
            <Button variant="primary" icon="import" onClick={openImport}>
              Import a Health export
            </Button>
          }
        >
          After your first import this screen lists every kind of record in it, when each was recorded, and where it came from.
        </EmptyState>
      </div>
    );
  }

  const v = vault.data!;
  const shown = v.snapshots.find((s) => s.id === snapshot);
  const old = !!shown && snapshot !== v.head;
  const day = (t: number) => formatDay(isoDate(localDayOf(zone, t)), { year: true, weekday: false });
  const failed = metrics.error ?? sources.error;

  return (
    <div class="ev">
      <header class="ev-hero">
        <p class="eyebrow">Evidence</p>
        <h1 class="ev-title">Can I trust this?</h1>
        {shown ? (
          <p class="t-15 c-2 prose">
            <span class="num">{formatInt(shown.recordCount)}</span> records of <span class="num">{formatInt(shown.typeCount)}</span> kinds, from {day(shown.firstRecord)} to {day(shown.lastRecord)}. Everything here is read from the snapshot imported {formatInstant(shown.importedAt, zone)}.
          </p>
        ) : null}
        {old ? (
          <div class="ev-old">
            <Chip tone="watch" icon="history" dot={false} tip="Every screen is showing the app as it was after that import">
              You are looking at an earlier snapshot
            </Chip>
            <Button size="sm" icon="undo" onClick={() => v.head && setViewSnapshot(v.head)}>
              Back to the latest
            </Button>
          </div>
        ) : null}
      </header>

      <Tabs value={tab} counts={{ inventory: recorded?.length, sources: sources.data?.length, snapshots: v.snapshots.length, imports: receipts.data?.length, claude: sent.data?.length }} />

      <div id="ev-panel" class="ev-panel" role="tabpanel" aria-labelledby={`ev-tab-${tab}`} tabIndex={-1}>
        {tab === "claude" ? (
          <Ledger />
        ) : failed ? (
          <EmptyState
            icon="warning"
            hatch={false}
            title="This could not be read"
            action={
              <Button icon="refresh" onClick={() => invalidateResources()}>
                Try again
              </Button>
            }
          >
            {failed.message} Your data is untouched.
          </EmptyState>
        ) : tab === "snapshots" ? (
          <Snapshots vault={v} />
        ) : tab === "imports" ? (
          <Imports receipts={receipts.data} loading={receipts.loading} snapshots={v.snapshots} />
        ) : !recorded || !sources.data ? (
          <Skeleton shape="block" height={420} label="Loading" />
        ) : tab === "inventory" ? (
          <Inventory metrics={recorded} sources={sources.data} />
        ) : tab === "coverage" ? (
          <Coverage metrics={recorded} sources={sources.data} />
        ) : tab === "sources" ? (
          <Sources metrics={recorded} sources={sources.data} />
        ) : (
          <Duplicates metrics={recorded} sources={sources.data} />
        )}
      </div>
    </div>
  );
}
