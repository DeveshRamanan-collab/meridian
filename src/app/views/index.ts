/**
 * Which component draws each destination. A destination without an entry shows the honest
 * "not built yet" card (`Soon`). Screens register here as they are finished.
 */
import type { ComponentType } from "preact";
import type { RouteId } from "../routes";
import { Body } from "./body/Body";
import { Evidence } from "./evidence/Evidence";
import { Experiments } from "./experiments/Experiments";
import { Log } from "./log/Log";
import { Meds } from "./meds/Meds";
import { Prefs } from "./prefs/Prefs";
import { Timeline } from "./timeline/Timeline";
import { Week } from "./week/Week";
import { WhatIf } from "./whatif/WhatIf";

export const views: Partial<Record<RouteId, ComponentType>> = {
  week: Week,
  body: Body,
  timeline: Timeline,
  whatif: WhatIf,
  experiments: Experiments,
  evidence: Evidence,
  log: Log,
  meds: Meds,
  prefs: Prefs,
};
