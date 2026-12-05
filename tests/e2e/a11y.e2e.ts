/**
 * Accessibility of the interface, checked by axe-core in a browser: every screen of the `app`
 * preview (the mock core's invented data) and the panels that open over it, at desktop width
 * and at phone width (400 px). The test fails on any serious or critical axe violation except
 * colour contrast, which is a visual question kept for the interface thread (docs/ui-status.md).
 * Moderate and minor findings are printed, not failed. NOTES U44. It also checks that focus
 * moves into each panel opened from the keyboard and back to its opener when Escape closes
 * it (NOTES U47).
 *
 *   npm run e2e -- tests/e2e/a11y
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchBrowser } from "../harness";
import type { Browser, Page } from "../harness/types";
// @ts-expect-error: a plain JavaScript build helper shared with the screenshot script, without types.
import { buildPreview } from "../ui/lib/build-preview.mjs";

interface State {
  name: string;
  /** The address after `#`: a screen, or an Evidence section such as `evidence/coverage`. */
  hash?: string;
  query?: string;
  /** Script run in the page once it is ready, through the preview's `window.demo` handles. */
  open?: string;
  /** How long the opened state needs to settle, in milliseconds. */
  settle?: number;
}

const states: State[] = [
  ...["week", "timeline", "body", "log", "whatif", "prefs"].map((hash) => ({ name: hash, hash })),
  ...["inventory", "coverage", "sources", "duplicates", "snapshots", "imports", "claude"].map((s) => ({ name: `evidence ${s}`, hash: `evidence/${s}` })),
  { name: "evidence drawer", hash: "week", open: "demo.evidence()", settle: 700 },
  { name: "narrowed selection", hash: "week", open: "demo.narrow()" },
  { name: "search palette", hash: "week", open: "demo.palette('sleep')" },
  { name: "keyboard shortcuts", hash: "week", open: "demo.shortcuts()" },
  { name: "quick check-in", hash: "week", open: "demo.quickLog()" },
  { name: "log form", hash: "log", open: "demo.logForm('symptom', { key: 'headache', amount: 4 })" },
  { name: "importer", hash: "week", open: "demo.importer()" },
  { name: "import running", hash: "week", open: "demo.importing()", settle: 1500 },
  { name: "not an export", hash: "week", open: "demo.notExport()", settle: 800 },
  { name: "export found in Downloads", hash: "week", open: "demo.found('new')" },
  { name: "receipt", hash: "week", open: "demo.receipt('published')", settle: 900 },
  { name: "receipt for review", hash: "week", open: "demo.receipt('staged_for_review')", settle: 900 },
  { name: "ask", hash: "week", open: "demo.ask('How did I sleep?')", settle: 2500 },
  { name: "record sent to Claude", hash: "evidence/claude", open: "demo.ledger()", settle: 900 },
  { name: "region with soreness", hash: "body", open: "demo.soreStory()", settle: 1500 },
  { name: "region with measures", hash: "body", open: "[...document.querySelectorAll('.atlas-list-row')].find((r) => r.textContent.includes('Heart')).click()", settle: 1200 },
  {
    name: "region with its other measures unfolded",
    hash: "body",
    open: "(async () => { [...document.querySelectorAll('.atlas-list-row')].find((r) => r.textContent.includes('Heart')).click(); await new Promise((r) => setTimeout(r, 900)); document.querySelector('.body-more').open = true; })()",
    settle: 900,
  },
  { name: "what if, four nights moved", hash: "whatif", open: "demo.plan('example')", settle: 1200 },
  { name: "what if, a block chosen", hash: "whatif", open: "demo.plan('chosen')", settle: 1200 },
  { name: "what if, a conflict", hash: "whatif", open: "demo.plan('conflict')", settle: 1200 },
  { name: "what if, an empty usual week", hash: "whatif", open: "demo.plan('away')", settle: 1200 },
  { name: "what if, a night like none recorded", hash: "whatif", open: "demo.plan('outside')", settle: 1200 },
  { name: "what if, the smallest change found", hash: "whatif", open: "demo.find('smallest')", settle: 2500 },
  { name: "what if, a goal no change reaches", hash: "whatif", open: "demo.find('cannot')", settle: 2500 },
  { name: "what if, where the time would come from", hash: "whatif", open: "demo.find('fit')", settle: 2500 },
  { name: "what if, a week opened on the trade-off chart", hash: "whatif", open: "demo.find('week')", settle: 3500 },
  { name: "what if, a change taken", hash: "whatif", open: "demo.find('taken')", settle: 2500 },
  { name: "trends under the body, over a year", hash: "body", open: "demo.trends('1y')", settle: 2500 },
  { name: "trends of a region, a clear one carried on and an unclear one", hash: "body", open: "demo.region('heart')", settle: 2500 },
  {
    name: "trends with a region's other measures shown, one with too few days for a line",
    hash: "body",
    open: "(async () => { demo.region('head'); await new Promise((r) => setTimeout(r, 1500)); document.querySelector('.body-trends-more button').click(); })()",
    settle: 3000,
  },
  { name: "trends of a past week, with the days after it", hash: "body", open: "[...document.querySelectorAll('.body-weeks button')].find((b) => b.textContent.trim() === '44').click()", settle: 2500 },
  { name: "trends hidden", hash: "body", open: "demo.trends('3m', false)", settle: 900 },
  { name: "soreness pin form", hash: "body", open: "demo.soreMode(), demo.sorePin(0.275, 1.08, { intensity: 7, type: 'tight' })", settle: 900 },
  { name: "backups in Settings", hash: "prefs", open: "demo.backups('list')", settle: 700 },
  ...["welcome", "vault", "time", "goals", "claude", "ready"].map((step) => ({ name: `first-run setup, ${step}`, query: "empty", open: `demo.onboarding('${step}')` })),
  { name: "experiments, no trial yet", hash: "experiments" },
  ...["question", "conditions", "outcome", "difference", "precision", "schedule", "lock"].map((step) => ({ name: `experiments designer, ${step}`, hash: "experiments", open: `demo.experiment('${step}')` })),
  { name: "experiments designer, refused", hash: "experiments", open: "demo.experiment('question', 'refused')" },
  ...["list", "running", "day", "stopping", "stopped", "scheduled", "broken"].map((s) => ({ name: `experiments trial, ${s}`, hash: "experiments", open: `demo.trial('${s}')` })),
  ...["better", "interim", "early", "notyet"].map((s) => ({ name: `experiments readout, ${s}`, hash: "experiments", open: `demo.readout('${s}')` })),
  { name: "experiments, repeated trials", hash: "experiments", open: "demo.replication()" },
  { name: "week, today's routine of a running trial", hash: "experiments", open: "demo.trial('running').then(() => { location.hash = 'week'; })", settle: 1200 },
  { name: "medications", hash: "meds" },
  { name: "medications, no medicines yet", hash: "meds", query: "nomeds" },
  { name: "medications, an export that carried doses", hash: "meds", query: "health" },
  { name: "medications, dose form", hash: "meds", open: "demo.dose()", settle: 900 },
  { name: "medications, a second dose close to another", hash: "meds", open: "demo.dose('near')", settle: 1200 },
  { name: "medications, medicine form", hash: "meds", open: "demo.medicine('edit')", settle: 900 },
];

