/**
 * Public types of the artifact runtime mock: the options a test passes to `openArtifact`
 * and the handle it gets back. The shapes of the runtime itself come from
 * `src/platform/contract/*.d.ts`; nothing here redefines them.
 */

// Playwright is installed globally on the build machines, not as a dependency of this
// repository, so TypeScript cannot resolve its types here. With the import ignored these
// three types are `any`; they become the real ones as soon as "playwright" resolves.
// @ts-ignore TS2307 (see the comment above)
import type * as PW from "playwright";

import type {
  DesktopPermission,
  DictationStep,
  ModelTier,
  PermissionState,
  WireMenuItem,
  WireSampleRound,
} from "./protocol";

export type Page = PW.Page;
export type BrowserContext = PW.BrowserContext;
export type Browser = PW.Browser;

/**
 * What the person answers when a permission dialog would open, or the state it already has:
 * - `"grant"` / `"deny"`: the state starts at `"prompt"`; the first call that needs it asks
 *   and gets this answer.
 * - `"granted"` / `"denied"`: decided before the page loaded (an earlier launch).
 * - `"unavailable"`: turned off, or `"full-access"` refused in this window.
 */
export type PermissionPolicy = "grant" | "deny" | "unavailable" | "granted" | "denied";

export interface DesktopMockOptions {
  /**
   * `false`: the page is open in the Claude desktop app but not installed, so
   * `claude.use("desktop")` resolves an object holding only `install`. Default `true`.
   */
  installed?: boolean;
  install?: {
    /** What `install.state()` reads. Default `"installed"` when installed, else `"available"`. */
    state?: "available" | "installed" | "unavailable";
    /** What `install.request()` resolves after a click. Default `"installed"`. */
    request?: "installed" | "cancelled" | "unavailable" | "failed";
  };
  /** Per permission; one the page declares and this leaves out is `"grant"`. */
  permissions?: Partial<Record<DesktopPermission, PermissionPolicy>>;
  /**
   * Default `true`: once `"full-access"` is allowed, the other declared permissions whose
   * policy is `"grant"` read `"granted"` with no dialog, as the contract says usually happens.
   */
  fullAccessImpliesOthers?: boolean;
  /** How long a permission dialog stays up before the policy answers. Default 0. */
  promptDelayMs?: number;
  /**
   * For this long after each page load every desktop permission reads `"unavailable"` and a call
   * that needs one rejects `EPERM`, as in the real app while it signs in or learns the page's
   * version after a launch. Default 0.
   */
  permissionsUnknownMs?: number;
  /** What the person does in the Permissions dialog that `permissions.manage()` opens. */
  onManage?: (
    states: Record<DesktopPermission, PermissionState>,
  ) => Partial<Record<DesktopPermission, "granted" | "denied">> | void;
  platform?: "darwin" | "win32";
  arch?: string;
  os?: Partial<{
    release: string;
    hostname: string;
    username: string;
    cpus: number;
    totalmem: number;
    uptime: number;
  }>;
  fs?: {
    /** `readFile` of a larger file rejects `EFBIG`. Default: no cap. */
    readCapBytes?: number;
  };
  childProcess?: {
    /** Re-cut stdout and stderr into pieces of this many bytes before decoding. */
    chunkBytes?: number;
    /**
     * `"streaming"` (default) never splits a multi-byte character across chunks.
     * `"per-chunk"` decodes each chunk alone, so a split character becomes U+FFFD twice.
     */
    decoding?: "streaming" | "per-chunk";
    /** `exec` stops collecting and reports `truncated` beyond this. Default 1 MiB. */
    execMaxOutputBytes?: number;
    /** Extra environment for every child. */
    env?: Record<string, string>;
    /** Script text per command name, placed first on `PATH` (overrides stubs and real tools). */
    commands?: Record<string, string>;
    /** Use the fallback stub for these even though the real tool is installed. */
    forceFallbackStubs?: string[];
  };
  window?: {
    /** `true`: the window is still hidden for the install; `setOptions` only saves. */
    installing?: boolean;
    bounds?: { x: number; y: number; width: number; height: number };
    /** What `window.print()` resolves. Default `true`. */
    printResult?: boolean;
    /** Default `true`: a new window size also resizes the browser viewport. */
    resizeViewport?: boolean;
  };
  screen?: { width?: number; height?: number; scaleFactor?: number };
  dock?: {
    /** `setBadge` resolves this. Default `true`. */
    runningFromTile?: boolean;
  };
  /** `"wait"` (default): `Menu.popup` stays open until the test picks or dismisses it. */
  popup?: "wait" | "dismiss";
  /** Accelerators another app already holds: `globalShortcut.register` resolves `false`. */
  takenShortcuts?: string[];
}

