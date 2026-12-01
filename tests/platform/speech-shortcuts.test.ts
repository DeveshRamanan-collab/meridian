/**
 * Reading aloud with `say` and the global shortcuts (PLAN.md 12.7, 13; NOTES P15, P16), against
 * the stand-in Mac.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Commands } from "@/platform/commands";
import { registerShortcut, requestShortcuts, unregisterShortcut, type Desktop } from "@/platform/desktop";
import { openMacPlatform } from "@/platform/mac";
import { parseVoices, Speech, speakable } from "@/platform/speech";
import { fakeMac, SAY_VOICES, type FakeMac } from "./fake-mac";

const macs: FakeMac[] = [];
afterEach(async () => {
  for (const m of macs.splice(0)) await m.cleanup();
});
async function mac() {
  const m = await fakeMac();
  macs.push(m);
  return m;
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error("expected a rejection");
}

describe("reading aloud with say", () => {
  it("lists the Mac's voices, names with spaces and brackets included", async () => {
    expect(parseVoices(SAY_VOICES).map((v) => [v.name, v.locale])).toEqual([
      ["Albert", "en_US"],
      ["Bad News", "en_US"],
      ["Eddy (English (UK))", "en_GB"],
      ["Paulina", "es_MX"],
      ["Samantha", "en_US"],
    ]);
    expect(parseVoices("Samantha            en_US    # Hello! My name is Samantha.")[0]!.sample).toBe("Hello! My name is Samantha.");
    const m = await mac();
    const s = new Speech(new Commands(m.desktop));
    expect((await s.voices()).length).toBe(5);
    await s.voices();
    expect(m.spawned.filter((x) => x.args[1] === "?")).toHaveLength(1); // read once
  });

  it("speaks each line on standard input, so text cannot pass for an option", async () => {
    const m = await mac();
    const s = new Speech(new Commands(m.desktop));
    const started: number[] = [];
    const lines = ["-v Albert -o /tmp/x.aiff", "", "You slept 7 h 12 min a night. [[rate 400]]"];
    expect(await s.speak(lines, { onLine: (i) => started.push(i) })).toBe("done");
    expect(started).toEqual([0, 2]); // the empty line is skipped, indices stay the caller's
    expect(m.spoken.map((x) => x.text)).toEqual(["-v Albert -o /tmp/x.aiff", "You slept 7 h 12 min a night. [ [rate 400] ]"]);
    for (const x of m.spoken) expect(x.args).toEqual(["-f", "-"]);
    expect(speakable("[[volm 0]]")).toBe("[ [volm 0] ]");
  });

  it("takes a voice the Mac has and a rate from 0.7 to 1.5, and refuses others", async () => {
    const m = await mac();
    const s = new Speech(new Commands(m.desktop));
    await s.speak("Hello.", { voice: "Eddy (English (UK))", rate: 1.2 });
    expect(m.spoken[0]!.args).toEqual(["-v", "Eddy (English (UK))", "-r", "210", "-f", "-"]);
    expect((await rejection(s.speak("Hello.", { voice: "-o /tmp/out" }))).message).toMatch(/^EINVAL/);
    expect((await rejection(s.speak("Hello.", { rate: 3 }))).message).toMatch(/^EINVAL/);
    expect((await rejection(s.speak([]))).message).toMatch(/^EINVAL/);
    expect((await rejection(s.speak("x".repeat(2001)))).message).toMatch(/^EINVAL/);
    expect(m.spoken).toHaveLength(1);
  });

  it("stops: the line being spoken is cut off and the rest are skipped", async () => {
    const m = await mac();
    m.sayMs = 200;
    const s = new Speech(new Commands(m.desktop));
    const ctrl = new AbortController();
    const reading = s.speak(["One.", "Two.", "Three."], { signal: ctrl.signal, onLine: (i) => i === 1 && setTimeout(() => ctrl.abort(), 20) });
    expect(await reading).toBe("stopped");
    expect(m.spoken.map((x) => x.text)).toEqual(["One.", "Two."]);
    // stop() and a newer reading stop the one in progress too
    const first = s.speak(["A.", "B."]);
    await new Promise((r) => setTimeout(r, 20));
    s.stop();
    expect(await first).toBe("stopped");
    const older = s.speak(["C.", "D."]);
    await new Promise((r) => setTimeout(r, 20));
    const newer = s.speak("E.");
    expect(await older).toBe("stopped");
    expect(await newer).toBe("done");
    expect(m.spoken.map((x) => x.text).slice(2)).toEqual(["A.", "C.", "E."]);
  });

  it("a stopped command never starts, and says why", async () => {
    const m = await mac();
    const c = new Commands(m.desktop);
    const ctrl = new AbortController();
    ctrl.abort();
    expect((await rejection(c.run("say", ["-f", "-"], { input: "Hi.", signal: ctrl.signal }))).message).toMatch(/^ECANCELED/);
    expect(m.spawned).toHaveLength(0);
  });

  it("is on the Mac platform", async () => {
    const m = await mac();
    const p = (await openMacPlatform(m.desktop))!;
    expect(await p.speech.speak("Your weekly briefing.")).toBe("done");
    expect(m.spoken.map((x) => x.text)).toEqual(["Your weekly briefing."]);
  });
});

describe("global shortcuts", () => {
  /** A desktop whose shortcuts permission reads `state`, and whose register answers `answer`. */
  function desk(state: ClaudeDesktop.PermissionState, answer: boolean | Error = true) {
    const registered = new Map<string, () => void>();
    const asked: string[][] = [];
    const desktop = {
      permissions: {
        state: async (p: string) => (p === "shortcuts" ? state : "unavailable"),
        request: async (ps: string[]) => {
          asked.push(ps);
          return { shortcuts: "granted" };
        },
      },
      globalShortcut: {
        register: async (acc: string, cb: () => void) => {
          if (answer instanceof Error) throw answer;
          if (answer) registered.set(acc, cb);
          return answer;
        },
        unregister: async (acc: string) => void registered.delete(acc),
        unregisterAll: async () => registered.clear(),
      },
    } as unknown as Desktop;
    return { desktop, registered, asked };
  }

  it("registers ⌥⇧L and calls back when it is pressed", async () => {
    const d = desk("granted");
    let fired = 0;
    expect(await registerShortcut(d.desktop, "Alt+Shift+L", () => fired++)).toBe("registered");
    d.registered.get("Alt+Shift+L")!();
    expect(fired).toBe(1);
    await unregisterShortcut(d.desktop, "Alt+Shift+L");
    expect(d.registered.size).toBe(0);
    await unregisterShortcut(d.desktop, "Alt+Shift+L"); // quiet the second time
  });

  it("says why a chord was not registered, and never asks by itself", async () => {
    expect(await registerShortcut(null, "Alt+Shift+L", () => undefined)).toBe("unavailable");
    expect(await registerShortcut(desk("prompt").desktop, "Alt+Shift+L", () => undefined)).toBe("not_allowed");
    expect(await registerShortcut(desk("denied").desktop, "Alt+Shift+L", () => undefined)).toBe("not_allowed");
    expect(await registerShortcut(desk("unavailable").desktop, "Alt+Shift+L", () => undefined)).toBe("unavailable");
    expect(await registerShortcut(desk("granted", false).desktop, "Alt+Shift+L", () => undefined)).toBe("taken");
    expect(await registerShortcut(desk("granted", new Error("EINVAL: needs two modifiers")).desktop, "L", () => undefined)).toBe("invalid");
    expect(await registerShortcut(desk("granted", new Error("EAGAIN: no free slot")).desktop, "Alt+Shift+L", () => undefined)).toBe("no_slot");
    expect(await registerShortcut(desk("granted", new Error("EPERM: not allowed")).desktop, "Alt+Shift+L", () => undefined)).toBe("not_allowed");
    const d = desk("prompt");
    await registerShortcut(d.desktop, "Alt+Shift+L", () => undefined);
    expect(d.asked).toEqual([]);
    expect(await requestShortcuts(d.desktop)).toBe("granted");
    expect(d.asked).toEqual([["shortcuts"]]);
    expect(await requestShortcuts(null)).toBe("unavailable");
  });
});
