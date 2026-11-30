/**
 * Page half of the `desktop` capability: the object `claude.use("desktop")` resolves.
 * Each member follows `src/platform/contract/desktop.d.ts`. Most are one request to the Node
 * half. What stays here is what cannot leave the page: `click` functions and shortcut
 * callbacks (kept by id), process listeners, and the checks that need a real click.
 */

import {
  FRAME_CONTROL,
  FRAME_STDERR,
  FRAME_STDOUT,
  parseAccelerator,
  type MenuClickItem,
  type ProcessControl,
  type WireMenuItem,
  type WireTrayOptions,
} from "../protocol";
import {
  asPick,
  bulkGet,
  bulkPost,
  bulkStream,
  deepFreeze,
  errno,
  getConfig,
  hadGesture,
  hostCall,
  nextSeq,
  onHostEvent,
  refuse,
} from "./bridge";

type AnyFunction = (...args: never[]) => unknown;
type ClickRegistry = Map<number, (item: MenuClickItem) => unknown>;

const MENU_ITEM_KEYS = ["label", "role", "type", "accelerator", "checked", "enabled", "visible", "href"] as const;
const TRAY_KEYS = ["icon", "iconIsTemplate", "title", "toolTip"] as const;

const clicks: Record<string, ClickRegistry> = {
  application: new Map(),
  popup: new Map(),
  tray: new Map(),
  dock: new Map(),
};
let trayClick: (() => unknown) | null = null;
const shortcutCallbacks = new Map<string, () => unknown>();
let menuItemCounter = 0;
let processCounter = 0;
/**
 * Part of every process id, new for each load of the page. The Node half remembers which ids
 * have finished, and the counter starts again after a reload, so without this a write to the
 * second load's "child-3" could be answered as if it were the first load's, already exited.
 */
const loadTag = Math.random().toString(36).slice(2, 8);

function rpc<T>(api: string): (...args: unknown[]) => Promise<T> {
  return (...args) => hostCall<T>(`desktop.${api}`, args);
}

/** Replaces each `click` with an id and names any key the contract does not list. */
function toWireMenu(template: unknown, registry: ClickRegistry): unknown {
  if (!Array.isArray(template)) return template;
  return template.map((raw: unknown) => {
    if (raw === null || typeof raw !== "object") return raw;
    const item = raw as Record<string, unknown>;
    const wire: WireMenuItem = { id: ++menuItemCounter, hasClick: typeof item.click === "function" };
    if (wire.hasClick) registry.set(wire.id, item.click as (item: MenuClickItem) => unknown);
    for (const key of MENU_ITEM_KEYS) {
      if (item[key] !== undefined) (wire as unknown as Record<string, unknown>)[key] = item[key];
    }
    if (item.submenu !== undefined) wire.submenu = toWireMenu(item.submenu, registry) as WireMenuItem[];
    const known = new Set<string>([...MENU_ITEM_KEYS, "submenu", "click"]);
    const unknownKeys = Object.keys(item).filter((key) => !known.has(key));
    if (unknownKeys.length > 0) wire.unknownKeys = unknownKeys;
    return wire;
  });
}

