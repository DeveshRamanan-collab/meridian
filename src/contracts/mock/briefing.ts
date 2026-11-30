/**
 * The mock's weekly briefings: the shared builder in src/evidence/briefing.ts, read through the
 * mock's evidence, plus one insight only the mock can know (the planted resting heart rate
 * chapter). The "fable" variant rewords the same items and reports one removed sentence.
 */
import type { Briefing, IsoWeek } from "../types";
import { buildBriefing as build, FABLE_MODEL, type BriefingSource, type HeldUp } from "../../evidence/briefing";
import type { SnapView } from "./data";
import type { Evidence } from "./facts";

export { FABLE_MODEL };

export function buildBriefing(ev: Evidence, week: IsoWeek, snap: SnapView, baselineDays: number, createdAt: number, variant: "deterministic" | "fable"): { briefing: Briefing; factCount: number } {
  const t = ev.fullTable(snap);
  const src: BriefingSource = {
    weekFacts: (w) => ev.weekFacts(w, snap),
    dayFacts: (d) => ev.dayFacts(d, snap),
    weekMonday: (w) => ev.weekMonday(w),
    dayValue: (column, day) => (day >= t.d0 && day <= t.d1 ? (t.cols[column]?.[day - t.d0] ?? NaN) : NaN),
    firstDay: t.d0,
  };
  return build(src, week, {
    snapshot: snap.id,
    baselineDays,
    createdAt,
    variant,
    extraHeldUp: (f, monday): HeldUp[] => {
      const rhr = f("hr.resting.week.median");
      const rhrBase = f("hr.resting.week.baseline");
      if (!rhr || !rhrBase || monday < ev.data.world.days.rhrChange + 14) return [];
      return [
        {
          insightId: "ins:rhr-chapter",
          status: rhr.direction === "up" ? "weakened" : "replicated",
          body: `Resting heart rate held at ${rhr.value} bpm [${rhr.id}], in line with your usual ${rhrBase.value} bpm [${rhrBase.id}] since the lower chapter began.`,
          ids: [rhr.id, rhrBase.id],
        },
      ];
    },
  });
}
