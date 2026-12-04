/**
 * The Log (PLAN.md 7 and 23): a form for writing something down, and the journal of what has
 * been written, under the day each entry is about.
 *
 * Everything here is the person's own record. Nothing is worked out from it on this screen:
 * the daily columns and the facts built from the log come from the core, and show on the
 * Timeline's Logs lens and in the Week.
 */
import { useEffect, useRef } from "preact/hooks";
import type { LogEntry } from "@/contracts";
import { formatWeek } from "@/ui/format";
import { Button, Chip, EmptyState, Segmented, Skeleton } from "@/ui/kit";
import { dayStartUtc, isoDate, localDayOf } from "@/util/tz";
import { core, useResource } from "../../core";
import { NO_WEEK, displayZone, week, weekRange } from "../../selection";
import { Composer } from "./Composer";
import { Journal, Withdrawn } from "./Journal";
import { openQuickLog } from "./QuickLog";
import { FILTERS, RECENT_DAYS, filterCounts, filterEntries, journalDays, recentRange } from "./log-rules";
import { draft, journalFilter, journalSpan, logClock } from "./log-state";
import "./log.css";

/** How far back names for the form's suggestions are looked for. */
const NAMES_DAYS = 120;

export function Log() {
  const c = core.value;
  const zone = displayZone.value;
  const w = week.value;
  const now = logClock.now();
  const weekKnown = w !== NO_WEEK;
  const span = journalSpan.value === "week" && weekKnown ? "week" : "recent";
  const filter = journalFilter.value;
  const range = span === "week" ? weekRange(w, zone) : recentRange(now, zone);
  const today = localDayOf(zone, now);

  const listed = useResource<LogEntry[]>(c ? `logs:${range.start}:${range.end}` : null, () => c!.logs.list({ range }));
  const names = useResource<LogEntry[]>(c ? `lognames:${today}` : null, () => c!.logs.list({ range: { start: dayStartUtc(zone, today - NAMES_DAYS), end: dayStartUtc(zone, today + 1) }, kinds: ["symptom", "tag"] }));

  // "Change" on a row fills the form: bring the form into view and put the keyboard in it.
  const formHost = useRef<HTMLDivElement>(null);
  const editing = draft.value.editing;
  useEffect(() => {
    if (!editing || !formHost.current) return;
    formHost.current.scrollIntoView({ block: "nearest" });
    formHost.current.querySelector<HTMLElement>("input, textarea, [role=radio][tabindex='0']")?.focus({ preventScroll: true });
  }, [editing]);

  const all = listed.data ?? [];
  const counts = filterCounts(all);
  const days = journalDays(filterEntries(all, filter), zone);
  const weekLabel = weekKnown ? formatWeek(w) : "Week";
  const where = span === "week" ? weekLabel.toLowerCase() : `the last ${RECENT_DAYS} days`;
  const chosen = FILTERS.find((f) => f.id === filter)!;

  return (
    <div class="lg">
      <header class="lg-hero">
        <div>
          <p class="eyebrow">Log</p>
          <h1 class="lg-title">Your own record</h1>
          <p class="t-13 c-2 prose">Check-ins, symptoms, tags, meals, sessions and notes, written down by you. Each entry keeps the time it is about and the time you wrote it.</p>
        </div>
        <Button icon="plus" keys="N" onClick={openQuickLog}>
          Quick check-in
        </Button>
      </header>

      <div class="lg-body">
        <div class="lg-form" ref={formHost}>
          <Composer known={names.data ?? all} listed={listed.data ? range : null} />
        </div>

        <section class="lg-journal" aria-label="Journal">
          <header class="lg-journal-head">
            <div>
              <p class="eyebrow">Journal</p>
              <h2 class="t-20 w-600">
                <span role="status">{listed.data ? `${all.length} ${all.length === 1 ? "entry" : "entries"} in ${where}` : `Entries in ${where}`}</span>
              </h2>
            </div>
            <Segmented<"recent" | "week">
              label="Which days to list"
              size="sm"
              value={span}
              onChange={(v) => (journalSpan.value = v)}
              options={[
                { value: "recent", label: "Recent", tip: `The last ${RECENT_DAYS} days, up to today` },
                ...(weekKnown ? [{ value: "week" as const, label: weekLabel, tip: "The week in the top bar" }] : []),
              ]}
            />
          </header>

          {all.length ? (
            <div class="lg-filters" role="group" aria-label="Kinds of entry to list">
              {FILTERS.filter((f) => f.id === "all" || counts[f.id] > 0 || f.id === filter).map((f) => (
                <Chip key={f.id} dot={false} selected={f.id === filter} onClick={() => (journalFilter.value = f.id)}>
                  {f.label} <span class="num c-3">{counts[f.id]}</span>
                </Chip>
              ))}
            </div>
          ) : null}

          <Withdrawn zone={zone} />

          {listed.error ? (
            <EmptyState title="The journal could not be read" icon="warning">
              {listed.error.message}
            </EmptyState>
          ) : !listed.data ? (
            <Skeleton shape="text" lines={6} label="Loading the journal" />
          ) : days.length ? (
            <Journal days={days} zone={zone} today={isoDate(today)} />
          ) : all.length ? (
            <EmptyState title={`No ${chosen.label.toLowerCase()} in ${where}`} compact>
              Other kinds of entry are listed under “Everything”.
            </EmptyState>
          ) : (
            <EmptyState title={`Nothing written down in ${where}`} icon="log">
              An entry you save in the form appears here, under the day it is about.
            </EmptyState>
          )}
        </section>
      </div>
    </div>
  );
}
