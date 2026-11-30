/**
 * Self-tests of the mock: the publishing skeleton, `claude.use`, the viewer frame's rules,
 * the network, supporting files, the clipboard, theme and online state, and reloads.
 *
 *   npx vitest run --config tests/harness/vitest.harness.config.ts tests/harness
 */

import { promises as fsp } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertFragment, inspectFragment, launchBrowser, openArtifact, wrapFragment, type Browser } from "./index";
import { failure, fixtureFragment, run, runOnClick, value, writeFixture } from "./testkit";

let browser: Browser;
let fixture: Awaited<ReturnType<typeof writeFixture>>;

beforeAll(async () => {
  browser = await launchBrowser();
  fixture = await writeFixture(fixtureFragment(), { "data/probe.txt": "probe ✓\n" });
});

afterAll(async () => {
  await browser?.close();
  await fsp.rm(fixture.dir, { recursive: true, force: true });
});

describe("publishing skeleton", () => {
  it("wraps a fragment and refuses one that brings its own document tags", () => {
    const html = wrapFragment("<title>T</title><p>x</p>");
    expect(html.startsWith("<!doctype html><html><head><meta charset=utf8>")).toBe(true);
    expect(html).toContain('content="width=device-width,initial-scale=1,viewport-fit=cover"');
    expect(html.endsWith("<p>x</p></body></html>")).toBe(true);
    for (const bad of ["<!doctype html><title>T</title>", "<html><title>T</title></html>", "<title>T</title><body>x</body>"]) {
      expect(() => assertFragment(bad)).toThrow(/not a publishable fragment/);
    }
    // Markup inside a script is code, not the page's own tags.
    expect(() => assertFragment('<title>T</title><script>const s = "<body>";</script>')).not.toThrow();
  });

  it("reads the title and the permissions in the manifest tag", () => {
    const info = inspectFragment(fixtureFragment({ permissions: ["full-access", "teleport"] }));
    expect(info.title).toBe("Mock Fixture");
    expect(info.permissions).toEqual(["full-access"]);
    expect(info.warnings).toEqual(["Unknown permissions in the manifest tag: teleport."]);
    expect(inspectFragment("<p>no title</p>").warnings[0]).toMatch(/No <title>/);
  });

  it("refuses a supporting file of a type the host does not serve, as publishing does", async () => {
    await expect(
      openArtifact({ pagePath: fixture.pagePath, files: { ...fixture.files, "mesh.bin": fixture.pagePath }, browser, capabilities: {} }),
    ).rejects.toThrow(/does not serve "mesh.bin"/);
  });

  it("serves the page inside the skeleton, with supporting files beside it", async () => {
    const artifact = await openArtifact({ pagePath: fixture.pagePath, files: fixture.files, browser, capabilities: {} });
    try {
      expect(artifact.title).toBe("Mock Fixture");
      expect(artifact.declaredPermissions).toEqual(["full-access", "notifications", "menu-bar", "shortcuts"]);
      expect(await artifact.page.title()).toBe("Mock Fixture");
      const shape = value(
        await run<{ doctype: string; viewport: string; probe: string; hiddenHides: boolean }>(
          artifact,
          `const p = document.getElementById("out"); p.hidden = true;
           return {
             doctype: document.doctype.name,
             viewport: document.querySelector("meta[name=viewport]").content,
             probe: await (await fetch("data/probe.txt")).text(),
             hiddenHides: getComputedStyle(p).display === "none",
           };`,
        ),
      );
      expect(shape).toEqual({
        doctype: "html",
        viewport: "width=device-width,initial-scale=1,viewport-fit=cover",
        probe: "probe ✓\n",
        hiddenHides: true,
      });
    } finally {
      await artifact.close();
    }
  });

  it("refuses to open a fragment the platform would not publish", async () => {
    const bad = await writeFixture("<!doctype html><html><head><title>x</title></head></html>");
    await expect(openArtifact({ pagePath: bad.pagePath, browser })).rejects.toThrow(/not a publishable fragment/);
    await fsp.rm(bad.dir, { recursive: true, force: true });
  });
});

