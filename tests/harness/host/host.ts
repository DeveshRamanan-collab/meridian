/**
 * The Node half of the mock: one `Host` per opened artifact. It keeps the state the real
 * platform keeps outside the page (permission answers, the 32 shared slots, the call log)
 * and routes each call from the page to the module that implements it.
 */

import {
  DESKTOP_PERMISSIONS,
  EVENT_HOOK,
  type DesktopPermission,
  type HostRequest,
  type HostResponse,
  type PermissionState,
  type WireError,
} from "../protocol";
import type { DesktopMockOptions, PermissionPolicy, PromptRecord, RuntimeCall } from "../types";
import { CodedError, ErrnoError, einval, toWireError } from "./errors";

/** The few Playwright page methods the host itself calls. */
export interface PageLike {
  evaluate<A, R>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  reload(options?: { waitUntil?: "load" | "domcontentloaded" }): Promise<unknown>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  isClosed(): boolean;
}

export interface HostPaths {
  home: string;
  tmpdir: string;
  sandboxRoot: string;
  /** Stub commands, first on every child's PATH. */
  binDir: string;
  /** Where stub commands keep their own state (a fake Keychain, mounted images). */
  stateDir: string;
  downloadsDir: string;
}

export type Handler = (args: unknown[], call: RuntimeCall) => unknown | Promise<unknown>;

const SLOT_LIMIT = 32;
/** A page numbers its calls from 1 on every load; the log keeps loads in order with this stride. */
const SEQ_PER_LOAD = 1_000_000;

export class Host {
  readonly calls: RuntimeCall[] = [];
  readonly prompts: PromptRecord[] = [];
  /** Failures that are bugs in the mock or in a test's handler, not scripted outcomes. */
  readonly internalErrors: string[] = [];
  /** Bumped on every page load; state that ends with the page checks it. */
  loadId = 0;
  windowVisible = true;

  private readonly handlers = new Map<string, Handler>();
  private readonly loadListeners: (() => void | Promise<void>)[] = [];
  private readonly slots = new Map<string, string>();
  private readonly permissionState: Record<DesktopPermission, PermissionState>;
  private readonly pendingAsks = new Map<DesktopPermission, Promise<PermissionState>>();
  /** Until when (ms since the epoch) every desktop permission reads "unavailable" (`permissionsUnknownMs`). */
  private unknownUntil = 0;
  private readonly pageSideCalls = new Map<number, RuntimeCall>();
  private page: PageLike | null = null;

  constructor(
    readonly paths: HostPaths,
    readonly desktopOptions: DesktopMockOptions,
    /** Permissions listed in the page's manifest tag. */
    readonly declared: ReadonlySet<DesktopPermission>,
  ) {
    const initial = {} as Record<DesktopPermission, PermissionState>;
    for (const name of DESKTOP_PERMISSIONS) {
      initial[name] = declared.has(name) ? initialState(this.policy(name)) : "unavailable";
    }
    this.permissionState = initial;
    this.applyFullAccessImplication();
  }

  attach(page: PageLike): void {
    this.page = page;
  }

  // ----- call routing and the call log -----

  register(api: string, handler: Handler): void {
    if (this.handlers.has(api)) throw new Error(`mock: ${api} is registered twice`);
    this.handlers.set(api, handler);
  }

  /** Runs when the page (re)loads: processes, shortcuts and menus end with the page. */
  onPageLoad(listener: () => void | Promise<void>): void {
    this.loadListeners.push(listener);
  }

  async pageLoaded(): Promise<void> {
    this.loadId += 1;
    this.windowVisible = !this.desktopOptions.window?.installing;
    this.unknownUntil = Date.now() + (this.desktopOptions.permissionsUnknownMs ?? 0);
    for (const listener of this.loadListeners) await listener();
  }

  /** Adds a call to the log, keeping the log in the order the page made the calls. */
  record(seq: number, api: string, args: unknown[]): RuntimeCall {
    const call: RuntimeCall = { seq, api, args: summarize(args) as unknown[], status: "pending" };
    let index = this.calls.length;
    while (index > 0 && this.calls[index - 1].seq > seq) index -= 1;
    this.calls.splice(index, 0, call);
    return call;
  }

