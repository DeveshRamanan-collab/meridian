/**
 * The evidence drawer (PLAN.md 10.2, 20.5): what a claim rests on. It slides over any view
 * and never replaces it.
 *
 * It shows the claim, the value against its baseline, and the receipt: the formula in
 * words and symbols, sources, record and day counts, coverage by day, exclusions, snapshot
 * and versions. "Reproduce" re-runs the computation and reports whether the answer is the
 * same. Every figure here is the core's; the drawer only lays them out.
 */
import { useEffect, useState } from "preact/hooks";
import type { EvidenceReceipt, Fact, ReproduceResult } from "@/contracts";
import { formatDay, formatInt, formatPercent, formatWeekday } from "@/ui/format";
import { Button, Chip, Delta, Drawer, Field, Icon, MaturityBadge, Skeleton, maturityInfo } from "@/ui/kit";
import { MetricChart } from "../charts/DayChart";
import { spanForScope } from "../charts/day-series";
import { core, useResource } from "../core";
import { go } from "../routes";
import { displayZone, propose, viewSnapshot, weekRange } from "../selection";
import { useTones } from "../tones";
import { announce, closeEvidence, evidenceShown, evidenceTarget } from "../ui";
import { sampleLabel, windowWords } from "./text";
import "./evidence.css";

export { sampleLabel };

