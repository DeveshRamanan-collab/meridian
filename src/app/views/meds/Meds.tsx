/**
 * Medications: what was taken, as it was recorded. A dose is logged here by hand or arrives
 * in an Apple Health export, and a dose that is in both is one dose with two records.
 *
 * The screen keeps a record and says nothing about what to take. A scheduled dose that
 * nothing was logged for is "not logged": the app does not know it was missed. There are no
 * streaks, scores or reminders to do better here, and the doses stay out of the insights, the
 * trials and What if?.
 *
 * A medicine's name and strength are the person's own words, or text from an export. They are
 * text nodes.
 */
import { useState } from "preact/hooks";
import { Button, EmptyState, Icon, IconButton, Segmented } from "@/ui/kit";
import { demoModel } from "./demo-model";
import { DoseDrawer, MedDrawer } from "./Forms";
import { doseForm, medForm } from "./meds-state";
import type { DayModel, DayRow, DoseSource, HealthModel, HistoryModel, MedLine, SlotStatus } from "./model";
import "./meds.css";

/** TEMPORARY, until the rules make these from the core's answers: an empty dose form and an empty medicine form. */
function openDose(medication: string, date: string): void {
  doseForm.value = { editing: null, medication, status: "taken", date, time: "14:14", amount: "", note: "" };
}

function openMed(m?: MedLine): void {
  medForm.value = m
    ? { editing: m.id, name: m.name, strength: m.detail.split(" · ")[0] ?? "", form: m.unit === "dose" ? "" : m.unit, asNeeded: m.asNeeded, times: m.asNeeded ? [] : ["08:00"], weekdays: [true, true, true, true, true, true, true], healthNames: [] }
    : { editing: null, name: "", strength: "", form: "", asNeeded: false, times: ["08:00"], weekdays: [true, true, true, true, true, true, true], healthNames: [] };
}

const SOURCE_WORDS: Record<DoseSource, string> = {
  app: "Logged here",
  health: "From Apple Health",
  both: "Here and in Apple Health · counted once",
};

/** Where a dose is recorded: the pencil for this app, the heart for Apple Health, both for a dose that is in each and counted once. */
function SourceMark(props: { source: DoseSource }) {
  return (
    <span class="md-source t-12" data-source={props.source}>
      <span class="md-source-icons" aria-hidden="true">
        {props.source !== "health" ? <Icon name="log" size={16} /> : null}
        {props.source !== "app" ? <Icon name="heart" size={16} /> : null}
      </span>
      {SOURCE_WORDS[props.source]}
    </span>
  );
}

/** The mark for one scheduled dose: filled when taken, struck through when skipped, an empty ring when nothing was logged, a faint ring when it is still to come. */
function Pip(props: { status: SlotStatus }) {
  return <i class="md-pip" data-status={props.status} aria-hidden="true" />;
}

function SlotRow(props: { row: DayRow }) {
  const r = props.row;
  const open = r.status === "not_logged" || r.status === "upcoming";
  return (
    <li class="md-slot" data-status={r.status}>
      <span class="md-slot-time num t-12">{r.time}</span>
      <span class="md-slot-node" aria-hidden="true">
        <Pip status={r.status} />
      </span>
      <div class="md-slot-what">
        <span class="t-15 w-600 md-slot-name">{r.name}</span>
        <span class="t-12 c-2">
          {r.detail}
          {r.scheduled ? null : <span class="c-3">{r.detail ? " · " : ""}as needed</span>}
        </span>
      </div>
      <div class="md-slot-state">
        {open ? (
          <>
            <span class="t-12 c-3 md-slot-words">{r.words}</span>
            <Button size="sm" icon="check">
              Taken
            </Button>
            <Button size="sm" variant="ghost">
              Skipped
            </Button>
            <IconButton icon="more" size="sm" label={`Log ${r.name} at another time`} />
          </>
        ) : (
          <>
            <span class="md-slot-done">
              <span class="t-13 w-500 md-slot-words">{r.words}</span>
              {r.source ? <SourceMark source={r.source} /> : null}
            </span>
            <IconButton icon={r.editable ? "log" : "info"} size="sm" label={r.editable ? `Change this dose of ${r.name}` : `About this dose of ${r.name}`} />
          </>
        )}
      </div>
      {r.note ? <p class="md-slot-note t-12 c-2">{r.note}</p> : null}
    </li>
  );
}

