/**
 * sleep_opportunity (PLAN.md 19.13 and 21.3, A13): planned time in bed, recorded time in bed,
 * recorded sleep and unaccounted time, night by night, kept as separate quantities.
 *
 * Planned time is exact arithmetic on the planned window in real minutes (the planner's sleep
 * opportunity). Recorded time is what the night's records say (main and split sleep by wake date,
 * as in the day table): time in bed as derive measures it (NOTES D3), split into asleep (every
 * asleep stage, a device estimate), awake (recorded awake) and time with no asleep or awake record.
 * Within the planned window, planned time that no asleep or awake record covers is unaccounted:
 * a gap is never filled with an assumption, and a night with nothing recorded is all unaccounted.
 * The split inside and outside the plan needs the night's intervals (`sleepSessions` in the
 * context); without them the night's totals come from the day table and the split is null.
 */
import type { PlannedNight, SleepOpportunityNight, SleepOpportunityResult } from "../../contracts/engine";
import type { IsoDate } from "../../contracts/types";
import { isoDate } from "../../util/tz";
import { checkParams, dayOf, engineError, optDay, rd, type EngineData, type Params } from "../data";
import { duration, plural } from "../format";
import { intersectSpans, nightLayers, nightSessions, plannedSpan, spanSeconds, type Span } from "../nights";
import type { MethodDef } from "./common";

const DEFAULT_NIGHTS = 28;
const MAX_NIGHTS = 366;

interface Planned {
  day: number;
  bedtime: number;
  wake: number;
  span: Span;
  minutes: number;
}

function readPlanned(p: Params, zone: string): Map<number, Planned> {
  const out = new Map<number, Planned>();
  const v = p.planned;
  if (v === undefined) return out;
  if (!Array.isArray(v)) throw engineError("invalid_query", "Parameter planned must be a list of nights, each { date, bedtime, wake }.");
  if (v.length > MAX_NIGHTS) throw engineError("invalid_query", `Parameter planned can hold at most ${MAX_NIGHTS} nights.`);
  v.forEach((x: unknown, i) => {
    const key = `planned[${i}]`;
    if (!x || typeof x !== "object" || Array.isArray(x)) throw engineError("invalid_query", `${key} must be an object { date, bedtime, wake }.`);
    const o = x as Partial<PlannedNight>;
    const day = dayOf(o.date, `${key}.date`);
    const bedtime = o.bedtime;
    const wake = o.wake;
    if (typeof bedtime !== "number" || !Number.isInteger(bedtime) || bedtime < 0 || bedtime >= 2880) throw engineError("invalid_query", `${key}.bedtime must be whole minutes from midnight at the start of the evening, 0 to 2879.`);
    if (typeof wake !== "number" || !Number.isInteger(wake) || wake < 0 || wake >= 1440) throw engineError("invalid_query", `${key}.wake must be whole minutes from midnight on the wake day, 0 to 1439.`);
    if (out.has(day)) throw engineError("invalid_query", `Two planned nights end on ${isoDate(day)}.`);
    const span = plannedSpan(zone, isoDate(day), bedtime, wake);
    const minutes = (span[1] - span[0]) / 60;
    if (!(minutes > 0) || minutes > 1440) throw engineError("invalid_query", `${key} must end after it starts and last at most 24 hours.`);
    out.set(day, { day, bedtime, wake, span, minutes });
  });
  return out;
}

function windowOf(d: EngineData, p: Params, planned: Map<number, Planned>): [number, number] {
  const days = [...planned.keys()];
  const from = optDay(p, "from");
  const to = optDay(p, "to");
  const b = to ?? (days.length ? Math.max(...days) : d.lastDay);
  const a = from ?? (days.length ? Math.min(...days) : b - DEFAULT_NIGHTS + 1);
  if (a > b) throw engineError("invalid_query", `The window is empty: from ${isoDate(a)} is after to ${isoDate(b)}.`);
  if (b < d.firstDay) throw engineError("not_found", `No data on or before ${isoDate(b)}; the data start on ${isoDate(d.firstDay)}.`);
  const start = Math.max(a, d.firstDay);
  if (b - start + 1 > MAX_NIGHTS) throw engineError("invalid_query", `The window holds ${b - start + 1} nights; sleep-opportunity accounting covers at most ${MAX_NIGHTS}.`);
  return [start, b];
}

