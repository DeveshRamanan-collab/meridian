/**
 * Self-tests of the mock's `desktop`: permissions, install, fs, child processes and the
 * stub commands, os, shell, window, menus, the menu bar item, shortcuts, notifications,
 * the Dock and the terminal. Each checks what `src/platform/contract/desktop.d.ts` says,
 * including the failures.
 *
 *   npx vitest run --config tests/harness/vitest.harness.config.ts tests/harness
 */

import { promises as fsp } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchBrowser, openArtifact, type ArtifactHandle, type Browser, type DesktopMockOptions } from "./index";
import { failure, run, runOnClick, value, writeFixture } from "./testkit";

let browser: Browser;
let fixture: Awaited<ReturnType<typeof writeFixture>>;

beforeAll(async () => {
  browser = await launchBrowser();
  fixture = await writeFixture();
});

afterAll(async () => {
  await browser?.close();
  await fsp.rm(fixture.dir, { recursive: true, force: true });
});

async function open(desktop: DesktopMockOptions = {}): Promise<ArtifactHandle> {
  const artifact = await openArtifact({ pagePath: fixture.pagePath, browser, capabilities: { desktop: {} }, desktop });
  await run(artifact, `window.d = await claude.use("desktop");`);
  return artifact;
}

/** Runs `body` with `d` bound to the desktop namespace. */
const withDesktop = (body: string): string => `const d = window.d; ${body}`;

describe("permissions", () => {
  it("asks on the first call that needs one, and the policy answers", async () => {
    const artifact = await open({ permissions: { "full-access": "grant" } });
    try {
      const before = value(await run<Record<string, string>>(artifact, withDesktop(`return d.permissions.state();`)));
      expect(before).toEqual({ notifications: "prompt", shortcuts: "prompt", overlay: "unavailable", "menu-bar": "prompt", "full-access": "prompt" });
      value(await run(artifact, withDesktop(`return d.fs.exists("~");`)));
      expect(artifact.prompts).toEqual([{ kind: "desktop-permission", subject: "full-access", answer: "granted" }]);
      // Full access brings the other declared permissions with it, with no dialog.
      expect(artifact.desktop.state().permissions).toMatchObject({ "full-access": "granted", notifications: "granted", "menu-bar": "granted" });
      // An undeclared permission is refused.
      const overlay = failure(await run(artifact, withDesktop(`return d.window.setIgnoreMouseEvents(true);`)));
      expect(overlay.message).toMatch(/^EPERM: "overlay" is not listed/);
    } finally {
      await artifact.close();
    }
  });

  it("rejects EPERM when refused, and ENOTSUP while the window is hidden", async () => {
    const denied = await open({ permissions: { "full-access": "deny" } });
    try {
      expect(failure(await run(denied, withDesktop(`return d.fs.readdir("~");`))).message).toMatch(/^EPERM: /);
      expect(value(await run(denied, withDesktop(`return d.permissions.state("full-access");`)))).toBe("denied");
      expect(failure(await run(denied, withDesktop(`return d.permissions.state("teleport");`))).message).toMatch(/^EINVAL: /);
    } finally {
      await denied.close();
    }
    const installing = await open({ window: { installing: true } });
    try {
      expect(failure(await run(installing, withDesktop(`return d.fs.readdir("~");`))).message).toMatch(/^ENOTSUP: /);
    } finally {
      await installing.close();
    }
  });

  it("offers only install outside the installed app", async () => {
    const artifact = await open({ installed: false });
    try {
      expect(value(await run(artifact, withDesktop(`return Object.keys(d);`)))).toEqual(["install"]);
      expect(value(await run(artifact, withDesktop(`return d.install.state();`)))).toBe("available");
      expect(value(await runOnClick(artifact, `return window.d.install.request();`))).toBe("installed");
    } finally {
      await artifact.close();
    }
  });
});

