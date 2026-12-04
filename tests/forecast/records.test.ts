/**
 * Forecast records and their calibration (PLAN.md 19.9, A88): a record is written once and never
 * changed, and a later snapshot scores the shown forecasts it holds against what was recorded.
 */
import { describe, expect, it } from "vitest";
import type { ForecastRecord } from "@/contracts/forecast";
import type { RollingDay } from "@/engine/stats/rolling";
import { FORECAST_OUTCOMES } from "@/forecast/model";
import { calibrate, ForecastRecordStore, RECORDS_DIR } from "@/forecast/records";
import { MemoryFs } from "@/store/fs";
import { isoDate, parseIsoDate } from "@/util/tz";

const ASLEEP = FORECAST_OUTCOMES.find((o) => o.id === "sleep.asleep")!;
const D0 = parseIsoDate("2027-01-04");

function record(id: string, madeAt: number, points: Partial<ForecastRecord["points"][number]>[]): ForecastRecord {
  return {
    id,
    snapshot: `s_${id}`,
    madeAt,
    version: "night-forecast-1",
    zone: "Australia/Sydney",
    through: isoDate(D0 - 1),
    points: points.map((p) => ({ outcome: "sleep.asleep", date: isoDate(D0), horizonDays: 1, shown: true, estimate: 420, low: 400, high: 440, baseline: 430, ...p })),
  };
}

describe("the record store", () => {
  it("writes a record once and refuses to rewrite it", async () => {
    const fs = new MemoryFs();
    const store = new ForecastRecordStore(fs);
    const r = record("fc-a", 100, [{}]);
    await store.write(r);
    expect(await store.get("fc-a")).toEqual(r);
    await expect(store.write({ ...r, points: [] })).rejects.toThrow(/never rewritten/);
    expect(await store.get("fc-a")).toEqual(r);
  });

  it("lists every readable record newest first, skipping files that are not records", async () => {
    const fs = new MemoryFs();
    const store = new ForecastRecordStore(fs);
    expect(await store.list()).toEqual([]);
    await store.write(record("fc-old", 100, []));
    await store.write(record("fc-new", 300, []));
    await store.write(record("fc-mid", 200, []));
    await fs.writeFile(`${RECORDS_DIR}/notes.txt`, new TextEncoder().encode("hello"));
    await fs.writeFile(`${RECORDS_DIR}/fc-broken.json`, new TextEncoder().encode("{not json"));
    expect((await store.list()).map((r) => r.id)).toEqual(["fc-new", "fc-mid", "fc-old"]);
  });

  it("refuses an id that is not a record's, so a path cannot leave its folder", async () => {
    const store = new ForecastRecordStore(new MemoryFs());
    await expect(store.write(record("../x", 1, []))).rejects.toMatchObject({ code: "not_found" });
    await expect(store.get("fc-../../x")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("calibration", () => {
  // what was recorded: 420 every day, except 470 on the third day
  const s = (day: number) => (day >= D0 && day < D0 + 10 ? (day === D0 + 2 ? 470 : 420) : NaN);

  it("scores shown forecasts whose day is recorded, by horizon, against the weekday median's error", () => {
    const r = record("fc-1", 100, [
      { date: isoDate(D0), horizonDays: 1, estimate: 425, low: 400, high: 440, baseline: 440 },
      { date: isoDate(D0 + 2), horizonDays: 1, estimate: 425, low: 400, high: 440, baseline: 440 },
      { date: isoDate(D0 + 7), horizonDays: 7, estimate: 410, low: 380, high: 450, baseline: 400 },
      // hidden: kept in the record but never scored
      { date: isoDate(D0 + 1), horizonDays: 1, shown: false, estimate: 999, low: 998, high: 999, baseline: 420 },
      // another outcome
      { outcome: "sleep.onset", date: isoDate(D0), horizonDays: 1, estimate: 1400, low: 1380, high: 1420, baseline: 1400 },
    ]);
    const c = calibrate(ASLEEP, [r], s, D0 + 9, []);
    expect(c.live).toMatchObject({ recorded: 3, scored: 3, inside: 2, coverage: 0.667 });
    // errors: 5, 45, 10 against the median's 20, 30, 20
    expect(c.live.mae).toBe(20);
    expect(c.live.baselineMae).toBe(23.33);
    expect(c.live.byHorizon).toEqual([
      { horizonDays: 1, scored: 2, inside: 1, coverage: 0.5, mae: 25, baselineMae: 25 },
      { horizonDays: 7, scored: 1, inside: 1, coverage: 1, mae: 10, baselineMae: 20 },
    ]);
    expect(c.backtest.scored).toBe(0);
    expect(c.text).toBe("Time asleep: of 3 shown forecasts made at an import and recorded since, 2 (67%) fell inside their 80% range, against the 80% advertised. They were off by 20 min on average, against 23 min for the weekday median on the same days.");
  });

  it("does not score a day after the snapshot's last day, nor a day it has no value for", () => {
    const r = record("fc-1", 100, [{ date: isoDate(D0 + 9), horizonDays: 7 }, { date: isoDate(D0 + 20), horizonDays: 14 }]);
    const c = calibrate(ASLEEP, [r], s, D0 + 8, []);
    expect(c.live).toMatchObject({ recorded: 2, scored: 0, coverage: null, mae: null });
    expect(c.text).toBe("Time asleep: 2 shown forecasts were recorded at imports; none of their days have been recorded since.");
  });

  it("says when no shown forecast has been recorded, and adds the backtest's last 8 weeks", () => {
    const days: RollingDay[] = [0, 1, 2, 3].map((k) => ({ day: D0 + k, model: 420, base: 430, low: 410, high: 430, actual: s(D0 + k) }));
    // a day without a range yet is not scored
    days.push({ day: D0 + 4, model: 420, base: 430, low: NaN, high: NaN, actual: 420 });
    const c = calibrate(ASLEEP, [record("fc-h", 1, [{ shown: false }])], s, D0 + 9, days);
    expect(c.live.recorded).toBe(0);
    expect(c.backtest).toMatchObject({ scored: 4, inside: 3, coverage: 0.75 });
    expect(c.text).toBe("Time asleep: no shown forecast has been recorded at an import yet. In the last 8 weeks' backtest the next-night 80% ranges held on 3 of 4 days (75%).");
  });
});
