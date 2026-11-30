/**
 * The bridge between the core worker and the page's Claude (src/workers/samplerpc.ts), over a
 * real MessageChannel: options and streamed text cross, tools run on the worker's side while
 * Claude calls them from the page, errors keep the platform's shape, cancelling aborts the
 * page's call, and a view without Claude or without tools is handled. Last, the real core uses
 * the bridge end to end.
 */
import { afterAll, describe, expect, it } from "vitest";
import type { AiTool, SamplerError } from "@/ai/sampler";
import { FABLE_MODEL } from "@/evidence/briefing";
import { MemoryFs } from "@/store/fs";
import { portSampler, serveSampler, type PageSample, type PageSampleInfo, type PageSampleOptions } from "@/workers/samplerpc";
import { makeReal } from "../contracts/real-core";

const ports: MessagePort[] = [];
afterAll(() => ports.forEach((p) => p.close()));

const FULL: PageSampleInfo = { tools: true, maxTools: 16, maxPromptBytes: 262_144 };

function bridge(page: ((input: unknown, o: PageSampleOptions) => Promise<unknown>) | null, info: PageSampleInfo = FULL) {
  const ch = new MessageChannel();
  ports.push(ch.port1, ch.port2);
  const sample: PageSample | null = page ? { info, call: page as PageSample["call"] } : null;
  const stop = serveSampler(Promise.resolve(sample), ch.port1);
  return { ...portSampler(ch.port2, { pollMs: 5 }), stop };
}

async function rejection(p: Promise<unknown>): Promise<SamplerError> {
  try {
    await p;
  } catch (e) {
    return e as SamplerError;
  }
  throw new Error("expected a rejection");
}

const ok = (text: string) => ({ text, truncated: false, modelApplied: FABLE_MODEL, modelTierApplied: "complex" });

describe("the sample bridge", () => {
  it("passes the options through and streams the text back", async () => {
    let seen: PageSampleOptions | undefined;
    let input: unknown;
    const { sampler } = bridge(async (i, o) => {
      input = i;
      seen = o;
      o.onText?.({ text: "Hel", delta: "Hel" });
      o.onText?.({ text: "Hello", delta: "lo" });
      return ok("Hello");
    });
    const streamed: string[] = [];
    const r = await sampler("Say hello", { model: FABLE_MODEL, modelTier: "complex", effort: "high", cache: false, onText: ({ text }) => streamed.push(text) });
    expect(r).toEqual(ok("Hello"));
    expect(input).toBe("Say hello");
    expect(seen).toMatchObject({ model: FABLE_MODEL, modelTier: "complex", effort: "high", cache: false });
    expect(seen!.signal).toBeInstanceOf(AbortSignal);
    expect(seen!.tools).toBeUndefined();
    expect(streamed).toEqual(["Hel", "Hello"]);
  });

  it("runs the tools on the worker's side when Claude calls them from the page", async () => {
    const ran: unknown[] = [];
    const tools: AiTool[] = [
      { name: "get_days", description: "Day rows.", inputSchema: { type: "object", properties: { from: { type: "string" } } }, execute: async (i) => (ran.push(i), { rows: [1, 2, 3] }) },
      { name: "broken", description: "Always fails.", execute: async () => Promise.reject(new Error("No such column.")) },
    ];
    let names: string[] = [];
    const { sampler } = bridge(async (_i, o) => {
      names = o.tools!.map((t) => t.name);
      expect(o.tools![0]).not.toHaveProperty("run"); // only name, description and schema cross
      const a = await o.tools![0]!.execute({ from: "2026-10-01" }, { signal: new AbortController().signal });
      const b = await o.tools![1]!.execute({}, { signal: new AbortController().signal }).catch((e: Error) => `Error: ${e.message}`);
      return ok(JSON.stringify({ a, b }));
    });
    const r = await sampler("Use the tools", { tools, cache: false });
    expect(names).toEqual(["get_days", "broken"]);
    expect(ran).toEqual([{ from: "2026-10-01" }]);
    expect(JSON.parse(r.text)).toEqual({ a: { rows: [1, 2, 3] }, b: "Error: No such column." });
  });

  it("drops the tools where the view cannot run them, and never sends a cache option with tools", async () => {
    let seen: PageSampleOptions | undefined;
    const tools: AiTool[] = [{ name: "t", description: "A tool.", execute: async () => 1 }];
    const none = bridge(async (_i, o) => ((seen = o), ok("fine")), { tools: false, maxTools: 0, maxPromptBytes: 262_144 });
    await none.sampler("x", { tools, cache: true });
    expect(seen!.tools).toBeUndefined();
    expect(seen!.cache).toBe(true);
    const some = bridge(async (_i, o) => ((seen = o), ok("fine")));
    await some.sampler("x", { tools, cache: true });
    expect(seen!.tools).toHaveLength(1);
    expect(seen).not.toHaveProperty("cache");
  });

  it("keeps the platform's error shape", async () => {
    const { sampler } = bridge(async () => Promise.reject({ code: "rate_limited", message: "Slow down.", text: "partial", reason: "usage_limit" }));
    expect(await rejection(sampler("x", {}))).toEqual({ code: "rate_limited", message: "Slow down.", text: "partial" });
    const thrown = bridge(async () => {
      throw new Error("boom");
    });
    expect(await rejection(thrown.sampler("x", {}))).toEqual({ code: "upstream_error", message: "boom" });
  });

  it("rejects every call where the view has no Claude", async () => {
    const { sampler, info } = bridge(null);
    expect(await info).toBeNull();
    expect((await rejection(sampler("x", {}))).code).toBe("capability_disabled");
  });

  it("stops the page's call when the worker cancels", async () => {
    let aborted = false;
    const { sampler } = bridge(
      (_i, o) =>
        new Promise((_r, reject) =>
          o.signal!.addEventListener("abort", () => {
            aborted = true;
            reject({ code: "cancelled", message: "Stopped." });
          }),
        ),
    );
    let stop = false;
    const p = sampler("x", { cancelled: () => stop });
    setTimeout(() => (stop = true), 20);
    expect((await rejection(p)).code).toBe("cancelled");
    await new Promise((r) => setTimeout(r, 20));
    expect(aborted).toBe(true);
    expect((await rejection(sampler("y", { cancelled: () => true }))).code).toBe("cancelled");
  });

  it("serves the real core's briefing end to end", async () => {
    let offered: string[] = [];
    const { sampler } = bridge(async (input, o) => {
      offered = o.tools!.map((t) => t.name);
      const r = (await o.tools!.find((t) => t.name === "run_method")!.execute({ method: "changepoints" }, { signal: new AbortController().signal })) as { id: string; result: { summary: string } };
      const sentence = `${r.result.summary.replace(/\.$/, "")} [${r.id}].`;
      expect(String(input)).toContain("Checked facts");
      return ok(JSON.stringify({ headline: sentence, changed: [{ title: "Shifts", body: sentence, ids: [r.id], maturity: "calculated", confidence: "medium" }] }));
    });
    const core = await makeReal(5, { fs: new MemoryFs(), sample: sampler });
    const week = (await core.briefing.weeks())[0]!;
    const b = await core.briefing.fable(week).done;
    expect(offered).toContain("run_method");
    expect(b.origin).toBe("fable");
    expect(b.changed).toHaveLength(1);
    expect(b.removed).toEqual([]);
  }, 120_000);
});
