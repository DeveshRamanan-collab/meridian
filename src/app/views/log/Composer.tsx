/**
 * The form on the Log screen: one entry of one kind, about now or about another time
 * (PLAN.md 23.1). It holds no answers of its own: the half-filled form lives in `log-state`,
 * so it is still there after a look at another screen, and "Change" on a journal row fills
 * the same form.
 *
 * Names and notes typed here are the person's own text; names offered from the vault can
 * come from a Shortcut or a CSV. All of it is drawn as text.
 */
import { useId } from "preact/hooks";
import type { LogEntry, TimeRange } from "@/contracts";
import { Button, Chip, Icon, Segmented } from "@/ui/kit";
import { displayZone } from "../../selection";
import { RatingRow } from "./RatingRow";
import {
  FORMS,
  KEY_MAX,
  MEAL_SIZES,
  SCALES,
  SESSIONS,
  SYMPTOM_IDEAS,
  TAG_IDEAS,
  TEXT_MAX,
  draftTimingNote,
  entryLine,
  inRange,
  knownNames,
  lasts,
  scaleOf,
  type Draft,
  type FormId,
} from "./log-rules";
import { cancelEdit, chooseForm, chooseWhen, draft, editing, logClock, patchDraft, problem, regionName, saveDraft, saved, saving, startEdit } from "./log-state";

const text = (e: Event) => (e.target as HTMLInputElement | HTMLTextAreaElement).value;

function NameField(props: { label: string; value: string; names: string[]; placeholder: string; onInput(value: string): void }) {
  const list = useId();
  return (
    <label class="lg-field">
      <span class="lg-field-label t-12 c-2">{props.label}</span>
      <input type="text" class="lg-input" value={props.value} maxLength={KEY_MAX} placeholder={props.placeholder} list={list} autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(e) => props.onInput(text(e))} />
      <datalist id={list}>
        {props.names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </label>
  );
}

function Words(props: { label: string; value: string; placeholder: string; rows?: number; onInput(value: string): void }) {
  return (
    <label class="lg-field">
      <span class="lg-field-label t-12 c-2">{props.label}</span>
      <textarea class="lg-input lg-words" rows={props.rows ?? 2} maxLength={TEXT_MAX} value={props.value} placeholder={props.placeholder} onInput={(e) => props.onInput(text(e))} />
    </label>
  );
}

function Fields(props: { d: Draft; known: LogEntry[] }) {
  const { d } = props;
  switch (d.form) {
    case "rating": {
      const scale = scaleOf(d.key) ?? SCALES[0]!;
      return (
        <>
          <div class="lg-field">
            <span class="lg-field-label t-12 c-2" id="lg-scale-label">
              What are you rating?
            </span>
            <div class="lg-chips" role="group" aria-labelledby="lg-scale-label">
              {SCALES.map((s) => (
                <Chip key={s.key} tone="mind" dot={false} selected={s.key === scale.key} onClick={() => patchDraft({ key: s.key })}>
                  {s.label}
                </Chip>
              ))}
            </div>
          </div>
          <div class="lg-field">
            <span class="lg-field-label t-12 c-2">{scale.ask}</span>
            <RatingRow scale={scale} value={d.amount} onChange={(amount) => patchDraft({ amount })} />
          </div>
        </>
      );
    }
    case "symptom":
      return (
        <>
          <NameField label="What is it?" value={d.key} names={knownNames(props.known, "symptom", SYMPTOM_IDEAS)} placeholder="For example: headache" onInput={(key) => patchDraft({ key })} />
          <div class="lg-field">
            <span class="lg-field-label t-12 c-2">
              How strong is it? <span class="c-3">Optional.</span>
              {d.amount !== null ? (
                <button type="button" class="lg-clear t-12" onClick={() => patchDraft({ amount: null })}>
                  Clear
                </button>
              ) : null}
            </span>
            <RatingRow scale={{ label: "Strength", low: "Barely there", high: "Worst I have had" }} value={d.amount} onChange={(amount) => patchDraft({ amount })} />
          </div>
        </>
      );
    case "tag":
      return (
        <div class="lg-pair">
          <NameField label="What happened?" value={d.key} names={knownNames(props.known, "tag", TAG_IDEAS)} placeholder="For example: caffeine" onInput={(key) => patchDraft({ key })} />
          <label class="lg-field lg-field-narrow">
            <span class="lg-field-label t-12 c-2">
              How many? <span class="c-3">Optional.</span>
            </span>
            <input type="text" inputMode="decimal" class="lg-input num" value={d.text} maxLength={12} placeholder="1" onInput={(e) => patchDraft({ text: text(e) })} />
          </label>
        </div>
      );
    case "meal":
      return (
        <>
          <div class="lg-field">
            <span class="lg-field-label t-12 c-2">How much was it?</span>
            <Segmented label="Meal size" size="sm" value={d.text} onChange={(size) => patchDraft({ text: size })} options={MEAL_SIZES.map((s) => ({ value: s.value as string, label: s.label }))} />
          </div>
          <p class="t-12 c-3">A meal that is not written down counts as unknown, never as skipped.</p>
        </>
      );
    case "session": {
      const kind = SESSIONS.find((s) => s.key === d.key) ?? SESSIONS[0]!;
      return (
        <>
          <div class="lg-field">
            <span class="lg-field-label t-12 c-2">What kind?</span>
            <Segmented label="Kind of session" size="sm" value={kind.key} onChange={(key) => patchDraft({ key })} options={SESSIONS.map((s) => ({ value: s.key, label: s.label }))} />
          </div>
          <Words label="What did you do?" value={d.text} placeholder={kind.placeholder} onInput={(t) => patchDraft({ text: t })} />
        </>
      );
    }
    case "note":
      return <Words label="Your note" rows={3} value={d.text} placeholder="For example: short night, but felt sharp all afternoon." onInput={(t) => patchDraft({ text: t })} />;
    case "life_event":
      return <Words label="What is happening?" rows={3} value={d.text} placeholder="For example: flying to Perth for a wedding, back on Sunday." onInput={(t) => patchDraft({ text: t })} />;
  }
}