const widths = { desktop: { width: 1280, height: 860 }, phone: { width: 400, height: 860 } } as const;
const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

interface Finding {
  rule: string;
  impact: string;
  help: string;
  targets: string[];
}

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

async function audit(page: Page, state: State): Promise<Finding[]> {
  await page.goto(pageUrl + (state.query ? `?${state.query}` : "") + (state.hash ? `#${state.hash}` : ""));
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
  await page.waitForTimeout(700);
  if (state.open) {
    await page.evaluate(state.open);
    await page.waitForTimeout(state.settle ?? 500);
  }
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run(ctx: Document, options: object): Promise<{ violations: { id: string; impact: string; help: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const result = await axe.run(document, { resultTypes: ["violations"], rules: { "color-contrast": { enabled: false } } });
    return result.violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, targets: v.nodes.map((n) => n.target.join(" ")) }));
  });
}

describe("accessibility of every screen and panel (axe-core)", () => {
  for (const state of states) {
    it(state.name, async () => {
      const found = await Promise.all(
        (Object.keys(widths) as (keyof typeof widths)[]).map(async (width) => {
          const context = await browser.newContext({ viewport: widths[width], colorScheme: "dark", hasTouch: width === "phone", isMobile: width === "phone" });
          try {
            const page = await context.newPage();
            const errors: string[] = [];
            page.on("pageerror", (e: unknown) => errors.push(String(e)));
            const findings = await audit(page, state);
            expect(errors, `page errors at ${width} width`).toEqual([]);
            return findings.map((f) => ({ ...f, width }));
          } finally {
            await context.close();
          }
        }),
      );
      const all = found.flat();
      const minor = all.filter((f) => f.impact !== "serious" && f.impact !== "critical");
      for (const f of minor) console.log(`[${state.name}, ${f.width}] ${f.impact}: ${f.rule} (${f.help}) at ${f.targets.slice(0, 3).join(", ")}`);
      const failing = all.filter((f) => f.impact === "serious" || f.impact === "critical").map((f) => `${f.width}: ${f.rule} (${f.impact}): ${f.help}, at ${f.targets.slice(0, 5).join(", ")}`);
      expect(failing).toEqual([]);
    });
  }
});

