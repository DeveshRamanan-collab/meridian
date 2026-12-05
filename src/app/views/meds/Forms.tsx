/**
 * The two forms of the Medications screen, each in a drawer: a dose (written down by hand, or
 * changed afterwards) and a medicine (its name, strength, form, schedule and the names it goes
 * by in Apple Health).
 *
 * Everything typed here is the person's own words and is shown back as text. Neither form
 * suggests a dose, a time or a medicine: the fields start empty or at what was last saved.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { Medication } from "@/contracts/medications";
import { Button, Chip, Drawer, Icon, IconButton, Segmented } from "@/ui/kit";
import { FORMS } from "./meds-rules";
import type { HealthModel, MedLine } from "./model";
import { closeDose, closeMed, doseForm, doseNear, doseProblem, doseSaving, medForm, medProblem, medSaving, patchDose, patchMed, type DoseForm, type MedForm } from "./meds-state";
import "../log/log.css";

const text = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLTextAreaElement).value;

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function Field(props: { label: string; hint?: string; children: ComponentChildren; id?: string; narrow?: boolean }) {
  return (
    <div class={"lg-field" + (props.narrow ? " lg-field-narrow" : "")}>
      <span class="lg-field-label t-12 c-2" id={props.id}>
        {props.label} {props.hint ? <span class="c-3">{props.hint}</span> : null}
      </span>
      {props.children}
    </div>
  );
}

function Problem(props: { children: ComponentChildren }) {
  return (
    <p class="md-form-problem t-13" role="alert">
      <Icon name="warning" size={16} />
      <span>{props.children}</span>
    </p>
  );
}

// ───────────────────────────────────────────────────────────── a dose

/** The last dose form that was open, so the drawer keeps its fields while it slides away. */
let lastDose: DoseForm | null = null;

export function DoseDrawer(props: { medicines: MedLine[]; today: string; onSave(allowNear: boolean): void; onRemove(): void }) {
  const open = doseForm.value;
  if (open) lastDose = open;
  const f = open ?? lastDose;
  const saving = doseSaving.value;
  const near = doseNear.value;
  const problem = doseProblem.value;
  const med = f ? props.medicines.find((m) => m.id === f.medication) : undefined;
  const unit = med?.unit ?? "dose";
  const canSave = med !== undefined;
  return (
    <Drawer
      open={open !== null}
      onClose={closeDose}
      label={f?.editing ? "Change a dose" : "Log a dose"}
      eyebrow="Medications"
      title={f?.editing ? "Change a dose" : "Log a dose"}
      width={420}
      class="md-drawer"
      footer={
        f ? (
          <>
            {f.editing ? (
              <Button variant="ghost" icon="trash" disabled={saving} onClick={props.onRemove}>
                Remove
              </Button>
            ) : null}
            <span class="md-form-gap" />
            <Button variant="ghost" onClick={closeDose}>
              Cancel
            </Button>
            {near ? null : (
              <Button variant="primary" disabled={saving || !canSave} onClick={() => props.onSave(false)}>
                {saving ? "Saving" : "Save"}
              </Button>
            )}
          </>
        ) : null
      }
    >
      {f ? (
        <form
          class="md-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving && canSave && !near) props.onSave(false);
          }}
        >
          <Field label="Which medicine?" id="md-dose-med">
            {props.medicines.length ? (
              <div class="lg-chips" role="group" aria-labelledby="md-dose-med">
                {props.medicines.map((m) => (
                  <Chip key={m.id} dot={false} selected={m.id === f.medication} onClick={() => patchDose({ medication: m.id })}>
                    {m.name}
                  </Chip>
                ))}
              </div>
            ) : (
              <p class="t-13 c-3">Add a medicine first, then its doses can be logged.</p>
            )}
          </Field>

          <Field label="What happened?">
            <Segmented<"taken" | "skipped">
              label="What happened"
              size="sm"
              value={f.status}
              onChange={(status) => patchDose({ status })}
              options={[
                { value: "taken", label: "Taken" },
                { value: "skipped", label: "Skipped", tip: "You decided not to take it" },
              ]}
            />
          </Field>

          <div class="md-form-pair">
            <label class="lg-field">
              <span class="lg-field-label t-12 c-2">Day</span>
              <input type="date" class="lg-input num" value={f.date} max={props.today} onInput={(e) => patchDose({ date: text(e) })} />
            </label>
            <label class="lg-field">
              <span class="lg-field-label t-12 c-2">Time</span>
              <input type="time" class="lg-input num" value={f.time} onInput={(e) => patchDose({ time: text(e) })} />
            </label>
          </div>

          {f.status === "taken" ? (
            <label class="lg-field">
              <span class="lg-field-label t-12 c-2">
                How many? <span class="c-3">Optional.</span>
              </span>
              <span class="md-form-amount">
                <input type="text" inputMode="decimal" class="lg-input num" value={f.amount} maxLength={8} placeholder="1" onInput={(e) => patchDose({ amount: text(e) })} />
                <span class="t-13 c-2">{unit}</span>
              </span>
            </label>
          ) : null}

          <label class="lg-field">
            <span class="lg-field-label t-12 c-2">
              Note <span class="c-3">Optional.</span>
            </span>
            <textarea class="lg-input lg-words" rows={2} maxLength={400} value={f.note} placeholder="For example: with breakfast" onInput={(e) => patchDose({ note: text(e) })} />
          </label>

          {near ? (
            <div class="md-form-near" role="alert">
              <p class="t-13">
                <Icon name="info" size={16} />
                <span>{near}</span>
              </p>
              <div>
                <Button size="sm" disabled={saving} onClick={() => props.onSave(true)}>
                  Save as a second dose
                </Button>
                <Button size="sm" variant="ghost" onClick={closeDose}>
                  Keep the one dose
                </Button>
              </div>
            </div>
          ) : null}
          {problem ? <Problem>{problem}</Problem> : null}

          {/* Return in a field saves, as in every form. */}
          <button type="submit" class="visually-hidden" tabIndex={-1} aria-hidden="true">
            Save
          </button>
        </form>
      ) : null}
    </Drawer>
  );
}

