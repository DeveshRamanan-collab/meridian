/**
 * Body, the trends under the body, in a browser, on the `app` preview (the mock core's invented
 * data, with the real trend code): a chart for each measure of the whole body and of a region,
 * a clear trend carried on as a dotted line inside its band, an unclear one carried on flat,
 * the three spans, a past week's later days, measures folded away, days too few for a line,
 * hiding the section, the keyboard, phone width and an empty vault.
 *
 *   npm run e2e -- tests/e2e/body-trends
 */
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchBrowser } from "../harness";
import type { Browser, Page } from "../harness/types";
// @ts-expect-error: a plain JavaScript build helper shared with the screenshot script, without types.
import { buildPreview } from "../ui/lib/build-preview.mjs";

let browser: Browser;
let pageUrl: string;

beforeAll(async () => {
  const built = await buildPreview("app");
  pageUrl = pathToFileURL(built.file).href;
  browser = await launchBrowser();
});

afterAll(async () => {
  await browser?.close();
});

async function openBody(viewport = { width: 1440, height: 900 }, query = ""): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport, colorScheme: "dark" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: unknown) => errors.push(String(e)));
  await page.goto(pageUrl + (query ? `?${query}` : "") + "#body");
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
  await page.waitForSelector(".body-stage", { timeout: 30_000 });
  return { page, errors, close: () => context.close() };
}

/** What one chart shows, read from the page. */
interface Cell {
  name: string;
  chip: string;
  dots: number;
  later: number;
  clear: string | null;
  carried: string | null;
  line: boolean;
  level: boolean;
  join: boolean;
  ahead: boolean;
  band: boolean;
  end: string;
  lines: string[];
  longer: string;
  dates: string[];
}

const cells = (page: Page): Promise<Cell[]> =>
  page.evaluate(() => {
    const words = (e: Element | null) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
    return [...document.querySelectorAll(".body-trend")].map((f) => {
      const box = f.querySelector<HTMLElement>(".bt-box");
      const ticks = [...f.querySelectorAll(".bt-tick")].filter((t) => t.getAttribute("y") !== null && !t.hasAttribute("dy"));
      return {
        name: words(f.querySelector(".body-trend-title")),
        chip: words(f.querySelector(".body-trend-heading")),
        dots: f.querySelectorAll(".bt-dot").length,
        later: f.querySelectorAll(".bt-later").length,
        clear: box?.dataset.clear ?? null,
        carried: box?.dataset.carried ?? null,
        line: !!f.querySelector(".bt-line"),
        level: !!f.querySelector(".bt-level"),
        join: !!f.querySelector(".bt-join"),
        ahead: !!f.querySelector(".bt-ahead"),
        band: !!f.querySelector(".bt-band"),
        end: words(f.querySelector(".bt-end")),
        lines: [...f.querySelectorAll(".body-trend-words p")].map(words),
        longer: words(f.querySelector(".body-trend-longer")),
        dates: ticks.map(words),
      };
    });
  });

/** Waits until every chart on screen has its answer and nothing is being worked out again. */
const settled = (page: Page, charts?: number): Promise<void> =>
  page.waitForFunction(
    (n: number | null) => {
      const figures = document.querySelectorAll(".body-trend");
      if (figures.length === 0 || (n !== null && figures.length !== n)) return false;
      if (document.querySelector(".body-trend-grid[data-stale]")) return false;
      return [...figures].every((f) => f.querySelectorAll(".body-trend-words p").length > 0);
    },
    charts ?? null,
    { timeout: 30_000 },
  );

const press = (page: Page, words: string, within = ".body-trends"): Promise<void> =>
  page.evaluate(
    ({ words, within }: { words: string; within: string }) => {
      const el = [...document.querySelectorAll<HTMLElement>(`${within} button`)].find((b) => (b.textContent ?? "").replace(/\s+/g, " ").trim() === words);
      if (!el) throw new Error(`no button says "${words}" in ${within}`);
      el.click();
    },
    { words, within },
  );

