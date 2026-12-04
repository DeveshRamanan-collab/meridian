/**
 * Ask (PLAN.md 10.8): the panel from the right where questions are typed in plain English.
 *
 * The answer streams from the core: a status line with the real step, the query in plain
 * English with its definitions (editable, A74), the text with evidence chips, charts the
 * app draws itself, and "Go to" chips that apply a selection. Text from an answer is only
 * ever rendered as text nodes.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AiStatus, AskAnswer, AskDefinition, AskMode, Fact } from "@/contracts";
import { formatDay } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Segmented } from "@/ui/kit";
import { askMode, askQuestion, claudeCanAnswer, newConversation, setAskMode, setClaudeAvailable, stopAnswer, turns, type AskQuery, type Turn } from "../ask/state";
import { MetricChart } from "../charts/DayChart";
import { core, useResource } from "../core";
import { Cited, type FactMap } from "../evidence/Cited";
import { go } from "../routes";
import { propose, viewSnapshot } from "../selection";
import { useDayColumns, useMetricName, useTones } from "../tones";
import { announce, askOpen } from "../ui";
import { openLedger } from "../views/evidence/state";

const examples = ["How did I sleep this week?", "Did my resting heart rate change?", "How does this week's training compare with my usual?", "Was my afternoon fog different this week?"];

const modeNote: Record<AskMode, string> = {
  fable: "Numbers checked by the engine",
  fable_deep: "Whole history, numbers checked",
  offline: "Stays on this Mac",
};

/** The query an answer ran, in plain English, with terms you can redefine and ask again. */
function QueryCard(props: { query: AskQuery; live: boolean; onRerun(definitions: AskDefinition[]): void }) {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const changed = props.query.definitions.some((d) => edits[d.term] !== undefined && edits[d.term]!.trim() !== "" && edits[d.term] !== d.meaning);
  return (
    <div class="ask-query surface-flat">
      <p class="eyebrow">What was run</p>
      <p class="t-13">{props.query.plain}</p>
      {props.query.definitions.length ? (
        <dl class="ask-defs">
          {props.query.definitions.map((d) => (
            <div key={d.term}>
              <dt class="t-12 c-3">{d.term}</dt>
              <dd class="t-12">
                {editing ? (
                  <input
                    class="ask-def-input"
                    type="text"
                    value={edits[d.term] ?? d.meaning}
                    aria-label={`What "${d.term}" means`}
                    onInput={(e) => setEdits((cur) => ({ ...cur, [d.term]: (e.currentTarget as HTMLInputElement).value }))}
                  />
                ) : (
                  d.meaning
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {props.query.definitions.length && !props.live ? (
        <div class="ask-query-actions">
          {editing ? (
            <>
              <Button size="sm" variant="primary" disabled={!changed} onClick={() => props.onRerun(props.query.definitions.map((d) => ({ term: d.term, meaning: (edits[d.term] ?? d.meaning).trim() || d.meaning })))}>
                Ask again with these
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setEdits({});
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" icon="log" onClick={() => setEditing(true)}>
              Edit definitions
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function AnswerCharts(props: { charts: AskAnswer["charts"] }) {
  const tone = useTones();
  const nameOf = useMetricName();
  const columns = useDayColumns();
  return (
    <>
      {props.charts.map((ch) => {
        const weekly = ch.step === "week";
        const name = nameOf(ch.metric);
        return (
          <div class="ask-chart" key={`${ch.metric}:${ch.from}:${ch.to}:${ch.step ?? "day"}`}>
            <MetricChart metric={ch.metric} from={ch.from} to={ch.to} step={ch.step} label={name} color={tone(ch.metric) ?? "text2"} height={132} gutter={columns.get(ch.metric)?.unit === "clock" ? 58 : 42} ground="bgFloat" ariaLabel={`${name}, ${weekly ? "week by week" : "day by day"}, ${formatDay(ch.from)} to ${formatDay(ch.to)}`} />
          </div>
        );
      })}
    </>
  );
}

function TurnView(props: { turn: Turn }) {
  const t = props.turn;
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const ids = useMemo(() => (t.answer?.ids ?? []).filter((id) => id.startsWith("f:")), [t.answer]);
  // The facts behind the chips, so each can say what it is before it is opened.
  const cited = useResource<Fact[]>(c && ids.length ? `factsByIds:${snapshot}:${ids.join(",")}` : null, () => c!.evidence.factsByIds(ids, snapshot || undefined));
  const facts = useMemo<FactMap>(() => new Map((cited.data ?? []).map((f) => [f.id, f])), [cited.data]);
  const live = t.state === "running";
  const goTo = (g: AskAnswer["goTo"][number]) => {
    const { snapshot: _s, origin: _o, ...patch } = g.selection as Record<string, unknown>;
    propose(patch, { view: "ask", gesture: "link" }, g.label);
    if (typeof g.selection.region === "string") go("body");
    askOpen.value = false;
    announce(`Selection set: ${g.label}`);
  };
  return (
    <article class="ask-turn" aria-label={`Question: ${t.question}`}>
      <p class="ask-question t-13 w-500">{t.question}</p>
      {live ? (
        <p class="ask-status t-12 c-2" role="status">
          <span class="ask-pulse" aria-hidden="true" />
          {t.status || "Working"}
        </p>
      ) : null}
      {t.queries.map((q, i) => (
        <QueryCard key={i} query={q} live={live} onRerun={(definitions) => askQuestion(t.question, { definitions })} />
      ))}
      {t.body ? <Cited text={t.body} facts={facts} class="ask-answer t-13 prose" /> : null}
      <AnswerCharts charts={t.charts} />
      {t.removed.length ? (
        <details class="ask-removed">
          <summary class="t-12 c-3">{t.removed.length === 1 ? "One sentence was removed by the checker" : `${t.removed.length} sentences were removed by the checker`}</summary>
          <ul>
            {t.removed.map((r, i) => (
              <li key={i} class="t-12">
                <span class="c-2">“{r.text}”</span> <span class="c-3">{r.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {t.state === "failed" ? (
        <p class="ask-problem t-13" role="alert">
          <Icon name="warning" size={16} />
          <span>{t.problem ?? "The question could not be answered."} Nothing was changed.</span>
        </p>
      ) : null}
      {t.state === "stopped" ? <p class="t-12 c-3">Stopped before the answer was finished.</p> : null}
      {t.answer ? (
        <footer class="ask-turn-foot">
          {t.answer.goTo.map((g) => (
            <Button key={g.label} size="sm" iconRight="arrowRight" onClick={() => goTo(g)}>
              {g.label}
            </Button>
          ))}
          <span class="t-11 c-3">
            {t.answer.mode === "offline" ? "Answered on this Mac" : t.answer.fallback ? "Answered by a fallback model" : t.answer.mode === "fable_deep" ? "Answered by Fable Deep" : "Answered by Fable"}
            {t.answer.model === "mock" ? " (demo answer)" : ""}
          </span>
          {t.answer.mode !== "offline" ? (
            <Button
              size="sm"
              variant="ghost"
              iconRight="arrowRight"
              onClick={() => {
                // The record of the call behind this answer; the whole list when the answer names none.
                openLedger(t.answer?.ledgerId);
                askOpen.value = false;
              }}
            >
              What Claude was given
            </Button>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
}

export function Ask() {
  const open = askOpen.value;
  const list = turns.value;
  const mode = askMode.value;
  const c = core.value;
  // Without Claude in this window the question is answered on this Mac, and the choice of who answers is not offered.
  const status = useResource<AiStatus>(c ? "ai.status" : null, () => c!.ai.status());
  const available = status.data?.claude;
  useEffect(() => setClaudeAvailable(available), [available]);
  const canChoose = claudeCanAnswer.value;
  const [text, setText] = useState("");
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const answering = list.some((t) => t.state === "running");

  // Focused in the same task as the opening, so a question typed straight after the shortcut lands in the box and not on the page's own keys.
  useLayoutEffect(() => {
    if (!open) {
      // Without a scroll: the page stays where it was read, as with the other panels (NOTES U47).
      lastFocus.current?.focus?.({ preventScroll: true });
      lastFocus.current = null;
      return;
    }
    lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    boxRef.current?.focus();
    const id = setTimeout(() => document.activeElement !== boxRef.current && boxRef.current?.focus(), 30);
    return () => clearTimeout(id);
  }, [open]);

  // A new question goes to the top of the panel, so its answer can be read from the start as it grows.
  useEffect(() => {
    const el = bodyRef.current;
    const newest = el?.querySelector<HTMLElement>(".ask-turn:last-child");
    if (el && newest) el.scrollTop = newest.offsetTop - el.offsetTop - 8;
  }, [list.length]);

  const submit = (q: string) => {
    if (!q.trim() || answering) return;
    askQuestion(q);
    setText("");
    if (boxRef.current) boxRef.current.style.height = "auto";
  };

  return (
    <div
      class="ask surface-float"
      data-open={open ? "1" : "0"}
      {...(open ? {} : { inert: true })}
      role="dialog"
      aria-label="Ask a question"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          askOpen.value = false;
        }
      }}
    >
      <div class="ask-head">
        <div>
          <p class="eyebrow">Ask</p>
          <h2 class="t-15 w-600">Questions in plain English</h2>
        </div>
        <span class="ask-head-actions">
          {list.length ? <IconButton icon="plus" label="Start a new conversation" onClick={newConversation} /> : null}
          <IconButton icon="close" label="Close" keys="Esc" onClick={() => (askOpen.value = false)} />
        </span>
      </div>
      <div class="ask-mode">
        {canChoose ? (
          <Segmented<AskMode>
            label="Who answers"
            size="sm"
            value={mode}
            onChange={setAskMode}
            options={[
              { value: "fable", label: "Fable", tip: "Claude Fable 5.2 with tools that read your data" },
              { value: "fable_deep", label: "Fable Deep", tip: "Reads your whole history in one pass. Costs more." },
              { value: "offline", label: "Offline", tip: "Answers from the local engine only. Nothing leaves this Mac." },
            ]}
          />
        ) : (
          <p class="t-12 c-2">Answered by the engine on this Mac. Claude cannot be asked in this window.</p>
        )}
        <Chip icon="shield" dot={false}>
          {modeNote[mode]}
        </Chip>
      </div>
      <div class="ask-body" ref={bodyRef}>
        {list.length ? (
          <div class="ask-turns" aria-live="off">
            {list.map((t) => (
              <TurnView key={t.key} turn={t} />
            ))}
          </div>
        ) : (
          <div class="ask-examples">
            <p class="t-12 c-3">Try one of these</p>
            {examples.map((q) => (
              <button key={q} type="button" class="ask-example" onClick={() => submit(q)}>
                <Icon name="spark" size={16} />
                <span>{q}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <form
        class="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit(text);
        }}
      >
        <textarea
          ref={boxRef}
          rows={1}
          value={text}
          placeholder={list.length ? "Ask a follow-up" : "Ask about your sleep, training or heart"}
          aria-label="Your question"
          onInput={(e) => {
            const el = e.currentTarget as HTMLTextAreaElement;
            setText(el.value);
            el.style.height = "auto";
            el.style.height = `${Math.min(140, el.scrollHeight)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              submit(text);
            }
          }}
        />
        {answering ? (
          <Button size="sm" icon="pause" type="button" aria-label="Stop" data-tip="Stop answering" onClick={stopAnswer} />
        ) : (
          <Button variant="primary" size="sm" icon="arrowUp" type="submit" aria-label="Ask" data-tip="Ask" data-keys="↩" disabled={text.trim() === ""} />
        )}
      </form>
    </div>
  );
}
