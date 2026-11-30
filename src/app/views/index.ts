/**
 * Which component draws each destination. A destination without an entry shows the honest
 * "not built yet" card (`Soon`). Screens register here as they are finished.
 */
import type { ComponentType } from "preact";
import type { RouteId } from "../routes";

export const views: Partial<Record<RouteId, ComponentType>> = {};