  settle(call: RuntimeCall, outcome: { value: unknown } | { error: unknown }): void {
    if ("error" in outcome) {
      const wire = toWireError(outcome.error);
      call.status = "error";
      call.code = wire.code;
      call.error = wire.message;
      if (!(outcome.error instanceof ErrnoError) && !(outcome.error instanceof CodedError)) {
        const code = (outcome.error as { code?: unknown })?.code;
        if (typeof code !== "string") {
          this.internalErrors.push(`${call.api}: ${String((outcome.error as Error)?.stack ?? outcome.error)}`);
        }
      }
    } else {
      call.status = "ok";
      call.result = summarize(outcome.value);
    }
  }

  /**
   * Answers one request from the page. A name starting with `$` is the mock talking to
   * itself (the two halves of one public call) and stays out of the call log.
   */
  async dispatch(request: HostRequest): Promise<HostResponse> {
    const seq = this.loadId * SEQ_PER_LOAD + request.seq;
    if (request.api.startsWith("$")) return this.dispatchInternal(seq, request);
    const call = this.record(seq, request.api, request.args);
    const handler = this.handlers.get(request.api);
    try {
      if (!handler) throw new ErrnoError("ENOSYS", `the mock has no implementation of ${request.api}`);
      const value = await handler(request.args, call);
      this.settle(call, { value });
      return { ok: true, value: value === undefined ? null : value };
    } catch (error) {
      this.settle(call, { error });
      return { ok: false, error: toWireError(error) };
    }
  }

  /** The sequence number a call from the current page load gets in the log. */
  logSeq(pageSeq: number): number {
    return this.loadId * SEQ_PER_LOAD + pageSeq;
  }

  private async dispatchInternal(seq: number, request: HostRequest): Promise<HostResponse> {
    try {
      if (request.api === "$hello") {
        await this.pageLoaded();
        return { ok: true, value: null };
      }
      if (request.api === "$log.begin") {
        // A call the page half carries out itself (sample, tts, claude.use): log it as begun.
        const [api, args] = request.args as [string, unknown[]];
        this.pageSideCalls.set(seq, this.record(seq, api, args ?? []));
        return { ok: true, value: null };
      }
      if (request.api === "$log.end") {
        const [outcome] = request.args as [{ value: unknown } | { error: WireError }];
        const call = this.pageSideCalls.get(seq);
        this.pageSideCalls.delete(seq);
        if (call && "error" in outcome) {
          call.status = "error";
          call.code = outcome.error.code;
          call.error = outcome.error.message;
        } else if (call) {
          this.settle(call, { value: (outcome as { value: unknown }).value });
        }
        return { ok: true, value: null };
      }
      const handler = this.handlers.get(request.api);
      if (!handler) throw new Error(`mock: no internal handler named ${request.api}`);
      const value = await handler(request.args, { seq, api: request.api, args: [], status: "pending" });
      return { ok: true, value: value === undefined ? null : value };
    } catch (error) {
      if (!(error instanceof ErrnoError) && !(error instanceof CodedError)) {
        this.internalErrors.push(`${request.api}: ${String((error as Error)?.stack ?? error)}`);
      }
      return { ok: false, error: toWireError(error) };
    }
  }

  /** Calls into the page half. Resolves with whatever the page's handler returned. */
  async emit(kind: string, payload: unknown): Promise<unknown> {
    const page = this.page;
    if (!page || page.isClosed()) return undefined;
    return page.evaluate(
      ([hook, k, p]) => {
        const fn = (window as unknown as Record<string, unknown>)[hook as string];
        if (typeof fn !== "function") throw new Error("the artifact mock is not installed in this page");
        return (fn as (kind: unknown, payload: unknown) => unknown)(k, p);
      },
      [EVENT_HOOK, kind, payload] as const,
    );
  }

  get pageOrNull(): PageLike | null {
    return this.page && !this.page.isClosed() ? this.page : null;
  }

  // ----- the 32 shared slots -----

  /** Running processes and terminals, shortcuts, the application menu, an open popup and the tray item each hold one. */
  takeSlot(key: string, kind: string): void {
    if (this.slots.has(key)) return;
    if (this.slots.size >= SLOT_LIMIT) {
      throw new ErrnoError("EAGAIN", `the artifact already holds ${SLOT_LIMIT} of its shared slots`);
    }
    this.slots.set(key, kind);
  }

  freeSlot(key: string): void {
    this.slots.delete(key);
  }

  freeSlotsOfKind(kind: string): void {
    for (const [key, k] of this.slots) if (k === kind) this.slots.delete(key);
  }

  get slotsInUse(): number {
    return this.slots.size;
  }

  // ----- desktop permissions -----

  policy(name: DesktopPermission): PermissionPolicy {
    return this.desktopOptions.permissions?.[name] ?? "grant";
  }

