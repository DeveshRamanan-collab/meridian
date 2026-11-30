/**
 * The real core across a message port, as the page sees it in the worker: the whole contract
 * suite through `connectCore` / `serveCore`, plus checks of the wire itself.
 */
import { describe, expect, it, vi } from "vitest";
import type { MeridianCore } from "@/contracts";
import { createMockMeridian } from "@/contracts/mock";
import { MemoryFs } from "@/store/fs";
import { openMeridian } from "@/workers/core/meridian";
import { connectCore, HANDLE_PATHS, serveCore, SUBSCRIPTION_PATHS, waitForHello } from "@/workers/rpc";
import { makeReal, REAL_PENDING } from "./real-core";
import { contractSuite } from "./suite";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

async function overPort(core: MeridianCore): Promise<MeridianCore> {
  const { port1, port2 } = new MessageChannel();
  serveCore(core, port2);
  const mode = await waitForHello(port1);
  return connectCore(port1, mode);
}

contractSuite("real over a message port", async ({ seed }) => overPort(await makeReal(seed)), {
  makeEmpty: async () => overPort(await openMeridian({ fs: new MemoryFs() })),
  pending: REAL_PENDING,
});

describe("the wire", () => {
  it("offers every member the core has, as the right kind of call", async () => {
    const real = createMockMeridian({ latencyMs: 0, timeScale: 0 });
    const remote = await overPort(real);
    expect(remote.mode).toBe("mock");
    for (const svc of ["ingest", "vault", "query", "evidence", "briefing", "ask", "logs", "engine"] as const) {
      expect(Object.keys(remote[svc]).sort(), svc).toEqual(Object.keys(real[svc]).sort());
    }
    for (const p of [...HANDLE_PATHS, ...SUBSCRIPTION_PATHS]) {
      const [svc, name] = p.split(".") as [keyof MeridianCore, string];
      expect(typeof (real[svc] as unknown as Record<string, unknown>)[name], p).toBe("function");
    }
  });

  it("streams progress, cancels and delivers subscriptions", async () => {
    const remote = await overPort(createMockMeridian({ latencyMs: 0, timeScale: 0.05 }));
    let changes = 0;
    const off = remote.vault.onChange(() => changes++);
    const h = remote.ingest.importArchive({ kind: "file", file: new Blob(["bytes of an export"]), name: "export.zip" });
    const phases: string[] = [];
    h.onProgress((p) => phases.push(p.phase));
    const r = await h.done;
    expect(r.outcome).toBe("published");
    expect(phases[0]).toBe("digest");
    expect(phases.at(-1)).toBe("done");
    await new Promise((res) => setTimeout(res, 20));
    expect(changes).toBeGreaterThan(0);
    off();
    const c = remote.ingest.importArchive({ kind: "file", file: new Blob(["another export"]), name: "export.zip" });
    c.cancel();
    expect((await c.done).outcome).toBe("cancelled");
  });

  it("passes errors through as the contract's error objects", async () => {
    const remote = await overPort(createMockMeridian({ latencyMs: 0, timeScale: 0 }));
    await expect(remote.evidence.fact("f:nothing.here:2026-W01")).rejects.toMatchObject({ code: "not_found" });
  });

  it("rejects waiting and later calls once the other side is gone", async () => {
    const { port1, port2 } = new MessageChannel();
    // Nobody answers on port2, so a call waits until the connection closes.
    port2.start();
    let close!: (e: { code: "cancelled"; message: string }) => void;
    const closed = new Promise<{ code: "cancelled"; message: string }>((r) => (close = r));
    const remote = connectCore(port1, "real", { closed });
    const waiting = remote.vault.info();
    const h = remote.ingest.importArchive({ kind: "file", file: new Blob([]), name: "x.zip" });
    close({ code: "cancelled", message: "The core was stopped." });
    await expect(waiting).rejects.toMatchObject({ code: "cancelled" });
    await expect(h.done).rejects.toMatchObject({ code: "cancelled" });
    await expect(remote.query.metrics()).rejects.toMatchObject({ code: "cancelled" });
    expect(() => remote.vault.onChange(() => {})()).not.toThrow();
    port1.close();
  });

  it("reports a worker that could not open the vault", async () => {
    const { port1, port2 } = new MessageChannel();
    const hello = waitForHello(port1, 5_000);
    port2.postMessage({ t: "fatal", message: "disk full" });
    await expect(hello).rejects.toMatchObject({ code: "storage_unavailable", message: expect.stringContaining("disk full") });
    port1.close();
  });
});