function buildMenus(): { Menu: ClaudeDesktop.Menu; tray: ClaudeDesktop.Tray; dock: ClaudeDesktop.Dock } {
  onHostEvent("menu.click", (payload) => {
    const { menu, id, item } = payload as { menu: string; id: number; item: MenuClickItem };
    const click = clicks[menu]?.get(id);
    return click ? asPick(() => click(item)) : undefined;
  });
  onHostEvent("tray.click", () => (trayClick ? asPick(trayClick) : undefined));

  const Menu: ClaudeDesktop.Menu = {
    async setApplicationMenu(template) {
      const registry: ClickRegistry = new Map();
      await hostCall("desktop.Menu.setApplicationMenu", [template === null ? null : toWireMenu(template, registry)]);
      clicks.application = registry;
    },
    async popup(template) {
      clicks.popup = new Map();
      await hostCall("desktop.Menu.popup", [toWireMenu(template, clicks.popup)]);
    },
  };

  const tray: ClaudeDesktop.Tray = {
    async set(options) {
      const registry: ClickRegistry = new Map();
      let wire: unknown = options;
      if (options !== null && typeof options === "object") {
        const raw = options as unknown as Record<string, unknown>;
        const built: WireTrayOptions = { hasClick: typeof raw.click === "function" };
        for (const key of TRAY_KEYS) {
          if (raw[key] !== undefined) (built as unknown as Record<string, unknown>)[key] = raw[key];
        }
        if (raw.menu !== undefined) built.menu = toWireMenu(raw.menu, registry) as WireMenuItem[];
        const known = new Set<string>([...TRAY_KEYS, "menu", "click"]);
        const unknownKeys = Object.keys(raw).filter((key) => !known.has(key));
        if (unknownKeys.length > 0) built.unknownKeys = unknownKeys;
        wire = built;
      }
      const result = await hostCall<boolean>("desktop.tray.set", [wire]);
      clicks.tray = registry;
      trayClick = typeof options?.click === "function" ? options.click : null;
      return result;
    },
    async remove() {
      await hostCall("desktop.tray.remove", []);
      clicks.tray = new Map();
      trayClick = null;
    },
  };

  const dock: ClaudeDesktop.Dock = {
    setIcon: rpc("app.dock.setIcon"),
    setBadge: rpc("app.dock.setBadge"),
    setProgress: rpc("app.dock.setProgress"),
    setMenu: (template) =>
      hostCall("desktop.app.dock.setMenu", [template === null ? null : toWireMenu(template, clicks.dock)]),
  };
  return { Menu, tray, dock };
}

function buildShortcuts(): ClaudeDesktop.GlobalShortcut {
  const platform = getConfig().desktop.platform;
  onHostEvent("shortcut", (id) => shortcutCallbacks.get(id as string)?.());
  return {
    async register(accelerator, callback) {
      if (typeof callback !== "function") {
        return refuse("desktop.globalShortcut.register", [accelerator, callback], errno("EINVAL", "callback must be a function"));
      }
      const registered = await hostCall<boolean>("desktop.globalShortcut.register", [accelerator]);
      const parsed = parseAccelerator(accelerator, platform);
      if (registered && parsed) shortcutCallbacks.set(parsed.id, callback);
      return registered;
    },
    async unregister(accelerator) {
      await hostCall("desktop.globalShortcut.unregister", [accelerator]);
      const parsed = parseAccelerator(accelerator, platform);
      if (parsed) shortcutCallbacks.delete(parsed.id);
    },
    async unregisterAll() {
      await hostCall("desktop.globalShortcut.unregisterAll", []);
      shortcutCallbacks.clear();
    },
  };
}

function buildFs(): ClaudeDesktop.Fs {
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  async function readFile(path: string, encoding?: "utf8" | "base64"): Promise<string | Uint8Array> {
    const response = await bulkGet("fs/read", nextSeq(), [path, encoding]);
    if (encoding === "base64") return response.text();
    const bytes = new Uint8Array(await response.arrayBuffer());
    return encoding === "utf8" ? decoder.decode(bytes) : bytes;
  }
  function write(what: "fs/write" | "fs/append", api: string) {
    return async (path: string, data: string | Uint8Array, encoding?: "utf8" | "base64"): Promise<void> => {
      if (typeof data === "string") {
        await bulkPost(what, nextSeq(), [path, encoding], data, "&data=text");
      } else if (ArrayBuffer.isView(data)) {
        const view = data as ArrayBufferView;
        await bulkPost(what, nextSeq(), [path, encoding], new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength));
      } else {
        await refuse(api, [path, data, encoding], errno("EINVAL", "data must be a string or a Uint8Array"));
      }
    };
  }
  return {
    readFile: readFile as ClaudeDesktop.Fs["readFile"],
    writeFile: write("fs/write", "desktop.fs.writeFile"),
    appendFile: write("fs/append", "desktop.fs.appendFile"),
    readdir: rpc("fs.readdir"),
    stat: rpc("fs.stat"),
    lstat: rpc("fs.lstat"),
    exists: rpc("fs.exists"),
    mkdir: rpc("fs.mkdir"),
    rm: rpc("fs.rm"),
    rmdir: rpc("fs.rmdir"),
    rename: rpc("fs.rename"),
    copyFile: rpc("fs.copyFile"),
    realpath: rpc("fs.realpath"),
  };
}

