/**
 * The parts of `desktop` that draw outside the page, on the Node side: the application
 * menu and context menus, the menu bar item, global shortcuts, notifications, the Dock
 * tile, the install button and the permission dialogs. Nothing is drawn here. The mock
 * checks arguments by the rules in `desktop.d.ts`, keeps what the page set, and lets the
 * test act as the person: pick a menu item, press a shortcut.
 *
 * Functions never cross to Node. The page half keeps each `click` and sends a template in
 * which every item has an id; a pick is sent back as that id.
 */

import {
  DESKTOP_PERMISSIONS,
  parseAccelerator,
  type DesktopPermission,
  type MenuClickItem,
  type PermissionState,
  type WireMenuItem,
  type WireTrayOptions,
} from "../protocol";
import type { MenuSnapshot } from "../types";
import { ErrnoError, einval } from "./errors";
import { isDesktopPermission, type Host } from "./host";

type MenuPlace = "application" | "popup" | "tray" | "dock";

const ITEM_TYPES = ["normal", "separator", "submenu", "checkbox", "radio"];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface OpenPopup {
  template: WireMenuItem[];
  close: () => void;
}

export class Chrome {
  applicationMenu: WireMenuItem[] | null = null;
  popup: OpenPopup | null = null;
  tray: WireTrayOptions | null = null;
  readonly shortcuts = new Set<string>();
  readonly notifications: { body: string }[] = [];
  readonly openedLinks: string[] = [];
  dockIcon: { width: number; height: number; bytes: number } | null = null;
  dockBadge = "";

  constructor(private readonly host: Host) {
    this.registerInstallAndPermissions();
    this.registerMenus();
    this.registerShortcuts();
    this.registerDockAndNotifications();
    host.onPageLoad(() => {
      // Shortcuts, menus and the menu bar item end when the page reloads.
      this.applicationMenu = null;
      this.tray = null;
      this.shortcuts.clear();
      this.popup?.close();
      this.popup = null;
      for (const kind of ["shortcut", "application-menu", "popup", "tray"]) host.freeSlotsOfKind(kind);
    });
  }

  private get platform(): string {
    return this.host.desktopOptions.platform ?? "darwin";
  }

  // ----- what the test does as the person -----

  async clickMenu(path: string[]): Promise<void> {
    if (!this.applicationMenu) throw new Error("clickMenu: the page has not set an application menu");
    await this.pick("application", this.applicationMenu, path, true);
  }

  async clickPopup(path: string[]): Promise<void> {
    const popup = this.popup;
    if (!popup) throw new Error("clickPopup: no Menu.popup is open");
    await this.pick("popup", popup.template, path, true);
    popup.close();
  }

  dismissPopup(): void {
    if (!this.popup) throw new Error("dismissPopup: no Menu.popup is open");
    this.popup.close();
  }

  async clickTray(path: string[]): Promise<void> {
    const tray = this.tray;
    if (!tray) throw new Error("clickTray: the page has not set a menu bar item");
    if (path.length === 0) {
      if (tray.menu) throw new Error("clickTray: the menu bar item has a menu, so name the item to pick");
      if (tray.hasClick) await this.host.emit("tray.click", null);
      return;
    }
    if (!tray.menu) throw new Error("clickTray: the menu bar item has no menu");
    await this.pick("tray", tray.menu, path, true);
  }

  async pressShortcut(accelerator: string): Promise<void> {
    const parsed = parseAccelerator(accelerator, this.platform);
    if (!parsed) throw new Error(`pressShortcut: "${accelerator}" is not an accelerator`);
    if (this.shortcuts.has(parsed.id)) {
      await this.host.emit("shortcut", parsed.id);
      return;
    }
    const item = this.applicationMenu ? findByAccelerator(this.applicationMenu, parsed.id, this.platform) : null;
    if (!item) throw new Error(`pressShortcut: nothing is registered for "${accelerator}"`);
    // A press of an accelerator runs `click` but does not open the item's `href`.
    await this.runClick("application", item, false);
  }

