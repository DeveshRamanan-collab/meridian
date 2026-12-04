/**
 * Meridian as a Mac app (src/app/mac-app.ts and views/prefs/mac-rules.ts), under Node: what
 * the page does in the installed app's own window (sets the window's options once, the same
 * ones, and asks once for a quit and reopen when they were only saved), what it offers
 * outside it (the install button, a sentence, or one line), and the words for each.
 *
 * The platform layer's calls are the real ones from src/platform/desktop.ts, given a
 * stand-in `desktop` object that records what it is asked.
 */
import { afterEach, describe, expect, it } from "vitest";
import { QUICK_LOG_KEY, closeReopen, installMeridian, installRun, installShown, installWanted, macApp, macWindow, pointAtInstall, quickKey, quickKeyRun, reopenAsked, resetMacApp, setMacAppDeps, showMacApp, startMacApp, startQuickLogKey, stopQuickLogKey, turnOnQuickLogKey } from "@/app/mac-app";
import { MAC_APP_LINE, installWords, quickKeyWords, reopenWords, showsMacAppLine } from "@/app/views/prefs/mac-rules";
import { WINDOW_OPTIONS, type Desktop } from "@/platform/desktop";

type Answer = "installed" | "cancelled" | "unavailable" | "failed";

/** A page outside the app's own window: `desktop` holds only `install`. */
function outside(state: "available" | "installed" | "unavailable", answer: Answer | Error = "installed") {
  const asked: string[] = [];
  let settle: (() => void) | null = null;
  const desktop = {
    install: {
      state: async () => state,
      request: () => {
        asked.push("request");
        return new Promise<Answer>((resolve, reject) => {
          settle = () => (answer instanceof Error ? reject(answer) : resolve(answer));
        });
      },
    },
  } as unknown as Desktop;
  return { desktop, asked, answer: () => settle?.() };
}

/** The app's own window. `applied` is what `setOptions` reports; `differs` makes it say the window is being rebuilt. */
function inWindow(applied: "now" | "next_open" | Error, differs = false) {
  const options: unknown[] = [];
  const desktop = {
    install: { state: async () => "installed", request: async () => "installed" },
    window: {
      setOptions: async (o: unknown) => {
        options.push(o);
        if (applied instanceof Error) throw applied;
        return { applied, reloading: differs, options: o };
      },
    },
  } as unknown as Desktop;
  return { desktop, options };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  resetMacApp();
  delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
});

describe("in the app's own window", () => {
  it("sets the window's options once per load, the same ones every time, and lays the frame out around the window's buttons", async () => {
    const w = inWindow("now");
    setMacAppDeps({ openDesktop: async () => w.desktop });
    expect(macApp.value).toEqual({ kind: "checking" });
    expect(await startMacApp()).toEqual({ reloading: false });
    // A second call on the same load makes no second request.
    expect(await startMacApp()).toEqual({ reloading: false });
    expect(w.options).toHaveLength(1);
    expect(w.options[0]).toEqual({ ...WINDOW_OPTIONS });
    expect(macApp.value).toEqual({ kind: "window", look: "applied" });
    expect(macWindow.value).toBe(true);
    expect(reopenAsked.value).toBe(false);
    // Nothing about installing is said inside the app.
    expect(installWords(macApp.value, installRun.value)).toBeNull();
    expect(showsMacAppLine(macApp.value)).toBe(false);
  });

  it("says when the window is being rebuilt, so the page that is about to go does not open the vault", async () => {
    const w = inWindow("now", true);
    setMacAppDeps({ openDesktop: async () => w.desktop });
    expect(await startMacApp()).toEqual({ reloading: true });
    expect(macApp.value).toEqual({ kind: "window", look: "applied" });
  });

  it("asks once for a quit and reopen when the options were only saved, and keeps the plain layout until then", async () => {
    const stored = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
    const w = inWindow("next_open");
    setMacAppDeps({ openDesktop: async () => w.desktop });
    await startMacApp();
    expect(macApp.value).toEqual({ kind: "window", look: "next_open" });
    // The window still has its ordinary title bar, so the frame is not moved for buttons that are not there.
    expect(macWindow.value).toBe(false);
    expect(reopenAsked.value).toBe(true);
    closeReopen();
    expect(reopenAsked.value).toBe(false);

    // The page loads again in the same run of the app: the request stays put away.
    resetMacApp();
    setMacAppDeps({ openDesktop: async () => w.desktop });
    await startMacApp();
    expect(macApp.value).toEqual({ kind: "window", look: "next_open" });
    expect(reopenAsked.value).toBe(false);
  });

  it("carries on as an ordinary page when the window refuses its options", async () => {
    const w = inWindow(new Error("EINVAL: unknown window option"));
    setMacAppDeps({ openDesktop: async () => w.desktop });
    expect(await startMacApp()).toEqual({ reloading: false });
    expect(macWindow.value).toBe(false);
    expect(reopenAsked.value).toBe(false);
  });
});