// ----- processes -----

type ProcessEvent = "stdout" | "stderr" | "exit" | "close" | "error";

interface ProcessCore {
  id: string;
  pid: Promise<number | null>;
  listen(event: ProcessEvent, listener: AnyFunction): void;
}

/** Cuts a byte stream back into the frames the Node half wrote. */
class FrameReader {
  private pending: Uint8Array | null = null;
  constructor(private readonly onFrame: (type: number, payload: Uint8Array) => void) {}

  push(chunk: Uint8Array): void {
    let data = chunk;
    if (this.pending) {
      data = new Uint8Array(this.pending.length + chunk.length);
      data.set(this.pending);
      data.set(chunk, this.pending.length);
      this.pending = null;
    }
    let at = 0;
    while (data.length - at >= 5) {
      const length = new DataView(data.buffer, data.byteOffset + at + 1, 4).getUint32(0);
      if (data.length - at - 5 < length) break;
      this.onFrame(data[at], data.subarray(at + 5, at + 5 + length));
      at += 5 + length;
    }
    if (at < data.length) this.pending = data.slice(at);
  }
}

/** Starts a process on the Node half and turns its framed stream into listener calls. */
function startProcess(kind: "child" | "pty", command: unknown, args: unknown, options: unknown): ProcessCore {
  const id = `${kind}-${loadTag}-${++processCounter}`;
  const seq = nextSeq();
  const listeners: Record<ProcessEvent, AnyFunction[]> = { stdout: [], stderr: [], exit: [], close: [], error: [] };
  const emit = (event: ProcessEvent, ...values: unknown[]): void => {
    for (const listener of [...listeners[event]]) {
      try {
        (listener as (...v: unknown[]) => unknown)(...values);
      } catch (error) {
        console.error(error);
      }
    }
  };
  let resolvePid: (pid: number | null) => void = () => {};
  const pid = new Promise<number | null>((resolve) => (resolvePid = resolve));
  let ended = false;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

  const onFrame = (type: number, payload: Uint8Array): void => {
    if (type === FRAME_STDOUT) emit("stdout", decoder.decode(payload));
    else if (type === FRAME_STDERR) emit("stderr", decoder.decode(payload));
    else if (type === FRAME_CONTROL) {
      const control = JSON.parse(decoder.decode(payload)) as ProcessControl;
      if (control.type === "started") resolvePid(control.pid);
      else if (control.type === "error") {
        ended = true;
        resolvePid(null);
        emit("error", new Error(control.message));
      } else if (control.type === "exit") emit("exit", control.code, control.signal);
      else if (control.type === "close") {
        ended = true;
        emit("close", control.code, control.signal);
      }
    }
  };

  void (async () => {
    let release = (): void => {};
    try {
      const stream = await bulkStream("proc/spawn", { seq, id, kind, command, args, options });
      release = stream.release;
      const response = stream.response;
      if (!response.ok || !response.body) throw new Error(`EIO: the mock's process channel answered ${response.status}`);
      const frames = new FrameReader(onFrame);
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        frames.push(value);
      }
      if (!ended) throw new Error("EIO: the process stream ended early");
    } catch (error) {
      if (ended) return;
      ended = true;
      resolvePid(null);
      emit("error", error instanceof Error ? error : new Error(String(error)));
    } finally {
      release();
    }
  })();

  return {
    id,
    pid,
    listen(event, listener) {
      if (typeof listener === "function") listeners[event].push(listener);
    },
  };
}