  private async pick(menu: MenuPlace, template: WireMenuItem[], path: string[], byPointer: boolean): Promise<void> {
    if (path.length === 0) throw new Error("name the menu item to pick");
    let level = template;
    let item: WireMenuItem | undefined;
    for (const [depth, name] of path.entries()) {
      item = level.find((candidate) => candidate.label === name || candidate.role === name);
      if (!item) {
        const have = level.map((c) => c.label ?? c.role ?? `(${c.type ?? "item"})`).join(", ");
        throw new Error(`menu item "${path.slice(0, depth + 1).join(" > ")}" not found; this level has: ${have}`);
      }
      if (item.visible === false) throw new Error(`menu item "${name}" is hidden`);
      if (item.enabled === false) throw new Error(`menu item "${name}" is disabled`);
      if (depth < path.length - 1) {
        if (!item.submenu) throw new Error(`menu item "${name}" has no submenu`);
        level = item.submenu;
      }
    }
    const target = item as WireMenuItem;
    if (target.type === "checkbox") target.checked = !target.checked;
    if (target.type === "radio") {
      for (const sibling of level) if (sibling.type === "radio") sibling.checked = false;
      target.checked = true;
    }
    await this.runClick(menu, target, byPointer);
  }

  private async runClick(menu: MenuPlace, item: WireMenuItem, byPointer: boolean): Promise<void> {
    let opened = false;
    if (byPointer && item.href && !item.role) {
      this.openedLinks.push(item.href);
      opened = true;
    }
    if (!item.hasClick) return;
    const detail: MenuClickItem = { label: item.label, checked: item.checked, role: item.role, opened };
    await this.host.emit("menu.click", { menu, id: item.id, item: detail });
  }

  // ----- install and permissions -----

  private registerInstallAndPermissions(): void {
    const { host } = this;
    const installOptions = host.desktopOptions.install ?? {};
    const installed = host.desktopOptions.installed !== false;
    const installState = installOptions.state ?? (installed ? "installed" : "available");
    host.register("desktop.install.state", () => installState);
    host.register("desktop.install.request", () => {
      if (installState === "unavailable") return "unavailable";
      if (installState === "installed") return "installed";
      const answer = installOptions.request ?? "installed";
      host.prompts.push({ kind: "install", subject: "Install as app", answer });
      return answer;
    });

    host.register("desktop.permissions.state", ([name]) => {
      if (name === undefined) return host.permissions();
      if (!isDesktopPermission(name)) throw einval(`unknown permission ${JSON.stringify(name)}`);
      return host.permission(name);
    });
    host.register("desktop.permissions.request", async ([names]) => {
      let wanted: DesktopPermission[];
      if (names === undefined || names === null) {
        wanted = DESKTOP_PERMISSIONS.filter((name) => host.declared.has(name));
      } else if (Array.isArray(names) && names.every(isDesktopPermission)) {
        wanted = names;
      } else {
        throw einval("names must be a list of permission names");
      }
      if (!host.windowVisible) throw new ErrnoError("ENOTSUP", "the window is hidden");
      for (const name of wanted) {
        if (host.permission(name) === "prompt") await host.ask(name);
      }
      return host.permissions();
    });
    host.register("desktop.permissions.manage", () => {
      if (!host.windowVisible) throw new ErrnoError("ENOTSUP", "the window is hidden");
      const changes = host.desktopOptions.onManage?.(host.permissions()) ?? {};
      for (const [name, state] of Object.entries(changes) as [DesktopPermission, PermissionState][]) {
        if (host.declared.has(name)) host.setPermission(name, state);
      }
      host.prompts.push({ kind: "desktop-manage", subject: "Permissions", answer: JSON.stringify(changes) });
    });
  }

  // ----- menus and the menu bar item -----