function DayCard(props: { day: DayModel }) {
  const d = props.day;
  return (
    <section class="md-card md-day surface-glass" aria-label={`${d.eyebrow}, ${d.heading}`}>
      <header class="md-card-head">
        <div>
          <p class="eyebrow">{d.eyebrow}</p>
          <h2 class="t-20 w-600">{d.heading}</h2>
          <ul class="md-stats t-13 c-2" role="status" aria-label="This day in counts">
            {d.stats.map((s) => (
              <li key={s.kind}>
                {s.kind === "extra" ? <b class="md-extra" data-n="1" aria-hidden="true" /> : <Pip status={s.kind} />}
                {s.words}
              </li>
            ))}
          </ul>
        </div>
        <div class="md-day-step" role="group" aria-label="Day">
          <IconButton icon="chevronLeft" size="sm" label="The day before" />
          <Button size="sm" variant="ghost" disabled={d.isToday}>
            Today
          </Button>
          <IconButton icon="chevronRight" size="sm" label="The day after" disabled={d.isToday} />
        </div>
      </header>

      {d.rows.length ? (
        <ol class="md-rail">
          {d.rows.map((r, i) => (
            <>
              {d.nowBefore === i && d.nowWords ? (
                <li class="md-now t-11" key="now" aria-hidden="true">
                  <span>{d.nowWords}</span>
                </li>
              ) : null}
              <SlotRow key={r.key} row={r} />
            </>
          ))}
        </ol>
      ) : (
        <EmptyState title="No doses on this day" compact>
          Nothing was scheduled and nothing was logged.
        </EmptyState>
      )}

      {d.asNeeded.length ? (
        <footer class="md-asneeded">
          <p class="eyebrow">As needed</p>
          <div class="md-asneeded-list">
            {d.asNeeded.map((m) => (
              <Button key={m.id} size="sm" icon="plus">
                {m.name}
              </Button>
            ))}
          </div>
        </footer>
      ) : null}
    </section>
  );
}

