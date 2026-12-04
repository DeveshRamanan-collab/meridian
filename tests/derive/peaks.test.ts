/**
 * A7 (FEATURES.md): "A planted 2-minute heart-rate spike is visible at every zoom level." Two years
 * of invented heart rate every 30 minutes, with three readings of a 2-minute spike; every level the
 * series query can serve, from 5-minute bins to weeks, and every zoom from ten years to an hour,
 * keeps the spike in its bin's maximum, and raw points still list it.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_DERIVE_SETTINGS, deriveFromScan } from "@/derive/derive";
import { chooseStep, raw, series } from "@/derive/query";
import { scanBytes } from "@/ingest/scanner";
import { exportXml, HR, utc, type RecSpec } from "../helpers/export";

const start = utc("2024-12-01T00:00:00+11:00");
const end = utc("2026-12-01T00:00:00+11:00");
const spikeAt = utc("2025-08-13T15:20:00+10:00");
const SPIKE = 178;

const records: RecSpec[] = [];
for (let t = start, i = 0; t < end; t += 1800, i++) records.push({ type: HR, unit: "count/min", start: t, value: 62 + ((i * 7) % 11) });
for (const dt of [0, 60, 120]) records.push({ type: HR, unit: "count/min", start: spikeAt + dt, value: dt === 60 ? SPIKE : SPIKE - 9 });
records.sort((a, b) => a.start - b.start);

const d = deriveFromScan(scanBytes(new TextEncoder().encode(exportXml({ exportDate: end, records }))), "s_peaks", DEFAULT_DERIVE_SETTINGS);

function binMaxAround(s: ReturnType<typeof series>, t: number): number {
  const b = s.starts ? s.starts.findLastIndex((x) => x <= t) : Math.floor((t - s.t0) / s.step);
  return s.max[b]!;
}

describe("a short peak survives every zoom level (A7)", () => {
  for (const step of [300, 3600, 86400, 604800] as const) {
    it(`keeps the spike in the maximum of its ${step / 60}-minute bin`, () => {
      const s = series(d, { metric: "hr", range: { start, end }, step });
      expect(binMaxAround(s, spikeAt + 60)).toBe(SPIKE);
      const others = Array.from(s.max).filter((v) => v === v && v !== SPIKE);
      expect(Math.max(...others)).toBeLessThan(SPIKE - 9 + 1);
    });
  }

  const spans: [string, number][] = [["ten years", 10 * 365 * 86400], ["a year", 365 * 86400], ["a month", 30 * 86400], ["a day", 86400], ["an hour", 3600]];
  for (const [name, span] of spans) {
    it(`shows it when zoomed to ${name} around it`, () => {
      const range = { start: spikeAt - span / 2, end: spikeAt + span / 2 };
      const s = series(d, { metric: "hr", range, targetBins: 600 });
      expect(s.step).toBe(chooseStep(span, 600, false));
      expect(binMaxAround(s, spikeAt + 60)).toBe(SPIKE);
    });
  }

  it("lists every reading of the spike as a raw point", () => {
    const r = raw(d, { metric: "hr", range: { start: spikeAt - 600, end: spikeAt + 600 } });
    expect(Array.from(r.v).filter((v) => v >= SPIKE - 9)).toEqual([SPIKE - 9, SPIKE, SPIKE - 9]);
  });
});