export type SampleErrorCode = Claude.sample.SampleErrorCode;

/** One round of one `sample` call, as the test's handler sees it. */
export interface SampleCall extends WireSampleRound {
  /** The prompt string, or the content of the last user turn. */
  prompt: string;
}

export interface SampleReply {
  /** This round's text. */
  text?: string;
  /** Deliver this round's text in these pieces (default: `text` cut into three). */
  chunks?: string[];
  /** Ask the page to run these tools; the next round carries their results. */
  toolCalls?: { name: string; input?: Record<string, unknown> }[];
  truncated?: boolean;
  /** Reject the call. With `afterChunks`, that many pieces stream first. */
  error?: {
    code: SampleErrorCode;
    message?: string;
    afterChunks?: number;
    reason?: "usage_limit";
  };
  firstTextDelayMs?: number;
  chunkDelayMs?: number;
}

/** The scripted Claude. Return a string for a plain answer. Throw `{code}` to reject. */
export type SampleHandler = (
  call: SampleCall,
) => string | SampleReply | Promise<string | SampleReply>;

export interface SampleMockOptions {
  handler?: SampleHandler;
  /** `"grant"` (default) and `"deny"` answer the first call's dialog; `"granted"` skips it. */
  consent?: "grant" | "deny" | "granted";
  /**
   * How many requests one call may make. The last one must answer: its `mustAnswer` is
   * `true` and any tool calls the handler returns are dropped. Default 5.
   */
  maxRounds?: number;
  /**
   * Which named models answer and the tier each counts as. `"any"` (default) lets every
   * name answer, counted as `"quick"` for a haiku, `"default"` for a sonnet, else `"complex"`.
   * A name not listed falls back to `modelTier` and `modelApplied` stays absent.
   */
  models?: "any" | Record<string, ModelTier>;
  /** Tier substitutions, such as `{complex: "default"}` for a plan without the top tier. */
  tiers?: Partial<Record<ModelTier, ModelTier>>;
  /** `false`: this view cannot run page tools (`tools_unavailable`). Default 16 tools. */
  tools?: false | { maxCount: number };
  /** What `limits().modelTiers` reports; `null` leaves the member out. */
  modelTiers?: string[] | null;
  firstTextDelayMs?: number;
  chunkDelayMs?: number;
  toolTimeoutMs?: number;
}

export interface TtsMockOptions {
  /** Time in `"starting"`. Default 15 ms. */
  startDelayMs?: number;
  /** Time each line plays. Default 40 ms. */
  lineMs?: number;
  voices?: Claude.tts.Voice[];
  /** `null`: this build has no `languages()`. */
  languages?: string[] | null;
  /** Make every reading fail with this code instead of completing. */
  outcome?: { error: Claude.tts.ErrorCode; reason?: Claude.tts.EndReason };
}

export interface DictationMockOptions {
  /** `"grant"` (default), `"deny"` and `"dismiss"` answer the first `start()`. */
  consent?: "grant" | "deny" | "dismiss" | "granted";
  /** Phrases delivered once listening, one step every `stepMs`. */
  script?: DictationStep[];
  stepMs?: number;
  startDelayMs?: number;
}