describe("outside the app's own window", () => {
  it("offers the install where Claude can install the app, and asks straight from the press", async () => {
    const o = outside("available", "installed");
    setMacAppDeps({ openDesktop: async () => o.desktop });
    await startMacApp();
    expect(macApp.value).toEqual({ kind: "page", install: "available" });
    expect(macWindow.value).toBe(false);
    const before = installWords(macApp.value, installRun.value)!;
    expect(before.button).toBe("Install Meridian for Mac");
    expect(before.waiting).toBe(false);
    expect(before.result).toBeNull();

    installMeridian();
    // The request has been made before anything else could run: Claude takes it only from a click.
    expect(o.asked).toEqual(["request"]);
    expect(installRun.value).toBe("asking");
    const waiting = installWords(macApp.value, installRun.value)!;
    expect(waiting.button).toBe("Waiting for your answer");
    expect(waiting.waiting).toBe(true);
    // A second press while Claude's question is open asks nothing more.
    installMeridian();
    expect(o.asked).toEqual(["request"]);

    o.answer();
    await tick();
    expect(installRun.value).toBe("installed");
    const after = installWords(macApp.value, installRun.value)!;
    expect(after.button).toBeNull();
    expect(after.result?.tone).toBe("good");
    expect(after.result?.text).toMatch(/Claude is installing Meridian/);
    expect(after.result?.text).toMatch(/import your export again in the app/);
  });

  it("says nothing was installed after a no, and leaves the button for another press", async () => {
    const o = outside("available", "cancelled");
    setMacAppDeps({ openDesktop: async () => o.desktop });
    await startMacApp();
    installMeridian();
    o.answer();
    await tick();
    expect(installRun.value).toBe("cancelled");
    const words = installWords(macApp.value, installRun.value)!;
    expect(words.button).toBe("Install Meridian for Mac");
    expect(words.result).toEqual({ text: "Nothing was installed.", tone: "plain" });
    installMeridian();
    expect(o.asked).toEqual(["request", "request"]);
  });

  it("says where else to install it when the request fails", async () => {
    const o = outside("available", new Error("EPERM: not from a click"));
    setMacAppDeps({ openDesktop: async () => o.desktop });
    await startMacApp();
    installMeridian();
    o.answer();
    await tick();
    expect(installRun.value).toBe("failed");
    const words = installWords(macApp.value, installRun.value)!;
    expect(words.result?.tone).toBe("bad");
    expect(words.result?.text).toMatch(/could not be started.*Claude desktop app.*Install as app/);
    expect(words.button).toBe("Install Meridian for Mac");
  });

  it("says the app is on this Mac where it is, with nothing to press", async () => {
    const o = outside("installed");
    setMacAppDeps({ openDesktop: async () => o.desktop });
    await startMacApp();
    const words = installWords(macApp.value, installRun.value)!;
    expect(words.button).toBeNull();
    expect(words.note).toMatch(/installed on this Mac/);
    installMeridian();
    expect(o.asked).toEqual([]);
  });

  it("shows the one line where this window cannot install the app: a browser, or no desktop at all", async () => {
    const o = outside("unavailable");
    setMacAppDeps({ openDesktop: async () => o.desktop });
    await startMacApp();
    expect(macApp.value).toEqual({ kind: "page", install: "unavailable" });
    expect(installWords(macApp.value, installRun.value)).toBeNull();
    expect(showsMacAppLine(macApp.value)).toBe(true);
    expect(MAC_APP_LINE).toBe("Meridian works best as a Mac app, which you can install from the Claude desktop app.");

    resetMacApp();
    setMacAppDeps({ openDesktop: async () => null });
    await startMacApp();
    expect(macApp.value).toEqual({ kind: "page", install: "unavailable" });

    resetMacApp();
    setMacAppDeps({
      openDesktop: async () => {
        throw new Error("the capability did not load");
      },
    });
    await startMacApp();
    expect(macApp.value).toEqual({ kind: "page", install: "unavailable" });
  });
});