describe("fs", () => {
  it("reads and writes under the fake home, as text and bytes", async () => {
    const artifact = await open({ fs: { readCapBytes: 1024 } });
    try {
      const result = value(
        await run<Record<string, unknown>>(
          artifact,
          withDesktop(`
            await d.fs.mkdir("~/a/b", { recursive: true });
            await d.fs.writeFile("~/a/b/note.txt", "Zoë’s ✓\\n", "utf8");
            await d.fs.appendFile("a/b/note.txt", "more\\n", "utf8");
            await d.fs.writeFile("~/a/bytes.bin", new Uint8Array([0, 255, 7]));
            const bytes = await d.fs.readFile("~/a/bytes.bin");
            const entries = await d.fs.readdir("~/a");
            const stat = await d.fs.stat("~/a/b/note.txt");
            await d.fs.rename("~/a/bytes.bin", "~/a/moved.bin");
            await d.fs.copyFile("~/a/moved.bin", "~/a/copy.bin");
            return {
              text: await d.fs.readFile("~/a/b/note.txt", "utf8"),
              base64: await d.fs.readFile("~/a/moved.bin", "base64"),
              bytes: Array.from(bytes),
              isBytes: bytes instanceof Uint8Array,
              entries: entries.map((e) => [e.name, e.isDirectory]).sort(),
              size: stat.size,
              isFile: stat.isFile,
              moved: [await d.fs.exists("~/a/bytes.bin"), await d.fs.exists("~/a/copy.bin")],
            };`),
        ),
      );
      expect(result).toEqual({
        text: "Zoë’s ✓\nmore\n",
        base64: "AP8H",
        bytes: [0, 255, 7],
        isBytes: true,
        entries: [
          ["b", true],
          ["bytes.bin", false],
        ],
        size: Buffer.byteLength("Zoë’s ✓\nmore\n"),
        isFile: true,
        moved: [false, true],
      });
      expect(await fsp.readFile(path.join(artifact.home, "a/b/note.txt"), "utf8")).toBe("Zoë’s ✓\nmore\n");

      const errors = await Promise.all(
        [
          `return d.fs.readFile("~/missing.txt", "utf8");`,
          `return d.fs.readFile("/etc/hostname", "utf8");`,
          `await d.fs.writeFile("~/big.bin", new Uint8Array(2048)); return d.fs.readFile("~/big.bin");`,
          `return d.fs.readFile("~/a/b/note.txt", "latin1");`,
          `return d.fs.rmdir("~/a");`,
        ].map(async (body) => failure(await run(artifact, withDesktop(body))).message?.split(":")[0]),
      );
      expect(errors).toEqual(["ENOENT", "EACCES", "EFBIG", "EINVAL", "ENOTEMPTY"]);
      value(await run(artifact, withDesktop(`return d.fs.rm("~/a", { recursive: true, force: true });`)));
      expect(await fsp.readdir(artifact.home)).toEqual(["big.bin"]);
    } finally {
      await artifact.close();
    }
  });
});