export interface DownloadsMockOptions {
  /** What the viewer answers. Default `"accept"`. */
  answer?: "accept" | "decline";
  /** Reject every save with this code (for example `"host_unavailable"`). */
  error?: Claude.downloads.DownloadsErrorCode;
}

export interface OpenArtifactOptions {
  /** The published page: a fragment with no doctype, html, head or body tags. */
  pagePath: string;
  /** Supporting files published beside the page: published path to local file. */
  files?: Record<string, string>;
  /**
   * Mirrors the `capabilities` object given at publish time. When left out, the capabilities
   * that have mock options below are taken as declared.
   */
  capabilities?: Record<string, unknown>;
  /** Declared capabilities that still resolve `null` in this view, such as `["tts"]`. */
  absent?: string[];
  /** `false`: no `window.claude` at all, like a saved copy of the page. Default `true`. */
  runtime?: boolean;
  /** Becomes `~` for the page. Default: a new folder inside the mock's sandbox. */
  home?: string;
  desktop?: DesktopMockOptions;
  sample?: SampleHandler | SampleMockOptions;
  tts?: TtsMockOptions;
  dictation?: DictationMockOptions;
  downloads?: DownloadsMockOptions;
  viewport?: { width: number; height: number };
  deviceScaleFactor?: number;
  /** The system theme (`prefers-color-scheme`). */
  colorScheme?: "light" | "dark";
  /** An explicit choice in the viewer: sets `data-theme` on the root element. */
  theme?: "light" | "dark";
  /** What `navigator.onLine` reads. Default: left alone (`true`). */
  online?: boolean;
  /** `"deny"`: `navigator.clipboard.writeText` rejects, as older desktop apps do. */
  clipboard?: "allow" | "deny";
  /** `"blocked"` (default): every host but the page's own fails to resolve. */
  network?: "blocked" | "open";
  /** Serve the page cross-origin isolated (COOP and COEP headers). Default `false`. */
  crossOriginIsolated?: boolean;
  /** How long `claude.use()` takes to resolve. Default 5 ms. It is never synchronous. */
  useDelayMs?: number;
  /** How "call it straight from a click" is enforced. Default `"strict"`; see README. */
  gestureRule?: "strict" | "transient" | "off";
  /** Reuse a browser the test already launched. */
  browser?: Browser;
  launchArgs?: string[];
  /** Leave the sandbox folder on disk after `close()`, for debugging. */
  keepSandbox?: boolean;
}

/** One call the page made on the runtime, in the order the page made them. */
export interface RuntimeCall {
  seq: number;
  /** Dotted name, such as `claude.use`, `desktop.fs.readFile` or `sample.json`. */
  api: string;
  /** Arguments, with large strings cut, bytes as `{$bytes}` and functions as `"$function"`. */
  args: unknown[];
  status: "pending" | "ok" | "error";
  /** For a settled call: the summarised result. */
  result?: unknown;
  /** For a failed call: its code and whole message. */
  code?: string;
  error?: string;
}

/** A dialog the platform would have shown, and what the mock answered. */
export interface PromptRecord {
  kind:
    | "desktop-permission"
    | "desktop-manage"
    | "install"
    | "sample-consent"
    | "dictation-consent"
    | "download"
    | "permissions-request";
  subject: string;
  answer: string;
}

export interface MenuSnapshot {
  label?: string;
  role?: string;
  type?: string;
  accelerator?: string;
  checked?: boolean;
  enabled?: boolean;
  visible?: boolean;
  href?: string;
  submenu?: MenuSnapshot[];
}

