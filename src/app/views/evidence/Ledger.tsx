/**
 * Sent to Claude: the Transparency Ledger (PLAN.md 24.14, M8). Every call Meridian made to
 * Claude, newest first; opening one shows everything Claude was given, its raw reply and
 * each read-only query it ran, and the record can be deleted. It exists so that what Claude
 * received can always be seen, not to restrict it.
 *
 * Everything in a record is untrusted text (it quotes your data and Claude's reply), so it is
 * only ever drawn as text.
 */
import { useEffect, useState } from "preact/hooks";
import type { AiCall, AiCallSummary, AiStatus } from "@/contracts";
import { formatBytes, formatInstant, formatInt } from "@/ui/format";
import { Button, Chip, EmptyState, Icon, Segmented, Skeleton } from "@/ui/kit";
import { core, invalidateResources, useResource } from "../../core";
import { displayZone } from "../../selection";
import { announce } from "../../ui";
import { LEDGER_FILTERS, availabilityWords, featureWords, inputText, matchCall, modelWords, noteWords, outcomeWords, sizeWords, subjectWords, type LedgerFilter } from "./ledger-rules";
import { ledgerOpen } from "./state";

function Block(props: { title: string; bytes?: number; text: string | null; gone: string }) {
  return (
    <section class="ev-ledger-block">
      <h2 class="t-12 w-600">
        {props.title}
        {props.bytes != null ? <span class="c-3 w-400 num"> · {formatBytes(props.bytes)}</span> : null}
      </h2>
      {props.text === null ? (
        <p class="t-12 c-3">{props.gone}</p>
      ) : props.text === "" ? (
        <p class="t-12 c-3">Empty.</p>
      ) : (
        <pre class="ev-ledger-pre mono" tabIndex={0}>
          {props.text}
        </pre>
      )}
    </section>
  );
}