describe("the words", () => {
  it("say nothing before the page has looked", () => {
    expect(installWords({ kind: "checking" }, "idle")).toBeNull();
    expect(showsMacAppLine({ kind: "checking" })).toBe(false);
  });

  it("warn about a vault held in memory only when quitting would drop an import", () => {
    const plain = reopenWords(false);
    expect(plain.title).toBe("Quit Meridian and open it again");
    expect(plain.body).toMatch(/Command-Q/);
    expect(plain.body).not.toMatch(/memory/);
    expect(reopenWords(true).body).toMatch(/held in memory and will be gone/);
  });

  it("bring the offer into view when it is asked for by name, once", () => {
    showMacApp({ state: { kind: "page", install: "available" } });
    expect(installWanted.value).toBe(false);
    pointAtInstall();
    expect(installWanted.value).toBe(true);
    installShown();
    expect(installWanted.value).toBe(false);
  });
});

/**
 * The app's own window with global shortcuts: `permission` is the shortcuts permission,
 * `holder` another app holding the chord (register resolves false), `refuse` an error code the
 * register call rejects with. Records every call in order.
 */
function withShortcuts(o: { permission: "granted" | "prompt" | "denied" | "unavailable"; holder?: boolean; refuse?: string; answer?: "granted" | "denied" }) {
  const calls: string[] = [];
  let callback: (() => void) | null = null;
  const st = { permission: o.permission, holder: o.holder ?? false, answer: o.answer ?? "granted" };
  const desktop = {
    install: { state: async () => "installed", request: async () => "installed" },
    window: {
      setOptions: async (opt: unknown) => ({ applied: "now", reloading: false, options: opt }),
      show: async () => void calls.push("show"),
    },
    permissions: {
      state: async (name: string) => (name === "shortcuts" ? st.permission : "granted"),
      request: (names: string[]) => {
        calls.push(`request:${names.join(",")}`);
        if (st.permission === "prompt") st.permission = st.answer;
        return Promise.resolve({ shortcuts: st.permission });
      },
      manage: () => {
        calls.push("manage");
        st.permission = st.answer;
        return Promise.resolve();
      },
    },
    globalShortcut: {
      register: async (accelerator: string, cb: () => void) => {
        calls.push(`register:${accelerator}`);
        if (o.refuse) throw new Error(`${o.refuse}: refused`);
        if (st.holder) return false;
        callback = cb;
        return true;
      },
      unregister: async (accelerator: string) => {
        calls.push(`unregister:${accelerator}`);
        callback = null;
      },
    },
  } as unknown as Desktop;
  return { desktop, calls, st, press: () => callback?.() };
}

const settled = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