describe("childProcess", () => {
  it("streams string chunks without splitting a character, unless asked to", async () => {
    const text = "Zoë’s ✓ 小林 ".repeat(50);
    const spawnBody = `
      const p = d.childProcess.spawn("printf", ["%s", ${JSON.stringify(text)}]);
      const chunks = [];
      p.stdout.on("data", (c) => chunks.push(c));
      const [code] = await new Promise((resolve) => p.on("close", (...a) => resolve(a)));
      const joined = chunks.join("");
      return { code, chunks: chunks.length, joined, typeofChunk: typeof chunks[0] };`;
    const streaming = await open({ childProcess: { chunkBytes: 5 } });
    try {
      const out = value(await run<{ code: number; chunks: number; joined: string; typeofChunk: string }>(streaming, withDesktop(spawnBody)));
      expect(out.code).toBe(0);
      expect(out.typeofChunk).toBe("string");
      expect(out.chunks).toBeGreaterThan(10);
      expect(out.joined).toBe(text);
    } finally {
      await streaming.close();
    }
    const perChunk = await open({ childProcess: { chunkBytes: 5, decoding: "per-chunk" } });
    try {
      const out = value(await run<{ joined: string }>(perChunk, withDesktop(spawnBody)));
      expect(out.joined).not.toBe(text);
      expect(out.joined).toContain("�");
    } finally {
      await perChunk.close();
    }
  });

  it("takes stdin, kills, reports a missing command, and runs with the fake home", async () => {
    const artifact = await open({ os: { username: "fixture-user" } });
    try {
      const result = value(
        await run<Record<string, unknown>>(
          artifact,
          withDesktop(`
            const cat = d.childProcess.spawn("cat");
            let echoed = "";
            cat.stdout.on("data", (c) => (echoed += c));
            const catExited = new Promise((resolve) => cat.on("close", (...a) => resolve(a)));
            await cat.stdin.write("through stdin ✓");
            await cat.stdin.end();
            const catExit = await catExited;

            const sleeper = d.childProcess.spawn("sleep", ["30"]);
            const sleeperClosed = new Promise((resolve) => sleeper.on("close", (...a) => resolve(a)));
            await sleeper.pid;
            await sleeper.kill();
            const killed = await sleeperClosed;

            const missing = d.childProcess.spawn("no-such-command-f0");
            const missingError = await new Promise((resolve) => missing.on("error", (e) => resolve(e.message)));

            const env = await d.childProcess.exec('printf "%s|%s|%s|%s" "$HOME" "$PWD" "$USER" "$https_proxy"');
            const badSignal = await sleeper.kill("SIGUSR1").then(() => "ok", (e) => e.message);
            return { echoed, catExit, killed, missingError, env: env.stdout, badSignal };`),
        ),
      );
      expect(result.echoed).toBe("through stdin ✓");
      expect(result.catExit).toEqual([0, null]);
      expect(result.killed).toEqual([null, "SIGTERM"]);
      expect(result.missingError).toMatch(/^ENOENT: /);
      expect(result.env).toBe(`${artifact.home}|${artifact.home}|fixture-user|http://127.0.0.1:9`);
      expect(result.badSignal).toMatch(/^EINVAL: /);
    } finally {
      await artifact.close();
    }
  });

  it("execs with input, a timeout and an output cap", async () => {
    const artifact = await open({ childProcess: { execMaxOutputBytes: 1000 } });
    try {
      const result = value(
        await run<Record<string, { stdout?: string; code: number | null; signal: string | null; truncated: boolean }>>(
          artifact,
          withDesktop(`
            return {
              input: await d.childProcess.exec("tr a-z A-Z", { input: "shout" }),
              timeout: await d.childProcess.exec("sleep 5", { timeout: 100 }),
              capped: await d.childProcess.exec("yes | head -c 5000"),
            };`),
        ),
      );
      expect(result.input).toMatchObject({ stdout: "SHOUT", code: 0, truncated: false });
      expect(result.timeout).toMatchObject({ code: null, signal: "SIGTERM" });
      expect(result.capped.truncated).toBe(true);
      expect(result.capped.stdout?.length).toBe(1000);
    } finally {
      await artifact.close();
    }
  });

  it("holds at most 32 shared slots", async () => {
    const artifact = await open();
    try {
      const result = value(
        await run<{ started: number; refused: string }>(
          artifact,
          withDesktop(`
            const running = [];
            for (let i = 0; i < 32; i++) running.push(d.childProcess.spawn("sleep", ["30"]));
            await Promise.all(running.map((p) => p.pid));
            const extra = d.childProcess.spawn("sleep", ["30"]);
            const refused = await new Promise((resolve) => extra.on("error", (e) => resolve(e.message)));
            await Promise.all(running.map((p) => p.kill("SIGKILL")));
            return { started: running.length, refused };`),
        ),
      );
      expect(result).toMatchObject({ started: 32 });
      expect(result.refused).toMatch(/^EAGAIN: /);
    } finally {
      await artifact.close();
    }
  });
});