const span = (page: Page): Promise<string> => page.evaluate(() => (document.querySelector('.body-trends [role="radio"][aria-checked="true"]')?.textContent ?? "").trim());
const region = (page: Page, id: string): Promise<void> => page.evaluate((r: string) => (window as unknown as { demo: { region(id: string): void } }).demo.region(r), id);

describe("Body, the trends under the body, in a browser", () => {
  it("shows the top of the trends under the body without scrolling, with a chart and the core's sentences for weight and body fat", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      const place: { stageBottom: number; trendsTop: number; height: number; headBottom: number } = await page.evaluate(() => ({
        stageBottom: document.querySelector(".body-stage")!.getBoundingClientRect().bottom,
        trendsTop: document.querySelector(".body-trends")!.getBoundingClientRect().top,
        headBottom: document.querySelector(".body-trends-head")!.getBoundingClientRect().bottom,
        height: innerHeight,
      }));
      expect(place.trendsTop).toBeGreaterThan(place.stageBottom);
      // The section's heading and its span control are on screen before any scrolling.
      expect(place.headBottom).toBeLessThan(place.height);
      expect(await page.evaluate(() => (document.querySelector(".body-trends h2")?.textContent ?? "").trim())).toBe("Whole body");
      expect(await span(page)).toBe("3 months");

      const got = await cells(page);
      expect(got.map((c) => c.name)).toEqual(["Weight", "Body fat"]);
      for (const c of got) {
        expect(c.dots).toBeGreaterThan(20);
        expect(c.line).toBe(true);
        expect(c.join).toBe(false);
        expect(c.lines.length).toBeGreaterThan(0);
        expect(c.lines[0]).toMatch(/12 weeks to 29 Nov/);
        expect(c.longer).toBe("");
        expect(c.dates[0]).toBe("7 Sep");
      }
      // The picture is for the eye only: the sentences under it say the same.
      expect(await page.evaluate(() => [...document.querySelectorAll(".body-trend svg")].every((s) => s.getAttribute("aria-hidden") === "true"))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("carries a clear trend on as a dotted line inside its band, ending at the value its sentence gives, and an unclear one flat in grey", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      await region(page, "heart");
      await page.waitForFunction(() => (document.querySelector(".body-trends h2")?.textContent ?? "").trim() === "Heart");
      await settled(page);
      const got = await cells(page);
      const hrv = got.find((c) => c.name.startsWith("Overnight HRV"))!;
      expect(hrv.chip).toBe("Rising");
      expect([hrv.clear, hrv.carried]).toEqual(["yes", "line"]);
      expect(hrv.ahead && hrv.band && hrv.line).toBe(true);
      expect(hrv.level).toBe(false);
      expect(hrv.end).toMatch(/^\d+ ms$/);
      // The value written where the dotted line ends is the one the core's sentence gives.
      expect(hrv.lines[1]).toContain(`about ${hrv.end} by 27 Dec`);
      expect(hrv.dates).toEqual(["7 Sep", "29 Nov", "27 Dec"]);

      const resting = got.find((c) => c.name === "Resting heart rate")!;
      expect(resting.chip).toBe("No clear trend");
      expect([resting.clear, resting.carried]).toEqual(["no", "level"]);
      expect(resting.level && resting.ahead && resting.band).toBe(true);
      expect(resting.lines[1]).toContain(`Carried on flat at the usual ${resting.end}`);

      // The fitted line stops where the recorded span ends, and what is carried on starts there.
      const joined: { now: number; lineEnd: number; aheadStart: number; zoneLeft: number }[] = await page.evaluate(() =>
        [...document.querySelectorAll(".bt-box[data-carried='line']")].map((b) => ({
          now: Number(b.querySelector(".bt-now")!.getAttribute("x1")),
          lineEnd: Number(b.querySelector(".bt-line")!.getAttribute("x2")),
          aheadStart: Number(/^M([\d.]+)/.exec(b.querySelector(".bt-ahead")!.getAttribute("d")!)![1]),
          zoneLeft: Number(b.querySelector(".bt-zone")!.getAttribute("x")),
        })),
      );
      expect(joined.length).toBeGreaterThan(0);
      for (const j of joined) {
        expect(j.lineEnd).toBe(j.now);
        expect(j.aheadStart).toBe(j.now);
        expect(j.zoneLeft).toBe(j.now);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("works every chart out again over six months and over a year, and keeps the span when another region is picked", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      await press(page, "1 year");
      await page.waitForFunction(() => /52 weeks/.test(document.querySelector(".body-trend-words")?.textContent ?? ""), null, { timeout: 30_000 });
      await settled(page, 2);
      expect(await span(page)).toBe("1 year");
      const year = await cells(page);
      const weight = year[0]!;
      expect(weight.chip).toBe("Falling");
      expect([weight.clear, weight.carried]).toEqual(["yes", "line"]);
      expect(weight.dots).toBeGreaterThan(150);
      // A span that began last year says so once, at its start.
      expect(weight.dates[0]).toMatch(/^\d+ \w+ 2025$/);
      expect(weight.dates[weight.dates.length - 1]).toBe("21 Feb");
      // Past half a year the core gives the change over the whole span, not a tiny weekly rate.
      expect(weight.lines[0]).toMatch(/^Weight fell by about [\d.]+ kg over the 52 weeks to 29 Nov\.$/);
      expect(weight.lines[1]).toContain(`about ${weight.end} by 21 Feb`);

      await press(page, "6 months");
      await page.waitForFunction(() => /26 weeks/.test(document.querySelector(".body-trend-words")?.textContent ?? ""), null, { timeout: 30_000 });
      await settled(page, 2);
      expect((await cells(page))[0]!.lines[0]).toMatch(/26 weeks to 29 Nov/);

      await region(page, "heart");
      await page.waitForFunction(() => (document.querySelector(".body-trends h2")?.textContent ?? "").trim() === "Heart");
      await settled(page);
      expect(await span(page)).toBe("6 months");
      expect((await cells(page))[0]!.lines[0]).toMatch(/26 weeks to 29 Nov/);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("shows what was recorded after a past week as hollow dots beyond the mark, apart from the trend", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".body-weeks button")].find((b) => (b.textContent ?? "").trim() === "44")!.click());
      await page.waitForFunction(() => /to 1 Nov/.test(document.querySelector(".body-trend-words")?.textContent ?? ""), null, { timeout: 30_000 });
      await settled(page, 2);
      const got = await cells(page);
      for (const c of got) expect(c.later).toBeGreaterThan(3);
      const beyond: boolean = await page.evaluate(() =>
        [...document.querySelectorAll(".bt")].every((svg) => {
          const now = Number(svg.querySelector(".bt-now")!.getAttribute("x1"));
          const later = [...svg.querySelectorAll(".bt-later")].map((d) => Number(d.getAttribute("cx")));
          const days = [...svg.querySelectorAll(".bt-dot")].map((d) => Number(d.getAttribute("cx")));
          return later.every((x) => x > now) && days.every((x) => x <= now);
        }),
      );
      expect(beyond).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("folds a region's measures without a summary behind one button, never carries a time of day on, and offers a longer span where the days are too few", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      await region(page, "head");
      await page.waitForFunction(() => (document.querySelector(".body-trends h2")?.textContent ?? "").trim() === "Head");
      await settled(page);
      const first = await cells(page);
      const more: string = await page.evaluate(() => (document.querySelector(".body-trends-more button")?.textContent ?? "").trim());
      expect(more).toMatch(/^Show \d+ more$/);
      const folded = Number(/\d+/.exec(more)![0]);
      expect(await page.evaluate(() => document.querySelector(".body-trends-more button")!.getAttribute("aria-expanded"))).toBe("false");

      const onset = first.find((c) => c.name === "Sleep onset")!;
      expect(onset.line).toBe(true);
      expect(onset.ahead || onset.band).toBe(false);
      expect(onset.lines.join(" ")).toContain("Times of day are not carried on");
      expect(onset.dates).toHaveLength(2);

      await press(page, more);
      await settled(page, first.length + folded);
      expect(await page.evaluate(() => (document.querySelector(".body-trends-more button")?.textContent ?? "").trim())).toBe("Show fewer");
      const all = await cells(page);
      const naps = all.find((c) => c.name === "Naps")!;
      // Too few days: no line of the core's, the days joined thinly, the reason, and a longer span to try.
      expect(naps.chip).toBe("");
      expect(naps.line || naps.ahead).toBe(false);
      expect(naps.join).toBe(true);
      expect(naps.lines[0]).toMatch(/^Only \d+ days have naps in the 12 weeks to 29 Nov; a trend line needs at least 8, in 4 different weeks\.$/);
      expect(naps.lines[1]).toBe("The thin line only joins the days that were recorded. It is not a trend.");
      expect(naps.longer).toBe("Look over 6 months");

      await press(page, "Look over 6 months");
      await page.waitForFunction(() => document.querySelector('.body-trends [role="radio"][aria-checked="true"]')?.textContent?.trim() === "6 months");
      await settled(page, first.length + folded);
      expect((await cells(page))[0]!.lines[0]).toMatch(/26 weeks/);

      await press(page, "Show fewer");
      await settled(page, first.length);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("hides the charts and gives the body the room, and brings them back", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      const stage = () => page.evaluate(() => document.querySelector(".body-stage")!.getBoundingClientRect().height);
      const before = await stage();
      await press(page, "Hide");
      await page.waitForFunction(() => !document.querySelector(".body-trend-grid"));
      expect(await page.evaluate(() => [...document.querySelectorAll(".body-trends-tools button")].map((b) => [b.textContent?.trim(), b.getAttribute("aria-expanded")]))).toEqual([["Show", "false"]]);
      expect(await stage()).toBeGreaterThan(before);
      // The folded section still sits under the body, on screen.
      expect(await page.evaluate(() => document.querySelector(".body-trends")!.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
      await press(page, "Show");
      await settled(page, 2);
      expect(await stage()).toBe(before);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("is reached and used from the keyboard, and a measure's name opens it in Timeline", async () => {
    const { page, errors, close } = await openBody();
    try {
      await settled(page, 2);
      await page.evaluate(() => document.querySelector<HTMLElement>('.body-trends [role="radio"][aria-checked="true"]')!.focus());
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => document.querySelector('.body-trends [role="radio"][aria-checked="true"]')?.textContent?.trim() === "6 months");
      await settled(page, 2);
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => (document.activeElement?.textContent ?? "").trim())).toBe("Hide");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => [document.activeElement?.className, (document.activeElement?.textContent ?? "").trim()])).toEqual(["body-trend-name", "Weight"]);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash.startsWith("#timeline"));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("stacks at phone width: the body, the trends, then the side, each chart inside the screen", async () => {
    const { page, errors, close } = await openBody({ width: 400, height: 860 });
    try {
      await settled(page, 2);
      const layout: { sideways: boolean; order: number[]; charts: { left: number; right: number }[]; width: number } = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        order: [".body-stage", ".body-trends", ".body-side"].map((s) => document.querySelector(s)!.getBoundingClientRect().top + scrollY),
        charts: [...document.querySelectorAll(".bt")].map((s) => ({ left: s.getBoundingClientRect().left, right: s.getBoundingClientRect().right })),
        width: innerWidth,
      }));
      expect(layout.sideways).toBe(false);
      expect(layout.order[0]!).toBeLessThan(layout.order[1]!);
      expect(layout.order[1]!).toBeLessThan(layout.order[2]!);
      expect(layout.charts).toHaveLength(2);
      for (const c of layout.charts) {
        expect(c.left).toBeGreaterThanOrEqual(0);
        expect(c.right).toBeLessThanOrEqual(layout.width);
      }
      // Three dates still fit under a narrow chart without touching.
      const dates: { left: number; right: number }[][] = await page.evaluate(() =>
        [...document.querySelectorAll(".bt")].map((svg) => [...svg.querySelectorAll(".bt-tick:not([dy])")].map((t) => ({ left: t.getBoundingClientRect().left, right: t.getBoundingClientRect().right }))),
      );
      for (const row of dates) for (let i = 1; i < row.length; i++) expect(row[i]!.left).toBeGreaterThan(row[i - 1]!.right);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("has no trends section while nothing is imported", async () => {
    const { page, errors, close } = await openBody(undefined, "empty");
    try {
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => document.querySelectorAll(".body-trends").length)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
