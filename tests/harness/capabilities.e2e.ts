/**
 * Self-tests of the mock's other capabilities: `sample` (the scripted Claude), `tts`,
 * `dictation`, `downloads` and the built-in `permissions`, each against its `.d.ts`,
 * including the failures.
 *
 *   npx vitest run --config tests/harness/vitest.harness.config.ts tests/harness
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchBrowser, openArtifact, type ArtifactHandle, type Browser, type OpenArtifactOptions, type SampleCall } from "./index";
import { failure, run, runOnClick, value, writeFixture } from "./testkit";

let browser: Browser;
let fixture: Awaited<ReturnType<typeof writeFixture>>;
const CAPABILITIES = { sample: {}, tts: {}, dictation: {}, downloads: true };

beforeAll(async () => {
  browser = await launchBrowser();
  fixture = await writeFixture();
});

afterAll(async () => {
  await browser?.close();
  await fsp.rm(fixture.dir, { recursive: true, force: true });
});

async function open(options: Partial<OpenArtifactOptions> = {}): Promise<ArtifactHandle> {
  const artifact = await openArtifact({ pagePath: fixture.pagePath, browser, capabilities: CAPABILITIES, ...options });
  await run(
    artifact,
    `window.s = await claude.use("sample"); window.t = await claude.use("tts");
     window.dict = await claude.use("dictation"); window.dl = await claude.use("downloads");
     window.perm = await claude.use("permissions");`,
  );
  return artifact;
}

describe("sample", () => {
  it("streams the scripted answer and reports the model and tier", async () => {
    const seen: SampleCall[] = [];
    const artifact = await open({
      sample: {
        handler: (call) => {
          seen.push(call);
          return { chunks: ["Zoë ", "says ", "hi ✓"] };
        },
        tiers: { complex: "default" },
      },
    });
    try {
      const result = value(
        await run<Record<string, unknown>>(
          artifact,
          `const updates = [];
           const named = await s("Say hi", { model: "claude-fable-5-2", effort: "high", cache: false, onText: (u) => updates.push([u.text, u.delta]) });
           const tier = await s("Say hi", { modelTier: "complex", cache: false });
           return { updates, text: named.text, model: named.modelApplied, namedTier: named.modelTierApplied, tier: tier.modelTierApplied, tierModel: tier.modelApplied ?? null };`,
        ),
      );
      expect(result).toEqual({
        updates: [
          ["Zoë ", "Zoë "],
          ["Zoë says ", "says "],
          ["Zoë says hi ✓", "hi ✓"],
        ],
        text: "Zoë says hi ✓",
        model: "claude-fable-5-2",
        namedTier: "complex",
        tier: "default",
        tierModel: null,
      });
      expect(seen[0]).toMatchObject({ verb: "sample", prompt: "Say hi", options: { model: "claude-fable-5-2", effort: "high", streaming: true } });
      expect(artifact.prompts).toEqual([{ kind: "sample-consent", subject: "Allow this artifact to use Claude", answer: "granted" }]);
    } finally {
      await artifact.close();
    }
  });

  it("runs the page's tools for the rounds allowed, then forces an answer", async () => {
    const artifact = await open({
      sample: {
        maxRounds: 3,
        handler: (call) => (call.mustAnswer ? `done after ${call.toolResults.length} results` : { toolCalls: [{ name: "count", input: { n: call.round } }] }),
      },
    });
    try {
      const result = value(
        await run<{ text: string; inputs: unknown[] }>(
          artifact,
          `const inputs = [];
           const tools = [{ name: "count", description: "Counts.", execute: (input) => { inputs.push(input); return "counted " + input.n; } }];
           const answer = await s("Count", { tools });
           return { text: answer.text, inputs };`,
        ),
      );
      expect(result.inputs).toHaveLength(2);
      expect(result.text).toMatch(/^done after \d+ results$/);
      expect(failure(await run(artifact, `return s("Count", { cache: true, tools: [{ name: "x", description: "x", execute: () => "" }] });`)).code).toBe(
        "invalid_request",
      );
    } finally {
      await artifact.close();
    }
  });

  it("rejects with plain coded objects: cancelled, too large, scripted, not granted, invalid JSON", async () => {
    const artifact = await open({
      sample: {
        handler: (call) => {
          if (call.prompt === "limit") return { error: { code: "rate_limited" } };
          if (call.prompt === "slow") return { chunks: ["a", "b", "c", "d"], chunkDelayMs: 200 };
          return "not json at all";
        },
      },
    });
    try {
      const cancelled = failure(
        await run(artifact, `const c = new AbortController(); const p = s("slow", { cache: false, signal: c.signal, onText: () => c.abort() }); return p;`),
      );
      expect(cancelled).toMatchObject({ code: "cancelled", text: "a" });
      expect(cancelled.name).toBeUndefined();
      expect(failure(await run(artifact, `return s("x".repeat(262145), { cache: false });`)).code).toBe("prompt_too_large");
      expect(failure(await run(artifact, `return s("limit", { cache: false });`)).code).toBe("rate_limited");
      expect(failure(await run(artifact, `return s.json("json please", { cache: false });`))).toMatchObject({ code: "invalid_json", text: "not json at all" });
      const limits = value(await run<{ maxPromptBytes: number; tools?: { maxCount: number } }>(artifact, `return s.limits();`));
      expect(limits).toMatchObject({ maxPromptBytes: 262144, tools: { maxCount: 16 } });
    } finally {
      await artifact.close();
    }
    const refused = await open({ sample: { consent: "deny" } });
    try {
      expect(failure(await run(refused, `return s("hi");`)).code).toBe("not_granted");
      expect(value(await run(refused, `return perm.state("sample");`))).toBe("denied");
    } finally {
      await refused.close();
    }
  });

  it("answers sample.json with the parsed value and caches a repeated call", async () => {
    let calls = 0;
    const artifact = await open({
      sample: () => {
        calls += 1;
        return 'Here: {"ok": true, "n": 3}';
      },
    });
    try {
      expect(value(await run(artifact, `return s.json("give json");`))).toEqual({ ok: true, n: 3 });
      expect(value(await run(artifact, `return s.json("give json");`))).toEqual({ ok: true, n: 3 });
      expect(calls).toBe(1);
      value(await run(artifact, `return s.json("give json", { cache: false });`));
      expect(calls).toBe(2);
    } finally {
      await artifact.close();
    }
  });
});

describe("tts", () => {
  it("needs a click first, then speaks and reports its states", async () => {
    const artifact = await open({ tts: { lineMs: 400 } });
    try {
      expect(failure(await run(artifact, `return t.speak("Too early.");`)).code).toBe("no_gesture");
      const spoken = value(
        await runOnClick<{ played: number; states: string[] }>(
          artifact,
          `const states = [];
           const off = t.onState((e) => states.push(e.state));
           return t.speak("Hello.").then((r) => { off(); return { played: r.playedMs, states }; });`,
        ),
      );
      expect(spoken.played).toBeGreaterThan(0);
      expect(spoken.states).toEqual(expect.arrayContaining(["starting", "speaking", "idle"]));
      expect(value(await run(artifact, `return t.voices();`))).toEqual(["buttery", "airy", "glassy", "rounded"]);
      // The viewer presses the platform's Stop during a long reading.
      await artifact.page.evaluate(`window.ttsState = "idle"; t.onState((e) => (window.ttsState = e.state));`);
      const pending = runOnClick(artifact, `return t.speak("A long reading.");`);
      await artifact.page.waitForFunction(`window.ttsState === "speaking"`);
      await artifact.tts.end("viewer_stopped");
      expect(failure(await pending)).toMatchObject({ code: "stopped" });
    } finally {
      await artifact.close();
    }
  });
});

describe("dictation", () => {
  it("starts only straight from a click and delivers the scripted phrases", async () => {
    const artifact = await open({ dictation: { script: [{ partial: "hel" }, { partial: "hello" }, { final: "hello there" }], stepMs: 20 } });
    try {
      expect(failure(await run(artifact, `return dict.start();`)).code).toBe("no_gesture");
      await artifact.page.evaluate(`window.heard = []; dict.onPartial((e) => heard.push("p:" + e.text)); dict.onFinal((e) => heard.push("f:" + e.text));`);
      value(await runOnClick(artifact, `return window.dict.start();`));
      await artifact.page.waitForFunction(`window.heard.includes("f:hello there")`);
      await artifact.dictation.final("and more");
      value(await run(artifact, `return dict.stop();`));
      const heard = (await artifact.page.evaluate("window.heard")) as string[];
      // A settled phrase clears the live guess (an empty partial), and a later piece starts with a space.
      expect(heard.filter((item) => item !== "p:")).toEqual(["p:hel", "p:hello", "f:hello there", "f: and more"]);
      expect(heard).toContain("p:");
      // Waiting for anything that takes a task before start() is no longer straight from the click.
      // (An already-settled promise is not caught: see README.md.)
      value(await run(artifact, `return dict.stop();`));
      expect(failure(await runOnClick(artifact, `return new Promise((r) => setTimeout(r, 0)).then(() => window.dict.start());`)).code).toBe(
        "no_gesture",
      );
    } finally {
      await artifact.close();
    }
    const refused = await open({ dictation: { consent: "deny" } });
    try {
      expect(failure(await runOnClick(refused, `return window.dict.start();`)).code).toBe("not_granted");
    } finally {
      await refused.close();
    }
  });
});

describe("downloads", () => {
  it("saves allowed files into the test's folder and refuses the rest", async () => {
    const artifact = await open();
    try {
      expect(value(await run(artifact, `return dl.save({ filename: "report.json", data: '{"a":1}' });`))).toEqual({ status: "saved" });
      expect(await fsp.readFile(path.join(artifact.downloadsDir, "report.json"), "utf8")).toBe('{"a":1}');
      expect(failure(await run(artifact, `return dl.save({ filename: "run.exe", data: "x" });`)).code).toBe("rejected_extension");
      expect(failure(await run(artifact, `return dl.save({ filename: "empty.txt", data: "" });`)).code).toBe("bad_request");
      expect(value(await run(artifact, `return perm.state();`))).toMatchObject({ sample: "prompt", dictation: "prompt", downloads: "granted" });
    } finally {
      await artifact.close();
    }
    const declined = await open({ downloads: { answer: "decline" } });
    try {
      expect(failure(await run(declined, `return dl.save({ filename: "a.txt", data: "x" });`)).code).toBe("declined");
    } finally {
      await declined.close();
    }
  });
});