function buildProcesses(): { childProcess: ClaudeDesktop.ChildProcesses; pty: ClaudeDesktop.Pty } {
  const childProcess: ClaudeDesktop.ChildProcesses = {
    exec: rpc("childProcess.exec"),
    spawn(command, args, options) {
      const core = startProcess("child", command, args, options);
      const stream = (event: "stdout" | "stderr") => ({
        on(name: "data", listener: (chunk: string) => void): void {
          if (name === "data") core.listen(event, listener as AnyFunction);
        },
      });
      const child: ClaudeDesktop.ChildProcess = {
        pid: core.pid,
        stdout: stream("stdout"),
        stderr: stream("stderr"),
        stdin: {
          write: (data) => hostCall("desktop.childProcess.stdin.write", [core.id, data]),
          end: () => hostCall("desktop.childProcess.stdin.end", [core.id]),
        },
        on(event: "exit" | "close" | "error", listener: AnyFunction): void {
          if (event === "exit" || event === "close" || event === "error") core.listen(event, listener);
        },
        kill: (signal) => hostCall("desktop.childProcess.kill", [core.id, signal]),
      };
      return child;
    },
  };
  const pty: ClaudeDesktop.Pty = {
    spawn(file, args, options) {
      const core = startProcess("pty", file, args, options);
      return {
        pid: core.pid,
        onData: (listener) => core.listen("stdout", listener as AnyFunction),
        onExit: (listener) =>
          core.listen("close", ((code: number | null) => listener({ exitCode: code ?? 0 })) as AnyFunction),
        onError: (listener) => core.listen("error", listener as AnyFunction),
        write: (data) => hostCall("desktop.pty.write", [core.id, data]),
        resize: (cols, rows) => hostCall("desktop.pty.resize", [core.id, cols, rows]),
        kill: () => hostCall("desktop.pty.kill", [core.id]),
      };
    },
  };
  return { childProcess, pty };
}

function buildInstall(): ClaudeDesktop.Install {
  return {
    state: rpc("install.state"),
    request() {
      if (!hadGesture("recent")) {
        return refuse("desktop.install.request", [], errno("EPERM", "install.request() must come straight from a click or key press"));
      }
      return hostCall("desktop.install.request", []);
    },
  };
}

/** The `desktop` namespace: the whole API in the app's own window, only `install` elsewhere. */
export function buildDesktop(): ClaudeDesktop | { install: ClaudeDesktop.Install } {
  const install = buildInstall();
  if (getConfig().desktop.mode === "install-only") return deepFreeze({ install });

  const permissions = {
    state: rpc("permissions.state"),
    request: rpc("permissions.request"),
    manage() {
      if (!hadGesture("recent")) {
        return refuse<void>("desktop.permissions.manage", [], errno("EPERM", "permissions.manage() needs a click or key press in the window just before"));
      }
      return hostCall<void>("desktop.permissions.manage", []);
    },
  } as ClaudeDesktop.Permissions;

  const windowModule: ClaudeDesktop.AppWindow = {
    setOptions: rpc("window.setOptions"),
    getOptions: rpc("window.getOptions"),
    place: rpc("window.place"),
    show: rpc("window.show"),
    hide: rpc("window.hide"),
    getBounds: rpc("window.getBounds"),
    setBounds: rpc("window.setBounds"),
    print: rpc("window.print"),
    setIgnoreMouseEvents: rpc("window.setIgnoreMouseEvents"),
    setVisibleOnAllWorkspaces: rpc("window.setVisibleOnAllWorkspaces"),
  };

  const os: ClaudeDesktop.Os = {
    platform: rpc("os.platform"),
    arch: rpc("os.arch"),
    info: rpc("os.info"),
    release: rpc("os.release"),
    hostname: rpc("os.hostname"),
    homedir: rpc("os.homedir"),
    tmpdir: rpc("os.tmpdir"),
    username: rpc("os.username"),
    cpus: rpc("os.cpus"),
    totalmem: rpc("os.totalmem"),
    uptime: rpc("os.uptime"),
  };

  const { Menu, tray, dock } = buildMenus();
  const { childProcess, pty } = buildProcesses();
  const desktop: ClaudeDesktop = {
    install,
    permissions,
    window: windowModule,
    Menu,
    app: { dock },
    fs: buildFs(),
    childProcess,
    pty,
    os,
    shell: {
      openPath: rpc("shell.openPath"),
      showItemInFolder: rpc("shell.showItemInFolder"),
      trashItem: rpc("shell.trashItem"),
    },
    screen: {
      getCursorScreenPoint: rpc("screen.getCursorScreenPoint"),
      getAllDisplays: rpc("screen.getAllDisplays"),
    },
    globalShortcut: buildShortcuts(),
    notification: { show: rpc("notification.show") },
    tray,
  };
  return deepFreeze(desktop);
}