const RULE =
  "Planned time is the planned in-bed window in real minutes, so a night across a daylight-saving change counts its true length. " +
  "A night's records are its main and split sleep by wake date, as in the day table; naps are separate. " +
  "Time in bed is the records' span joined with any in-bed records. Within it, asleep is every asleep stage (an estimate from the device), awake is time recorded awake, and the rest has no asleep or awake record. " +
  "Within the planned window, unaccounted time is planned time that no asleep or awake record covers. It is never counted as sleep, and a planned night with nothing recorded is unaccounted in full.";

export const sleepOpportunity: MethodDef<SleepOpportunityResult> = {
  version: "sleep-opportunity@1",
  run(d: EngineData, raw: unknown, step) {
    const p = checkParams("sleep_opportunity", raw, ["planned", "from", "to"]);
    step("Reading the planned and recorded nights");
    const planned = readPlanned(p, d.zone);
    const [a, b] = windowOf(d, p, planned);
    const sessions = d.sessions();
    const byNight = sessions ? nightSessions(sessions) : null;
    const col = (id: string, day: number) => d.raw(id, day);

    step("Splitting each night into planned, recorded and unaccounted time");
    const nights: SleepOpportunityNight[] = [];
    for (let day = a; day <= b; day++) {
      const date = isoDate(day) as IsoDate;
      const plan = planned.get(day) ?? null;
      const night: SleepOpportunityNight = {
        date,
        status: "not_recorded",
        planned: plan ? { bedtime: plan.bedtime, wake: plan.wake, minutes: rd(plan.minutes, 1) } : null,
        recorded: null,
        withinPlan: null,
        outsidePlan: null,
      };
      if (day > d.lastDay) {
        night.status = "not_yet";
        nights.push(night);
        continue;
      }
      if (byNight) {
        const list = byNight.get(date);
        if (list?.length) {
          const L = nightLayers(list);
          const asleep = spanSeconds(L.asleep) / 60;
          const awake = spanSeconds(L.awake) / 60;
          const inBed = L.inBedMin;
          night.status = "recorded";
          night.recorded = {
            onset: L.main.onsetClock === null ? null : rd(L.main.onsetClock, 1),
            wake: L.main.wakeClock === null ? null : rd(L.main.wakeClock, 1),
            inBedMin: rd(inBed, 1),
            asleepMin: rd(asleep, 1),
            awakeMin: rd(awake, 1),
            gapMin: rd(rd(inBed, 1) - rd(asleep, 1) - rd(awake, 1), 1),
          };
          if (plan) {
            const inA = rd(spanSeconds(intersectSpans(L.asleep, [plan.span])) / 60, 1);
            const inW = rd(spanSeconds(intersectSpans(L.awake, [plan.span])) / 60, 1);
            night.withinPlan = { asleepMin: inA, awakeMin: inW, unaccountedMin: rd(rd(plan.minutes, 1) - inA - inW, 1) };
            night.outsidePlan = { asleepMin: rd(rd(asleep, 1) - inA, 1), awakeMin: rd(rd(awake, 1) - inW, 1) };
          }
        } else if (plan) {
          night.withinPlan = { asleepMin: 0, awakeMin: 0, unaccountedMin: rd(plan.minutes, 1) };
        }
      } else {
        const inBed = col("sleep.inbed", day);
        if (Number.isFinite(inBed)) {
          const asleep = Number.isFinite(col("sleep.asleep", day)) ? col("sleep.asleep", day) : 0;
          const awake = Number.isFinite(col("sleep.awake", day)) ? col("sleep.awake", day) : 0;
          const onset = col("sleep.onset", day);
          const wake = col("sleep.wake", day);
          night.status = "recorded";
          night.recorded = {
            onset: Number.isFinite(onset) ? rd(onset, 1) : null,
            wake: Number.isFinite(wake) ? rd(wake, 1) : null,
            inBedMin: rd(inBed, 1),
            asleepMin: rd(asleep, 1),
            awakeMin: rd(awake, 1),
            gapMin: rd(Math.max(0, rd(inBed, 1) - rd(asleep, 1) - rd(awake, 1)), 1),
          };
        }
      }
      nights.push(night);
    }

    step("Adding up the nights");
    const sum = (f: (n: SleepOpportunityNight) => number | undefined) => rd(nights.reduce((s, n) => s + (f(n) ?? 0), 0), 1);
    const rec = nights.filter((n) => n.recorded);
    const within = nights.filter((n) => n.withinPlan);
    const outside = nights.filter((n) => n.outsidePlan);
    const totals: SleepOpportunityResult["totals"] = {
      nights: nights.length,
      plannedNights: nights.filter((n) => n.planned).length,
      plannedMin: sum((n) => n.planned?.minutes),
      recordedNights: rec.length,
      notRecordedNights: nights.filter((n) => n.status === "not_recorded").length,
      notYetNights: nights.filter((n) => n.status === "not_yet").length,
      inBedMin: sum((n) => n.recorded?.inBedMin),
      asleepMin: sum((n) => n.recorded?.asleepMin),
      awakeMin: sum((n) => n.recorded?.awakeMin),
      gapMin: sum((n) => n.recorded?.gapMin),
      withinPlan: within.length
        ? {
            nights: within.length,
            plannedMin: rd(within.reduce((s, n) => s + n.planned!.minutes, 0), 1),
            asleepMin: sum((n) => n.withinPlan?.asleepMin),
            awakeMin: sum((n) => n.withinPlan?.awakeMin),
            unaccountedMin: sum((n) => n.withinPlan?.unaccountedMin),
          }
        : null,
      outsidePlan: outside.length ? { asleepMin: sum((n) => n.outsidePlan?.asleepMin), awakeMin: sum((n) => n.outsidePlan?.awakeMin) } : null,
    };
    const result: SleepOpportunityResult = {
      from: isoDate(a),
      to: isoDate(b),
      nights,
      totals,
      maturity: { planned: "exact_arithmetic", recorded: "device_estimate" },
      rule: RULE,
    };
    return { result, summary: summaryOf(result, !!byNight), days: nights.filter((n) => n.planned || n.recorded).length };
  },
};