describe("stub commands", () => {
  it("stand in for macOS tools and for sqlite3, and a test can supply its own", async () => {
    const artifact = await open({ childProcess: { forceFallbackStubs: ["sqlite3"], commands: { mytool: 'echo "mine $1"' } } });
    try {
      const result = value(
        await run<Record<string, string | number>>(
          artifact,
          withDesktop(`
            const exec = async (c, input) => (await d.childProcess.exec(c, input ? { input } : {})).stdout.trim();
            const spawnIn = (cmd, args, stdin) => new Promise((resolve) => {
              const p = d.childProcess.spawn(cmd, args);
              let out = "";
              p.stdout.on("data", (c) => (out += c));
              p.stderr.on("data", (c) => (out += c));
              p.on("close", (code) => resolve({ code, out }));
              p.stdin.write(stdin).then(() => p.stdin.end());
            });
            await exec("say -o voice.aiff 'hello there'");
            const image = await spawnIn("hdiutil", ["create", "-size", "4m", "-fs", "APFS", "-encryption", "AES-256", "-stdinpass", "-volname", "Probe", "probe.dmg"], "secret\\u0000");
            // An image made from a folder holds a copy of it, and opens read-only where it is asked to.
            const home = await d.os.homedir();
            await d.fs.mkdir("~/to-seal");
            await d.fs.writeFile("~/to-seal/inside.txt", "sealed");
            const sealed = await spawnIn("/usr/bin/hdiutil", ["create", "-encryption", "AES-256", "-stdinpass", "-srcfolder", home + "/to-seal", "-format", "UDZO", "-volname", "Sealed", home + "/sealed.dmg"], "secret\\u0000");
            await d.fs.mkdir("~/sealed-open");
            const opened = await spawnIn("/usr/bin/hdiutil", ["attach", "-stdinpass", "-nobrowse", "-readonly", "-mountpoint", home + "/sealed-open", home + "/sealed.dmg"], "secret\\u0000");
            const inside = opened.code === 0 ? await d.fs.readFile("~/sealed-open/inside.txt", "utf8") : "";
            const closed = await spawnIn("/usr/bin/hdiutil", ["detach", home + "/sealed-open"], "");
            const keychain = await spawnIn("security", ["-i"], 'add-generic-password -s meridian-f0-probe -a probe -w value\\nfind-generic-password -s meridian-f0-probe -w\\ndelete-generic-password -s meridian-f0-probe\\n');
            return {
              aiff: (await d.fs.stat("~/voice.aiff")).size,
              swVers: await exec("sw_vers -productVersion"),
              cpu: await exec("sysctl -n machdep.cpu.brand_string"),
              osascript: await exec("osascript -e 'return 1 + 1'"),
              fileVault: (await spawnIn("/usr/bin/fdesetup", ["status"], "")).out.trim(),
              image: image.code,
              imageMade: await d.fs.exists("~/probe.dmg"),
              sealed: [sealed.code, opened.code, closed.code].join(" "),
              inside,
              keychain: keychain.out,
              sqlite: await exec("sqlite3 --version"),
              mine: await exec("mytool ok"),
            };`),
        ),
      );
      expect(result.aiff).toBeGreaterThan(0);
      expect(result.swVers).toBe("26.1");
      expect(result.cpu).toBe("Apple M4 Pro");
      expect(result.osascript).toBe("2");
      // A tool named by its full path in /usr/bin runs the same stand-in as its bare name.
      expect(result.fileVault).toBe("FileVault is On.");
      expect(result.image).toBe(0);
      expect(result.imageMade).toBe(true);
      expect(result.sealed).toBe("0 0 0");
      expect(result.inside).toBe("sealed");
      expect(result.keychain).toContain("value");
      expect(result.sqlite).toMatch(/node:sqlite stand-in/);
      expect(result.mine).toBe("mine ok");
      // The passphrase went on stdin, so no spawn's arguments hold it.
      expect(JSON.stringify(artifact.callsTo("desktop.childProcess.spawn"))).not.toContain("secret");
    } finally {
      await artifact.close();
    }
  });
});

describe("os and shell", () => {
  it("answers os from the options and trashes into ~/.Trash", async () => {
    const artifact = await open({ os: { username: "fixture-user", hostname: "fixture.local", cpus: 4 } });
    try {
      const result = value(
        await run<Record<string, unknown>>(
          artifact,
          withDesktop(`
            await d.fs.writeFile("~/old.txt", "x", "utf8");
            await d.fs.writeFile("~/run.sh", "echo", "utf8");
            await d.shell.trashItem("~/old.txt");
            const info = await d.os.info();
            return {
              platform: await d.os.platform(),
              info: [info.username, info.hostname, info.cpus, info.homedir],
              trashed: await d.fs.exists("~/.Trash/old.txt"),
              openScript: await d.shell.openPath("~/run.sh").then(() => "opened", (e) => e.message.split(":")[0]),
            };`),
        ),
      );
      expect(result).toEqual({
        platform: "darwin",
        info: ["fixture-user", "fixture.local", 4, artifact.home],
        trashed: true,
        openScript: "EPERM",
      });
      expect(artifact.desktop.state().shell.trashed).toHaveLength(1);
    } finally {
      await artifact.close();
    }
  });
});