describe("the quick check-in's global key", () => {
  afterEach(async () => {
    await stopQuickLogKey();
  });

  it("is registered once per load in the app's own window, and brings the window up with the panel open when pressed", async () => {
    const d = withShortcuts({ permission: "granted" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    let opened = 0;
    expect(await startQuickLogKey(() => opened++)).toEqual({ kind: "on" });
    // A second call on the same load registers nothing more.
    await startQuickLogKey(() => opened++);
    expect(d.calls).toEqual([`register:${QUICK_LOG_KEY}`]);
    expect(QUICK_LOG_KEY).toBe("Alt+Shift+L");
    expect(quickKey.value).toEqual({ kind: "on" });

    d.press();
    expect(opened).toBe(1);
    expect(d.calls.at(-1)).toBe("show");
    d.press();
    expect(opened).toBe(2);

    const w = quickKeyWords(quickKey.value, quickKeyRun.value)!;
    expect(w.note).toBe("Press Option-Shift-L in any app to bring Meridian forward with the quick check-in open.");
    expect(w.button).toBeNull();
    await stopQuickLogKey();
    expect(d.calls.at(-1)).toBe(`unregister:${QUICK_LOG_KEY}`);
    expect(quickKey.value).toEqual({ kind: "none" });
  });

  it("is not registered outside the app's own window, and Settings says nothing about it there", async () => {
    const o = outside("available");
    setMacAppDeps({ openDesktop: async () => o.desktop });
    expect(await startQuickLogKey(() => undefined)).toEqual({ kind: "none" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)).toBeNull();
  });

  it("says nothing where the window has no global shortcuts", async () => {
    const d = withShortcuts({ permission: "unavailable" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    expect(await startQuickLogKey(() => undefined)).toEqual({ kind: "none" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)).toBeNull();
  });

  it("asks for shortcuts only from the press in Settings, in the same step, and then works", async () => {
    const d = withShortcuts({ permission: "prompt" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    let opened = 0;
    expect(await startQuickLogKey(() => opened++)).toEqual({ kind: "ask", denied: false });
    // Nothing was asked at start-up: the register call never asks by itself.
    expect(d.calls).toEqual([]);
    const before = quickKeyWords(quickKey.value, quickKeyRun.value)!;
    expect(before.button).toBe("Allow shortcuts");
    expect(before.note).toMatch(/Claude asks you first\. Inside this window, N opens the quick check-in\.$/);

    turnOnQuickLogKey();
    // The request was made before anything else could run: Claude asks only from a click.
    expect(d.calls).toEqual(["request:shortcuts"]);
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)).toMatchObject({ button: "Waiting for your answer", waiting: true });
    // A second press while the question is open asks nothing more.
    turnOnQuickLogKey();
    expect(d.calls).toEqual(["request:shortcuts"]);

    await settled();
    expect(d.calls).toEqual(["request:shortcuts", `register:${QUICK_LOG_KEY}`]);
    expect(quickKey.value).toEqual({ kind: "on" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)?.result).toEqual({ text: "Option-Shift-L now opens the quick check-in from any app.", tone: "good" });
    d.press();
    expect(opened).toBe(1);
  });

  it("after a no, offers Meridian's permissions instead of asking again", async () => {
    const d = withShortcuts({ permission: "prompt", answer: "denied" });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    await startQuickLogKey(() => undefined);
    turnOnQuickLogKey();
    await settled();
    expect(quickKey.value).toEqual({ kind: "ask", denied: true });
    const w = quickKeyWords(quickKey.value, quickKeyRun.value)!;
    expect(w.button).toBe("Open permissions");
    expect(w.result).toEqual({ text: "Global shortcuts were not turned on.", tone: "plain" });
    expect(w.note).toMatch(/^Global shortcuts are turned off for Meridian/);

    // The press opens the Permissions dialog, in the same step; the person turns shortcuts on there.
    d.st.answer = "granted";
    d.calls.length = 0;
    turnOnQuickLogKey();
    expect(d.calls).toEqual(["manage"]);
    await settled();
    expect(d.calls).toEqual(["manage", `register:${QUICK_LOG_KEY}`]);
    expect(quickKey.value).toEqual({ kind: "on" });
  });

  it("says when another app holds the key, and takes it on a later try once it is free", async () => {
    const d = withShortcuts({ permission: "granted", holder: true });
    setMacAppDeps({ openDesktop: async () => d.desktop });
    expect(await startQuickLogKey(() => undefined)).toEqual({ kind: "taken" });
    const w = quickKeyWords(quickKey.value, quickKeyRun.value)!;
    expect(w.note).toMatch(/^Another app already uses Option-Shift-L/);
    expect(w.button).toBe("Try again");

    turnOnQuickLogKey();
    await settled();
    expect(quickKey.value).toEqual({ kind: "taken" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)?.result).toEqual({ text: "Option-Shift-L is still in use by another app.", tone: "bad" });

    d.st.holder = false;
    turnOnQuickLogKey();
    await settled();
    expect(quickKey.value).toEqual({ kind: "on" });
    // Trying again asked for no permission: only the key was registered again.
    expect(d.calls.filter((c) => !c.startsWith("register"))).toEqual([]);
  });

  it("says when every shared slot is in use, and when the key was refused for another reason", async () => {
    const full = withShortcuts({ permission: "granted", refuse: "EAGAIN" });
    setMacAppDeps({ openDesktop: async () => full.desktop });
    expect(await startQuickLogKey(() => undefined)).toEqual({ kind: "full" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)?.button).toBe("Try again");
    await stopQuickLogKey();
    resetMacApp();

    const bad = withShortcuts({ permission: "granted", refuse: "EINVAL" });
    setMacAppDeps({ openDesktop: async () => bad.desktop });
    expect(await startQuickLogKey(() => undefined)).toEqual({ kind: "failed" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)?.note).toBe("Option-Shift-L could not be turned on. Inside this window, N opens the quick check-in.");
  });

  it("shows each state's words for the preview without a Mac", () => {
    showMacApp({ key: { kind: "ask", denied: false }, keyRun: "asking" });
    expect(quickKeyWords(quickKey.value, quickKeyRun.value)).toMatchObject({ title: "Quick check-in from any app", button: "Waiting for your answer", waiting: true });
  });
});
