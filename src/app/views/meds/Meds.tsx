/**
 * Medications: what was taken, as it was recorded. Doses are logged here by hand: one press on
 * a scheduled time, or the form for any other moment.
 *
 * The screen keeps a record and says nothing about what to take. A scheduled dose that
 * nothing was logged for is "not logged": the app does not know it was missed. There are no
 * streaks, scores or reminders to do better here, and the doses stay out of the insights, the
 * trials and What if?.
 *
 * Apple Health's export carries no medication log today, so nothing on the screen speaks of
 * Apple Health while the vault holds no dose from it. Should an export ever carry doses, a dose
 * with a record there gets a quiet mark and the names it found get a card (NOTES U73).
 *
 * Every count on this screen is the core's (`contracts/medications.ts`). A medicine's name and
 * strength are the person's own words, or text from an export. They are text nodes.
 */
import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { IsoDate } from "@/contracts";
import type { Dose, DoseDays, HealthMedication, Medication } from "@/contracts/medications";
import { Button, EmptyState, Icon, IconButton, Segmented, Skeleton } from "@/ui/kit";
import { isoDate, localDayOf, parseIsoDate } from "@/util/tz";
import { core, useResource } from "../../core";
import { displayZone, viewSnapshot } from "../../selection";
import { logClock } from "../log/log-state";
import { DoseDrawer, MedDrawer } from "./Forms";
import { archiveMed, linkHealthName, quickAsNeeded, quickSlot, removeDose, saveDose, saveMed, unarchiveMed } from "./meds-actions";
import { dayModel, dayRange, doseFormOf, healthModel, historyModel, historyRange, medFormOf, medLine, newDoseForm, newMedForm } from "./meds-rules";
import { busyRow, dayInView, dayProblem, doseForm, historyWeeks, medForm } from "./meds-state";
import type { DayModel, DayRow, HealthModel, HistoryModel, MedLine, SlotStatus } from "./model";
import "./meds.css";

/** The quiet mark on a dose that has a record in Apple Health. A dose logged here, which is every dose while exports carry no medication log, has no mark. */
function HealthMark(props: { both: boolean }) {
  return (
    <span class="md-source t-12" data-source={props.both ? "both" : "health"}>
      <span class="md-source-icons" aria-hidden="true">
        <Icon name="heart" size={16} />
      </span>
      {props.both ? "Also in Apple Health · counted once" : "From Apple Health"}
    </span>
  );
}

/** The mark for one scheduled dose: filled when taken, struck through when skipped, a broken ring when nothing was logged, a faint ring when it is still to come. */
export function Pip(props: { status: SlotStatus }) {
  return <i class="md-pip" data-status={props.status} aria-hidden="true" />;
}

interface RowDo {
  take(row: DayRow): void;
  skip(row: DayRow): void;
  other(row: DayRow): void;
  change(row: DayRow): void;
}

function SlotRow(props: { row: DayRow; act: RowDo; busy: boolean }) {
  const r = props.row;
  const open = r.scheduled && (r.status === "not_logged" || r.status === "upcoming");
  return (
    <li class="md-slot" data-status={r.status} data-busy={props.busy ? "1" : undefined}>
      <span class="md-slot-time num t-12">{r.time}</span>
      <span class="md-slot-node" aria-hidden="true">
        {r.scheduled ? <Pip status={r.status} /> : <b class="md-extra" data-n="1" />}
      </span>
      <div class="md-slot-what">
        <span class="t-15 w-600 md-slot-name">{r.name}</span>
        <span class="t-12 c-2">
          {r.detail}
          {r.scheduled || !r.medication ? null : <span class="c-3">{r.detail ? " · " : ""}outside a schedule</span>}
        </span>
      </div>
      <div class="md-slot-state">
        {open ? (
          <>
            <span class="t-12 c-3 md-slot-words">{r.words}</span>
            {r.take ? (
              <Button size="sm" icon="check" disabled={props.busy} onClick={() => props.act.take(r)} data-tip={r.take === "now" ? "Records it as taken now" : `Records it as taken at ${r.time}, its scheduled time`}>
                Taken
              </Button>
            ) : null}
            {r.skip ? (
              <Button size="sm" variant="ghost" disabled={props.busy} onClick={() => props.act.skip(r)} data-tip="Records that you decided not to take it">
                Skipped
              </Button>
            ) : null}
            {r.take || r.skip ? <IconButton icon="more" size="sm" label={`Log ${r.name} at another time`} onClick={() => props.act.other(r)} /> : null}
          </>
        ) : (
          <>
            <span class="md-slot-done">
              <span class="t-13 w-500 md-slot-words">{r.words}</span>
              {r.source && r.source !== "app" ? <HealthMark both={r.source === "both"} /> : null}
            </span>
            {r.editable ? <IconButton icon="log" size="sm" label={`Change this dose of ${r.name}`} onClick={() => props.act.change(r)} /> : null}
          </>
        )}
      </div>
      {r.note ? <p class="md-slot-note t-12 c-2">{r.note}</p> : null}
    </li>
  );
}