  permission(name: DesktopPermission): PermissionState {
    return this.permissionsUnknown() ? "unavailable" : this.permissionState[name];
  }

  permissions(): Record<DesktopPermission, PermissionState> {
    if (this.permissionsUnknown()) return Object.fromEntries(DESKTOP_PERMISSIONS.map((name) => [name, "unavailable"])) as Record<DesktopPermission, PermissionState>;
    return { ...this.permissionState };
  }

  /** True in the moment after a load while the app does not know the page's permissions yet (`permissionsUnknownMs`). */
  private permissionsUnknown(): boolean {
    return Date.now() < this.unknownUntil;
  }

  setPermission(name: DesktopPermission, state: PermissionState): void {
    this.permissionState[name] = state;
    this.applyFullAccessImplication();
  }

  /** A newer published version loaded: an Allow lasts one version, a refusal is kept. */
  resetGrants(): void {
    for (const name of DESKTOP_PERMISSIONS) {
      if (this.permissionState[name] === "granted") this.permissionState[name] = "prompt";
    }
  }

  /**
   * The gate every permission-needing call passes: proceeds when granted, asks when the
   * state is still `"prompt"`, and otherwise rejects `EPERM` (or `ENOTSUP` when the window
   * is hidden and the person cannot be asked).
   */
  async need(name: DesktopPermission): Promise<void> {
    let state = this.permission(name);
    if (state === "prompt") state = await this.ask(name);
    if (state === "granted") return;
    const why = !this.declared.has(name)
      ? `"${name}" is not listed in the page's claude-artifacts-manifest tag`
      : state === "denied"
        ? `the person did not allow "${name}"`
        : `"${name}" is unavailable in this window`;
    throw new ErrnoError("EPERM", why);
  }

  /** Opens the dialog for one permission still at `"prompt"` and returns the new state. */
  ask(name: DesktopPermission): Promise<PermissionState> {
    if (this.permission(name) !== "prompt") return Promise.resolve(this.permission(name));
    if (!this.windowVisible) {
      return Promise.reject(
        new ErrnoError("ENOTSUP", `the window is hidden, so the person cannot be asked for "${name}"`),
      );
    }
    const pending = this.pendingAsks.get(name);
    if (pending) return pending;
    const answer = (async (): Promise<PermissionState> => {
      const delay = this.desktopOptions.promptDelayMs ?? 0;
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      const state: PermissionState = this.policy(name) === "deny" ? "denied" : "granted";
      this.permissionState[name] = state;
      this.prompts.push({ kind: "desktop-permission", subject: name, answer: state });
      this.applyFullAccessImplication();
      return state;
    })();
    this.pendingAsks.set(name, answer);
    void answer.finally(() => this.pendingAsks.delete(name));
    return answer;
  }

  private applyFullAccessImplication(): void {
    if (this.desktopOptions.fullAccessImpliesOthers === false) return;
    if (this.permissionState["full-access"] !== "granted") return;
    for (const name of DESKTOP_PERMISSIONS) {
      if (this.permissionState[name] === "prompt" && this.policy(name) === "grant") {
        this.permissionState[name] = "granted";
      }
    }
  }
}

function initialState(policy: PermissionPolicy): PermissionState {
  if (policy === "granted" || policy === "denied" || policy === "unavailable") return policy;
  return "prompt";
}

/** Argument checks shared by the modules. */
export function stringArg(value: unknown, what: string): string {
  if (typeof value !== "string") throw einval(`${what} must be a string`);
  return value;
}

export function optionalObject(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw einval(`${what} must be an object`);
  return value as Record<string, unknown>;
}

export function isDesktopPermission(value: unknown): value is DesktopPermission {
  return typeof value === "string" && (DESKTOP_PERMISSIONS as readonly string[]).includes(value);
}

const MAX_LOGGED_STRING = 2000;

/** Makes a value safe and small enough to keep in the call log. */
export function summarize(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length > MAX_LOGGED_STRING
      ? `${value.slice(0, 200)}… (${value.length} characters)`
      : value;
  }
  if (value === null || typeof value !== "object") return typeof value === "function" ? "$function" : value;
  if (value instanceof Uint8Array) return { $bytes: value.byteLength };
  if (depth >= 6) return "$deep";
  if (Array.isArray(value)) {
    const items = value.slice(0, 50).map((item) => summarize(item, depth + 1));
    if (value.length > 50) items.push(`… (${value.length} items)`);
    return items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = summarize(item, depth + 1);
  }
  return out;
}
