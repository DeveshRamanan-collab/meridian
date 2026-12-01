/**
 * Soreness pins on the Body screen (PLAN.md 11.7, A3): the form for a pin placed on the body,
 * and a region's list of what was logged there.
 *
 * A pin's words can come from a Shortcut, the inbox or a CSV file. They are text nodes.
 * Nothing here is worked out from the entries: the list shows them as they were saved.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { regionById, type RegionId } from "@/ui/atlas";
import { formatInstant } from "@/ui/format";
import { Button, Chip, Icon, IconButton } from "@/ui/kit";
import { Meter, Versions } from "../log/Journal";
import { RatingRow } from "../log/RatingRow";
import { TEXT_MAX, laneWords, timingWords } from "../log/log-rules";
import { SORE_SCALE, SORE_TYPES, soreWords, type SoreEntry } from "./soreness-rules";
import { cancelPin, changePin, logAgainAt, patchPin, pinChosen, pinDraft, pinOriginal, pinSaving, pinTrouble, placePin, savePin } from "./soreness-state";

/** How many of a region's entries are listed before "Show all". */
const LISTED = 6;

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
        <Button size="sm" variant="ghost" icon="plus" aria-label={`Log this spot again: ${words}, ${when(e, zone)}`} data-tip="A new entry at the same spot: how it is now" onClick={() => logAgainAt(e)}>
          Log again
        </Button>
        <Button size="sm" variant="ghost" aria-label={`Change this entry: ${words}, ${when(e, zone)}`} onClick={() => changePin(e)}>
          Change
        </Button>
        {e.version > 1 ? <IconButton size="sm" icon="history" label={open ? "Hide the earlier versions" : "Show the earlier versions"} pressed={open} onClick={() => setOpen(!open)} /> : null}
      </p>
    </li>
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
      {entries.length ? (
        <>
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
          <p class="t-11 c-3">Sessions are not tied to a body part here: a session's name cannot say which muscle was loaded.</p>
        </>
      ) : (
        <p class="t-13 c-3">Nothing logged here.</p>
      )}
    </div>
  );
}