/** One call in full, read when its row is opened. */
function Entry(props: { id: string; onForgot(): void }) {
  const c = core.value;
  const entry = useResource<AiCall>(c ? `ai.entry:${props.id}` : null, () => c!.ai.ledgerEntry(props.id));
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const forget = async () => {
    const cur = core.peek();
    if (!cur) return;
    setProblem(null);
    try {
      await cur.ai.forget(props.id);
      invalidateResources("ai.ledger");
      invalidateResources(`ai.entry:${props.id}`);
      announce("The record of that call was deleted");
      props.onForgot();
    } catch (e) {
      setProblem(e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "The record was not deleted.");
    }
  };
  if (entry.error) return <p class="t-13 c-2">This record could not be read. {entry.error.message}</p>;
  if (!entry.data) return <Skeleton shape="block" height={160} label="Reading the record" />;
  const e = entry.data;
  const gone = "Blanked after 90 days.";
  return (
    <div class="ev-ledger-entry">
      <Block title="Everything Claude was given" bytes={e.inputBytes} text={e.payload} gone={gone} />
      <Block title="Claude's reply, as it arrived" bytes={e.outputBytes} text={e.reply} gone={gone} />
      {e.tools.length > 0 ? (
        <section class="ev-ledger-block">
          <h2 class="t-12 w-600">
            Read-only queries Claude ran <span class="c-3 w-400 num">· {formatInt(e.tools.length)}</span>
          </h2>
          <ul class="ev-ledger-tools">
            {e.tools.map((t, i) => (
              <li key={`${t.id}:${i}`}>
                <details>
                  <summary class="t-12">
                    <span class="mono">{t.name}</span> <span class="c-3 num">· {formatBytes(t.bytes)} returned</span>
                  </summary>
                  <p class="t-12 c-3">What Claude asked for</p>
                  <pre class="ev-ledger-pre ev-ledger-pre-short mono" tabIndex={0}>
                    {inputText(t.input)}
                  </pre>
                  <p class="t-12 c-3">What it received</p>
                  {t.result === "" ? (
                    <p class="t-12 c-3">{gone}</p>
                  ) : (
                    <pre class="ev-ledger-pre ev-ledger-pre-short mono" tabIndex={0}>
                      {t.result}
                    </pre>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <footer class="ev-ledger-foot">
        {asking ? (
          <>
            <p class="t-12 c-2">Delete the record of this call from this device? It cannot be brought back. What Anthropic holds is not changed by this.</p>
            <Button size="sm" variant="danger" icon="trash" onClick={() => void forget()}>
              Delete the record
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" icon="trash" onClick={() => setAsking(true)}>
            Delete this record
          </Button>
        )}
        {problem ? (
          <p class="t-12 ev-ledger-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </footer>
    </div>
  );
}

function Row(props: { call: AiCallSummary; open: boolean; zone: string }) {
  const { call, open } = props;
  const outcome = outcomeWords(call.outcome);
  const notes = noteWords(call);
  const panel = `ev-ledger-${call.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  return (
    <li class={"ev-ledger-row" + (open ? " is-open" : "")}>
      <button type="button" class="ev-ledger-head" aria-expanded={open} aria-controls={panel} onClick={() => (ledgerOpen.value = open ? null : call.id)}>
        <span class="ev-ledger-what">
          <span class="t-13 w-500">{subjectWords(call)}</span>
          <span class="t-12 c-3">
            {featureWords[call.feature]} · <span class="num">{formatInstant(call.at, props.zone)}</span>
          </span>
        </span>
        <span class="ev-ledger-facts t-12 c-2">
          <span class="num">{sizeWords(call)}</span>
          <span class="mono c-3">{modelWords(call)}</span>
        </span>
        <Chip tone={outcome.ok ? undefined : "watch"} icon={outcome.ok ? "check" : "warning"} dot={false}>
          {outcome.label}
        </Chip>
        <Icon name={open ? "chevronUp" : "chevronDown"} size={16} />
      </button>
      {open ? (
        <div id={panel} class="ev-ledger-body">
          {notes.map((n) => (
            <p key={n} class="t-12 c-2">
              {n}
            </p>
          ))}
          <Entry id={call.id} onForgot={() => (ledgerOpen.value = null)} />
        </div>
      ) : null}
    </li>
  );
}

export function Ledger() {
  const c = core.value;
  const zone = displayZone.value;
  const open = ledgerOpen.value;
  const [filter, setFilter] = useState<LedgerFilter>("all");
  const [query, setQuery] = useState("");
  const status = useResource<AiStatus>(c ? "ai.status" : null, () => c!.ai.status());
  const calls = useResource<AiCallSummary[]>(c ? "ai.ledger:all" : null, () => c!.ai.ledger());
  const can = availabilityWords(status.data);

  // A call opened from a briefing or an answer is brought into view, whatever the list was showing.
  useEffect(() => {
    if (!open) return;
    setFilter("all");
    setQuery("");
    const id = setTimeout(() => document.querySelector(".ev-ledger-row.is-open")?.scrollIntoView({ block: "nearest" }), 60);
    return () => clearTimeout(id);
  }, [open]);

  const all = calls.data ?? [];
  const shown = all.filter((call) => matchCall(call, query, filter));
  // A briefing can point at a record that is no longer here, for example one that was deleted.
  const gone = !!open && !!calls.data && !calls.loading && !all.some((call) => call.id === open);
  return (
    <div class="ev-history ev-ledger">
      <p class="t-13 c-2 prose">
        Every call Meridian made to Claude, newest first. Each record holds everything Claude was given and its reply exactly as it arrived, and stays on this device. What was sent and the reply are blanked after 90 days. Anthropic keeps what it received for up to 30 days.
      </p>
      {can ? (
        <div class="ev-ledger-status">
          <Chip tone={can.ok ? "good" : undefined} icon={can.ok ? "spark" : "shield"} dot={false}>
            {can.label}
          </Chip>
          <p class="t-12 c-3">{can.note}</p>
        </div>
      ) : null}
      <div class="ev-ledger-tools-row">
        <Segmented<LedgerFilter> label="Which calls" size="sm" value={filter} onChange={setFilter} options={LEDGER_FILTERS} />
        <div class="ev-search surface-glass">
          <Icon name="search" size={16} />
          <input type="search" class="t-13" value={query} placeholder="Find a call by week, model or outcome" aria-label="Find a call" onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
          <span class="t-12 c-3 num" role="status">
            {!calls.data ? "" : shown.length === all.length ? `${formatInt(all.length)} ${all.length === 1 ? "call" : "calls"}` : `${formatInt(shown.length)} of ${formatInt(all.length)} calls`}
          </span>
        </div>
      </div>
      {gone ? (
        <p class="ev-ledger-gone t-13 c-2" role="status">
          The record of that call is not in this list. It may have been deleted from this device.
        </p>
      ) : null}
      {calls.error ? (
        <EmptyState compact icon="warning" hatch={false} title="The list could not be read">
          {calls.error.message}
        </EmptyState>
      ) : !calls.data ? (
        <Skeleton shape="block" height={240} label="Loading the calls" />
      ) : all.length === 0 ? (
        <EmptyState icon="shield" hatch={false} title="Nothing has been sent to Claude">
          When Claude writes a briefing or answers a question, the call is listed here with everything it contained.
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState compact icon="search" hatch={false} title={query.trim() ? "No call matches" : "No calls of this kind"}>
          {query.trim() ? 'Try a week, such as "week 48", or part of a model\'s name.' : filter === "briefing" ? "This vault holds no record of a briefing written by Claude." : "This vault holds no record of a question answered by Claude."}
        </EmptyState>
      ) : (
        <ul class="ev-ledger-list surface-glass lit">
          {shown.map((call) => (
            <Row key={call.id} call={call} open={call.id === open} zone={zone} />
          ))}
        </ul>
      )}
    </div>
  );
}
