/**
 * The artifact runtime mock: loads a built artifact page in headless Chromium with a
 * stand-in for `window.claude` (`desktop`, `sample`, `tts`, `dictation`, `downloads` and the
 * built-in `permissions`), following the contracts in `src/platform/contract/*.d.ts`.
 *
 *   const artifact = await openArtifact({ pagePath: "dist/meridian.html", desktop: {} });
 *   await artifact.page.click("text=Import");
 *   expect(artifact.callsTo("desktop.fs.readFile")).toHaveLength(1);
 *   await artifact.close();
 *
 * Everything the page could touch lives in one sandbox folder under the system temporary
 * folder, removed by `close()`. See README.md for what differs from the real runtime.
 */

import { randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { Capabilities } from "./host/capabilities";
import { Chrome, snapshotMenu } from "./host/chrome";
import { Files } from "./host/files";
import { Host, type HostPaths } from "./host/host";
import { Processes } from "./host/processes";
import { installStubs } from "./host/stubs";
import { System } from "./host/system";
import { Windowing } from "./host/windowing";
import { ONLINE_OVERRIDE_KEY } from "./page/misc";
import { BULK_PREFIX, HOST_BINDING, MOCKED_CAPABILITIES, type HostRequest, type ShimConfig } from "./protocol";
import { ArtifactServer } from "./server";
import { assertFragment, inspectFragment } from "./skeleton";
import type {
  ArtifactHandle,
  Browser,
  DesktopMockOptions,
  DesktopState,
  OpenArtifactOptions,
  RuntimeCall,
  SampleMockOptions,
} from "./types";

export * from "./types";
export { wrapFragment, assertFragment, inspectFragment, SKELETON_RESET } from "./skeleton";

const SHIM_ENTRY = fileURLToPath(new URL("./page/shim.ts", import.meta.url));
const SHIM_GLOBAL = "__artifactMockShim";
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const TTS_VOICES = ["buttery", "airy", "glassy", "rounded"];
/** Children get a proxy that refuses every connection, so `curl` fails fast and offline. */
const DEAD_PROXY = "http://127.0.0.1:9";
/** Chromium draws WebGL with SwiftShader in headless mode only when allowed to. */
const DEFAULT_LAUNCH_ARGS = ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"];
const SESSION_ONLINE_KEY = "__artifactMockOnline";

let shimSource: Promise<string> | null = null;

/** The page half, bundled once per test process. */
function bundleShim(): Promise<string> {
  shimSource ??= esbuild
    .build({
      entryPoints: [SHIM_ENTRY],
      bundle: true,
      write: false,
      format: "iife",
      globalName: SHIM_GLOBAL,
      target: "es2022",
      platform: "browser",
      logLevel: "silent",
    })
    .then((result) => result.outputFiles[0].text);
  return shimSource;
}

/** Playwright is installed on the machine, not as a dependency of the repository. */
function loadPlaywright(): { chromium: { launch(options: Record<string, unknown>): Promise<Browser> } } {
  return createRequire(import.meta.url)("playwright");
}

/**
 * Launches headless Chromium the way `openArtifact` does (with WebGL through SwiftShader),
 * for a test file that opens many artifacts and passes it as `browser`.
 */
export function launchBrowser(launchArgs: string[] = []): Promise<Browser> {
  return loadPlaywright().chromium.launch({ headless: true, args: [...DEFAULT_LAUNCH_ARGS, ...launchArgs] });
}

/** Which capability names resolve a namespace in this view. */
function servedCapabilities(options: OpenArtifactOptions): Record<string, boolean> {
  const declared: Record<string, unknown> = options.capabilities ?? {
    ...(options.desktop ? { desktop: {} } : {}),
    ...(options.sample ? { sample: {} } : {}),
    ...(options.tts ? { tts: {} } : {}),
    ...(options.dictation ? { dictation: {} } : {}),
    ...(options.downloads ? { downloads: true } : {}),
  };
  const served: Record<string, boolean> = {};
  for (const name of MOCKED_CAPABILITIES) {
    // `permissions` is built in: every view has it unless the test says otherwise.
    const isDeclared = name === "permissions" ? true : name in declared && declared[name] !== false;
    served[name] = isDeclared && !(options.absent ?? []).includes(name);
  }
  return served;
}

function sampleOptions(options: OpenArtifactOptions): SampleMockOptions {
  if (typeof options.sample === "function") return { handler: options.sample };
  return options.sample ?? {};
}

export async function openArtifact(options: OpenArtifactOptions): Promise<ArtifactHandle> {
  const fragment = await fsp.readFile(options.pagePath, "utf8");
  assertFragment(fragment);
  const info = inspectFragment(fragment);
  const served = servedCapabilities(options);
  const sample = sampleOptions(options);

  // ----- the sandbox -----
  const sandboxRoot = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "artifact-mock-")));
  const home = options.home ? await fsp.realpath(options.home) : path.join(sandboxRoot, "home");
  const paths: HostPaths = {
    home,
    tmpdir: path.join(sandboxRoot, "tmp"),
    sandboxRoot,
    binDir: path.join(sandboxRoot, "bin"),
    stateDir: path.join(sandboxRoot, "state"),
    downloadsDir: path.join(sandboxRoot, "downloads"),
  };
  for (const dir of [paths.home, paths.tmpdir, paths.stateDir, paths.downloadsDir]) await fsp.mkdir(dir, { recursive: true });

  const given: DesktopMockOptions = options.desktop ?? {};
  const stubs = await installStubs(paths.binDir, {
    commands: given.childProcess?.commands,
    forceFallbackStubs: given.childProcess?.forceFallbackStubs,
  });
  const network = options.network ?? "blocked";
  const proxyEnv: Record<string, string> =
    network === "blocked"
      ? { http_proxy: DEAD_PROXY, https_proxy: DEAD_PROXY, HTTP_PROXY: DEAD_PROXY, HTTPS_PROXY: DEAD_PROXY, ALL_PROXY: DEAD_PROXY, no_proxy: "", NO_PROXY: "" }
      : {};
  const desktopOptions: DesktopMockOptions = {
    ...given,
    childProcess: { ...given.childProcess, env: { ...stubs.env, ...proxyEnv, ...given.childProcess?.env } },
  };

  // ----- the Node half -----
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const host = new Host(paths, desktopOptions, new Set(info.permissions));
  const files = new Files(host);
  await files.init();
  const processes = new Processes(host, files);
  const system = new System(host, files);
  const chrome = new Chrome(host);
  const windowing = new Windowing(host, viewport);
  const capabilities = new Capabilities(host, {
    served,
    sample,
    dictation: options.dictation ?? {},
    downloads: options.downloads ?? {},
  });
  let clipboardText: string | null = null;
  host.register("$clipboard.write", ([text]) => {
    clipboardText = String(text);
  });

  const token = randomBytes(16).toString("hex");
  const server = new ArtifactServer({
    pagePath: options.pagePath,
    files: options.files ?? {},
    token,
    crossOriginIsolated: options.crossOriginIsolated === true,
    host,
    filesModule: files,
    processes,
    capabilities,
  });
  await server.listen();
  const origin = server.origin;

  const config: ShimConfig = {
    bulkBase: `${origin}${BULK_PREFIX}/${token}`,
    streamBases: server.streamOrigins.map((lane) => `${lane}${BULK_PREFIX}/${token}`),
    served,
    useDelayMs: options.useDelayMs ?? 5,
    gestureRule: options.gestureRule ?? "strict",
    desktop: { mode: desktopOptions.installed === false ? "install-only" : "installed", platform: desktopOptions.platform ?? "darwin" },
    sample: {
      maxPromptBytes: 262_144,
      tools: sample.tools === false ? null : (sample.tools ?? { maxCount: 16 }),
      images: imagesDeclared(options.capabilities?.sample)
        ? { maxCount: 5, maxInputBytes: 20 * 1024 * 1024, mediaTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"] }
        : null,
      modelTiers: sample.modelTiers === undefined ? ["default", "complex", "quick", "inherit"] : sample.modelTiers,
      maxRounds: sample.maxRounds ?? 5,
      toolTimeoutMs: sample.toolTimeoutMs ?? 30_000,
    },
    tts: {
      startDelayMs: options.tts?.startDelayMs ?? 15,
      lineMs: options.tts?.lineMs ?? 40,
      voices: options.tts?.voices ?? TTS_VOICES,
      languages: options.tts?.languages === undefined ? ["en"] : options.tts.languages,
      outcome: options.tts?.outcome ?? null,
    },
    dictation: {
      startDelayMs: options.dictation?.startDelayMs ?? 20,
      stepMs: options.dictation?.stepMs ?? 60,
      script: options.dictation?.script ?? [],
    },
    web: { clipboard: options.clipboard ?? "allow", online: options.online ?? null, theme: options.theme ?? null },
  };

  // ----- the browser -----
  const ownBrowser = !options.browser;
  const browser = options.browser ?? (await launchBrowser(options.launchArgs));
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: options.deviceScaleFactor ?? 1,
    colorScheme: options.colorScheme ?? "dark",
    serviceWorkers: "block",
  });
  if (network === "blocked") {
    const own = new Set([origin, ...server.streamOrigins]);
    await context.route(
      (url: URL) => !own.has(url.origin),
      (route: { abort(code: string): Promise<void> }) => route.abort("namenotresolved"),
    );
  }
  await context.exposeFunction(HOST_BINDING, (request: HostRequest) => host.dispatch(request));
  if (options.runtime !== false) {
    const shim = await bundleShim();
    await context.addInitScript({
      content:
        `(() => {\n` +
        `  try {\n` +
        `    const forced = sessionStorage.getItem(${JSON.stringify(SESSION_ONLINE_KEY)});\n` +
        `    const online = forced === null ? ${JSON.stringify(config.web.online)} : forced === "true";\n` +
        `    if (typeof online === "boolean") window[${JSON.stringify(ONLINE_OVERRIDE_KEY)}] = online;\n` +
        `  } catch {}\n` +
        `})();\n` +
        `${shim}\n${SHIM_GLOBAL}.install(${JSON.stringify(config)});\n`,
    });
  }

  const page = await context.newPage();
  host.attach(page);
  const consoleMessages: { type: string; text: string }[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on("console", (message: { type(): string; text(): string }) => consoleMessages.push({ type: message.type(), text: message.text() }));
  page.on("pageerror", (error: Error) => pageErrors.push(String(error?.stack ?? error)));
  page.on("requestfailed", (request: { url(): string; failure(): { errorText: string } | null }) =>
    failedRequests.push(`${request.url()} (${request.failure()?.errorText ?? "failed"})`),
  );
  await page.goto(`${origin}/`, { waitUntil: "load" });

  let closed = false;
  const handle: ArtifactHandle = {
    page,
    context,
    browser,
    url: `${origin}/`,
    home: paths.home,
    tmpdir: paths.tmpdir,
    sandboxRoot,
    downloadsDir: paths.downloadsDir,
    title: info.title,
    declaredPermissions: info.permissions,
    warnings: info.warnings,
    calls: host.calls,
    prompts: host.prompts,
    mockErrors: host.internalErrors,
    callsTo(api) {
      return host.calls.filter((call) => (typeof api === "string" ? call.api === api : api.test(call.api)));
    },
    async waitForCall(api, { from = 0, timeoutMs = 10_000 } = {}) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = host.calls
          .slice(from)
          .find((call: RuntimeCall) => call.status !== "pending" && (typeof api === "string" ? call.api === api : api.test(call.api)));
        if (found) return found;
        if (Date.now() > deadline) throw new Error(`waitForCall: no settled call to ${String(api)} within ${timeoutMs} ms`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    consoleMessages,
    pageErrors,
    failedRequests,
    get clipboardText() {
      return clipboardText;
    },
    desktop: {
      state: (): DesktopState => ({
        permissions: host.permissions(),
        applicationMenu: chrome.applicationMenu ? snapshotMenu(chrome.applicationMenu) : null,
        popup: chrome.popup ? snapshotMenu(chrome.popup.template) : null,
        tray: chrome.tray
          ? {
              title: chrome.tray.title,
              toolTip: chrome.tray.toolTip,
              hasIcon: typeof chrome.tray.icon === "string",
              menu: chrome.tray.menu ? snapshotMenu(chrome.tray.menu) : null,
            }
          : null,
        shortcuts: [...chrome.shortcuts],
        notifications: [...chrome.notifications],
        dock: { icon: chrome.dockIcon, badge: chrome.dockBadge },
        window: {
          saved: { ...windowing.saved },
          applied: { ...windowing.applied },
          bounds: { ...windowing.bounds },
          visible: host.windowVisible,
          prints: windowing.prints,
          reloads: windowing.reloads,
        },
        shell: { opened: [...system.opened], shown: [...system.shown], trashed: [...system.trashed] },
        openedLinks: [...chrome.openedLinks],
        slotsInUse: host.slotsInUse,
        runningProcesses: processes.runningCount,
      }),
      setPermission: (name, state) => host.setPermission(name, state),
      newVersion: () => host.resetGrants(),
    },
    clickMenu: (...menuPath) => chrome.clickMenu(menuPath),
    clickTray: (...menuPath) => chrome.clickTray(menuPath),
    pressShortcut: (accelerator) => chrome.pressShortcut(accelerator),
    clickPopup: (...menuPath) => chrome.clickPopup(menuPath),
    dismissPopup: async () => chrome.dismissPopup(),
    dictation: {
      partial: async (text) => void (await host.emit("dictation.partial", text)),
      final: async (text) => void (await host.emit("dictation.final", text)),
      end: async (reason) => void (await host.emit("dictation.end", reason ?? null)),
    },
    tts: {
      end: async (reason) => void (await host.emit("tts.end", reason ?? null)),
    },
    async reload({ online } = {}) {
      if (online !== undefined) {
        await page.evaluate(
          ([key, value]: [string, string]) => sessionStorage.setItem(key, value),
          [SESSION_ONLINE_KEY, String(online)] as [string, string],
        );
      }
      await page.reload({ waitUntil: "load" });
    },
    async close() {
      if (closed) return;
      closed = true;
      processes.killAll();
      await context.close().catch(() => undefined);
      if (ownBrowser) await browser.close().catch(() => undefined);
      await server.close();
      if (!options.keepSandbox) await fsp.rm(sandboxRoot, { recursive: true, force: true });
    },
  };
  return handle;
}

function imagesDeclared(sampleCapability: unknown): boolean {
  return typeof sampleCapability === "object" && sampleCapability !== null && (sampleCapability as { images?: unknown }).images === true;
}