function CoverageDays(props: { days: EvidenceReceipt["coverageByDay"] }) {
  return (
    <ol class="cov-days" aria-label="Coverage by day">
      {props.days.map((d) => {
        const thin = d.coverage < 0.5;
        const label = `${formatDay(d.date, { long: true })}: ${formatPercent(d.coverage)} recorded`;
        return (
          <li key={d.date} class={thin ? "is-thin" : undefined} data-tip={label} aria-label={label}>
            <span class={"cov-bar" + (thin ? " hatch" : "")} aria-hidden="true">
              <span style={{ height: `${Math.max(4, Math.round(d.coverage * 100))}%` }} />
            </span>
            <span class="t-11 c-3" aria-hidden="true">
              {formatWeekday(d.date, "narrow")}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Reproduce(props: { receiptId: string }) {
  const [state, setState] = useState<{ busy: boolean; result?: ReproduceResult; error?: string }>({ busy: false });
  useEffect(() => setState({ busy: false }), [props.receiptId]);
  const run = async () => {
    const c = core.peek();
    if (!c) return;
    setState({ busy: true });
    try {
      const result = await c.evidence.reproduce(props.receiptId);
      setState({ busy: false, result });
      announce(result.identical ? "Recomputed. The result is identical." : "Recomputed. The result is different.");
    } catch (e) {
      setState({ busy: false, error: (e as { message?: string })?.message ?? "The computation could not be re-run." });
    }
  };
  return (
    <div class="reproduce">
      <Button size="sm" icon="refresh" disabled={state.busy} onClick={run}>
        {state.busy ? "Recomputing" : "Reproduce"}
      </Button>
      {state.result ? (
        state.result.identical ? (
          <Chip tone="good" icon="check" dot={false}>
            Identical: {state.result.after}
          </Chip>
        ) : (
          <Chip tone="watch" icon="warning" dot={false} tip={state.result.diff}>
            Was {state.result.before}, now {state.result.after}
          </Chip>
        )
      ) : state.error ? (
        <span class="t-12 c-2" role="status">
          {state.error}
        </span>
      ) : (
        <span class="t-12 c-3">Runs the computation again and compares the answer.</span>
      )}
    </div>
  );
}

export function EvidenceDrawer() {
  const open = evidenceTarget.value !== null;
  const target = evidenceShown.value;
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const factId = target?.fact;
  const fact = useResource<Fact>(c && factId ? `fact:${snapshot}:${factId}` : null, () => c!.evidence.fact(factId!, snapshot));
  const receiptId = target?.receipt ?? fact.data?.receipt;
  const receipt = useResource<EvidenceReceipt>(c && receiptId ? `receipt:${snapshot}:${receiptId}` : null, () => c!.evidence.receipt(receiptId!, snapshot));
  const f = fact.data;
  const r = receipt.data;
  const title = f?.label ?? r?.title ?? "Evidence";
  const samples = f ? sampleLabel(f.n) : null;
  const zone = displayZone.value;
  const tone = useTones();
  const span = f?.metric ? spanForScope(f.scope, zone, (w) => weekRange(w, zone)) : null;

  const openTimeline = () => {
    if (f?.metric) propose({ metrics: [f.metric] }, { view: "evidence-drawer", gesture: "link" }, f.label);
    closeEvidence();
    go("timeline");
  };
  const copy = async () => {
    const lines = [target?.claim, f ? `${f.label}: ${f.value}` : null, f?.comparison ? `Usual: ${f.comparison.baseline} (${f.comparison.rule}, ${windowWords(f.comparison.window)})` : null, r ? `How: ${r.formulaWords}` : null, r ? `Snapshot: ${r.snapshot}` : null];
    try {
      await navigator.clipboard.writeText(lines.filter(Boolean).join("\n"));
      announce("Copied as text");
    } catch {
      announce("Copying is not available here");
    }
  };

  return (
    <Drawer
      open={open}
      onClose={closeEvidence}
      label="Evidence"
      eyebrow="Evidence"
      title={title}
      class="evidence"
      footer={
        <>
          <Button size="sm" icon="timeline" onClick={openTimeline} disabled={!f?.metric}>
            Open in Timeline
          </Button>
          <Button size="sm" variant="ghost" icon="copy" onClick={copy}>
            Copy as text
          </Button>
        </>
      }
    >
      {target?.claim ? <p class="evidence-claim t-15">{target.claim}</p> : null}

      {factId && fact.loading ? (
        <Skeleton shape="number" label="Loading the value" />
      ) : f ? (
        <section class="evidence-value" aria-label="Value">
          <div class="evidence-number">
            <span class={"t-44 num" + (f.kind === "exact_arithmetic" ? " mono" : "")}>{f.value}</span>
            {f.comparison?.delta && f.direction ? <Delta direction={f.direction}>{f.comparison.delta}</Delta> : null}
          </div>
          {f.comparison ? (
            <p class="t-13 c-2">
              Compared with your usual {f.comparison.baseline}: the {f.comparison.rule}, {windowWords(f.comparison.window)}.
            </p>
          ) : null}
          <div class="evidence-tags">
            <MaturityBadge kind={f.kind} />
            {samples ? <Chip icon="calendar" dot={false}>{samples}</Chip> : null}
            {f.coverage != null ? (
              <Chip tone={f.coverage < 0.75 ? "watch" : undefined} dot={f.coverage < 0.75} tip="The share of the period that has recordings">
                {formatPercent(f.coverage)} recorded
              </Chip>
            ) : null}
          </div>
          <p class="t-12 c-3 prose">{maturityInfo[f.kind].explain}</p>
        </section>
      ) : fact.error ? (
        <p class="t-13 c-2" role="status">
          This value could not be loaded: {fact.error.message}
        </p>
      ) : null}

      {f?.metric && span ? (
        <section class="evidence-chart" aria-label={f.comparison?.per === "week" ? "Week by week" : "Day by day"}>
          <MetricChart
            metric={f.metric}
            from={span.from}
            to={span.to}
            step={f.comparison?.per ?? "day"}
            maturity={f.kind}
            label={f.label}
            color={tone(f.metric) ?? "text2"}
            usual={f.comparison?.baselineRaw}
            usualUnit={f.unit}
            onlyUnit={f.unit}
            focus={{ ...span.focus, label: f.scope.week ? "this week" : undefined }}
            height={176}
            gutter={f.unit === "clock" ? 58 : 42}
            ground="bgFloat"
            ariaLabel={`${f.label}, ${f.comparison?.per === "week" ? "week by week" : "day by day"}, ${formatDay(span.from)} to ${formatDay(span.to)}`}
          />
        </section>
      ) : null}

      <section class="evidence-receipt" aria-label="Receipt">
        <h3 class="eyebrow">Receipt</h3>
        {receipt.loading ? (
          <Skeleton shape="text" lines={5} label="Loading the receipt" />
        ) : r ? (
          <>
            <dl class="fields">
              <Field label="How it is calculated">{r.formulaWords}</Field>
              {r.formulaSymbols ? (
                <Field label="Formula" mono>
                  {r.formulaSymbols}
                </Field>
              ) : null}
              <Field label="Sources">
                <ul class="evidence-sources">
                  {r.sources.map((s) => (
                    <li key={s.label}>
                      <Icon name="device" size={16} />
                      <span>{s.label}</span>
                      <span class="c-3 num">
                        {formatInt(s.records)} {s.records === 1 ? "record" : "records"}
                      </span>
                    </li>
                  ))}
                </ul>
              </Field>
              <Field label="Records used">
                <span class="num">{formatInt(r.recordCount)}</span> across <span class="num">{formatInt(r.distinctDays)}</span> distinct {r.distinctDays === 1 ? "day" : "days"}
              </Field>
              {r.coverageByDay.length > 0 ? (
                <Field label="Coverage by day">
                  <CoverageDays days={r.coverageByDay} />
                </Field>
              ) : null}
              <Field label="Left out">
                {r.exclusions.length === 0 ? (
                  "Nothing was excluded."
                ) : (
                  <ul class="evidence-list">
                    {r.exclusions.map((x) => (
                      <li key={x.reason}>
                        {x.reason} <span class="c-3 num">({formatInt(x.count)})</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Field>
              <Field label="Snapshot" mono>
                {r.snapshot}
              </Field>
              <Field label="Versions" mono>
                {Object.entries(r.versions)
                  .filter(([, v]) => v)
                  .map(([k, v]) => `${k} ${v}`)
                  .join(" · ")}
              </Field>
            </dl>
            <Reproduce receiptId={r.id} />
          </>
        ) : (
          <p class="t-13 c-2" role="status">
            {receipt.error ? `The receipt could not be loaded: ${receipt.error.message}` : "This claim has no receipt."}
          </p>
        )}
      </section>
    </Drawer>
  );
}