describe("focus goes back where it was when a panel closes (NOTES U47)", () => {
  const panels = [
    { name: "search", trigger: ".hud-search", open: "Enter" },
    { name: "keyboard shortcuts", trigger: ".hud-search", open: "Shift+?" },
    { name: "quick check-in", trigger: ".hud-search", open: "n" },
    { name: "ask", trigger: ".hud-search", open: "/" },
    { name: "evidence drawer", trigger: ".claim-open", open: "Enter" },
  ];
  const focused = (page: Page) => page.evaluate(() => (document.activeElement && document.activeElement !== document.body ? document.activeElement.className || document.activeElement.tagName : "body"));

  for (const panel of panels) {
    it(`${panel.name}: focus moves in when it opens and back to the opener when Escape closes it`, async () => {
      const context = await browser.newContext({ viewport: widths.desktop, colorScheme: "dark" });
      try {
        const page = await context.newPage();
        await page.goto(pageUrl + "#week");
        await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
        await page.waitForSelector(panel.trigger);
        await page.focus(panel.trigger);
        const opener = await focused(page);
        await page.keyboard.press(panel.open);
        await page.waitForTimeout(600);
        expect(await page.evaluate((t: string) => document.activeElement !== document.body && !document.activeElement?.matches(t), panel.trigger)).toBe(true);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(600);
        expect(await focused(page)).toBe(opener);
      } finally {
        await context.close();
      }
    });
  }

  it("the page stays where it was when a panel closes and focus goes back to the screen", async () => {
    const context = await browser.newContext({ viewport: widths.desktop, colorScheme: "dark" });
    try {
      const page = await context.newPage();
      await page.goto(pageUrl + "#prefs");
      await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
      // After a change of screen the focus is on the screen itself, which starts below the top bar.
      await page.evaluate(() => { location.hash = "week"; });
      await page.waitForTimeout(600);
      expect(await page.evaluate(() => document.activeElement?.matches("main.view") ?? false)).toBe(true);
      for (const key of ["/", "Control+k", "Control+o", "Shift+?", "n"]) {
        await page.keyboard.press(key);
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => document.activeElement?.matches("main.view") ?? false), `${key} opens a panel`).toBe(false);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => document.activeElement?.matches("main.view") ?? false), `${key}: focus is back on the screen`).toBe(true);
        expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? -1), `${key}: the page did not scroll`).toBe(0);
      }
    } finally {
      await context.close();
    }
  });

  it("a tooltip follows the words of its element and leaves with it", async () => {
    const context = await browser.newContext({ viewport: widths.desktop, colorScheme: "dark" });
    try {
      const page = await context.newPage();
      await page.goto(pageUrl + "#week");
      await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
      await page.evaluate(() => {
        const b = document.createElement("button");
        b.id = "tip-probe";
        b.textContent = "probe";
        b.dataset.tip = "Hide. The import keeps running.";
        b.style.cssText = "position: fixed; left: 300px; top: 300px; z-index: 9999;";
        document.body.append(b);
      });
      const tip = () => page.evaluate(() => { const t = document.getElementById("meridian-tip"); return { shown: t?.dataset.show === "1", text: t?.firstElementChild?.textContent ?? "" }; });
      await page.hover("#tip-probe");
      await page.waitForTimeout(700);
      expect(await tip()).toEqual({ shown: true, text: "Hide. The import keeps running." });
      await page.evaluate(() => { document.getElementById("tip-probe")!.dataset.tip = "Close"; });
      await page.waitForTimeout(100);
      expect(await tip()).toEqual({ shown: true, text: "Close" });
      await page.evaluate(() => document.getElementById("tip-probe")!.remove());
      await page.waitForTimeout(100);
      expect((await tip()).shown).toBe(false);
    } finally {
      await context.close();
    }
  });

  it("a search command that changes screen leaves focus on the new screen", async () => {
    const context = await browser.newContext({ viewport: widths.desktop, colorScheme: "dark" });
    try {
      const page = await context.newPage();
      await page.goto(pageUrl + "#week");
      await page.waitForFunction(() => document.documentElement.dataset.ready === "1", null, { timeout: 10_000 });
      await page.focus(".hud-search");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400);
      await page.keyboard.type("Body");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(800);
      expect(await page.evaluate(() => location.hash)).toBe("#body");
      expect(await page.evaluate(() => document.activeElement?.matches("main.view") ?? false)).toBe(true);
    } finally {
      await context.close();
    }
  });
});