function HistoryCard(props: { history: HistoryModel; weeks: "4" | "12"; onWeeks(w: "4" | "12"): void }) {
  const h = props.history;
  return (
    <section class="md-card md-history surface-glass" aria-label="History" data-dense={props.weeks === "12" ? "1" : undefined}>
      <header class="md-card-head">
        <div>
          <p class="eyebrow">History</p>
          <h2 class="t-20 w-600">{h.heading}</h2>
        </div>
        <Segmented<"4" | "12">
          label="How far back"
          size="sm"
          value={props.weeks}
          onChange={props.onWeeks}
          options={[
            { value: "4", label: "4 weeks" },
            { value: "12", label: "12 weeks" },
          ]}
        />
      </header>

      <div class="md-grid-scroll">
        <table class="md-grid" style={{ "--md-days": h.days.length }}>
          <thead>
            <tr class="md-grid-months t-11 c-3" aria-hidden="true">
              <td />
              {h.days.map((d) => (
                <td key={d.date} data-week={d.weekStart ? "1" : undefined}>
                  {d.month ? <span>{d.month}</span> : null}
                </td>
              ))}
            </tr>
            <tr class="t-11 c-3">
              <th scope="col" class="md-grid-corner">
                <span class="visually-hidden">Medication</span>
              </th>
              {h.days.map((d) => (
                <th key={d.date} scope="col" data-today={d.today ? "1" : undefined} data-week={d.weekStart ? "1" : undefined}>
                  <span aria-hidden="true">{d.letter}</span>
                  <span class="visually-hidden">{d.date}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {h.rows.map((row) => (
              <tr key={row.medication}>
                <th scope="row" class="md-grid-name">
                  <span class="t-13 w-500 truncate">{row.name}</span>
                  <span class="t-11 c-3 num">{row.total}</span>
                </th>
                {row.cells.map((c, i) => (
                  <td key={c.date} data-today={c.today ? "1" : undefined} data-week={h.days[i]!.weekStart ? "1" : undefined}>
                    <button type="button" class="md-cell" aria-label={c.label} data-tip={c.label} disabled={c.future}>
                      {c.marks.map((m, k) => (
                        <Pip key={k} status={m} />
                      ))}
                      {c.extra ? <b class="md-extra num" data-n={Math.min(c.extra, 3)} /> : null}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul class="md-legend t-12 c-2" aria-label="What the marks mean">
        <li>
          <Pip status="taken" /> Taken
        </li>
        <li>
          <Pip status="skipped" /> Skipped
        </li>
        <li>
          <Pip status="not_logged" /> Not logged
        </li>
        <li>
          <b class="md-extra" data-n="1" aria-hidden="true" /> A dose outside a schedule
        </li>
      </ul>
    </section>
  );
}

function MedCard(props: { med: MedLine }) {
  const m = props.med;
  return (
    <li class="md-med">
      <div class="md-med-what">
        <span class="t-15 w-600">{m.name}</span>
        {m.detail ? <span class="t-12 c-2">{m.detail}</span> : null}
      </div>
      <IconButton icon="log" size="sm" label={`Change ${m.name}`} onClick={() => openMed(m)} />
      <p class="t-12 c-2 md-med-line">
        <Icon name={m.asNeeded ? "plus" : "calendar"} size={16} />
        {m.schedule}
      </p>
      <p class={"t-12 md-med-line " + (m.health ? "c-2" : "c-3")}>
        <Icon name="heart" size={16} />
        {m.health ?? "Not linked to a name in Apple Health"}
      </p>
    </li>
  );
}

function MedList(props: { medicines: MedLine[]; archived: MedLine[] }) {
  return (
    <section class="md-card surface-glass" aria-label="Your medications">
      <header class="md-card-head">
        <div>
          <p class="eyebrow">Your medications</p>
          <h2 class="t-20 w-600">
            {props.medicines.length} {props.medicines.length === 1 ? "medicine" : "medicines"}
          </h2>
        </div>
        <Button size="sm" icon="plus" onClick={() => openMed()}>
          Add
        </Button>
      </header>
      <ul class="md-meds">
        {props.medicines.map((m) => (
          <MedCard key={m.id} med={m} />
        ))}
      </ul>
      {props.archived.length ? (
        <details class="md-archived">
          <summary class="t-12 c-3">
            {props.archived.length} no longer taken
          </summary>
          <ul class="md-meds">
            {props.archived.map((m) => (
              <MedCard key={m.id} med={m} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function HealthCard(props: { health: HealthModel }) {
  const h = props.health;
  return (
    <section class="md-card md-health surface-flat" aria-label="From Apple Health">
      <header class="md-card-head">
        <div>
          <p class="eyebrow">
            <Icon name="heart" size={16} /> From Apple Health
          </p>
        </div>
      </header>
      <p class="t-13 c-2">{h.sentence}</p>
      {h.unlinked.length ? (
        <ul class="md-unlinked">
          {h.unlinked.map((u) => (
            <li key={u.name}>
              <div>
                <span class="t-13 w-500">{u.name}</span>
                <span class="t-12 c-3 num">{u.words}</span>
              </div>
              <Button size="sm">Link</Button>
              <Button size="sm" variant="ghost">
                Add as new
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p class="t-12 c-3">A dose that is logged here and is also in Apple Health is shown once, with both records beside it.</p>
    </section>
  );
}

export function Meds() {
  const [weeks, setWeeks] = useState<"4" | "12">("4");
  const model = demoModel(weeks === "4" ? 4 : 12);
  return (
    <div class="md">
      <header class="md-hero">
        <div>
          <p class="eyebrow">Medications</p>
          <h1 class="md-title">What you took, as it was recorded</h1>
          <p class="t-13 c-2 prose">Doses you log here and doses in your Apple Health export, each counted once. Meridian keeps the record and gives no advice about it.</p>
        </div>
        <Button variant="primary" icon="plus" onClick={() => openDose(model.medicines[0]?.id ?? "", model.day.date)}>
          Log a dose
        </Button>
      </header>

      <div class="md-body">
        <div class="md-main">
          <DayCard day={model.day} />
          <HistoryCard history={model.history} weeks={weeks} onWeeks={setWeeks} />
        </div>
        <aside class="md-side">
          <MedList medicines={model.medicines} archived={model.archived} />
          <HealthCard health={model.health} />
        </aside>
      </div>

      <p class="md-foot t-12 c-3">Meridian is a personal record, not a medical device. It does not suggest doses or say what a medicine did.</p>

      <DoseDrawer medicines={model.medicines} today={model.day.date} canSave={false} onSave={() => {}} onRemove={() => {}} />
      <MedDrawer healthNames={[{ name: "Levothyroxine 50 mcg", words: "83 doses, 1 Sep to 30 Nov", takenBy: "Levothyroxine" }, { name: "Vitamin D3", words: "81 doses, 1 Sep to 30 Nov", takenBy: "Vitamin D" }, { name: "Cetirizine 10 mg", words: "11 doses, 3 Sep to 21 Nov", takenBy: null }]} canSave={false} onSave={() => {}} onArchive={() => {}} />
    </div>
  );
}
