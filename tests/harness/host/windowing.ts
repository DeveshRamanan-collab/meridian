/**
 * `desktop.window` and `desktop.screen` on the Node side. The mock keeps the window's saved
 * and applied options and its bounds, checks options by the rules in `desktop.d.ts`, and
 * reloads the page when `setOptions` is given options that differ from the applied ones.
 */

import { stableJson } from "../protocol";
import { ErrnoError, einval } from "./errors";
import { optionalObject, type Host } from "./host";

type Kind = "boolean" | "number" | "point" | "color" | readonly string[];

const VIBRANCY = [
  "under-window", "under-page", "sidebar", "content", "hud", "popover", "window",
  "titlebar", "header", "menu", "sheet", "selection", "tooltip", "fullscreen-ui",
] as const;

const OPTION_KINDS: Record<string, Kind> = {
  titleBarStyle: ["default", "hidden", "hiddenInset"],
  trafficLightPosition: "point",
  dragHeight: "number",
  frame: "boolean",
  transparent: "boolean",
  alwaysOnTop: "boolean",
  vibrancy: VIBRANCY,
  visualEffectState: ["followWindow", "active", "inactive"],
  movable: "boolean",
  resizable: "boolean",
  minimizable: "boolean",
  maximizable: "boolean",
  fullscreenable: "boolean",
  hasShadow: "boolean",
  roundedCorners: "boolean",
  backgroundColor: "color",
  width: "number",
  height: "number",
  minWidth: "number",
  minHeight: "number",
  maxWidth: "number",
  maxHeight: "number",
};

const CORNERS = ["top_left", "top_right", "bottom_left", "bottom_right"];

export class Windowing {
  saved: ClaudeDesktop.WindowOptions = {};
  applied: ClaudeDesktop.WindowOptions = {};
  bounds: ClaudeDesktop.Bounds;
  prints = 0;
  reloads = 0;
  readonly mouseEvents: { ignore: boolean; forward: boolean }[] = [];
  readonly workspaces: boolean[] = [];

  constructor(
    private readonly host: Host,
    viewport: { width: number; height: number },
  ) {
    this.bounds = host.desktopOptions.window?.bounds ?? { x: 120, y: 80, ...viewport };
    const w = (name: string): string => `desktop.window.${name}`;
    host.register(w("setOptions"), ([options]) => this.setOptions(options));
    host.register(w("getOptions"), () => ({ options: { ...this.saved }, applied: { ...this.applied } }));
    host.register(w("place"), ([placement]) => this.place(placement));
    host.register(w("show"), () => {
      host.windowVisible = true;
    });
    host.register(w("hide"), () => {
      host.windowVisible = false;
    });
    host.register(w("getBounds"), () => ({ ...this.bounds }));
    host.register(w("setBounds"), ([bounds]) => this.setBounds(bounds));
    host.register(w("print"), () => {
      if (!host.windowVisible) throw new ErrnoError("ENOTSUP", "the window is hidden");
      this.prints += 1;
      return host.desktopOptions.window?.printResult ?? true;
    });
    host.register(w("setIgnoreMouseEvents"), async ([ignore, options]) => {
      if (typeof ignore !== "boolean") throw einval("ignore must be a boolean");
      await host.need("overlay");
      this.mouseEvents.push({ ignore, forward: optionalObject(options, "options").forward === true });
    });
    host.register(w("setVisibleOnAllWorkspaces"), async ([visible]) => {
      if (typeof visible !== "boolean") throw einval("visible must be a boolean");
      await host.need("overlay");
      this.workspaces.push(visible);
    });
    host.register("desktop.screen.getCursorScreenPoint", async () => {
      await host.need("overlay");
      return { x: this.bounds.x + Math.round(this.bounds.width / 2), y: this.bounds.y + Math.round(this.bounds.height / 2) };
    });
    host.register("desktop.screen.getAllDisplays", async () => {
      await host.need("overlay");
      return [this.display()];
    });
  }

  private get screen(): { width: number; height: number; scaleFactor: number } {
    const s = this.host.desktopOptions.screen ?? {};
    return { width: s.width ?? 1728, height: s.height ?? 1117, scaleFactor: s.scaleFactor ?? 2 };
  }

  private display(): ClaudeDesktop.Display {
    const { width, height, scaleFactor } = this.screen;
    const menuBar = 37;
    return {
      id: 1,
      label: "Built-in Retina Display",
      bounds: { x: 0, y: 0, width, height },
      workArea: { x: 0, y: menuBar, width, height: height - menuBar },
      size: { width, height },
      workAreaSize: { width, height: height - menuBar },
      scaleFactor,
      rotation: 0,
      internal: true,
    };
  }

