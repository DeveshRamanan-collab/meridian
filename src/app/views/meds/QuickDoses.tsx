/**
 * The scheduled doses that can be logged at this moment, inside the quick check-in (N from any
 * screen): one press each. Nothing is drawn when no scheduled dose is open, so the panel is
 * unchanged for a vault with no medicines.
 *
 * The button says which time it records: "Taken now" while the scheduled time is near, and
 * "Taken at 8:00 am" once it is well past (the same rule as the Medications screen).
 */
import type { IsoDate } from "@/contracts";
import type { DoseDays, Medication } from "@/contracts/medications";
import { Button, Icon } from "@/ui/kit";
import { useState } from "preact/hooks";
import { isoDate, localDayOf } from "@/util/tz";
import { core, useResource } from "../../core";
import { displayZone, viewSnapshot } from "../../selection";
import { logClock } from "../log/log-state";
import { quickSlot } from "./meds-actions";
import { openDoses } from "./meds-rules";
import { busyRow, dayProblem, doseForm } from "./meds-state";
import "./meds.css";

/** How many open doses the panel lists before it points at the Medications screen. */
const SHOWN = 3;

export function QuickDoses(props: { onOpenScreen(): void }) {
  const c = core.value;
  const zone = displayZone.value;
  const snapshot = viewSnapshot.value;
  const now = logClock.now();
  const today = isoDate(localDayOf(zone, now)) as IsoDate;
  // The same keys and questions as the Medications screen, so the two share one answer.
  const listed = useResource<Medication[]>(c ? `meds:list:${snapshot}` : null, () => c!.medications.list({ includeArchived: true }));
  const day = useResource<DoseDays>(c ? `meds:day:${snapshot}:${zone}:${today}:${Math.floor(now / 300)}` : null, () => c!.medications.days({ from: today, to: today }));
  const dayOf = day.data?.days.find((d) => d.date === today);
  const medicines = listed.data;
  // What was logged from this panel since it opened, said back in words: the row itself leaves the list.
  const [logged, setLogged] = useState<string[]>([]);
  if (!medicines || !dayOf) return null;
  const rows = openDoses({ date: today, day: dayOf, doses: [], medicines, now, zone });
  if (!rows.length && !logged.length) return null;
  const busy = busyRow.value;
  const problem = dayProblem.value;
  const more = rows.length - SHOWN;

  const take = async (row: (typeof rows)[number]) => {
    await quickSlot(row, "taken", medicines);
    // Another dose of it is already logged close by: the form on the Medications screen asks before a second is written.
    if (doseForm.peek()) props.onOpenScreen();
    else if (!dayProblem.peek()) setLogged((was) => [...was, `${row.name}, taken ${row.take === "now" ? "now" : `at ${row.time}`}`]);
  };

  return (
    <section class="md-quick" aria-label="Doses open now">
      <p class="eyebrow">
        <Icon name="pill" size={16} /> {rows.length ? "Doses open now" : "Doses"}
      </p>
      {logged.map((words) => (
        <p key={words} class="t-12 c-2 md-quick-done">
          <Icon name="check" size={16} /> Logged: {words}
        </p>
      ))}
      <ul>
        {rows.slice(0, SHOWN).map((r) => (
          <li key={r.key}>
            <span class="t-12 c-2 num">{r.time}</span>
            <span class="t-13 w-500 truncate">{r.name}</span>
            <Button size="sm" icon="check" disabled={busy !== null} onClick={() => void take(r)}>
              {r.take === "now" ? "Taken now" : `Taken at ${r.time}`}
            </Button>
          </li>
        ))}
      </ul>
      {more > 0 ? (
        <p class="t-12 c-3">
          {more === 1 ? "1 more is" : `${more} more are`} on the Medications screen.
        </p>
      ) : null}
      {problem ? (
        <p class="t-12 md-quick-problem" role="alert">
          {problem} Nothing was recorded.
        </p>
      ) : null}
    </section>
  );
}
