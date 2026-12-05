/**
 * Starts Meridian in a host element. The platform layer decides which core to pass: the
 * real one on the Mac, the in-memory mock for previews. Without a core the frame still
 * draws, and every view shows its empty state.
 */
import "@/design/tokens.css";
import "@/design/base.css";
import "@/ui/kit";
import { render } from "preact";
import type { MeridianCore } from "@/contracts";
import { App } from "./App";
import { setCore } from "./core";

export function boot(host: HTMLElement, core?: MeridianCore): void {
  // The artifact host writes the <html> element, without a language. Screen readers need one to pick a voice.
  if (!document.documentElement.lang) document.documentElement.lang = "en";
  if (core) setCore(core);
  render(<App />, host);
}