describe("claude.use", () => {
  it("resolves later, once per name, and null for what the view does not serve", async () => {
    const artifact = await openArtifact({
      pagePath: fixture.pagePath,
      browser,
      capabilities: { desktop: {}, sample: {}, tts: {} },
      absent: ["tts"],
    });
    try {
      const result = value(
        await run<Record<string, unknown>>(
          artifact,
          `let settled = false;
           const first = claude.use("desktop");
           first.then(() => (settled = true));
           const syncSettled = settled;
           const second = claude.use("desktop");
           const [a, b] = await Promise.all([first, second]);
           return {
             syncSettled,
             samePromise: first === second,
             sameObject: a === b,
             frozen: Object.isFrozen(a) && Object.isFrozen(a.fs),
             sample: typeof (await claude.use("sample")),
             tts: await claude.use("tts"),
             dictation: await claude.use("dictation"),
             unknown: await claude.use("teleport"),
             permissions: typeof (await claude.use("permissions")),
             claudeFrozen: Object.isFrozen(claude),
           };`,
        ),
      );
      expect(result).toEqual({
        syncSettled: false,
        samePromise: true,
        sameObject: true,
        frozen: true,
        sample: "function",
        tts: null,
        dictation: null,
        unknown: null,
        permissions: "object",
        claudeFrozen: true,
      });
      expect(artifact.callsTo("claude.use").map((call) => call.args[0])).toContain("teleport");
    } finally {
      await artifact.close();
    }
  });

  it("is missing entirely when the page runs without the runtime", async () => {
    const artifact = await openArtifact({ pagePath: fixture.pagePath, browser, runtime: false });
    try {
      expect(await artifact.page.evaluate("typeof window.claude")).toBe("undefined");
    } finally {
      await artifact.close();
    }
  });
});

describe("the viewer frame", () => {
  it("opens no dialogs, blocks other hosts and logs both", async () => {
    const artifact = await openArtifact({ pagePath: fixture.pagePath, browser, capabilities: {} });
    try {
      const result = value(
        await run(
          artifact,
          `const confirmed = confirm("Delete?");
           const answer = prompt("Name?");
           alert("hello");
           let fetched = "ok";
           try { await fetch("https://example.com/x.js"); } catch (error) { fetched = error.name; }
           return { confirmed, answer, fetched };`,
        ),
      );
      expect(result).toEqual({ confirmed: false, answer: null, fetched: "TypeError" });
      expect(artifact.callsTo(/^web\.(confirm|prompt|alert)$/).map((call) => call.api)).toEqual(["web.confirm", "web.prompt", "web.alert"]);
      expect(artifact.failedRequests.some((line) => line.startsWith("https://example.com/x.js"))).toBe(true);
    } finally {
      await artifact.close();
    }
  });

  it("lets the clipboard be written only from a click, and not at all when denied", async () => {
    const artifact = await openArtifact({ pagePath: fixture.pagePath, browser, capabilities: {} });
    try {
      expect(failure(await run(artifact, `await navigator.clipboard.writeText("no click");`)).name).toBe("NotAllowedError");
      value(await runOnClick(artifact, `return navigator.clipboard.writeText("from a click ✓");`));
      expect(artifact.clipboardText).toBe("from a click ✓");
      expect(failure(await runOnClick(artifact, `return navigator.clipboard.readText();`))).toBeDefined();
    } finally {
      await artifact.close();
    }
    const denied = await openArtifact({ pagePath: fixture.pagePath, browser, capabilities: {}, clipboard: "deny" });
    try {
      expect(failure(await runOnClick(denied, `return navigator.clipboard.writeText("x");`))).toBeDefined();
      expect(denied.clipboardText).toBeNull();
    } finally {
      await denied.close();
    }
  });

  it("sets the theme, the colour scheme and navigator.onLine, across a reload", async () => {
    const artifact = await openArtifact({
      pagePath: fixture.pagePath,
      browser,
      capabilities: {},
      theme: "light",
      colorScheme: "dark",
      online: false,
    });
    try {
      const read = `return {
        theme: document.documentElement.dataset.theme,
        dark: matchMedia("(prefers-color-scheme: dark)").matches,
        online: navigator.onLine,
      };`;
      expect(value(await run(artifact, read))).toEqual({ theme: "light", dark: true, online: false });
      await artifact.reload({ online: true });
      expect(value(await run(artifact, read))).toEqual({ theme: "light", dark: true, online: true });
      await artifact.reload();
      expect(value(await run<{ online: boolean }>(artifact, read)).online).toBe(true);
    } finally {
      await artifact.close();
    }
  });
});