const NOTE_LABEL: Partial<Record<FormId, string>> = { meal: "What it was", session: "How it went" };

export function Composer(props: { known: LogEntry[]; listed: TimeRange | null }) {
  const d = draft.value;
  const zone = displayZone.value;
  const busy = saving.value;
  const why = problem.value;
  const last = saved.value;
  const form = FORMS.find((f) => f.id === d.form)!;
  const now = logClock.now();
  const timing = draftTimingNote(d, now, zone);
  const ownText = d.form === "note" || d.form === "life_event";
  const elsewhere = last && props.listed && !inRange(last.entry.refersTo.start, props.listed);
  const was = d.editing ? editing.value : null;

  return (
    <form
      class="lg-composer surface-glass lit"
      aria-label={d.editing ? "Change an entry" : "New entry"}
      onSubmit={(e) => {
        e.preventDefault();
        void saveDraft();
      }}
      onKeyDown={(e) => {
        // Command-Return saves from anywhere in the form, including the middle of a note.
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void saveDraft();
        }
      }}
    >
      <header class="lg-composer-head">
        <p class="eyebrow">{d.editing ? "Changing an entry" : "New entry"}</p>
        <h2 class="t-20 w-600">{d.editing ? "Change what it says" : "Write it down"}</h2>
        {was ? (
          <>
            <p class="lg-was t-13 c-2">{entryLine(was, zone, regionName)}</p>
            <p class="t-12 c-3">The entry as it was is kept. Saving adds a new version on top of it.</p>
          </>
        ) : null}
      </header>

      {d.editing ? null : (
        <div class="lg-field">
          <div class="lg-chips" role="group" aria-label="Kind of entry">
            {FORMS.map((f) => (
              <Chip key={f.id} dot={false} selected={f.id === d.form} onClick={() => chooseForm(f.id)}>
                {f.label}
              </Chip>
            ))}
          </div>
          <p class="t-12 c-3">{form.hint}</p>
        </div>
      )}

      <Fields d={d} known={props.known} />

      <div class="lg-when">
        <div class="lg-field">
          <span class="lg-field-label t-12 c-2">When?</span>
          <Segmented
            label="When"
            size="sm"
            value={d.when}
            onChange={chooseWhen}
            options={[
              { value: "now", label: "Now" },
              { value: "at", label: "Another time" },
            ]}
          />
        </div>
        {d.when === "at" || lasts(d.form) ? (
          <div class="lg-when-fields">
            {d.when === "at" ? (
              <>
                <label class="lg-field">
                  <span class="lg-field-label t-12 c-2">Day</span>
                  <input type="date" class="lg-input num" value={d.date} onInput={(e) => patchDraft({ date: text(e) })} />
                </label>
                <label class="lg-field">
                  <span class="lg-field-label t-12 c-2">{lasts(d.form) ? "Began at" : "Time"}</span>
                  <input type="time" class="lg-input num" value={d.time} onInput={(e) => patchDraft({ time: text(e) })} />
                </label>
              </>
            ) : null}
            {lasts(d.form) ? (
              <label class="lg-field lg-field-narrow">
                <span class="lg-field-label t-12 c-2">Lasted, in minutes</span>
                <input type="text" inputMode="numeric" class="lg-input num" value={d.minutes} maxLength={6} placeholder="Optional" onInput={(e) => patchDraft({ minutes: text(e) })} />
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
      {timing ? (
        <p class="lg-timing t-12 c-2">
          <Icon name="history" size={16} />
          <span>{timing}</span>
        </p>
      ) : null}

      {ownText ? null : <Words label={`${NOTE_LABEL[d.form] ?? "A few words"} (optional)`} value={d.note} placeholder="" onInput={(note) => patchDraft({ note })} />}

      <footer class="lg-composer-foot">
        <Button type="submit" variant="primary" icon="check" keys="⌘↩" disabled={busy}>
          {busy ? "Saving" : d.editing ? "Save the change" : "Save entry"}
        </Button>
        {d.editing ? (
          <Button variant="ghost" onClick={cancelEdit} disabled={busy}>
            Keep it as it was
          </Button>
        ) : null}
      </footer>

      <p class="lg-problem t-13" role="alert">
        {why ? (
          <>
            <Icon name="warning" size={16} />
            <span>{why}</span>
          </>
        ) : null}
      </p>
      {last && !why ? (
        <p class="lg-saved t-13 c-2" role="status">
          <Icon name="check" size={16} />
          <span>
            {last.changed ? "Changed" : "Saved"}: {entryLine(last.entry, zone, regionName)}.{elsewhere ? " It is outside the days listed here." : ""}
          </span>
          {d.editing ? null : (
            <button type="button" class="lg-link t-13" onClick={() => startEdit(last.entry)}>
              Change it
            </button>
          )}
        </p>
      ) : null}
    </form>
  );
}
