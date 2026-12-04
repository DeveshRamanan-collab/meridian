/**
 * An import receipt in full, and the review of an import that is waiting (PLAN.md 16.6).
 *
 * The receipt lists what the import read and what it changed, group by group, with the
 * exact records behind each group on request. A staged import adds a choice per ambiguous
 * group ("Accept" or "Keep previous") and publishes only when every one has an answer.
 * Every count and sentence is the core's. Source names, type names and record contents come
 * from the export, so they are only ever rendered as text.
 */
import { useMemo, useState } from "preact/hooks";
import type { ChangeClass, ChangeGroup, ImportReceipt } from "@/contracts";
import { formatDay, formatInstant, formatInt, formatNumber, formatRange, formatSeconds } from "@/ui/format";
import { Button, Chip, EmptyState, Field, Icon, Segmented, Skeleton, type Tone } from "@/ui/kit";
import { ReceiptSummary } from "@/ui/portal/Portal";
import { core, invalidateResources, useResource } from "../core";
import { displayZone } from "../selection";
import { announce } from "../ui";
import { CLASS_ORDER, cellText, orderGroups, readyToPublish, type Decision } from "./review";
import { importView, settleReview } from "./state";

const CLASS_LABEL: Record<ChangeClass, string> = {
  new: "New entries",
  late_addition: "Late additions to older days",
  revision: "Revisions",
  possible_removal: "Possible removals",
  unknown_type: "Types Meridian does not know yet",
  unit_change: "Unit changes",
  source_rename: "Renamed sources",
};

const OUTCOME: Record<ImportReceipt["outcome"], { label: string; tone?: Tone }> = {
  published: { label: "Published", tone: "good" },
  identical: { label: "Identical to your last import" },
  staged_for_review: { label: "Waiting for your review", tone: "watch" },
  refused_incomplete: {
    label: "Refused: the export was incomplete",
    tone: "worse",
  },
  failed: { label: "Failed", tone: "worse" },
  cancelled: { label: "Cancelled" },
};

