/**
 * The journal: what was written down, under the day it is about, newest first. Each row shows
 * the entry as it was saved, where it came from when that was not this app, whether it was
 * written down at the time, and every earlier version when it has been changed.
 *
 * A row's words can come from a Shortcut, the inbox or a CSV file. They are text nodes.
 */
import { useState } from "preact/hooks";
import type { LogEntry } from "@/contracts";
import { formatDay } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Skeleton } from "@/ui/kit";
import { core, useResource } from "../../core";
import { go } from "../../routes";
import { propose } from "../../selection";
import { isSoreEntry, type SoreEntry } from "../body/soreness-rules";
import { pinChosen } from "../body/soreness-state";
import { RATING_MAX, canEdit, entryLine, entryLineDated, entryTimeParts, entryWords, laneWords, timingWords, versionLines, type JournalDay } from "./log-rules";
import { draft, regionName, restoreEntry, startEdit, withdrawBusy, withdrawEntry, withdrawTrouble, withdrawnNow } from "./log-state";

/** A rating's number as a short bar beside it. The number is always written next to it. */
export function Meter(props: { value: number }) {
  const share = Math.min(1, Math.max(0, props.value / RATING_MAX));
  return (
    <span class="lg-meter" aria-hidden="true">
      <span style={{ width: `${share * 100}%` }} />
    </span>
  );
}

/** Opens the Body screen on a pin's region with its entry picked out. */
function showOnBody(e: SoreEntry): void {
  propose({ region: e.pin.region }, { view: "log", gesture: "link" }, regionName(e.pin.region) ?? "Body");
  pinChosen.value = e.id;
  go("body");
}

function meterValue(e: LogEntry): number | null {
  if (e.kind === "soreness" && e.pin) return e.pin.intensity;
  if ((e.kind === "rating" || e.kind === "symptom") && typeof e.value === "number") return e.value;
  return null;
}