  private async setOptions(raw: unknown): Promise<{
    applied: "now" | "next_open";
    reloading: boolean;
    options: ClaudeDesktop.WindowOptions;
  }> {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw einval("options must be an object");
    const options = raw as Record<string, unknown>;
    for (const [key, value] of Object.entries(options)) {
      const kind = OPTION_KINDS[key];
      if (!kind) throw einval(`unknown window option "${key}"`);
      checkKind(key, value, kind);
    }
    const hiddenTitle = options.titleBarStyle === "hidden" || options.titleBarStyle === "hiddenInset";
    if ("trafficLightPosition" in options && !hiddenTitle) {
      throw einval("trafficLightPosition needs a hidden title bar");
    }
    if ("dragHeight" in options && !hiddenTitle && !(options.dragHeight === 0 && options.frame === false)) {
      throw einval("dragHeight needs a hidden title bar, or 0 with frame: false");
    }
    if (options.transparent === true && options.frame !== false) throw einval("transparent needs frame: false");
    if (options.alwaysOnTop === true && hiddenTitle) {
      throw einval("alwaysOnTop does not go with a hidden title bar; use frame: false");
    }
    if ("visualEffectState" in options && !("vibrancy" in options)) throw einval("visualEffectState needs vibrancy");
    if (options.frame === false || options.transparent === true || options.alwaysOnTop === true) {
      await this.host.need("overlay");
    }

    const next = options as ClaudeDesktop.WindowOptions;
    this.saved = { ...next };
    if (this.host.desktopOptions.window?.installing) {
      return { applied: "next_open", reloading: false, options: { ...next } };
    }
    const differs = stableJson(next) !== stableJson(this.applied);
    this.applied = { ...next };
    if (typeof next.width === "number" || typeof next.height === "number") {
      await this.resize(next.width ?? this.bounds.width, next.height ?? this.bounds.height);
    }
    if (differs) {
      // The real window is rebuilt and the page reloads once this call has answered.
      this.reloads += 1;
      const loadId = this.host.loadId;
      setTimeout(() => {
        if (this.host.loadId !== loadId) return;
        void this.host.pageOrNull?.reload({ waitUntil: "load" }).catch(() => {});
      }, 20);
    }
    return { applied: "now", reloading: differs, options: { ...next } };
  }

  private async place(raw: unknown): Promise<{ width: number; height: number }> {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw einval("placement must be an object");
    const placement = raw as Record<string, unknown>;
    const known = new Set(["anchor", "pin", "margin", "width", "height"]);
    for (const key of Object.keys(placement)) if (!known.has(key)) throw einval(`unknown placement key "${key}"`);
    if ("anchor" in placement && "pin" in placement) throw einval("give anchor or pin, never both");
    for (const key of ["margin", "width", "height"]) {
      if (key in placement) checkKind(key, placement[key], "number");
    }
    if ("margin" in placement && !("anchor" in placement)) throw einval("margin goes with anchor");
    if (!this.host.windowVisible) throw new ErrnoError("ECANCELED", "the window is hidden or minimized");

    const screen = this.screen;
    const before = { ...this.bounds };
    const width = typeof placement.width === "number" ? placement.width : before.width;
    const height = typeof placement.height === "number" ? placement.height : before.height;
    await this.resize(width, height);
    const after = this.bounds;
    if ("anchor" in placement) {
      const anchor = placement.anchor;
      if (anchor !== "center" && !CORNERS.includes(anchor as string)) throw einval("anchor must be a corner or \"center\"");
      const margin = typeof placement.margin === "number" ? placement.margin : 0;
      if (anchor === "center") {
        after.x = Math.round((screen.width - after.width) / 2);
        after.y = Math.round((screen.height - after.height) / 2);
      } else {
        const [vertical, horizontal] = (anchor as string).split("_");
        after.x = horizontal === "left" ? margin : screen.width - after.width - margin;
        after.y = vertical === "top" ? margin : screen.height - after.height - margin;
      }
    } else {
      const pin = placement.pin ?? "top_left";
      if (!CORNERS.includes(pin as string)) throw einval("pin must be a corner");
      const [vertical, horizontal] = (pin as string).split("_");
      if (horizontal === "right") after.x = before.x + before.width - after.width;
      if (vertical === "bottom") after.y = before.y + before.height - after.height;
    }
    return { width: after.width, height: after.height };
  }

  private async setBounds(raw: unknown): Promise<void> {
    const bounds = optionalObject(raw, "bounds");
    for (const key of Object.keys(bounds)) {
      if (!["x", "y", "width", "height"].includes(key)) throw einval(`unknown bounds key "${key}"`);
      // A position may be negative (a display to the left of the main one); a size may not.
      if (key === "x" || key === "y") {
        if (typeof bounds[key] !== "number" || !Number.isFinite(bounds[key])) throw einval(`${key} must be a number`);
      } else {
        checkKind(key, bounds[key], "number");
      }
    }
    if (typeof bounds.x === "number") this.bounds.x = Math.round(bounds.x);
    if (typeof bounds.y === "number") this.bounds.y = Math.round(bounds.y);
    await this.resize(
      typeof bounds.width === "number" ? bounds.width : this.bounds.width,
      typeof bounds.height === "number" ? bounds.height : this.bounds.height,
    );
  }

  /** Sizes are kept inside the screen and the window's own limits. */
  private async resize(width: number, height: number): Promise<void> {
    const screen = this.screen;
    const limits = this.applied;
    const clamp = (value: number, min: number | undefined, max: number | undefined, edge: number): number =>
      Math.round(Math.max(min ?? 1, Math.min(value, max ?? Infinity, edge)));
    const next = {
      width: clamp(width, limits.minWidth, limits.maxWidth, screen.width),
      height: clamp(height, limits.minHeight, limits.maxHeight, screen.height),
    };
    const changed = next.width !== this.bounds.width || next.height !== this.bounds.height;
    this.bounds.width = next.width;
    this.bounds.height = next.height;
    if (changed && this.host.desktopOptions.window?.resizeViewport !== false) {
      await this.host.pageOrNull?.setViewportSize(next).catch(() => {});
    }
  }
}

function checkKind(key: string, value: unknown, kind: Kind): void {
  if (kind === "boolean") {
    if (typeof value !== "boolean") throw einval(`${key} must be a boolean`);
  } else if (kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw einval(`${key} must be a number that is not negative`);
    }
  } else if (kind === "point") {
    const point = value as { x?: unknown; y?: unknown } | null;
    if (!point || typeof point.x !== "number" || typeof point.y !== "number") {
      throw einval(`${key} must be {x, y}`);
    }
  } else if (kind === "color") {
    if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) throw einval(`${key} must be "#rrggbb"`);
  } else if (typeof value !== "string" || !kind.includes(value)) {
    throw einval(`${key} must be one of ${kind.join(", ")}`);
  }
}