  private registerMenus(): void {
    const { host } = this;
    host.register("desktop.Menu.setApplicationMenu", ([template]) => {
      if (template === null) {
        this.applicationMenu = null;
        host.freeSlot("application-menu");
        return;
      }
      const items = this.checkTemplate(template, "application");
      host.takeSlot("application-menu", "application-menu");
      this.applicationMenu = items;
    });
    host.register("desktop.Menu.popup", async ([template]) => {
      const items = this.checkTemplate(template, "popup");
      if (!host.windowVisible) throw new ErrnoError("ENOTSUP", "the window is not focused with the pointer over it");
      if (this.popup) throw new ErrnoError("EBUSY", "another popup menu is still open");
      host.takeSlot("popup", "popup");
      try {
        await new Promise<void>((resolve) => {
          this.popup = { template: items, close: resolve };
          if (host.desktopOptions.popup === "dismiss") resolve();
        });
      } finally {
        this.popup = null;
        host.freeSlot("popup");
      }
    });
    host.register("desktop.tray.set", async ([raw]) => {
      if (raw === null || typeof raw !== "object") throw einval("options must be an object");
      const options = raw as WireTrayOptions;
      if (options.unknownKeys?.length) throw einval(`unknown tray option "${options.unknownKeys[0]}"`);
      if (options.icon === undefined && options.title === undefined) throw einval("icon or title is required");
      if (options.title !== undefined && (typeof options.title !== "string" || options.title.length > 30)) {
        throw einval("title must be a string of up to 30 characters");
      }
      if (options.toolTip !== undefined && (typeof options.toolTip !== "string" || options.toolTip.length > 100)) {
        throw einval("toolTip must be a string of up to 100 characters");
      }
      if (options.icon !== undefined) readSquarePng(options.icon, "icon");
      if (options.iconIsTemplate !== undefined && typeof options.iconIsTemplate !== "boolean") {
        throw einval("iconIsTemplate must be a boolean");
      }
      const menu = options.menu === undefined ? undefined : this.checkTemplate(options.menu, "tray");
      await host.need("menu-bar");
      host.takeSlot("tray", "tray");
      this.tray = { ...options, menu };
      return true;
    });
    host.register("desktop.tray.remove", () => {
      this.tray = null;
      host.freeSlot("tray");
    });
  }

  private checkTemplate(template: unknown, place: MenuPlace): WireMenuItem[] {
    if (!Array.isArray(template)) throw einval("the menu template must be an array");
    for (const item of template as WireMenuItem[]) this.checkItem(item, place);
    return template as WireMenuItem[];
  }

  private checkItem(item: WireMenuItem, place: MenuPlace): void {
    if (item === null || typeof item !== "object") throw einval("a menu item must be an object");
    if (item.unknownKeys?.length) throw einval(`unknown menu item key "${item.unknownKeys[0]}"`);
    if (item.label !== undefined && typeof item.label !== "string") throw einval("label must be a string");
    if (item.type !== undefined && !ITEM_TYPES.includes(item.type)) throw einval(`unknown menu item type "${item.type}"`);
    if (item.role !== undefined && typeof item.role !== "string") throw einval("role must be a string");
    for (const flag of ["checked", "enabled", "visible"] as const) {
      if (item[flag] !== undefined && typeof item[flag] !== "boolean") throw einval(`${flag} must be a boolean`);
    }
    if (place === "tray" && (item.role !== undefined || item.accelerator !== undefined || item.visible !== undefined)) {
      throw einval("a menu bar item's menu takes no role, accelerator or visible");
    }
    const role = item.role?.toLowerCase();
    if (place === "application" && (role === "appmenu" || role === "quit")) {
      throw einval(`leave the "${item.role}" role out: Claude builds the first menu itself`);
    }
    if (place === "popup" && (role === "paste" || role === "pasteandmatchstyle")) {
      throw einval(`Menu.popup does not take the "${item.role}" role`);
    }
    if (item.accelerator !== undefined) {
      const parsed = parseAccelerator(item.accelerator, this.platform);
      if (!parsed) throw einval(`"${String(item.accelerator)}" is not an accelerator`);
      const has = (modifier: string): boolean => parsed.modifiers.includes(modifier);
      if (!has("cmd") && !has("ctrl")) throw einval(`accelerator "${item.accelerator}" needs Command or Control in it`);
      if (has("cmd") && parsed.key === "q") throw einval("a Command+Q accelerator is refused");
      if (has("cmd") && has("alt") && parsed.key === "escape") throw einval("an Option+Command+Escape accelerator is refused");
    }
    if (item.href !== undefined && !isHttpUrl(item.href)) throw einval("href must be an http(s) URL");
    if (item.submenu !== undefined) {
      if (!Array.isArray(item.submenu)) throw einval("submenu must be an array");
      for (const child of item.submenu) this.checkItem(child, place);
    }
  }

  // ----- global shortcuts -----

