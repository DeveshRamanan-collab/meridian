/**
 * Entry point of the page half. `openArtifact` bundles this file and injects it before any
 * page script, so `window.claude` exists from the page's first line, as it does in a viewer.
 *
 * `window.claude` carries only `use`. A namespace arrives later, through the promise: never
 * during the page's first synchronous run. A capability this view serves has one memoized
 * promise; any other name resolves `null`.
 */

import type { ShimConfig } from "../protocol";
import { delay, hostCall, initBridge, logged } from "./bridge";
import { buildDesktop } from "./desktop";
import { buildDownloads, buildPermissions, installFrameRules } from "./misc";
import { buildSample } from "./sample";
import { buildDictation, buildTts } from "./voice";

const builders: Record<string, () => unknown> = {
  desktop: buildDesktop,
  sample: buildSample,
  tts: buildTts,
  dictation: buildDictation,
  downloads: buildDownloads,
  permissions: buildPermissions,
};

export function install(config: ShimConfig): void {
  initBridge(config);
  installFrameRules(config);
  // The first message of every page load: the host ends what the last page left running.
  const ready = hostCall("$hello", []).then(() => delay(config.useDelayMs));
  const memo = new Map<string, Promise<unknown>>();

  const claude = Object.freeze({
    use(name: string): Promise<unknown> {
      const served = typeof name === "string" && config.served[name] === true && name in builders;
      void logged("claude.use", [name], () => (served ? "namespace" : null));
      if (!served) return Promise.resolve(null);
      let promise = memo.get(name);
      if (!promise) {
        promise = ready.then(() => builders[name]());
        memo.set(name, promise);
      }
      return promise;
    },
  });
  Object.defineProperty(window, "claude", { value: claude, writable: false, configurable: false, enumerable: true });
}