describe("window", () => {
  it("reloads the page when setOptions changes what is applied", async () => {
    const artifact = await open();
    try {
      const answer = value(await run<{ reloading: boolean }>(artifact, withDesktop(`return d.window.setOptions({ titleBarStyle: "hiddenInset" });`)));
      expect(answer.reloading).toBe(true);
      await artifact.page.waitForFunction("window.clicks === 0 && !window.d");
      expect(artifact.desktop.state().window.reloads).toBe(1);
      await run(artifact, `window.d = await claude.use("desktop");`);
      const options = value(await run<{ options: Record<string, unknown> }>(artifact, withDesktop(`return d.window.getOptions();`)));
      expect(options.options).toMatchObject({ titleBarStyle: "hiddenInset" });
      expect(value(await run(artifact, withDesktop(`return d.window.print();`)))).toBe(true);
      expect(value(await run<{ width: number }>(artifact, withDesktop(`return d.window.getBounds();`))).width).toBe(1280);
    } finally {
      await artifact.close();
    }
  });
});

describe("menus, menu bar item, shortcuts, notifications, Dock", () => {
  it("keeps what the page set and lets the test act as the person", async () => {
    const artifact = await open({ takenShortcuts: ["Alt+Shift+T"] });
    try {
      const result = value(
        await run<Record<string, unknown>>(
          artifact,
          withDesktop(`
            window.picked = [];
            const noModifier = await d.Menu.setApplicationMenu([{ label: "File", submenu: [{ label: "Export", accelerator: "E" }] }])
              .then(() => "ok", (e) => e.message.split(":")[0]);
            await d.Menu.setApplicationMenu([
              { label: "File", submenu: [{ label: "Export", accelerator: "CmdOrCtrl+E", click: () => window.picked.push("export") }] },
              { role: "editMenu" },
            ]);
            await d.tray.set({ title: "Lab", menu: [{ label: "Show", click: () => window.picked.push("tray") }] });
            const registered = await d.globalShortcut.register("Alt+Shift+M", () => window.picked.push("shortcut"));
            const taken = await d.globalShortcut.register("Alt+Shift+T", () => {});
            const longBody = await d.notification.show({ body: "x".repeat(301) }).then(() => "ok", (e) => e.message.split(":")[0]);
            await d.notification.show({ body: "Done." });
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 64;
            await d.app.dock.setIcon(canvas.toDataURL("image/png"));
            await d.app.dock.setBadge("3");
            return { noModifier, registered, taken, longBody };`),
        ),
      );
      expect(result).toEqual({ noModifier: "EINVAL", registered: true, taken: false, longBody: "EINVAL" });
      await artifact.clickMenu("File", "Export");
      await artifact.pressShortcut("CmdOrCtrl+E");
      await artifact.clickTray("Show");
      await artifact.pressShortcut("Alt+Shift+M");
      expect(await artifact.page.evaluate("window.picked")).toEqual(["export", "export", "tray", "shortcut"]);
      const state = artifact.desktop.state();
      expect(state.applicationMenu?.map((item) => item.label ?? item.role)).toEqual(["File", "editMenu"]);
      expect(state.tray).toMatchObject({ title: "Lab", hasIcon: false });
      expect(state.shortcuts).toHaveLength(1);
      expect(state.notifications).toEqual([{ body: "Done." }]);
      expect(state.dock).toMatchObject({ icon: { width: 64, height: 64 }, badge: "3" });
      expect(artifact.mockErrors).toEqual([]);
    } finally {
      await artifact.close();
    }
  });
});

describe("pty", () => {
  it("runs a shell that echoes what it is sent", async () => {
    const artifact = await open();
    try {
      const out = value(
        await run<string>(
          artifact,
          withDesktop(`
            const term = d.pty.spawn("/bin/sh", [], { cols: 80, rows: 24 });
            let seen = "";
            term.onData((data) => (seen += data));
            await term.write("echo pty-ok\\nexit\\n");
            await new Promise((resolve) => term.onExit(resolve));
            return seen;`),
        ),
      );
      expect(out).toContain("pty-ok");
      expect(failure(await run(artifact, withDesktop(`return d.pty.spawn("/bin/sh", [], { cols: 1 }).pid.then(() => { throw new Error("no"); }, (e) => { throw e; });`)))).toBeDefined();
    } finally {
      await artifact.close();
    }
  });
});