// ───────────────────────────────────────────────────────────── a medicine

let lastMed: MedForm | null = null;

export function MedDrawer(props: { names: HealthModel["names"]; medicines: Medication[]; onSave(): void; onArchive(): void }) {
  const open = medForm.value;
  if (open) lastMed = open;
  const f = open ?? lastMed;
  const saving = medSaving.value;
  const problem = medProblem.value;
  const everyDay = f ? f.weekdays.every(Boolean) : true;
  // A new medicine starts with its name: the field takes the keyboard once the drawer has it.
  const nameField = useRef<HTMLInputElement>(null);
  const adding = open !== null && open.editing === null;
  useEffect(() => {
    if (!adding) return;
    const id = setTimeout(() => nameField.current?.focus({ preventScroll: true }), 90);
    return () => clearTimeout(id);
  }, [adding]);
  return (
    <Drawer
      open={open !== null}
      onClose={closeMed}
      label={f?.editing ? "Change a medicine" : "Add a medicine"}
      eyebrow="Medications"
      title={f?.editing ? "Change a medicine" : "Add a medicine"}
      width={440}
      class="md-drawer"
      footer={
        f ? (
          <>
            {f.editing ? (
              <Button variant="ghost" icon="archive" disabled={saving} onClick={props.onArchive}>
                No longer taking it
              </Button>
            ) : null}
            <span class="md-form-gap" />
            <Button variant="ghost" onClick={closeMed}>
              Cancel
            </Button>
            <Button variant="primary" disabled={saving} onClick={props.onSave}>
              {saving ? "Saving" : "Save"}
            </Button>
          </>
        ) : null
      }
    >
      {f ? (
        <form
          class="md-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!saving) props.onSave();
          }}
        >
          <label class="lg-field">
            <span class="lg-field-label t-12 c-2">Name</span>
            <input ref={nameField} type="text" class="lg-input" value={f.name} maxLength={80} placeholder="As you would write it" autocomplete="off" spellcheck={false} onInput={(e) => patchMed({ name: text(e) })} />
          </label>

          <label class="lg-field">
            <span class="lg-field-label t-12 c-2">
              Strength <span class="c-3">Optional. Kept as you write it.</span>
            </span>
            <input type="text" class="lg-input" value={f.strength} maxLength={40} placeholder="For example: 50 mcg" autocomplete="off" spellcheck={false} onInput={(e) => patchMed({ strength: text(e) })} />
          </label>

          <Field label="Form" hint="Optional." id="md-med-form">
            <div class="lg-chips" role="group" aria-labelledby="md-med-form">
              {FORMS.map((form) => (
                <Chip key={form.id} dot={false} selected={f.form === form.id} onClick={() => patchMed({ form: f.form === form.id ? "" : form.id })}>
                  {form.label}
                </Chip>
              ))}
            </div>
          </Field>

          <Field label="When is it taken?">
            <Segmented<"schedule" | "needed">
              label="When it is taken"
              size="sm"
              value={f.asNeeded ? "needed" : "schedule"}
              onChange={(v) => patchMed({ asNeeded: v === "needed", times: v === "needed" || f.times.length ? f.times : ["08:00"] })}
              options={[
                { value: "schedule", label: "At set times" },
                { value: "needed", label: "As needed" },
              ]}
            />
          </Field>

          {f.asNeeded ? (
            <p class="t-12 c-3">A medicine taken as needed has no times to keep. Each dose you log is listed on its day.</p>
          ) : (
            <>
              <Field label="Times of day">
                <ul class="md-form-times">
                  {f.times.map((t, i) => (
                    <li key={i}>
                      <input type="time" class="lg-input num" value={t} aria-label={`Time ${i + 1}`} onInput={(e) => patchMed({ times: f.times.map((x, k) => (k === i ? text(e) : x)) })} />
                      <IconButton icon="close" size="sm" label={`Remove time ${i + 1}`} disabled={f.times.length === 1} onClick={() => patchMed({ times: f.times.filter((_, k) => k !== i) })} />
                    </li>
                  ))}
                </ul>
                {f.times.length < 8 ? (
                  <Button size="sm" variant="ghost" icon="plus" onClick={() => patchMed({ times: [...f.times, ""] })}>
                    Another time
                  </Button>
                ) : null}
              </Field>

              <Field label="Days" id="md-med-days">
                <div class="md-form-days" role="group" aria-labelledby="md-med-days">
                  <Chip dot={false} selected={everyDay} onClick={() => patchMed({ weekdays: f.weekdays.map(() => true) })}>
                    Every day
                  </Chip>
                  <span class="lg-chips">
                    {WEEKDAYS.map((d, i) => (
                      <Chip key={d} dot={false} selected={!everyDay && f.weekdays[i]!} onClick={() => patchMed({ weekdays: everyDay ? f.weekdays.map((_, k) => k === i) : f.weekdays.map((on, k) => (k === i ? !on : on)) })}>
                        {d}
                      </Chip>
                    ))}
                  </span>
                </div>
              </Field>
            </>
          )}

          {props.names.length ? (
            <Field label="In Apple Health" id="md-med-health">
              <div class="md-form-health" role="group" aria-labelledby="md-med-health">
                {props.names.map((h) => {
                  const on = f.healthNames.includes(h.name);
                  // A name belongs to one medicine: one that another medicine already has cannot be ticked here.
                  const other = h.linkedTo !== null && h.linkedTo !== f.editing ? props.medicines.find((m) => m.id === h.linkedTo && !m.archived) : undefined;
                  const elsewhere = other !== undefined && !on;
                  return (
                    <label key={h.name} class="md-form-check" data-off={elsewhere ? "1" : undefined}>
                      <input type="checkbox" checked={on} disabled={elsewhere} onChange={() => patchMed({ healthNames: on ? f.healthNames.filter((n) => n !== h.name) : [...f.healthNames, h.name] })} />
                      <span>
                        <span class="t-13 w-500">{h.name}</span>
                        <span class="t-12 c-3 num">{elsewhere ? `Linked to ${other!.name}` : h.words}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p class="t-12 c-3">Tick the names that are this medicine. Their doses then count as doses of it, and a dose that is also logged here counts once.</p>
            </Field>
          ) : null}

          {problem ? <Problem>{problem}</Problem> : null}

          <button type="submit" class="visually-hidden" tabIndex={-1} aria-hidden="true">
            Save
          </button>
        </form>
      ) : null}
    </Drawer>
  );
}
