/**
 * Soreness pins on the Body screen (PLAN.md 11.7, A3): the form for a pin placed on the body,
 * and what a region's panel says about soreness there: the episodes the core makes of its
 * entries, with the sessions near each one, and the entries themselves.
 *
 * A pin's words, a session's name and what was written about it can come from a Shortcut, the
 * inbox, a CSV file or an export. They are text nodes. Nothing here is worked out from the
 * entries: the episodes, their sessions and their lengths are the core's (`logs.regionHistory`),
 * and the list shows the entries as they were saved.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { RegionEpisode, RegionHistory, RegionSession, TimeRange } from "@/contracts";
import { regionById, type RegionId } from "@/ui/atlas";
import { formatDuration, formatInstant } from "@/ui/format";
import { Button, Chip, Icon, IconButton, Skeleton } from "@/ui/kit";
import { core, useResource } from "../../core";
import { go } from "../../routes";
import { propose, viewSnapshot } from "../../selection";
import { Meter, Versions, WITHDRAW_TIP, Withdrawn } from "../log/Journal";
import { RatingRow } from "../log/RatingRow";
import { RATING_MAX, TEXT_MAX, laneWords, timingWords } from "../log/log-rules";
import { withdrawBusy } from "../log/log-state";
import { SORE_SCALE, SORE_TYPES, episodeEnd, episodeLevelWords, episodeLevels, episodeRange, episodeSpan, sessionGroups, sessionOffset, sessionRange, soreWords, type SoreEntry } from "./soreness-rules";
import { cancelPin, changePin, logAgainAt, patchPin, pinChosen, pinDraft, pinOriginal, pinSaving, pinTrouble, placePin, savePin, withdrawPin } from "./soreness-state";

/** How many of a region's entries are listed before "Show all". */
const LISTED = 6;
/** How many of a region's episodes are shown before "Show all". */
const EPISODES_SHOWN = 2;

function when(e: SoreEntry, zone: string): string {
  return formatInstant(e.refersTo.start, zone);
}

// ───────────────────────────────────────────────────────────── the form

