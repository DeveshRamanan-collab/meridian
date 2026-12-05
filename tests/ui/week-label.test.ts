import { describe, expect, it } from "vitest";
import type { IsoWeek } from "@/contracts";
import { formatWeek } from "@/ui/format";

const wk = (s: string) => s as IsoWeek;

describe("a week's label", () => {
  it("names the week and, when asked, its dates", () => {
    expect(formatWeek(wk("2026-W48"))).toBe("Week 48");
    expect(formatWeek(wk("2026-W48"), { dates: true })).toBe("Week 48 · 23–29 Nov");
    expect(formatWeek(wk("2026-W49"), { dates: true })).toBe("Week 49 · 30 Nov–6 Dec");
    expect(formatWeek(wk("2026-W48"), { dates: true, year: true })).toBe("Week 48, 2026 · 23–29 Nov");
  });

  it("says the year of a week from another year than the newest week's", () => {
    const newest = wk("2026-W48");
    expect(formatWeek(wk("2025-W40"), { dates: true, beside: newest })).toBe("Week 40, 2025 · 29 Sep–5 Oct");
    expect(formatWeek(wk("2025-W40"), { beside: newest })).toBe("Week 40, 2025");
  });

  it("leaves the year off a week of the newest week's own year", () => {
    const newest = wk("2026-W48");
    expect(formatWeek(newest, { dates: true, beside: newest })).toBe("Week 48 · 23–29 Nov");
    expect(formatWeek(wk("2026-W02"), { dates: true, beside: newest })).toBe("Week 2 · 5–11 Jan");
  });

  it("goes by the week's own year where a week crosses the new year", () => {
    // Week 1 of 2026 starts on Monday 29 December 2025 and is a week of 2026.
    expect(formatWeek(wk("2026-W01"), { dates: true, beside: wk("2026-W48") })).toBe("Week 1 · 29 Dec–4 Jan");
    expect(formatWeek(wk("2026-W01"), { dates: true, beside: wk("2027-W03") })).toBe("Week 1, 2026 · 29 Dec–4 Jan");
  });

  it("writes no year before the vault has named its newest week, and lets an explicit choice win", () => {
    expect(formatWeek(wk("2025-W40"), { dates: true, beside: undefined })).toBe("Week 40 · 29 Sep–5 Oct");
    expect(formatWeek(wk("2025-W40"), { dates: true, year: false, beside: wk("2026-W48") })).toBe("Week 40 · 29 Sep–5 Oct");
    expect(formatWeek(wk("2026-W40"), { year: true, beside: wk("2026-W48") })).toBe("Week 40, 2026");
  });
});
