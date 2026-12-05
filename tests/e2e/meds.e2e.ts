/**
 * The Medications screen in a browser, on the `app` preview (the mock core's invented data,
 * with every dose logged by hand, as Apple Health's export carries no medication log): a dose
 * logged with one press, with the form, from the quick check-in and from search, and the screen
 * at phone width. NOTES U73.
 *
 *   npm run e2e -- tests/e2e/meds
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

const plain = (s: string) => s.replace(/\s+/g, " ").trim();

async function openAt(hash: string, viewport = { width: 1280, height: 860 }, query = ""): Promise<{ page: Page; errors: string[]; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport, colorScheme: "dark" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: unknown) => errors.push(String(e)));
  await page.goto(pageUrl + (query ? `?${query}` : "") + `#${hash}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}

/** The rows of the day card, as "time | name | what it says". */
const rows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".md-slot")].map((li) => [li.querySelector(".md-slot-time")?.textContent ?? "", li.querySelector(".md-slot-name")?.textContent ?? "", li.querySelector(".md-slot-words")?.textContent ?? "", (li as HTMLElement).dataset.status ?? ""].map((s) => s.replace(/\s+/g, " ").trim()).join(" | ")),
  );

describe("Medications in a browser", () => {
  it("logs a scheduled dose with one press and shows it at once", async () => {
    const { page, errors, close } = await openAt("meds");
    try {
      await page.waitForSelector(".md-slot");
      const before = await rows(page);
      expect(before).toContain("8:00 am | Preventer inhaler | Not logged | not_logged");
      expect(before).toContain("8:00 pm | Preventer inhaler | Due 8:00 pm | upcoming");
      // Nothing on the screen speaks of Apple Health while doses are logged by hand, except the one quiet line at its foot.
      expect(await page.evaluate(() => document.querySelectorAll(".md-source, .md-health").length)).toBe(0);
      expect(plain(await page.evaluate(() => document.querySelector(".md-foot")?.textContent ?? ""))).toContain("Apple Health's export carries no medication log");

      await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>(".md-slot[data-status=not_logged] button")].find((b) => b.textContent?.trim() === "Taken")!.click());
      await page.waitForFunction(() => !document.querySelector(".md-slot[data-status=not_logged]"), null, { timeout: 5000 });
      expect(await rows(page)).toContain("8:00 am | Preventer inhaler | Taken 8:00 am | taken");
      // The time still to come has no "Taken" yet: it is six hours off.
      expect(await page.evaluate(() => document.querySelectorAll(".md-slot[data-status=upcoming] button").length)).toBe(0);

      // The history is one stop for the Tab key; the arrow keys move between its days and Return shows a day.
      expect(await page.evaluate(() => document.querySelectorAll(".md-cell[tabindex='0']").length)).toBe(1);
      await page.focus(".md-cell[tabindex='0']");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")?.replace(/\s+/g, " ") ?? "")).toMatch(/^Mon 30 Nov: /);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowDown");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")?.replace(/\s+/g, " ") ?? "")).toMatch(/^Sun 29 Nov: /);
      // A day still to come cannot be gone to.
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")?.replace(/\s+/g, " ") ?? "")).toMatch(/^Mon 30 Nov: /);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".md-day .eyebrow")?.textContent === "Yesterday", null, { timeout: 5000 });
      expect(await page.evaluate(() => document.querySelector(".md-cell[aria-pressed='true']")?.getAttribute("aria-label")?.replace(/\s+/g, " ") ?? "")).toMatch(/^Sun 29 Nov: /);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("logs a dose with the form, asks before a second one close to it, and removes a dose from its pencil", async () => {
    const { page, errors, close } = await openAt("meds");
    try {
      await page.waitForSelector(".md-asneeded button");
      const extra = () => page.evaluate(() => [...document.querySelectorAll(".md-slot")].filter((li) => li.querySelector(".md-slot-name")?.textContent === "Pain relief").length);
      expect(await extra()).toBe(0);
      await page.click(".md-asneeded button");
      await page.waitForFunction(() => [...document.querySelectorAll(".md-slot-name")].some((n) => n.textContent === "Pain relief"), null, { timeout: 5000 });
      expect(await extra()).toBe(1);

      // The same press a moment later opens the form with a question, and writes nothing.
      await page.click(".md-asneeded button");
      await page.waitForSelector(".md-form-near");
      expect(plain(await page.evaluate(() => document.querySelector(".md-form-near p")?.textContent ?? ""))).toMatch(/^A dose of Pain relief is already logged at 2:0\d pm, taken\. Is this a second dose\?$/);
      expect(await extra()).toBe(1);
      await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>(".md-form-near button")].find((b) => b.textContent?.trim() === "Keep the one dose")!.click());
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => document.querySelector(".md-drawer")?.closest("[inert]") !== null || !document.querySelector(".md-form-near"))).toBe(true);
      expect(await extra()).toBe(1);

      // The pencil opens the dose; "Remove" takes it off the day.
      await page.evaluate(() => [...document.querySelectorAll(".md-slot")].find((li) => li.querySelector(".md-slot-name")?.textContent === "Pain relief")!.querySelector<HTMLButtonElement>("button[aria-label^='Change this dose']")!.click());
      await page.waitForFunction(() => [...document.querySelectorAll(".md-drawer button")].some((b) => b.textContent?.trim() === "Remove"), null, { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>(".md-drawer button")].find((b) => b.textContent?.trim() === "Remove")!.click());
      await page.waitForFunction(() => ![...document.querySelectorAll(".md-slot-name")].some((n) => n.textContent === "Pain relief"), null, { timeout: 5000 });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("adds a medicine to an empty list, and holds no time that had already passed against today", async () => {
    const { page, errors, close } = await openAt("meds", undefined, "nomeds");
    try {
      await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Add a medicine"), null, { timeout: 5000 });
      await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Add a medicine")!.click());
      // The name field takes the keyboard by itself.
      await page.waitForFunction(() => document.activeElement?.matches(".md-drawer .md-form input[type=text]") ?? false, null, { timeout: 5000 });
      await page.keyboard.type("Iron");
      // Return in a field saves.
      await page.keyboard.press("Enter");
      await page.waitForSelector(".md-med", { timeout: 5000 });
      expect(plain(await page.evaluate(() => document.querySelector(".md-med")?.textContent ?? ""))).toContain("Every day at 8:00 am");
      // It is 2:00 pm. This morning's 8:00 am passed before the medicine was in the list, so today has no time of it to call "not logged" (NOTES Rx6).
      await page.waitForFunction(() => /No doses today so far/.test((document.querySelector(".md-day") as HTMLElement | null)?.innerText ?? ""), null, { timeout: 5000 });
      expect(await rows(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("offers the open dose in the quick check-in from any screen", async () => {
    const { page, errors, close } = await openAt("week");
    try {
      await page.waitForSelector(".hud-search");
      await page.keyboard.press("n");
      await page.waitForSelector(".md-quick li");
      expect(await page.evaluate(() => [...(document.querySelector(".md-quick li")?.children ?? [])].map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()))).toEqual(["8:00 am", "Preventer inhaler", "Taken at 8:00 am"]);
      await page.click(".md-quick li button");
      // The row leaves the list and the panel says what was written.
      await page.waitForSelector(".md-quick-done", { timeout: 5000 });
      expect(plain(await page.evaluate(() => document.querySelector(".md-quick-done")?.textContent ?? ""))).toBe("Logged: Preventer inhaler, taken at 8:00 am");
      // The list is read again from the core once the dose is written, so the row goes a moment after the words appear.
      await page.waitForFunction(() => document.querySelectorAll(".md-quick li").length === 0, null, { timeout: 5000 });
      await page.keyboard.press("Escape");
      // The key for the Medications screen is 0; the dose is there, at its scheduled time.
      await page.keyboard.press("0");
      await page.waitForSelector(".md-slot");
      expect(await page.evaluate(() => location.hash)).toBe("#meds");
      expect(await rows(page)).toContain("8:00 am | Preventer inhaler | Taken 8:00 am | taken");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("opens the dose form from search, with the keyboard inside it, and gives it back on Escape", async () => {
    const { page, errors, close } = await openAt("week");
    try {
      await page.focus(".hud-search");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400);
      await page.keyboard.type("dose of allergy");
      await page.waitForTimeout(300);
      await page.keyboard.press("Enter");
      await page.waitForSelector(".md-drawer .md-form");
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => location.hash)).toBe("#meds");
      expect(await page.evaluate(() => document.querySelector(".md-drawer .chip.is-selected")?.textContent?.trim())).toBe("Allergy tablet");
      expect(await page.evaluate(() => !!document.activeElement?.closest(".md-drawer"))).toBe(true);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(600);
      expect(await page.evaluate(() => !!document.activeElement?.closest(".md-drawer"))).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it("fits a phone: nothing scrolls the page sideways and the medicine names stay beside the days", async () => {
    const { page, errors, close } = await openAt("meds", { width: 400, height: 860 });
    try {
      await page.waitForSelector(".md-grid tbody tr");
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const grid = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".md-grid-scroll")!;
        const name = document.querySelector<HTMLElement>(".md-grid-name")!;
        const today = document.querySelector<HTMLElement>(".md-grid thead th[data-today]")!;
        const box = scroller.getBoundingClientRect();
        return { scrolls: scroller.dataset.scrolls === "1", nameLeft: Math.round(name.getBoundingClientRect().left - box.left), todayInView: today.getBoundingClientRect().right <= box.right + 1 && today.getBoundingClientRect().left >= box.left };
      });
      // The grid is wider than the card, starts at the newest days, and the names have not scrolled away.
      expect(grid.scrolls).toBe(true);
      expect(grid.nameLeft).toBeGreaterThanOrEqual(0);
      expect(grid.nameLeft).toBeLessThan(16);
      expect(grid.todayInView).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