export interface DesktopState {
  permissions: Record<DesktopPermission, PermissionState>;
  applicationMenu: MenuSnapshot[] | null;
  popup: MenuSnapshot[] | null;
  tray: { title?: string; toolTip?: string; hasIcon: boolean; menu: MenuSnapshot[] | null } | null;
  shortcuts: string[];
  notifications: { body: string }[];
  dock: { icon: { width: number; height: number; bytes: number } | null; badge: string };
  window: {
    saved: ClaudeDesktop.WindowOptions;
    applied: ClaudeDesktop.WindowOptions;
    bounds: ClaudeDesktop.Bounds;
    visible: boolean;
    prints: number;
    reloads: number;
  };
  shell: { opened: string[]; shown: string[]; trashed: { from: string; to: string }[] };
  /** Links a menu or menu bar item with `href` handed to the browser. */
  openedLinks: string[];
  slotsInUse: number;
  runningProcesses: number;
}

export interface ArtifactHandle {
  page: Page;
  context: BrowserContext;
  browser: Browser;
  /** The address the page is served from. */
  url: string;
  /** The fake home folder (`~` for the page) and temporary folder. Real paths on this machine. */
  home: string;
  tmpdir: string;
  /** Where the mock keeps everything it creates; removed by `close()`. */
  sandboxRoot: string;
  /** Files the page saved through the `downloads` capability land here. */
  downloadsDir: string;
  /** The page's `<title>`, or `null` when its first 8 KB hold none. */
  title: string | null;
  /** Permissions listed in the page's `claude-artifacts-manifest` tag. */
  declaredPermissions: DesktopPermission[];
  /** Ways the fragment departs from the publishing rules without being unpublishable. */
  warnings: string[];
  /** Every runtime call the page made, ordered. A live array: it grows as the page runs. */
  calls: RuntimeCall[];
  prompts: PromptRecord[];
  /**
   * Failures that are bugs in the mock or in the test's own handler rather than scripted
   * outcomes (an exception inside a host module, a sample handler that threw a non-coded
   * value). A test that passes should usually also expect this to be empty.
   */
  mockErrors: string[];
  callsTo(api: string | RegExp): RuntimeCall[];
  /** Resolves with the first settled call to `api` at or after index `from` (default 0). */
  waitForCall(
    api: string | RegExp,
    options?: { from?: number; timeoutMs?: number },
  ): Promise<RuntimeCall>;
  consoleMessages: { type: string; text: string }[];
  pageErrors: string[];
  /** Requests that failed, which under `network: "blocked"` includes every external one. */
  failedRequests: string[];
  /** The last text the page wrote with `navigator.clipboard.writeText`. */
  clipboardText: string | null;
  desktop: {
    state(): DesktopState;
    /** Change a permission from outside the page, as the app's Permissions dialog would. */
    setPermission(name: DesktopPermission, state: PermissionState): void;
    /** A newer published version loaded: every Allow goes back to `"prompt"`. */
    newVersion(): void;
  };
  /** Run an application menu item's `click`, named by the labels (or roles) on the way to it. */
  clickMenu(...path: string[]): Promise<void>;
  /** Run a menu bar item's `click`; with no labels, press the item itself. */
  clickTray(...path: string[]): Promise<void>;
  /** Press a registered global shortcut, or an application menu accelerator. */
  pressShortcut(accelerator: string): Promise<void>;
  /** Pick an item of the open `Menu.popup`, or close it without a pick. */
  clickPopup(...path: string[]): Promise<void>;
  dismissPopup(): Promise<void>;
  dictation: {
    partial(text: string): Promise<void>;
    final(text: string): Promise<void>;
    /** The viewer pressed the platform's Stop, or listening ended for `reason`. */
    end(reason?: Claude.dictation.EndReason): Promise<void>;
  };
  tts: {
    /** The viewer pressed the platform's Stop, or the reading ended for `reason`. */
    end(reason?: Claude.tts.EndReason): Promise<void>;
  };
  /** A new page load with the same home, storage and permission state: quit and open again. */
  reload(options?: { online?: boolean }): Promise<void>;
  close(): Promise<void>;
}

export type { DesktopPermission, DictationStep, ModelTier, PermissionState, WireMenuItem };
