/**
 * Small pieces every part of the Experiments screen uses: a notice, the way back, a term with
 * its plain explanation, a trial's status, the core's sentences as a list, and how the days of
 * each routine went.
 */
import type { ComponentChildren } from "preact";
import type { AdherenceSummary, ExperimentStatus } from "@/contracts/experiments";
import { Icon, type IconName } from "@/ui/kit";
import { adherenceRows, adherenceStarted, statusLabel } from "./experiments-rules";
import { AdherenceBar, ConditionName } from "./plots";

function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * A sentence that needs to be seen: the core's refusal (`stop`), a problem with what was typed
 * (`problem`), a warning from the core about the trial (`warn`), or a plain note. The words go
 * in as text. `live` has it read out when it appears.
 */
export function Notice(props: { tone: "stop" | "problem" | "warn" | "note" | "good"; icon?: IconName; title?: string; live?: boolean; class?: string; children: ComponentChildren }) {
  const icon = props.icon ?? (props.tone === "stop" ? "shield" : props.tone === "note" ? "info" : props.tone === "good" ? "check" : "warning");
  return (
    <div class={cx("ex-notice", `ex-notice-${props.tone}`, props.class)} role={props.live ? "status" : undefined}>
      <Icon name={icon} size={16} />
      <div class="ex-notice-body">
        {props.title ? <p class="t-13 w-600">{props.title}</p> : null}
        <p class="t-13 prose">{props.children}</p>
      </div>
    </div>
  );
}

/** The way back to where this part was opened from. */
export function BackLink(props: { onClick(): void; children: ComponentChildren }) {
  return (
    <button type="button" class="ex-back" onClick={props.onClick}>
      <Icon name="chevronLeft" size={16} />
      <span>{props.children}</span>
    </button>
  );
}

/** A term the person may not know, with its explanation one hover or one Tab away. */
export function Term(props: { tip: string; children: ComponentChildren }) {
  return (
    <span class="ex-term">
      {props.children}
      <button type="button" class="ex-info" aria-label={props.tip} data-tip={props.tip}>
        <Icon name="info" size={16} />
      </button>
    </span>
  );
}

const STATUS_ICON: Record<ExperimentStatus, IconName> = { running: "play", scheduled: "calendar", finished: "check", stopped: "pause" };

/** A trial's status as a word with its mark. */
export function StatusChip(props: { status: ExperimentStatus }) {
  return (
    <span class={cx("ex-status", `ex-status-${props.status}`)}>
      <Icon name={STATUS_ICON[props.status]} size={16} />
      {statusLabel(props.status)}
    </span>
  );
}

/** The core's own sentences, one after another, exactly as it wrote them. */
export function Lines(props: { lines: string[]; class?: string }) {
  return (
    <ul class={cx("ex-lines", props.class)}>
      {props.lines.map((line, i) => (
        <li key={i} class="t-13 prose">
          {line}
        </li>
      ))}
    </ul>
  );
}

/** How the days of each routine went so far, from the core's counts, and its warning when one side keeps losing days. */
/** `over` is true once the trial has ended, when "so far" no longer fits. */
export function AdherenceTable(props: { summary: AdherenceSummary; labels: [string, string]; outcome: string; over?: boolean }) {
  const { summary } = props;
  if (!adherenceStarted(summary)) return <p class="t-13 c-2 prose">No day of the trial has passed yet. Once days pass, this shows how many of each routine were done and how many have no value.</p>;
  const rows = adherenceRows(summary, props.labels);
  const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const sofar = props.over ? "" : " so far";
  return (
    <div class="ex-adh">
      {rows.map((r) => (
        <div key={r.condition} class="ex-adh-row">
          <ConditionName c={r.condition} label={r.label} size="sm" />
          <AdherenceBar done={r.done} notDone={r.notDone} unknown={r.unknown} label={`${r.done} done, ${r.notDone} not done, ${r.unknown} not marked, of ${days(r.assigned)}${sofar}`} />
          <p class="ex-adh-counts t-12 c-2 num">
            <span>
              <span class="ex-adh-key ex-adh-done" aria-hidden="true" />
              {r.done} done
            </span>
            <span>
              <span class="ex-adh-key ex-adh-notdone" aria-hidden="true" />
              {r.notDone} not done
            </span>
            <span>
              <span class="ex-adh-key ex-adh-unknown hatch" aria-hidden="true" />
              {r.unknown} not marked
            </span>
            <span class="ex-adh-of">
              of {days(r.assigned)}
              {sofar}
            </span>
          </p>
          <p class={cx("t-12 num", r.outcomeMissing ? "c-1" : "c-3")}>{r.outcomeMissing ? `${props.outcome} has no value on ${days(r.outcomeMissing)}.` : `${props.outcome} has a value on every one of them.`}</p>
        </div>
      ))}
      {summary.warning ? <Notice tone="warn">{summary.warning}</Notice> : null}
    </div>
  );
}