function DayCard(props: { day: DayModel | null; failed: string | null; act: RowDo; onStep(by: -1 | 1): void; onToday(): void; onNeeded(m: MedLine): void }) {
  const d = props.day;
  const busy = busyRow.value;
  const problem = dayProblem.value;
  if (!d) {
    return (
      <section class="md-card md-day surface-glass" aria-label="The day">
        {props.failed ? (
          <EmptyState title="The day's doses could not be read" icon="warning" compact>
            {props.failed}
          </EmptyState>
        ) : (
          <Skeleton shape="text" lines={6} label="Loading the day's doses" />
        )}
      </section>
    );
  }
  const now = d.nowWords ? (
    <li class="md-now t-11" key="now" aria-hidden="true">
      <span>{d.nowWords}</span>
    </li>
  ) : null;
  return (
    <section class="md-card md-day surface-glass" aria-label={`${d.eyebrow}, ${d.heading}`}>
      <header class="md-card-head">
        <div>
          <p class="eyebrow">{d.eyebrow}</p>
          <h2 class="t-20 w-600">{d.heading}</h2>
          {d.stats.length ? (
            <ul class="md-stats t-13 c-2" aria-label="This day in counts">
              {d.stats.map((s) => (
                <li key={s.kind}>
                  {s.kind === "extra" ? <b class="md-extra" data-n="1" aria-hidden="true" /> : <Pip status={s.kind} />}
                  {s.words}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div class="md-day-step" role="group" aria-label="Day">
          <IconButton icon="chevronLeft" size="sm" label="The day before" onClick={() => props.onStep(-1)} />
          <Button size="sm" variant="ghost" disabled={d.isToday} onClick={props.onToday}>
            Today
          </Button>
          <IconButton icon="chevronRight" size="sm" label="The day after" disabled={d.isToday} onClick={() => props.onStep(1)} />
        </div>
      </header>

      {d.rows.length ? (
        <ol class="md-rail">
          {d.rows.map((r, i) => (
            <Fragment key={r.key}>
              {d.nowBefore === i ? now : null}
              <SlotRow row={r} act={props.act} busy={busy === r.key} />
            </Fragment>
          ))}
          {d.nowBefore === d.rows.length ? now : null}
        </ol>
      ) : (
        <EmptyState title={d.isToday ? "No doses today so far" : "No doses on this day"} compact>
          Nothing was scheduled and nothing was logged.
        </EmptyState>
      )}

      {problem ? (
        <p class="md-form-problem t-13" role="alert">
          <Icon name="warning" size={16} />
          <span>{problem} Nothing was recorded.</span>
        </p>
      ) : null}

      {d.isToday && d.asNeeded.length ? (
        <footer class="md-asneeded">
          <p class="eyebrow">As needed</p>
          <div class="md-asneeded-list">
            {d.asNeeded.map((m) => (
              <Button key={m.id} size="sm" icon="plus" disabled={busy === `needed:${m.id}`} onClick={() => props.onNeeded(m)} data-tip={`Records a dose of ${m.name} as taken now`}>
                {m.name}
              </Button>
            ))}
          </div>
        </footer>
      ) : null}
    </section>
  );
}

function HistoryCard(props: { history: HistoryModel | null; failed: string | null; weeks: "4" | "12"; inView: IsoDate; onWeeks(w: "4" | "12"): void; onDay(date: IsoDate): void }) {
  const h = props.history;
  const scroller = useRef<HTMLDivElement>(null);
  // In a narrow window the grid scrolls sideways: start at the newest days, and say so to the styles, which then put ground under the names.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const fit = () => {
      const scrolls = el.scrollWidth > el.clientWidth + 1;
      if (scrolls) el.dataset.scrolls = "1";
      else delete el.dataset.scrolls;
    };
    fit();
    el.scrollLeft = el.scrollWidth;
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(fit);
    seen.observe(el);
    return () => seen.disconnect();
  }, [h?.days.length, h?.rows.length]);
  // The grid is one stop for the Tab key: the arrow keys move between its days, as in a calendar.
  const stop = h ? (h.days.some((d) => d.date === props.inView) ? props.inView : (h.days.find((d) => d.today)?.date ?? null)) : null;
  const onKey = (e: KeyboardEvent) => {
    const cell = (e.target as HTMLElement).closest(".md-cell");
    const td = cell?.parentElement;
    const tr = td?.parentElement;
    const body = tr?.parentElement;
    if (!cell || !td || !tr || !body) return;
    let col = [...tr.children].indexOf(td);
    let row = [...body.children].indexOf(tr);
    if (e.key === "ArrowLeft") col -= 1;
    else if (e.key === "ArrowRight") col += 1;
    else if (e.key === "ArrowUp") row -= 1;
    else if (e.key === "ArrowDown") row += 1;
    else return;
    e.preventDefault();
    const next = body.children[row]?.children[col]?.querySelector<HTMLButtonElement>(".md-cell:not(:disabled)");
    next?.focus();
  };
  return (
    <section class="md-card md-history surface-glass" aria-label="History" data-dense={props.weeks === "12" ? "1" : undefined}>
      <header class="md-card-head">
        <div>
          <p class="eyebrow">History</p>
          <h2 class="t-20 w-600">{h?.heading ?? `The last ${props.weeks} weeks`}</h2>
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

      {!h ? (
        props.failed ? (
          <EmptyState title="The history could not be read" icon="warning" compact>
            {props.failed}
          </EmptyState>
        ) : (
          <Skeleton shape="text" lines={4} label="Loading the history" />
        )
      ) : h.rows.length ? (
        <>
          <div class="md-grid-scroll" ref={scroller}>
            <table class="md-grid" style={{ "--md-days": h.days.length }} onKeyDown={onKey}>
              <caption class="visually-hidden">Doses by day. The arrow keys move between days, and Return shows a day's doses.</caption>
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
                {h.rows.map((row, r) => (
                  <tr key={row.medication}>
                    <th scope="row" class="md-grid-name" data-tip={row.summary} data-stopped={row.stopped ? "1" : undefined}>
                      <span class="t-13 w-500 truncate">{row.name}</span>
                      <span class="md-grid-sub t-11 c-3 num">
                        <span class="truncate">{row.total}</span>
                        {row.stopped ? (
                          <span class="md-grid-stopped">
                            <span class="md-grid-dot">· </span>no longer taken
                          </span>
                        ) : null}
                      </span>
                    </th>
                    {row.cells.map((c, i) => (
                      <td key={c.date} data-today={c.today ? "1" : undefined} data-week={h.days[i]!.weekStart ? "1" : undefined}>
                        <button type="button" class="md-cell" aria-label={c.label} data-tip={c.label} disabled={c.future} tabIndex={r === 0 && c.date === stop ? 0 : -1} aria-pressed={c.date === props.inView} onClick={() => props.onDay(c.date)}>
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
            <li class="c-3">Press a day to see its doses.</li>
          </ul>
        </>
      ) : (
        <EmptyState title="No history yet" compact>
          Each medicine in your list gets a row here, with a mark for every dose.
        </EmptyState>
      )}
    </section>
  );
}

function MedCard(props: { med: MedLine; onChange?: () => void; onBack?: () => void }) {
  const m = props.med;
  return (
    <li class="md-med">
      <div class="md-med-what">
        <span class="t-15 w-600">{m.name}</span>
        {m.detail ? <span class="t-12 c-2">{m.detail}</span> : null}
      </div>
      {props.onChange ? <IconButton icon="log" size="sm" label={`Change ${m.name}`} onClick={props.onChange} /> : null}
      {props.onBack ? (
        <Button size="sm" variant="ghost" onClick={props.onBack}>
          Taking it again
        </Button>
      ) : null}
      <p class="t-12 c-2 md-med-line">
        <Icon name={m.asNeeded ? "plus" : "calendar"} size={16} />
        {m.schedule}
      </p>
      {m.health ? (
        <p class="t-12 c-2 md-med-line">
          <Icon name="heart" size={16} />
          {m.health}
        </p>
      ) : null}
    </li>
  );
}

function MedList(props: { medicines: Medication[]; onAdd(): void; onChange(m: Medication): void; onBack(m: Medication): void }) {
  const active = props.medicines.filter((m) => !m.archived);
  const archived = props.medicines.filter((m) => m.archived);
  return (
    <section class="md-card surface-glass" aria-label="Your medications">
      <header class="md-card-head">
        <div>
          <p class="eyebrow">Your medications</p>
          <h2 class="t-20 w-600">
            {active.length} {active.length === 1 ? "medicine" : "medicines"}
          </h2>
        </div>
        <Button size="sm" icon="plus" onClick={props.onAdd}>
          Add
        </Button>
      </header>
      {active.length ? (
        <ul class="md-meds">
          {active.map((m) => (
            <MedCard key={m.id} med={medLine(m)} onChange={() => props.onChange(m)} />
          ))}
        </ul>
      ) : (
        <p class="t-13 c-3">Nothing in the list. A medicine you add here gets its doses logged with one press.</p>
      )}
      {archived.length ? (
        <details class="md-archived">
          <summary class="t-12 c-3">{archived.length} no longer taken</summary>
          <ul class="md-meds">
            {archived.map((m) => (
              <MedCard key={m.id} med={medLine(m)} onBack={() => props.onBack(m)} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/** What an export held, shown only when it held doses at all. */
function HealthCard(props: { health: HealthModel; medicines: Medication[]; onLink(name: string, m: Medication): void; onAdd(name: string): void }) {
  const h = props.health;
  const active = props.medicines.filter((m) => !m.archived);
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
              {active.length ? (
                <label class="md-link">
                  <span class="visually-hidden">Link {u.name} to one of your medicines</span>
                  <select
                    class="md-link-select t-12"
                    value=""
                    onChange={(e) => {
                      const el = e.currentTarget as HTMLSelectElement;
                      const m = active.find((x) => x.id === el.value);
                      el.value = "";
                      if (m) props.onLink(u.name, m);
                    }}
                  >
                    <option value="">Link to…</option>
                    {active.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => props.onAdd(u.name)}>
                Add as new
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p class="t-12 c-3">A dose that is logged here and is also in Apple Health is counted once.</p>
    </section>
  );
}

/** Draws again every minute, so "now" moves down the day and a time that has passed stops saying it is to come. */
function useMinute(): number {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  return logClock.now();
}

export function Meds() {
  const c = core.value;
  const zone = displayZone.value;
  const snapshot = viewSnapshot.value;
  const now = useMinute();
  const today = isoDate(localDayOf(zone, now)) as IsoDate;
  const date = dayInView.value && dayInView.value < today ? dayInView.value : today;
  const weeks = historyWeeks.value;
  // A slot stops being "to come" as time passes: read the day again every five minutes.
  const beat = Math.floor(now / 300);

  const listed = useResource<Medication[]>(c ? `meds:list:${snapshot}` : null, () => c!.medications.list({ includeArchived: true }));
  const medicines = listed.data ?? [];
  const active = medicines.filter((m) => !m.archived);
  const dayAnswer = useResource<DoseDays>(c ? `meds:day:${snapshot}:${zone}:${date}:${date === today ? beat : 0}` : null, () => c!.medications.days({ from: date, to: date }));
  const dayDoses = useResource<Dose[]>(c ? `meds:doses:${snapshot}:${zone}:${date}` : null, () => c!.medications.doses({ range: dayRange(date, zone) }));
  const range = historyRange(today, Number(weeks));
  // One answer for each medicine, the ones no longer taken too: the totals beside a name are the core's, and a stopped medicine keeps its row while the days shown hold doses of it.
  const gridKey = medicines.map((m) => `${m.id}.${m.version}`).join(",");
  const grid = useResource<{ medication: Medication; days: DoseDays }[]>(c && listed.data ? `meds:grid:${snapshot}:${zone}:${range.from}:${range.to}:${beat}:${gridKey}` : null, () => Promise.all(medicines.map(async (m) => ({ medication: m, days: await c!.medications.days({ from: range.from, to: range.to, medication: m.id }) }))));
  const healthNames = useResource<HealthMedication[]>(c ? `meds:health:${snapshot}` : null, () => c!.medications.healthNames());

  const dayOf = dayAnswer.data?.days.find((d) => d.date === date);
  const day = listed.data && dayOf && dayDoses.data ? dayModel({ date, day: dayOf, doses: dayDoses.data, medicines, now, zone }) : null;
  const history = grid.data ? historyModel(grid.data, today, Number(weeks)) : null;
  const health = healthNames.data ? healthModel(healthNames.data) : null;
  const doses = dayDoses.data ?? [];
  const doseOf = (r: DayRow) => doses.find((d) => d.id === r.doseId);

  const dayCard = useRef<HTMLDivElement>(null);
  const showDay = (d: IsoDate) => {
    dayInView.value = d >= today ? null : d;
    dayProblem.value = null;
    dayCard.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const act: RowDo = {
    take: (r) => void quickSlot(r, "taken", medicines),
    skip: (r) => void quickSlot(r, "skipped", medicines),
    other: (r) => (doseForm.value = newDoseForm(r.medication, r.take === "now" || r.at === null ? now : r.at, zone)),
    change: (r) => {
      const dose = doseOf(r);
      const form = dose ? doseFormOf(dose, zone) : null;
      if (form) doseForm.value = form;
    },
  };

  const empty = listed.data && !medicines.length && healthNames.data && !healthNames.data.length;
  const failed = listed.error?.message ?? null;

  return (
    <div class="md">
      <header class="md-hero">
        <div>
          <p class="eyebrow">Medications</p>
          <h1 class="md-title">What you took, as it was recorded</h1>
          <p class="t-13 c-2 prose">The doses you log here, each at the time you give it. Meridian keeps the record and gives no advice about it.</p>
        </div>
        {active.length ? (
          // The form starts at the first dose that is open on the day in view, if there is one: the likeliest thing to be written down.
          <Button variant="primary" icon="plus" onClick={() => (doseForm.value = newDoseForm(day?.rows.find((r) => r.take !== null && active.some((m) => m.id === r.medication))?.medication ?? active[0]!.id, date === today ? now : dayRange(date, zone).start + 8 * 3600, zone))}>
            Log a dose
          </Button>
        ) : null}
      </header>

      {failed ? (
        <EmptyState title="Your medications could not be read" icon="warning">
          {failed}
        </EmptyState>
      ) : empty ? (
        <EmptyState
          title="No medicines yet"
          icon="pill"
          action={
            <Button variant="primary" icon="plus" onClick={() => (medForm.value = newMedForm())}>
              Add a medicine
            </Button>
          }
        >
          Add the medicines you take, with the times you take them. Each dose is then logged with one press, and the history shows every day at a glance.
        </EmptyState>
      ) : (
        <div class="md-body">
          <div class="md-main">
            <div ref={dayCard} class="md-day-host">
              <DayCard
                day={day}
                failed={dayAnswer.error?.message ?? dayDoses.error?.message ?? null}
                act={act}
                onStep={(by) => showDay(isoDate(parseIsoDate(date) + by) as IsoDate)}
                onToday={() => showDay(today)}
                onNeeded={(m) => void quickAsNeeded(m, medicines)}
              />
            </div>
            <HistoryCard history={history} failed={grid.error?.message ?? null} weeks={weeks} inView={date} onWeeks={(w) => (historyWeeks.value = w)} onDay={showDay} />
          </div>
          <aside class="md-side">
            <MedList medicines={medicines} onAdd={() => (medForm.value = newMedForm())} onChange={(m) => (medForm.value = medFormOf(m))} onBack={(m) => void unarchiveMed(m.id)} />
            {health?.names.length ? <HealthCard health={health} medicines={medicines} onLink={(name, m) => void linkHealthName(m, name)} onAdd={(name) => (medForm.value = newMedForm(name))} /> : null}
          </aside>
        </div>
      )}

      <p class="md-foot t-12 c-3">
        Meridian is a personal record, not a medical device. It does not suggest doses or say what a medicine did.
        {health && !health.names.length ? " Apple Health's export carries no medication log, so the doses here are the ones you log here." : ""}
      </p>

      <DoseDrawer medicines={active.map(medLine)} today={today} onSave={(allowNear) => void saveDose(medicines, allowNear)} onRemove={() => void removeDose()} />
      <MedDrawer names={health?.names ?? []} medicines={medicines} onSave={() => void saveMed()} onArchive={() => void archiveMed()} />
    </div>
  );
}