function Records(props: { importId: string; group: ChangeGroup }) {
  const c = core.value;
  const [pages, setPages] = useState<{
    rows: Record<string, unknown>[];
    next: string | null;
  }>({ rows: [], next: null });
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  const first = useResource(c ? `changeRecords:${props.importId}:${props.group.id}` : null, () => c!.ingest.changeRecords(props.importId, props.group.id));
  const rows = useMemo(() => [...(first.data?.rows ?? []), ...pages.rows], [first.data, pages.rows]);
  const next = pages.rows.length ? pages.next : (first.data?.nextCursor ?? null);
  const columns = useMemo(() => {
    const seen: string[] = [];
    for (const r of rows.slice(0, 50)) for (const k of Object.keys(r)) if (!seen.includes(k) && seen.length < 7) seen.push(k);
    return seen;
  }, [rows]);

  const loadMore = async () => {
    if (!c || !next) return;
    setMore("loading");
    try {
      const page = await c.ingest.changeRecords(props.importId, props.group.id, next);
      setPages((p) => ({
        rows: [...p.rows, ...page.rows],
        next: page.nextCursor,
      }));
      setMore("idle");
    } catch {
      setMore("failed");
    }
  };

  if (first.loading) return <Skeleton shape="text" lines={4} label="Loading the records" />;
  if (first.error)
    return (
      <p class="t-12 c-3" role="status">
        The records could not be loaded: {first.error.message}
      </p>
    );
  if (rows.length === 0) return <p class="t-12 c-3">No records to show for this group.</p>;
  return (
    <div class="rc-records">
      <div class="rc-table-wrap" tabIndex={0} role="region" aria-label={`Records: ${props.group.summary}`}>
        <table class="rc-table t-12">
          <thead>
            <tr>
              {columns.map((k) => (
                <th key={k} scope="col">
                  {k}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                {columns.map((k) => (
                  <td key={k} class={typeof r[k] === "number" ? "num" : undefined}>
                    {cellText(r[k])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="t-11 c-3">
        Showing {formatInt(rows.length)} of {formatInt(props.group.count)}.{" "}
        {next ? (
          <button type="button" class="rc-more" onClick={loadMore} disabled={more === "loading"}>
            {more === "loading" ? "Loading" : more === "failed" ? "Try again" : "Show more"}
          </button>
        ) : null}
      </p>
    </div>
  );
}

function Group(props: { importId: string; group: ChangeGroup; staged: boolean; decision: Decision | undefined; onDecide(d: Decision): void }) {
  const g = props.group;
  const zone = displayZone.value;
  const [open, setOpen] = useState(false);
  const decided = props.decision ?? g.decision;
  return (
    <li class={"rc-group" + (g.ambiguous ? " is-ambiguous" : "")}>
      <div class="rc-group-main">
        <p class="t-13">{g.summary}</p>
        <p class="rc-group-meta t-12 c-3">
          <span class="num">
            {formatInt(g.count)} {g.count === 1 ? "record" : "records"}
          </span>
          <span>{formatRange(g.range, zone)}</span>
          {g.sources.length ? <span>{g.sources.join(", ")}</span> : null}
          <span class="mono">{g.type}</span>
        </p>
      </div>
      <div class="rc-group-actions">
        {g.ambiguous && props.staged ? (
          <Segmented<Decision | "none">
            size="sm"
            label={`Decision for: ${g.summary}`}
            value={decided ?? "none"}
            options={[
              {
                value: "accept",
                label: "Accept",
                tip: "Take what this export says",
              },
              {
                value: "keep_previous",
                label: "Keep previous",
                tip: "Keep what your last import had for these records",
              },
            ]}
            onChange={(v) => v !== "none" && props.onDecide(v)}
          />
        ) : g.ambiguous && g.decision ? (
          <Chip dot={false}>{g.decision === "accept" ? "Accepted" : "Kept previous"}</Chip>
        ) : null}
        <Button size="sm" variant="ghost" icon={open ? "chevronUp" : "chevronDown"} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Hide records" : "Inspect"}
        </Button>
      </div>
      {open ? <Records importId={props.importId} group={g} /> : null}
    </li>
  );
}

export function ReceiptView(props: { importId: string; onBack?: () => void; onDone(): void }) {
  const c = core.value;
  const zone = displayZone.value;
  const live = importView.value.receipt;
  const all = useResource<ImportReceipt[]>(c && live?.importId !== props.importId ? `receipts:all` : null, () => c!.ingest.receipts());
  const receipt = live?.importId === props.importId ? live : all.data?.find((r) => r.importId === props.importId);
  const [decisions, setDecisions] = useState<Record<string, Decision | undefined>>({});
  const [busy, setBusy] = useState<null | "publish" | "discard">(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const groups = useMemo(() => orderGroups(receipt?.changes ?? []), [receipt]);
  const stagedNow = receipt?.outcome === "staged_for_review";
  const byClass = useMemo(() => {
    const out: { cls: ChangeClass; groups: ChangeGroup[]; count: number }[] = [];
    for (const cls of CLASS_ORDER) {
      // While an import waits for review, the groups that need an answer are listed on their own, first.
      const mine = groups.filter((g) => g.cls === cls && !(stagedNow && g.ambiguous));
      if (mine.length)
        out.push({
          cls,
          groups: mine,
          count: mine.reduce((n, g) => n + g.count, 0),
        });
    }
    return out;
  }, [groups, stagedNow]);

  if (!receipt) {
    if (all.loading) return <Skeleton shape="block" height={320} label="Loading the receipt" />;
    return (
      <EmptyState title="This receipt could not be found" icon="evidence" action={<Button onClick={props.onDone}>Close</Button>}>
        {all.error?.message ?? "It may belong to an import that was discarded."}
      </EmptyState>
    );
  }

  const staged = receipt.outcome === "staged_for_review";
  const waiting = groups.filter((g) => g.ambiguous);
  const answered = waiting.filter((g) => decisions[g.id] !== undefined).length;
  const ready = readyToPublish(groups, decisions);

  const publish = async () => {
    if (!c || !ready) return;
    setBusy("publish");
    setProblem(null);
    try {
      const next = await c.ingest.decide(
        receipt.importId,
        waiting.map((g) => ({ groupId: g.id, decision: decisions[g.id]! })),
      );
      settleReview(next);
      invalidateResources();
      announce(next.headline);
    } catch (e) {
      setProblem((e as { message?: string }).message ?? "Publishing did not finish. Nothing changed.");
    } finally {
      setBusy(null);
    }
  };
  const discard = async () => {
    if (!c) return;
    setBusy("discard");
    setProblem(null);
    try {
      await c.ingest.discardStaged(receipt.importId);
      settleReview(null);
      invalidateResources();
      announce("The staged import was discarded. Your data is unchanged.");
      props.onDone();
    } catch (e) {
      setProblem((e as { message?: string }).message ?? "The import could not be discarded.");
    } finally {
      setBusy(null);
      setConfirmDiscard(false);
    }
  };

  const about = (
    <section class="rc-section" aria-label="About this import">
      <h3 class="eyebrow">About this import</h3>
      <dl class="fields">
        <Field label="File">{receipt.archiveName}</Field>
        <Field label="Fingerprint" mono>
          {receipt.archiveDigest.slice(0, 16)}
          {receipt.archiveDigest.length > 16 ? "…" : ""}
        </Field>
        {receipt.exportDate != null ? <Field label="Exported from your iPhone">{formatInstant(receipt.exportDate, zone, { date: true })}</Field> : null}
        <Field label="Took">
          {formatSeconds(receipt.durationMs / 1000)} at {formatNumber(receipt.mbPerSecond, receipt.mbPerSecond < 10 ? 1 : 0)} MB/s
        </Field>
        <Field label="Records scanned">{formatInt(receipt.recordsScanned)}</Field>
        <Field label="Skipped as malformed">{formatInt(receipt.malformedSkipped)}</Field>
        {receipt.affectedDays ? (
          <Field label="Recalculated">
            {formatInt(receipt.affectedDays.count)} {receipt.affectedDays.count === 1 ? "day" : "days"} between {formatDay(receipt.affectedDays.from)} and {formatDay(receipt.affectedDays.to)}
          </Field>
        ) : null}
        {receipt.newSources.length ? <Field label="New sources">{receipt.newSources.join(", ")}</Field> : null}
        {receipt.thinCoverageDays.length ? <Field label="Days with thin coverage">{receipt.thinCoverageDays.map((d) => formatDay(d)).join(", ")}</Field> : null}
        {receipt.snapshot ? (
          <Field label="Snapshot" mono>
            {receipt.snapshot}
          </Field>
        ) : null}
        {receipt.previous ? (
          <Field label="Previous snapshot" mono>
            {receipt.previous}
          </Field>
        ) : null}
        <Field label="Versions" mono>
          importer {receipt.versions.importer}, derive {receipt.versions.derive}
        </Field>
      </dl>
    </section>
  );
  const changes = byClass.length ? (
    <section class="rc-section" aria-label="What changed">
      <h3 class="eyebrow">{staged ? "Everything else in this import" : "What changed"}</h3>
      {byClass.map((b) => (
        <div class="rc-class" key={b.cls}>
          <h4 class="t-13 w-600">
            {CLASS_LABEL[b.cls]} <span class="c-3 num w-500">{formatInt(b.count)}</span>
          </h4>
          <ul class="rc-groups surface-flat">
            {b.groups.map((g) => (
              <Group key={g.id} importId={receipt.importId} group={g} staged={staged} decision={decisions[g.id]} onDecide={(d) => setDecisions((cur) => ({ ...cur, [g.id]: d }))} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  ) : receipt.outcome === "published" || receipt.outcome === "identical" ? (
    <p class="t-13 c-3">This import changed no records.</p>
  ) : null;
  const decide =
    staged && waiting.length ? (
      <section class="rc-section rc-decide" aria-label="Needs your decision">
        <h3 class="eyebrow">Needs your decision</h3>
        <p class="rc-lede t-13 c-2">
          Nothing you see has changed yet. {waiting.length === 1 ? "One difference needs" : `${formatInt(waiting.length)} differences need`} an answer before this import is published. Accept takes
          what this export says; Keep previous keeps what your last import had.
        </p>
        <ul class="rc-groups surface-flat">
          {waiting.map((g) => (
            <Group key={g.id} importId={receipt.importId} group={g} staged decision={decisions[g.id]} onDecide={(d) => setDecisions((cur) => ({ ...cur, [g.id]: d }))} />
          ))}
        </ul>
      </section>
    ) : null;
  const outcome = OUTCOME[receipt.outcome];
  return (
    <article class="rc" aria-label="Import receipt">
      <header class="rc-head">
        {props.onBack ? (
          <Button size="sm" variant="ghost" icon="chevronLeft" onClick={props.onBack}>
            Back
          </Button>
        ) : null}
        <p class="eyebrow">{staged ? "Review before publishing" : "Import receipt"}</p>
        <Chip tone={outcome.tone} dot={!!outcome.tone}>
          {outcome.label}
        </Chip>
      </header>

      {receipt.outcome === "refused_incomplete" || receipt.outcome === "failed" ? (
        <div class="rc-refused surface-flat">
          <p class="t-15 w-500">{receipt.headline}</p>
          {receipt.refusalReasons.length ? (
            <ul>
              {receipt.refusalReasons.map((r) => (
                <li key={r} class="t-13 c-2">
                  <Icon name="close" size={16} />
                  {r}
                </li>
              ))}
            </ul>
          ) : null}
          <p class="t-13 c-2">Your data is unchanged.</p>
        </div>
      ) : (
        <ReceiptSummary receipt={receipt} instant class="rc-summary" />
      )}

      {decide}
      {staged ? changes : about}
      {staged ? about : changes}

      {staged ? (
        <footer class="rc-foot surface-float">
          <p class="t-12 c-2" role="status">
            {problem ?? (ready ? "Every difference has an answer." : `${formatInt(answered)} of ${formatInt(waiting.length)} decided.`)}
          </p>
          <div class="rc-foot-actions">
            {confirmDiscard ? (
              <>
                <span class="t-12 c-2">Discard this import? Your data stays as it is.</span>
                <Button size="sm" variant="danger" onClick={discard} disabled={busy !== null}>
                  {busy === "discard" ? "Discarding" : "Discard"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)} disabled={busy !== null}>
                  Keep it
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)} disabled={busy !== null}>
                  Discard this import
                </Button>
                <Button variant="primary" icon="check" onClick={publish} disabled={!ready || busy !== null}>
                  {busy === "publish" ? "Publishing" : "Publish"}
                </Button>
              </>
            )}
          </div>
        </footer>
      ) : null}
    </article>
  );
}
