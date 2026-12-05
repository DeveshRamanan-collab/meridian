/**
 * What if?, finding a change, in a browser, on the `app` preview (the mock core's invented data,
 * with the real planner): the smallest change found, outlined on the calendar, taken and taken
 * back; changes that cost the same; a goal no change reaches; where the time for something new
 * comes from; the trade-off chart; the card from the keyboard and at phone width.
 *
 *   npm run e2e -- tests/e2e/whatif-find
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

async function openAt(hash: string, viewport = { width: 1280, height: 860 }, query = ""): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport, colorScheme: "dark" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: unknown) => errors.push(String(e)));
  await page.goto(pageUrl + (query ? `?${query}` : "") + `#${hash}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}

/** What if? with the usual week laid out and the card under the calendar ready. */
async function openPlan(viewport?: { width: number; height: number }) {
  const opened = await openAt("whatif", viewport);
  await opened.page.waitForSelector('.wi-block[data-kind="sleep"]', { timeout: 30_000 });
  await opened.page.waitForSelector(".wi-find");
  return opened;
}

const text = (page: Page, selector: string): Promise<string> => page.evaluate((s: string) => (document.querySelector(s)?.textContent ?? "").replace(/\s+/g, " ").trim(), selector);
const texts = (page: Page, selector: string): Promise<string[]> => page.evaluate((s: string) => [...document.querySelectorAll(s)].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()), selector);
const count = (page: Page, selector: string): Promise<number> => page.evaluate((s: string) => document.querySelectorAll(s).length, selector);

/** Presses the button or chip inside the card that says exactly this. */
const press = (page: Page, words: string, within = ".wi-find"): Promise<void> =>
  page.evaluate(
    ({ words, within }: { words: string; within: string }) => {
      const el = [...document.querySelectorAll<HTMLElement>(`${within} button`)].find((b) => (b.textContent ?? "").replace(/\s+/g, " ").trim() === words);
      if (!el) throw new Error(`no button says "${words}" in ${within}`);
      el.click();
    },
    { words, within },
  );

/** The change of sleep opportunity the Arithmetic card shows: "no change" or "+3 h 00 min". */
const sleepChange = (page: Page): Promise<string> => text(page, '[data-answer="sums"] .wi-figure-change');

