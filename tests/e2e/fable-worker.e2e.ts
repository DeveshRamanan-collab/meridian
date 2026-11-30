/**
 * Claude through the core worker in a real browser (PLAN.md 24): the page starts the real core
 * with `createCore()`, which hands the core this view's `sample` capability over a message
 * channel. The harness's scripted Claude answers. It first calls the engine's `run_method` tool,
 * which runs in the worker, and then writes a briefing that cites the tool result and one of the
 * prompt's facts, plus one uncited number that must not reach the screen. The ledger must hold
 * the whole exchange. A second view, without Claude, must report that and answer offline.
 *
 *   npm run e2e -- tests/e2e/fable-worker
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPage } from "../../scripts/build.mjs";
import { generate } from "../../tools/generate/index";
import { openArtifact, type ArtifactHandle } from "../harness";
import type { SampleCall, SampleReply } from "../harness/types";

const ZONE = "Australia/Sydney";
const FABLE = "claude-fable-5-2";

let pagePath: string;
let b64: string;
const rounds: SampleCall[] = [];

/** The scripted Claude: one round of tools, then a briefing citing what it was given. */
function claude(call: SampleCall): SampleReply {
  rounds.push(call);
  if (call.round === 0 && !call.mustAnswer) return { toolCalls: [{ name: "run_method", input: { method: "changepoints", params: {} } }] };
  const prompt = call.prompt;
  const facts = prompt.split("## Checked facts (cite these ids)\n")[1]!.split("\n## ")[0]!;
  const fact = facts
    .split("\n")
    .map((l) => /^\[([^\]]+)\] ([^:;]+): ([^;]+)/.exec(l))
    .find((m) => m && /\d/.test(m[3]!) && !/\d/.test(m[2]!))!;
  const sentence = `Your ${fact[2]!.toLowerCase()} was ${fact[3]} [${fact[1]}].`;
  const tool = JSON.parse(call.toolResults[0]!.result) as { id: string; result: { summary: string } };
  const engine = `${tool.result.summary.replace(/\.$/, "")} [${tool.id}].`;
  return {
    text: JSON.stringify({
      headline: sentence,
      changed: [
        { title: "From the facts", body: `${sentence} You also took 123457 steps one day.`, ids: [fact[1]], maturity: "calculated", confidence: "high" },
        { title: "From the engine", body: engine, ids: [tool.id], maturity: "calculated", confidence: "medium" },
      ],
    }),
  };
}

interface Run {
  status: { claude: boolean; tools: boolean; model: string };
  briefing: { origin: string; model?: string; headline: string; changed: { title: string; body: string; ids: string[] }[]; removed: { text: string }[]; ledgerId?: string };
  ledger: { id: string; feature: string; outcome: string; toolCount: number; modelApplied: string | null }[];
  entry: { payloadBytes: number; tools: { name: string; id: string }[] };
}

/** Starts the core, imports the export and asks for the briefing, on the page. */
async function drive(a: ArtifactHandle, withBriefing: boolean) {
  return a.page.evaluate(
    async ({ b64, zone, withBriefing }: { b64: string; zone: string; withBriefing: boolean }) => {
      type Core = import("../../src/contracts/clients").MeridianCore;
      const t = (globalThis as unknown as { __meridianTest: { createCore: (o?: unknown) => Promise<Core>; stopCore: () => void } }).__meridianTest;
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const core = await t.createCore({ zone });
      const r = await core.ingest.importArchive({ kind: "file", file: new Blob([bytes]), name: "export.zip" }).done;
      if (r.outcome !== "published") throw new Error(`import ${r.outcome}`);
      const status = await core.ai.status();
      const week = (await core.briefing.weeks())[0]!;
      if (!withBriefing) {
        let code = "";
        await core.briefing.fable(week).done.catch((e: { code: string }) => (code = e.code));
        const answer = await core.ask.ask({ question: "How was my week?" }).done;
        const ledger = await core.ai.ledger();
        t.stopCore();
        return { status, code, mode: answer.mode, fallback: answer.fallback, ledger: ledger.length };
      }
      const briefing = await core.briefing.fable(week).done;
      const ledger = await core.ai.ledger();
      const full = await core.ai.ledgerEntry(briefing.ledgerId!);
      t.stopCore();
      return { status, briefing, ledger, entry: { payloadBytes: new TextEncoder().encode(full.payload ?? "").length, tools: full.tools.map((x) => ({ name: x.name, id: x.id })) } };
    },
    { b64, zone: ZONE, withBriefing },
  );
}