function summaryOf(r: SleepOpportunityResult, split: boolean): string {
  const t = r.totals;
  const span = `${plural(t.nights, "night")} from ${r.from} to ${r.to}`;
  const missing = t.notRecordedNights ? ` ${plural(t.notRecordedNights, "night")} had nothing recorded.` : "";
  if (t.plannedNights === 0) {
    if (t.recordedNights === 0) return `Nothing was recorded on the ${span}, and no planned nights were given.`;
    return (
      `Over the ${span}, your records show ${duration(t.inBedMin)} in bed on ${plural(t.recordedNights, "night")}: ${duration(t.asleepMin)} asleep (an estimate), ` +
      `${duration(t.awakeMin)} awake and ${duration(t.gapMin)} with no asleep or awake record. No planned nights were given, so there is no planned time to compare.${missing}`
    );
  }
  const w = t.withinPlan;
  const lead = `You planned ${duration(t.plannedMin)} in bed over ${plural(t.plannedNights, "night")} from ${r.from} to ${r.to}.`;
  if (!w) {
    if (t.notYetNights === t.plannedNights) return `${lead} None of those nights has come yet, so there is nothing recorded to compare.`;
    if (!split) return `${lead} Your records show ${duration(t.inBedMin)} in bed and ${duration(t.asleepMin)} asleep (an estimate); the night records needed to split the planned time were not available.${missing}`;
    return `${lead} Nothing recorded falls on those nights yet.${missing}`;
  }
  const later = t.notYetNights ? ` ${plural(t.notYetNights, "planned night")} ${t.notYetNights === 1 ? "has" : "have"} not come yet.` : "";
  return (
    `${lead} In the ${duration(w.plannedMin)} planned on ${plural(w.nights, "night")} that have come, your records show ${duration(w.asleepMin)} asleep (an estimate) and ${duration(w.awakeMin)} awake; ` +
    `${duration(w.unaccountedMin)} has no record and is left unaccounted, not counted as sleep.${missing}${later}`
  );
}