  private registerShortcuts(): void {
    const { host } = this;
    host.register("desktop.globalShortcut.register", async ([accelerator]) => {
      const parsed = parseAccelerator(accelerator, this.platform);
      if (!parsed) throw einval(`${JSON.stringify(accelerator)} is not an accelerator`);
      const has = (modifier: string): boolean => parsed.modifiers.includes(modifier);
      if (parsed.modifiers.length < 2) throw einval("a global shortcut needs two or more modifiers and a key");
      if (parsed.key === "escape") throw einval("an Escape chord cannot be a global shortcut");
      if (has("cmd") && parsed.key === "q") throw einval("a Command+Q chord cannot be a global shortcut");
      if (this.platform === "darwin" && has("ctrl") && has("alt")) {
        throw einval("Control+Option is VoiceOver's chord and cannot be a global shortcut");
      }
      if (this.platform === "win32") {
        const refusedKeys = ["tab", "printscreen", "numlock", "insert", "capslock"];
        if ((has("ctrl") && has("alt")) || has("cmd") || refusedKeys.includes(parsed.key)) {
          throw einval("on Windows use Control+Shift or Alt+Shift and a key");
        }
      }
      await host.need("shortcuts");
      const taken = (host.desktopOptions.takenShortcuts ?? []).some(
        (other) => parseAccelerator(other, this.platform)?.id === parsed.id,
      );
      if (taken) return false;
      host.takeSlot(`shortcut:${parsed.id}`, "shortcut");
      this.shortcuts.add(parsed.id);
      return true;
    });
    host.register("desktop.globalShortcut.unregister", ([accelerator]) => {
      const parsed = parseAccelerator(accelerator, this.platform);
      if (!parsed) throw einval(`${JSON.stringify(accelerator)} is not an accelerator`);
      this.shortcuts.delete(parsed.id);
      host.freeSlot(`shortcut:${parsed.id}`);
    });
    host.register("desktop.globalShortcut.unregisterAll", () => {
      this.shortcuts.clear();
      host.freeSlotsOfKind("shortcut");
    });
  }

  // ----- the Dock tile and notifications -----

  private registerDockAndNotifications(): void {
    const { host } = this;
    host.register("desktop.notification.show", async ([options]) => {
      const body = (options as { body?: unknown } | null)?.body;
      if (typeof body !== "string") throw einval("body must be a string");
      if (body.length > 300) throw einval("body may hold up to 300 characters");
      await host.need("notifications");
      this.notifications.push({ body });
    });
    host.register("desktop.app.dock.setIcon", ([dataUrl]) => {
      const icon = readSquarePng(dataUrl, "the icon");
      if (icon.width < 16 || icon.width > 1024) throw einval("the icon must be 16 to 1024 px a side");
      if (icon.bytes >= 256 * 1024) throw einval("the icon's PNG must stay under 256 KB");
      this.dockIcon = icon;
      return { written: host.desktopOptions.installed !== false };
    });
    host.register("desktop.app.dock.setBadge", ([text]) => {
      if (typeof text !== "string" || text.length > 24) throw einval("the badge is a string of up to 24 characters");
      this.dockBadge = text;
      return host.desktopOptions.dock?.runningFromTile ?? true;
    });
    host.register("desktop.app.dock.setProgress", ([fraction]) => {
      if (typeof fraction !== "number" || !Number.isFinite(fraction)) throw einval("fraction must be a number");
      return false;
    });
    host.register("desktop.app.dock.setMenu", ([template]) => {
      if (template !== null) this.checkTemplate(template, "dock");
      return false;
    });
  }
}

export function snapshotMenu(template: WireMenuItem[]): MenuSnapshot[] {
  return template.map((item) => {
    const { id: _id, hasClick: _hasClick, unknownKeys: _unknown, submenu, ...rest } = item;
    return submenu ? { ...rest, submenu: snapshotMenu(submenu) } : rest;
  });
}

function findByAccelerator(template: WireMenuItem[], id: string, platform: string): WireMenuItem | null {
  for (const item of template) {
    if (item.visible === false || item.enabled === false) continue;
    if (item.accelerator && parseAccelerator(item.accelerator, platform)?.id === id) return item;
    const inside = item.submenu ? findByAccelerator(item.submenu, id, platform) : null;
    if (inside) return inside;
  }
  return null;
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Reads the size of a PNG `data:` URL from its header; rejects anything else, or a PNG that is not square. */
function readSquarePng(dataUrl: unknown, what: string): { width: number; height: number; bytes: number } {
  const prefix = "data:image/png;base64,";
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(prefix)) throw einval(`${what} must be a PNG data: URL`);
  const bytes = Buffer.from(dataUrl.slice(prefix.length), "base64");
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString("latin1", 12, 16) !== "IHDR") {
    throw einval(`${what} is not a PNG image`);
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width !== height) throw einval(`${what} must be square, not ${width} by ${height}`);
  return { width, height, bytes: bytes.length };
}