/** The form for the pin being placed or changed. `last` is the newest entry already logged in its region. */
export function PinForm(props: { zone: string; last: SoreEntry | null }) {
  const d = pinDraft.value;
  const host = useRef<HTMLFormElement>(null);
  const place = d ? `${d.region}|${d.point ? d.point.join(",") : ""}|${d.editing ?? ""}` : "";

  // A pin was placed, moved or picked: bring the form into view and put the keyboard on the numbers.
  useEffect(() => {
    if (!place || !host.current) return;
    host.current.scrollIntoView({ block: "nearest" });
    host.current.querySelector<HTMLElement>("[role=radio][tabindex='0']")?.focus({ preventScroll: true });
  }, [place]);

  if (!d) return null;
  const was = d.editing ? pinOriginal.value : null;
  const busy = pinSaving.value;
  const why = pinTrouble.value;
  const name = regionById[d.region].label;

  return (
    <form
      ref={host}
      class="body-pin surface-glass lit"
      aria-label={`${d.editing ? "Change a soreness pin" : "New soreness pin"}: ${name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void savePin();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void savePin();
        }
      }}
    >
      <header class="body-pin-head">
        <div>
          <p class="eyebrow">{d.editing ? "Changing a soreness pin" : "New soreness pin"}</p>
          <h2 class="t-20 w-600">{name}</h2>
        </div>
        <IconButton icon="close" size="sm" label="Close without saving" keys="Esc" onClick={cancelPin} />
      </header>

      {was ? (
        <div class="body-pin-was">
          <p class="t-13 c-2">
            {soreWords(was)}, {when(was, props.zone)}
          </p>
          <p class="t-12 c-3">The entry as it was is kept. Saving adds a new version on top of it.</p>
        </div>
      ) : props.last ? (
        <p class="t-12 c-3">
          Last logged here: {soreWords(props.last)}, {when(props.last, props.zone)}.
        </p>
      ) : null}

      <div class="lg-field">
        <span class="lg-field-label t-12 c-2">{SORE_SCALE.ask}</span>
        <RatingRow scale={SORE_SCALE} value={d.intensity} disabled={busy} onChange={(intensity) => patchPin({ intensity })} />
      </div>

      <div class="lg-field">
        <span class="lg-field-label t-12 c-2" id="body-pin-type">
          What does it feel like?
        </span>
        <div class="lg-chips" role="group" aria-labelledby="body-pin-type">
          {SORE_TYPES.map((t) => (
            <Chip key={t.value} tone="body" dot={false} selected={d.type === t.value} tip={t.tip} onClick={() => patchPin({ type: t.value })}>
              {t.label}
            </Chip>
          ))}
        </div>
      </div>

      <label class="lg-field">
        <span class="lg-field-label t-12 c-2">A few words (optional)</span>
        <input type="text" class="lg-input" value={d.note} maxLength={TEXT_MAX} placeholder="What set it off, what helps" onInput={(e) => patchPin({ note: (e.target as HTMLInputElement).value })} />
      </label>

      <p class="t-12 c-3">
        {d.point ? "The pin is where you clicked. Click the body again to move it." : "This pin marks the region as a whole. Click the body to place it exactly."}
        {d.editing ? "" : " It is saved as about now."}
      </p>

      <footer class="body-pin-foot">
        <Button type="submit" variant="primary" icon="check" keys="⌘↩" disabled={busy}>
          {busy ? "Saving" : d.editing ? "Save the change" : "Save pin"}
        </Button>
        <Button variant="ghost" onClick={cancelPin} disabled={busy}>
          {d.editing ? "Keep it as it was" : "Cancel"}
        </Button>
      </footer>

      <p class="lg-problem t-13" role="alert">
        {why ? (
          <>
            <Icon name="warning" size={16} />
            <span>{why}</span>
          </>
        ) : null}
      </p>
    </form>
  );
}

// ───────────────────────────────────────────────────────────── a region's entries

function SoreRow(props: { entry: SoreEntry; zone: string }) {
  const { entry: e, zone } = props;
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const chosen = pinChosen.value === e.id;
  const timing = timingWords(e);
  const lane = laneWords(e.lane);
  const words = soreWords(e);

  // Picked on the body: bring its row into view.
  useEffect(() => {
    if (chosen) row.current?.scrollIntoView({ block: "nearest" });
  }, [chosen]);

  return (
    <li ref={row} class="body-sore-row" data-on={chosen ? "1" : undefined}>
      <p class="body-sore-line">
        <span class="t-13 w-600 num">{words}</span>
        <Meter value={e.pin.intensity} />
        <span class="body-sore-when t-12 c-3 num">{when(e, zone)}</span>
      </p>
      {e.note ? <p class="body-sore-note t-13 c-2">{e.note}</p> : null}
      {e.pin.point ? null : <p class="t-12 c-3">The region as a whole, with no exact spot.</p>}
      {timing || lane || e.version > 1 ? (
        <p class="body-sore-marks">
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
      <p class="body-sore-actions">
        <Button size="sm" variant="ghost" icon="plus" aria-label={`Log again at this spot: ${words}, ${when(e, zone)}`} data-tip="A new entry at the same spot: how it is now" onClick={() => logAgainAt(e)}>
          Log again
        </Button>
        <Button size="sm" variant="ghost" aria-label={`Change this entry: ${words}, ${when(e, zone)}`} onClick={() => changePin(e)}>
          Change
        </Button>
        {e.version > 1 ? <IconButton size="sm" icon="history" label={open ? "Hide the earlier versions" : "Show the earlier versions"} pressed={open} onClick={() => setOpen(!open)} /> : null}
        <IconButton size="sm" icon="archive" label={`Withdraw this entry: ${words}, ${when(e, zone)}`} tip={WITHDRAW_TIP} disabled={withdrawBusy.value} onClick={() => void withdrawPin(e)} />
      </p>
    </li>
  );
}

// ───────────────────────────────────────────────────────────── a region's episodes

/** Opens the Timeline on a span of time, which it zooms to and marks. */
function openOnTimeline(range: TimeRange, label: string): void {
  propose({ ranges: [range] }, { view: "body", gesture: "link" }, label);
  go("timeline");
}

function Sessions(props: { title: string; sessions: RegionSession[]; zone: string }) {
  return (
    <div class="body-ep-group">
      <p class="t-12 c-3">{props.title}</p>
      <ul class="body-ep-sessions">
        {props.sessions.map((s) => {
          const at = formatInstant(s.start, props.zone);
          return (
            <li key={s.id}>
              <p class="body-ep-session">
                <button type="button" class="body-ep-open t-13 w-600" aria-label={`${s.label}, ${at}. Open in Timeline.`} data-tip="Open in Timeline" onClick={() => openOnTimeline(sessionRange(s), s.label)}>
                  {s.label}
                </button>
                <span class="t-12 c-3 num">{sessionOffset(s.hoursBefore)}</span>
              </p>
              <p class="t-12 c-2 num">
                {at} · {formatDuration(s.minutes)}
              </p>
              {s.detail ? <p class="body-ep-detail t-12 c-2">{s.detail}</p> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One episode as the core gives it: its days, how it ended, each entry's strength in order, and the sessions near it. */
function Episode(props: { episode: RegionEpisode; zone: string }) {
  const ep = props.episode;
  const end = episodeEnd(ep);
  const levels = episodeLevels(ep);
  const { before, during } = sessionGroups(ep.sessions);
  // The sessions before an episode are what it is read against; those during it are one press away.
  const [more, setMore] = useState(false);
  const span = episodeSpan(ep, props.zone);
  return (
    <li class="body-ep">
      <div class="body-ep-head">
        <p class="t-13 w-600">{span}</p>
        <Chip tone={end.gone ? "good" : "watch"} tip={end.tip}>
          {end.label}
        </Chip>
      </div>
      <p class="body-ep-line">
        <span class="body-ep-bars" role="img" aria-label={episodeLevelWords(levels)}>
          {levels.map((v, i) => (
            <span key={i} data-zero={v === 0 ? "1" : undefined} style={{ height: `${Math.max(v, 0.5) * (100 / RATING_MAX)}%` }} />
          ))}
        </span>
        <span class="t-12 c-2 num">
          Peak {ep.peak} of {RATING_MAX}
        </span>
      </p>
      {before.length ? <Sessions title="Sessions before it" sessions={before} zone={props.zone} /> : <p class="t-12 c-3">No session recorded just before it.</p>}
      {during.length && more ? <Sessions title="Sessions during it" sessions={during} zone={props.zone} /> : null}
      <p class="body-ep-foot">
        {during.length ? (
          <Button size="sm" variant="ghost" iconRight={more ? "chevronUp" : "chevronDown"} aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? "Hide the sessions during it" : during.length === 1 ? "1 session during it" : `${during.length} sessions during it`}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" icon="timeline" aria-label={`Open these days in Timeline: ${span}`} onClick={() => openOnTimeline(episodeRange(ep), `Soreness, ${span}`)}>
          Timeline
        </Button>
      </p>
    </li>
  );
}

/** A region's episodes from the core, newest first. */
function Episodes(props: { region: RegionId; zone: string }) {
  const c = core.value;
  const snapshot = viewSnapshot.value;
  const [all, setAll] = useState(false);
  const history = useResource<RegionHistory>(c ? `regionhistory:${snapshot}:${props.region}` : null, () => c!.logs.regionHistory({ region: props.region, label: regionById[props.region].label, snapshot: snapshot || undefined }));
  if (history.error) {
    return (
      <p class="t-12 c-3" role="status">
        The episodes here could not be read: {history.error.message}
      </p>
    );
  }
  if (!history.data) return <Skeleton shape="text" lines={3} label="Loading the episodes" />;
  const episodes = [...history.data.episodes].reverse();
  if (!episodes.length) return null;
  const shown = all ? episodes : episodes.slice(0, EPISODES_SHOWN);
  const anySession = episodes.some((e) => e.sessions.length > 0);
  return (
    <div class="body-eps">
      <p class="t-12 c-2">{episodes.length === 1 ? "1 episode" : `${episodes.length} episodes, newest first`}</p>
      <ul class="body-ep-list" aria-label={`Soreness episodes in the ${regionById[props.region].label.toLowerCase()}, newest first`}>
        {shown.map((e) => (
          <Episode key={e.start} episode={e} zone={props.zone} />
        ))}
      </ul>
      {shown.length < episodes.length ? (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          Show all {episodes.length} episodes
        </Button>
      ) : null}
      <p class="t-11 c-3">
        An episode runs from a first entry to the first entry of 0, or stops at a long gap.{anySession ? ` ${history.data.note}` : ""}
      </p>
    </div>
  );
}

/** What was logged in one region, newest first, and a way to log there without pointing at the body. */
export function SoreList(props: { region: RegionId; entries: SoreEntry[]; zone: string }) {
  const [all, setAll] = useState(false);
  const { entries } = props;
  // A row picked on the body is shown even when it is further down than the short list.
  const at = entries.findIndex((e) => e.id === pinChosen.value);
  const shown = all || at >= LISTED ? entries : entries.slice(0, LISTED);
  return (
    <div class="body-sore">
      <div class="body-sore-head">
        <p class="eyebrow">Soreness here</p>
        <Button size="sm" variant="ghost" icon="plus" onClick={() => placePin(props.region)}>
          Log soreness here
        </Button>
      </div>
      <Withdrawn zone={props.zone} only={(e) => e.kind === "soreness" && e.pin?.region === props.region} />
      {entries.length ? (
        <>
          <Episodes region={props.region} zone={props.zone} />
          <p class="t-12 c-2">{entries.length === 1 ? "1 entry" : `${entries.length} entries, newest first`}</p>
          <ul class="body-sore-rows" aria-label={`Soreness logged in the ${regionById[props.region].label.toLowerCase()}, newest first`}>
            {shown.map((e) => (
              <SoreRow key={`${e.id}:${e.version}`} entry={e} zone={props.zone} />
            ))}
          </ul>
          {shown.length < entries.length ? (
            <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
              Show all {entries.length}
            </Button>
          ) : null}
        </>
      ) : (
        <p class="t-13 c-3">Nothing logged here.</p>
      )}
    </div>
  );
}