beforeAll(async () => {
  const built = await buildPage({ entry: "tests/e2e/core-worker.entry.ts", out: "tests/e2e/dist", title: "Core worker check", file: "core-worker.html", dev: false, manifest: { permissions: [] } });
  pagePath = built.outFile;
  b64 = Buffer.from(generate("patterns", 0, { format: "zip", seed: 5 }).bytes).toString("base64");
}, 120_000);

describe("Claude through the core worker", () => {
  let a: ArtifactHandle;
  let run: Run;
  afterAll(async () => a?.close());

  it("writes a briefing whose every number passed the checks", async () => {
    a = await openArtifact({ pagePath, capabilities: { sample: {} }, sample: { handler: claude, consent: "granted" }, viewport: { width: 800, height: 600 } });
    await a.page.waitForFunction(() => !!(globalThis as { __meridianTest?: unknown }).__meridianTest);
    run = (await drive(a, true)) as Run;
    expect(run.status).toEqual({ claude: true, tools: true, model: FABLE });
    expect(run.briefing.origin).toBe("fable");
    expect(run.briefing.model).toBe(FABLE);
    expect(run.briefing.changed.map((c) => c.title)).toEqual(["From the facts", "From the engine"]);
    expect(run.briefing.changed[0]!.body).not.toContain("123457");
    expect(run.briefing.removed.map((r) => r.text)).toEqual(["You also took 123457 steps one day."]);
    expect(run.briefing.changed[1]!.ids[0]).toMatch(/^r:engine:changepoints:/);
  }, 180_000);

  it("asked for Fable 5.2 with the read-only tools, and the tool ran in the worker", () => {
    expect(rounds.length).toBe(2);
    expect(rounds[0]!.options).toMatchObject({ model: FABLE, modelTier: "complex", effort: "high", streaming: true });
    expect(rounds[0]!.options.tools.map((x) => x.name).sort()).toEqual(["get_days", "get_logs", "get_night", "get_receipt", "get_series", "get_workout", "list_metrics", "run_method"]);
    expect(rounds[1]!.toolResults[0]!.isError).toBe(false);
  });

  it("keeps the whole exchange in the Transparency Ledger", () => {
    expect(run.ledger).toHaveLength(1);
    expect(run.ledger[0]).toMatchObject({ id: run.briefing.ledgerId, feature: "briefing", outcome: "ok", toolCount: 1, modelApplied: FABLE });
    expect(run.entry.payloadBytes).toBeGreaterThan(10_000);
    expect(run.entry.payloadBytes).toBeLessThanOrEqual(262_144);
    expect(run.entry.tools).toEqual([{ name: "run_method", id: run.briefing.changed[1]!.ids[0] }]);
    console.log(`fable through the worker: prompt ${(run.entry.payloadBytes / 1024).toFixed(0)} KB, ${rounds.length} rounds`);
  });
});

describe("a view without Claude", () => {
  it("says so, refuses Fable's briefing and answers Ask offline, recording nothing", async () => {
    const a = await openArtifact({ pagePath, capabilities: {}, viewport: { width: 800, height: 600 } });
    try {
      await a.page.waitForFunction(() => !!(globalThis as { __meridianTest?: unknown }).__meridianTest);
      const r = (await drive(a, false)) as { status: Run["status"]; code: string; mode: string; fallback: boolean; ledger: number };
      expect(r.status).toEqual({ claude: false, tools: false, model: FABLE });
      expect(r.code).toBe("permission_denied");
      expect(r.mode).toBe("offline");
      expect(r.fallback).toBe(true);
      expect(r.ledger).toBe(0);
    } finally {
      await a.close();
    }
  }, 180_000);
});