export function Versions(props: { entry: LogEntry; zone: string }) {
  const c = core.value;
  const { entry } = props;
  const history = useResource<LogEntry[]>(c ? `loghistory:${entry.id}:${entry.version}` : null, () => c!.logs.history(entry.id));
  if (history.error) return <p class="lg-history t-12 c-3">The earlier versions could not be read.</p>;
  if (!history.data) return <Skeleton shape="line" width={220} label="Loading the earlier versions" />;
  const lines = versionLines(history.data, props.zone, regionName);
  return (
    <ol class="lg-history" aria-label="Every version of this entry, oldest first">
      {lines.map((v) => (
        <li key={v.version} class="t-12 c-2">
          <span class="lg-history-n c-3">{v.version === entry.version ? "Now" : v.version === 1 ? "First" : `Version ${v.version}`}</span>
          <span>
            {v.line}
            {v.note ? <span class="c-3"> · {v.note}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** What withdrawing does, said wherever it is offered. */
export const WITHDRAW_TIP = "Withdraw: takes this entry out of lists and of everything worked out from the log. It is kept, and can be put back.";

/**
 * Entries withdrawn in this visit, each with a way to put it back, and why the last
 * withdrawal did not go through when it did not. `only` narrows the list to the entries a
 * screen is about.
 */
export function Withdrawn(props: { zone: string; only?: (e: LogEntry) => boolean }) {
  const all = withdrawnNow.value;
  const list = props.only ? all.filter(props.only) : all;
  const why = withdrawTrouble.value;
  const busy = withdrawBusy.value;
  if (!list.length && !why) return null;
  return (
    <div class="lg-withdrawn" role="group" aria-label="Withdrawn just now">
      {list.length ? (
        <>
          <p class="eyebrow">Withdrawn just now</p>
          <ul class="lg-withdrawn-rows">
            {list.map((e) => {
              const line = entryLineDated(e, props.zone, regionName);
              return (
                <li key={e.id}>
                  <span class="t-13 c-2">{line}</span>
                  <Button size="sm" variant="ghost" icon="undo" disabled={busy} aria-label={`Put back: ${line}`} onClick={() => void restoreEntry(e)}>
                    Put back
                  </Button>
                </li>
              );
            })}
          </ul>
          <p class="t-12 c-3">A withdrawn entry stays in the vault with its history. It is left out of lists and of everything worked out from the log.</p>
        </>
      ) : null}
      <p class="lg-problem t-13" role="alert">
        {why ? (
          <>
            <Icon name="warning" size={16} />
            <span>{why}</span>
          </>
        ) : null}
      </p>
    </div>
  );
}

function Row(props: { entry: LogEntry; zone: string }) {
  const { entry: e, zone } = props;
  const [open, setOpen] = useState(false);
  const words = entryWords(e, regionName);
  const meter = meterValue(e);
  const timing = timingWords(e);
  const lane = laneWords(e.lane);
  const beingChanged = draft.value.editing === e.id;
  const time = entryTimeParts(e, zone);
  return (
    <li class="lg-row" data-kind={e.kind} data-editing={beingChanged ? "1" : undefined}>
      <span class="lg-row-time t-12 num">
        <span class="c-2">{time.at}</span>
        {time.lasted ? <span class="c-3">{time.lasted}</span> : null}
      </span>
      <div class="lg-row-main">
        <p class="lg-row-head">
          <span class="lg-row-title t-13 w-600">{words.title}</span>
          {!words.prose && words.value ? <span class="lg-row-value t-13 num">{words.value}</span> : null}
          {meter !== null ? <Meter value={meter} /> : null}
        </p>
        {words.prose && words.value ? <p class="lg-row-text t-13">{words.value}</p> : null}
        {e.note ? <p class="lg-row-note t-13 c-2">{e.note}</p> : null}
        {timing || lane || e.version > 1 ? (
          <p class="lg-row-marks">
            {timing ? (
              <Chip icon="history" dot={false} tip={timing.tip}>
                {timing.label}
              </Chip>
            ) : null}
            {lane ? <Chip dot={false}>{lane}</Chip> : null}
            {e.version > 1 ? (
              <Chip dot={false} tip="This entry has been changed. Every earlier version is kept.">
                Changed
              </Chip>
            ) : null}
          </p>
        ) : null}
        {open ? <Versions entry={e} zone={zone} /> : null}
      </div>
      <div class="lg-row-actions">
        {e.version > 1 ? <IconButton size="sm" icon="history" label={open ? "Hide the earlier versions" : "Show the earlier versions"} pressed={open} onClick={() => setOpen(!open)} /> : null}
        {canEdit(e) ? (
          <Button size="sm" variant="ghost" disabled={beingChanged} aria-label={`Change this entry: ${entryLine(e, zone, regionName)}`} onClick={() => startEdit(e)}>
            {beingChanged ? "In the form" : "Change"}
          </Button>
        ) : isSoreEntry(e) ? (
          // A soreness pin is read and changed where it sits: on the body.
          <Button size="sm" variant="ghost" icon="body" aria-label={`Show on the body: ${entryLine(e, zone, regionName)}`} onClick={() => showOnBody(e)}>
            On the body
          </Button>
        ) : null}
        <IconButton size="sm" icon="archive" label={`Withdraw this entry: ${entryLine(e, zone, regionName)}`} tip={WITHDRAW_TIP} disabled={beingChanged || withdrawBusy.value} onClick={() => void withdrawEntry(e)} />
      </div>
    </li>
  );
}

export function Journal(props: { days: JournalDay[]; zone: string; today: string }) {
  return (
    <div class="lg-days">
      {props.days.map((day) => (
        <section key={day.date} class="lg-day" aria-label={formatDay(day.date, { long: true })}>
          <h3 class="lg-day-head">
            <span class="t-13 w-600">{day.date === props.today ? "Today" : formatDay(day.date)}</span>
            <span class="t-12 c-3">{day.date === props.today ? formatDay(day.date) : null}</span>
            <span class="lg-day-count t-12 c-3 num">
              {day.entries.length} {day.entries.length === 1 ? "entry" : "entries"}
            </span>
          </h3>
          <ul class="lg-rows surface-flat">
            {day.entries.map((e) => (
              <Row key={`${e.id}:${e.version}`} entry={e} zone={props.zone} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