describe("What if?, finding a change, in a browser", () => {
  it("finds the smallest change, outlines it on the calendar, makes it the plan and takes it back", async () => {
    const { page, errors, close } = await openPlan();
    try {
      // Before anything is asked: a place for the answer, and no outline.
      expect(await text(page, ".wi-await")).toBe("The planner's answer goes here. Nothing in your plan changes until you take a change.");
      expect(await count(page, ".wi-offer")).toBe(0);
      expect(await sleepChange(page)).toBe("no change");

      await press(page, "3 h 00 min");
      await press(page, "Find the smallest change");
      await page.waitForSelector(".wi-result .wi-edits tbody tr", { timeout: 15_000 });
      expect(await text(page, ".wi-result-title")).toBe("For 3 h 00 min more sleep opportunity");
      expect(await texts(page, ".wi-result-figures > div")).toEqual(["Adds3 h 00 min", "Moves3 h 00 min", "Changes2 nights"]);
      const rows = await texts(page, ".wi-edits tbody tr");
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row).toMatch(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) night, to (Mon|Tue|Wed|Thu|Fri|Sat|Sun).+ pm to .+ am.+ pm to .+ am\+1 h 30 min$/);
      expect(await text(page, ".wi-result")).toContain("No smaller change reaches it. Smallest means the fewest minutes moved, with each night changed counted as 1 h 00 min more.");

      // The outlines are a picture only: the plan and its sums are as they were.
      await page.waitForSelector(".wi-offer");
      expect(await count(page, ".wi-offer")).toBeGreaterThanOrEqual(2);
      expect(await sleepChange(page)).toBe("no change");
      expect(await page.evaluate(() => [...document.querySelectorAll(".wi-offer")].every((o) => o.getAttribute("aria-hidden") === "true"))).toBe(true);

      await press(page, "Make this change");
      await page.waitForSelector(".wi-taken");
      expect(await text(page, ".wi-taken > span")).toBe("The plan now has 3 h 00 min more sleep opportunity.");
      expect(await sleepChange(page)).toBe("+3 h 00 min");
      expect(await count(page, ".wi-offer")).toBe(0);
      // What was asked is put away, so the same request is not made of the new plan unasked.
      expect(await count(page, ".wi-result")).toBe(0);

      await press(page, "Undo", ".wi-taken");
      await page.waitForFunction(() => !document.querySelector(".wi-taken"));
      expect(await sleepChange(page)).toBe("no change");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("steps through the changes that cost exactly the same, each outlined in turn", async () => {
    const { page, errors, close } = await openPlan();
    try {
      await press(page, "3 h 00 min");
      await press(page, "Find the smallest change");
      await page.waitForSelector(".wi-ways");
      const total = Number(/^Change 1 of (\d+)$/.exec(await text(page, ".wi-ways p[aria-live]"))?.[1]);
      expect(total).toBeGreaterThan(1);
      expect(await text(page, ".wi-ways p:last-child")).toContain(`${total - 1} other changes cost exactly the same.`);
      const first = await texts(page, ".wi-edits tbody th");
      // The planner's own sentences are about its first choice.
      expect(await count(page, ".wi-result-more > details")).toBe(2);

      await page.click('.wi-ways [aria-label="The next change"]');
      await page.waitForFunction(() => (document.querySelector(".wi-ways")?.textContent ?? "").includes("Change 2 of"));
      const second = await texts(page, ".wi-edits tbody th");
      expect(second).toHaveLength(2);
      expect(second).not.toEqual(first);
      expect(await count(page, ".wi-result-more > details")).toBe(1);
      expect(await count(page, ".wi-offer")).toBeGreaterThanOrEqual(2);

      // The one on show is the one that is taken.
      await press(page, "Make this change");
      await page.waitForSelector(".wi-taken");
      expect(await sleepChange(page)).toBe("+3 h 00 min");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("says why when no change reaches the goal, and what limits each night", async () => {
    const { page, errors, close } = await openPlan();
    try {
      await page.evaluate("demo.find('cannot')");
      await page.waitForSelector(".wi-cannot", { timeout: 15_000 });
      expect(await text(page, ".wi-result-title")).toBe("For 10 h 00 min more sleep opportunity");
      expect(await text(page, ".wi-cannot")).toMatch(/^No plan can add 10 h 00 min of sleep opportunity without moving a locked block or making a conflict: the week has room for \d+ h \d\d min\.$/);
      const room = await texts(page, ".wi-room li > :first-child");
      expect(room).toEqual(["Sun night, to Mon", "Mon night, to Tue", "Tue night, to Wed", "Wed night, to Thu", "Thu night, to Fri", "Fri night, to Sat", "Sat night, to Sun"]);
      expect(await page.evaluate(() => (document.querySelector(".wi-room")?.closest("details") as HTMLDetailsElement).open)).toBe(true);
      expect(await count(page, ".wi-offer")).toBe(0);
      expect(await count(page, ".wi-edits")).toBe(0);
      await press(page, "Put it away");
      await page.waitForSelector(".wi-await");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("shows where the time for something new could come from, and adds it where chosen", async () => {
    const { page, errors, close } = await openPlan();
    try {
      await page.click('.wi-find-head [role="radio"]:nth-of-type(2)');
      expect(await text(page, '.wi-find-head [aria-checked="true"]')).toBe("Fit something in");
      await press(page, "Study");
      await press(page, "30 min");
      await page.click('.wi-find [aria-label="Which day"] [role="radio"]:nth-of-type(3)');
      await press(page, "See where the time comes from");
      await page.waitForSelector(".wi-source", { timeout: 15_000 });
      expect(await text(page, ".wi-result-title")).toBe("30 min of study on Wednesday");
      expect(await texts(page, ".wi-source-title")).toEqual(["From leisure", "From open time", "From that night"]);

      // The usual week plans no leisure: that card says why, and offers nothing.
      const cards: { cannot: boolean; on: boolean; button: boolean; sums: [string, boolean][] }[] = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".wi-source")].map((c) => ({ cannot: c.dataset.cannot !== undefined, on: c.dataset.on !== undefined, button: !!c.querySelector("button"), sums: [...c.querySelectorAll(".wi-source-sums li")].map((l) => [(l.textContent ?? "").replace(/\s+/g, " ").trim(), (l as HTMLElement).dataset.changed !== undefined]) })));
      expect(cards.map((c) => [c.cannot, c.on, c.button])).toEqual([
        [true, false, false],
        [false, true, true],
        [false, false, true],
      ]);
      expect(await text(page, ".wi-source[data-cannot]")).toMatch(/No unlocked leisure block on Wednesday is 30 min or longer\./);
      // The planner's own arithmetic, with the one sum that changes marked.
      expect(cards[1]!.sums.map((s) => s[1])).toEqual([false, true, false]);
      expect(cards[1]!.sums[1]![0]).toMatch(/^Free time = .+ − 30 min = .+ this week\.$/);
      expect(cards[2]!.sums.map((s) => s[1])).toEqual([false, false, true]);
      expect(cards[2]!.sums[2]![0]).toMatch(/^Sleep opportunity = .+ − 30 min = .+ this week\.$/);

      // One outline, for the choice on show; pointing at another choice moves it.
      expect(await count(page, ".wi-offer")).toBe(1);
      const where = () => page.evaluate(() => (document.querySelector(".wi-offer") as HTMLElement).style.getPropertyValue("--top"));
      const open = await where();
      await page.hover(".wi-source:nth-of-type(3)");
      await page.waitForFunction(() => document.querySelector(".wi-source:nth-of-type(3)")?.hasAttribute("data-on"));
      expect(await where()).not.toBe(open);

      const blocks = await count(page, ".wi-block[data-start]");
      await press(page, "Add it here", ".wi-source:nth-of-type(2)");
      await page.waitForSelector(".wi-taken");
      expect(await text(page, ".wi-taken > span")).toBe("30 min of study added on Wednesday.");
      expect(await count(page, ".wi-block[data-start]")).toBe(blocks + 1);
      expect(await count(page, '.wi-block[data-block="you-study-1"]')).toBe(1);
      expect(await text(page, '[data-answer="sums"] .wi-figure:nth-of-type(2) .wi-figure-change')).toBe("−30 min");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("draws the trade-off chart, opens a week from the chart or the list, and makes it the plan", async () => {
    const { page, errors, close } = await openPlan();
    try {
      await page.click('.wi-find-head [role="radio"]:nth-of-type(3)');
      // At least two things stay counted.
      await press(page, "Study");
      await press(page, "Workouts");
      await press(page, "Open evenings");
      expect(await page.evaluate(() => [...document.querySelectorAll('.wi-find [aria-label="What a week is weighed on"] button')].map((b) => b.getAttribute("aria-pressed")))).toEqual(["true", "true", "false", "false"]);
      await press(page, "Workouts");
      await press(page, "Study");

      await press(page, "Show the trade-offs");
      await page.waitForSelector(".wi-trade-chart", { timeout: 20_000 });
      const weeks = await count(page, ".wi-trade-dot");
      expect(weeks).toBeGreaterThan(1);
      expect(weeks).toBeLessThanOrEqual(7);
      expect(await count(page, ".wi-trade-now")).toBe(1);
      expect(await count(page, ".wi-trade-cloud")).toBeGreaterThan(0);
      expect(await count(page, ".wi-trade-list > li")).toBe(weeks);
      expect(await texts(page, ".wi-trade-letter")).toEqual(Array.from({ length: weeks }, (_, i) => String.fromCharCode(65 + i)));
      expect(await page.evaluate(() => document.querySelector(".wi-trade-chart")?.getAttribute("aria-label"))).toMatch(/^Sleep opportunity against Open evening time, each as a change from the plan as it is, for \d other weeks\./);
      expect(await text(page, ".wi-trade-plot > p")).toMatch(/^Each dot is a week, placed by how much it changes from the plan as it is, which is the ring\. [\d,]+ weeks are not beaten by any other on everything you count for less change\./);
      // Nothing is outlined until a week is chosen.
      expect(await count(page, ".wi-offer")).toBe(0);
      expect(await count(page, ".wi-trade-open")).toBe(0);

      // From the list.
      await page.click(".wi-trade-list > li:first-child .wi-trade-row");
      await page.waitForSelector(".wi-trade-open");
      expect(await text(page, ".wi-trade-open .wi-result-title")).toBe("Week A, block by block");
      expect(await page.evaluate(() => document.querySelector(".wi-trade-list > li:first-child .wi-trade-row")?.getAttribute("aria-pressed"))).toBe("true");
      expect(await count(page, ".wi-trade-open .wi-edits tbody tr")).toBeGreaterThan(0);
      // The outlines follow the opened week a frame later.
      await page.waitForSelector(".wi-offer");
      expect(await count(page, ".wi-trade-dot[data-on]")).toBe(1);

      // From the chart: the second week's dot.
      await page.evaluate(() => [...document.querySelectorAll<SVGGElement>(".wi-trade-dot")].find((d) => d.textContent?.trim() === "B")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await page.waitForFunction(() => (document.querySelector(".wi-trade-open .wi-result-title")?.textContent ?? "").startsWith("Week B"));

      // The chart can set any two things against each other; choosing what the other side shows swaps them.
      const axis = () => texts(page, ".wi-trade-axis");
      expect(await axis()).toEqual(["Open evening time", "Sleep opportunity"]);
      await page.selectOption(".wi-trade-axes label:nth-of-type(2) select", "workout_hours");
      expect(await axis()).toEqual(["Workout time", "Sleep opportunity"]);
      await page.selectOption(".wi-trade-axes label:nth-of-type(1) select", "workout_hours");
      expect(await axis()).toEqual(["Sleep opportunity", "Workout time"]);

      await press(page, "Use this week");
      await page.waitForSelector(".wi-taken");
      expect(await text(page, ".wi-taken > span")).toBe("Week B is now the plan.");
      expect(await sleepChange(page)).toMatch(/^[+−]/);
      expect(await count(page, ".wi-trade-chart")).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("works from the keyboard: the amount steps with the arrow keys and Enter asks, without moving a chosen block", async () => {
    const { page, errors, close } = await openPlan();
    try {
      // A block is chosen, so the arrow keys would move it if the amount did not take them first.
      await page.focus('.wi-block[data-kind="workout"][data-start]');
      const chosen = await page.evaluate(() => (document.querySelector(".wi-block[data-chosen]") as HTMLElement).style.getPropertyValue("--top"));
      const amount = '.wi-find [role="spinbutton"]';
      await page.focus(amount);
      expect(await page.evaluate((s: string) => document.querySelector(s)?.getAttribute("aria-valuetext"), amount)).toBe("1 h 00 min");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("PageUp");
      expect(await page.evaluate((s: string) => document.querySelector(s)?.getAttribute("aria-valuetext"), amount)).toBe("2 h 30 min");
      await page.keyboard.press("ArrowDown");
      expect(await page.evaluate((s: string) => [document.querySelector(s)?.getAttribute("aria-valuenow"), document.querySelector(s)?.textContent?.replace(/\s+/g, " ").trim()], amount)).toEqual(["135", "2 h 15 min"]);
      expect(await page.evaluate(() => (document.querySelector(".wi-block[data-chosen]") as HTMLElement).style.getPropertyValue("--top"))).toBe(chosen);
      expect(await sleepChange(page)).toBe("no change");

      await page.keyboard.press("Enter");
      await page.waitForSelector(".wi-result .wi-edits tbody tr", { timeout: 15_000 });
      expect(await text(page, ".wi-result-title")).toBe("For 2 h 15 min more sleep opportunity");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("is reached from the row that adds blocks, which puts the keyboard on the card's first choice", async () => {
    const { page, errors, close } = await openPlan();
    try {
      const before = await page.evaluate(() => document.querySelector(".wi-find")!.getBoundingClientRect().top);
      expect(before).toBeGreaterThan(860);
      await press(page, "Find a change", ".wi-add");
      // The card ends the page, so it comes up as far as the page goes: all of it in view, under the evening hours.
      await page.waitForFunction(() => {
        const box = document.querySelector(".wi-find")!.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      });
      expect(await page.evaluate(() => (document.activeElement?.textContent ?? "").trim())).toBe("Smallest change");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("fits a phone: nothing scrolls sideways and no name of a tool is cut, with each answer open", async () => {
    const { page, errors, close } = await openPlan({ width: 400, height: 860 });
    try {
      const fits = () =>
        page.evaluate(() => ({
          sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          cut: [...document.querySelectorAll<HTMLElement>(".wi-find-head .segmented > button")].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent),
          wide: [...document.querySelectorAll<HTMLElement>(".wi-find, .wi-find .wi-result, .wi-find .wi-edits, .wi-find .wi-trade-chart")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((e) => e.className),
        }));
      for (const state of ["smallest", "fit", "week"]) {
        await page.evaluate(`demo.find('${state}')`);
        await page.waitForSelector(state === "smallest" ? ".wi-edits tbody tr" : state === "fit" ? ".wi-source" : ".wi-trade-open", { timeout: 20_000 });
        expect(await fits(), state).toEqual({ sideways: 0, cut: [], wide: [] });
      }
      // The table of changes is a list here: each block says where it is now and where it would be.
      expect(await page.evaluate(() => getComputedStyle(document.querySelector(".wi-edits tbody tr")!).display)).toBe("grid");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});

describe("The top bar at phone width", () => {
  it("keeps the search button on screen when the vault is empty", async () => {
    const { page, errors, close } = await openAt("prefs", { width: 400, height: 860 }, "empty");
    try {
      await page.evaluate(() => (document.querySelector('.ob-layer [aria-label="Skip setup"]') as HTMLElement | null)?.click());
      await page.waitForSelector(".hud .week-stepper");
      await page.waitForFunction(() => !document.querySelector(".ob-layer"));
      const bar = await page.evaluate(() => {
        const search = document.querySelector(".hud-search")!.getBoundingClientRect();
        const chip = document.querySelector<HTMLElement>(".hud .snapshot .chip")!;
        return { sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, searchRight: search.right, width: document.documentElement.clientWidth, chipSays: chip.textContent?.trim(), chipWidth: chip.getBoundingClientRect().width };
      });
      expect(bar.sideways).toBe(0);
      expect(bar.searchRight).toBeLessThanOrEqual(bar.width);
      // The chip keeps its icon; its words are still there to be read out.
      expect(bar.chipSays).toBe("No data yet");
      expect(bar.chipWidth).toBeLessThan(40);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
