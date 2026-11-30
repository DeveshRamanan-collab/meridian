/**
 * Page half of the two small capabilities, `downloads` and the built-in `permissions`, and
 * of the ways a viewer's frame differs from a plain browser tab: no dialogs, no printing,
 * a clipboard that only writes after a click.
 */

import type { ShimConfig } from "../protocol";
import { bulkPost, coded, deepFreeze, hadGesture, hostCall, logged, nextSeq, refuse } from "./bridge";

const ALLOWED_EXTENSIONS = new Set([
  "gif", "png", "jpg", "jpeg", "webp", "mp4", "webm", "mov", "txt", "json", "md",
  "docx", "pptx", "epub", "csv", "ttf", "html", "svg", "pdf", "xlsx", "zip", "fig",
]);

/** Set by a later init script when a test wants `navigator.onLine` to read a given value. */
export const ONLINE_OVERRIDE_KEY = "__artifactMockOnline";

export function buildDownloads(): typeof Claude.downloads {
  const downloads = {
    save(request: Claude.downloads.SaveRequest): Promise<Claude.downloads.SaveResult> {
      const bad = (code: string, message: string): Promise<Claude.downloads.SaveResult> =>
        refuse("downloads.save", [request], coded(code, message));
      if (request === null || typeof request !== "object") return bad("bad_request", "save takes {filename, data}");
      const { filename, data } = request;
      if (typeof filename !== "string" || filename.length === 0 || filename.length > 512) {
        return bad("bad_request", "filename must be a string of up to 512 characters");
      }
      const dot = filename.lastIndexOf(".");
      const extension = dot === -1 ? "" : filename.slice(dot + 1).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(extension)) {
        return bad("rejected_extension", `the extension "${extension}" is missing or outside the allowlist`);
      }
      if (request.request !== undefined) {
        return bad("request_unknown", "the mock issues no export requests, so no token is open");
      }
      let body: BodyInit;
      if (typeof data === "string") {
        if (data === "") return bad("bad_request", "data is empty");
        body = data;
      } else if (data instanceof Blob) {
        if (data.size === 0) return bad("bad_request", "data is empty");
        body = data;
      } else if (data instanceof ArrayBuffer) {
        if (data.byteLength === 0) return bad("bad_request", "data is empty or detached");
        // An ArrayBuffer is transferred: the caller's copy is detached after the call.
        body = structuredClone(data, { transfer: [data] });
      } else if (ArrayBuffer.isView(data)) {
        if (data.byteLength === 0) return bad("bad_request", "data is empty");
        body = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength).slice();
      } else {
        return bad("bad_request", "data must be a string, Blob, ArrayBuffer or typed array");
      }
      if (extension === "mov") return bad("not_signed", "a mov that the page's own code encodes is refused");
      return bulkPost<Claude.downloads.SaveResult>("downloads/save", nextSeq(), [filename], body);
    },
  };
  return deepFreeze(downloads) as unknown as typeof Claude.downloads;
}

export function buildPermissions(): typeof Claude.permissions {
  const permissions = {
    state: (name?: string) => hostCall("permissions.state", [name]),
    request: (names?: readonly string[]) => hostCall("permissions.request", [names]),
    manage: () => hostCall<void>("permissions.manage", []),
  };
  return deepFreeze(permissions) as unknown as typeof Claude.permissions;
}

/** What the viewer's frame refuses or changes, applied before any page script runs. */
export function installFrameRules(config: ShimConfig): void {
  const w = window as unknown as Record<string, unknown>;
  // The viewer never shows these dialogs, and a frame cannot open the print dialog.
  w.alert = (message?: unknown): void => void logged("web.alert", [message], () => undefined);
  w.confirm = (message?: unknown): boolean => {
    void logged("web.confirm", [message], () => false);
    return false;
  };
  w.prompt = (message?: unknown): null => {
    void logged("web.prompt", [message], () => null);
    return null;
  };
  w.print = (): void => void logged("web.print", [], () => undefined);

  const originalOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine")?.get;
  Object.defineProperty(Navigator.prototype, "onLine", {
    configurable: true,
    get(this: Navigator): boolean {
      const forced = w[ONLINE_OVERRIDE_KEY];
      if (typeof forced === "boolean") return forced;
      return originalOnLine ? (originalOnLine.call(this) as boolean) : true;
    },
  });

  if (typeof Clipboard !== "undefined") {
    const refused = (): DOMException => new DOMException("Write permission denied.", "NotAllowedError");
    Clipboard.prototype.writeText = function writeText(text: string): Promise<void> {
      return logged("web.clipboard.writeText", [text], async () => {
        // Writing works after a click; older desktop apps and some app views refuse it.
        if (config.web.clipboard === "deny" || !hadGesture("recent")) throw refused();
        // The whole text, for the test's `clipboardText` (the call log keeps a cut copy).
        await hostCall("$clipboard.write", [String(text)]);
      });
    };
    Clipboard.prototype.readText = function readText(): Promise<string> {
      return logged("web.clipboard.readText", [], () => {
        throw new DOMException("Read permission denied.", "NotAllowedError");
      });
    };
  }

  if (config.web.theme) {
    // An explicit theme choice in the viewer sets data-theme on the root element.
    const theme = config.web.theme;
    const apply = (): boolean => {
      if (!document.documentElement) return false;
      document.documentElement.dataset.theme = theme;
      return true;
    };
    if (!apply()) {
      const observer = new MutationObserver(() => apply() && observer.disconnect());
      observer.observe(document, { childList: true });
    }
  }
}
