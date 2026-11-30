/**
 * The publishing skeleton: how the platform wraps a published page.
 *
 * A published artifact is a fragment. The platform puts it inside a fixed document with a
 * charset, a viewport and a small reset, and nothing else. This module reproduces that
 * wrapper so a test loads the page the way a viewer will, and refuses a fragment the
 * platform would not publish as written.
 */

import { DESKTOP_PERMISSIONS, type DesktopPermission } from "./protocol";

/**
 * The reset the artifact-design skill describes: light colour scheme, the root padded by
 * the phone's top and bottom safe areas, no body margin, a 14 px system font, images kept
 * inside their box, and `hidden` that always hides. The platform's exact text is not
 * published; this has the same effect.
 */
export const SKELETON_RESET =
  ":root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}" +
  "body{margin:0;font:14px/1.5 system-ui,-apple-system,BlinkMacSystemFont,\"Segoe UI\",Roboto,sans-serif}" +
  "img{max-width:100%}" +
  "[hidden]{display:none!important}";

const SKELETON_HEAD =
  "<!doctype html><html><head><meta charset=utf8>" +
  '<meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  `<style>${SKELETON_RESET}</style></head><body>`;
const SKELETON_TAIL = "</body></html>";

export interface FragmentInfo {
  title: string | null;
  permissions: DesktopPermission[];
  /** Departures from the publishing rules that do not stop a publish. */
  warnings: string[];
}

/** Wraps a fragment exactly as publishing does. Throws when the fragment brings its own document tags. */
export function wrapFragment(fragment: string): string {
  assertFragment(fragment);
  return SKELETON_HEAD + fragment + SKELETON_TAIL;
}

/**
 * A fragment must not contain `<!doctype>`, `<html>`, `<head>` or `<body>` tags. Text inside
 * scripts, styles and comments is not markup, so a bundle that mentions "<body>" in a string
 * passes.
 */
export function assertFragment(fragment: string): void {
  const markup = fragment
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "");
  const found = /<!doctype\b|<\/?(html|head|body)(\s[^>]*)?>/i.exec(markup);
  if (found) {
    throw new Error(
      `The page is not a publishable fragment: it contains ${found[0]}. ` +
        "Publishing wraps the page in its own <!doctype html>, <html>, <head> and <body>, " +
        "so the file must start with its <title> and <style> and hold none of those tags.",
    );
  }
}

export function inspectFragment(fragment: string): FragmentInfo {
  const warnings: string[] = [];
  const head = fragment.slice(0, 8192);
  const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(head);
  const title = titleMatch ? titleMatch[1].trim() : null;
  if (title === null) warnings.push("No <title> in the first 8 KB of the page: the artifact would take a fallback name.");

  let permissions: DesktopPermission[] = [];
  const tags = [...fragment.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter((m) =>
    /\bid\s*=\s*["']?claude-artifacts-manifest["']?/i.test(m[1]),
  );
  if (tags.length > 1) warnings.push("More than one claude-artifacts-manifest tag: only the first is read.");
  if (tags.length > 0) {
    if (!/\btype\s*=\s*["']?application\/json["']?/i.test(tags[0][1])) {
      warnings.push('The claude-artifacts-manifest tag should have type="application/json".');
    }
    try {
      const manifest = JSON.parse(tags[0][2]) as { permissions?: unknown };
      const listed = Array.isArray(manifest.permissions) ? manifest.permissions : [];
      permissions = listed.filter((name): name is DesktopPermission =>
        (DESKTOP_PERMISSIONS as readonly unknown[]).includes(name),
      );
      const unknown = listed.filter((name) => !(DESKTOP_PERMISSIONS as readonly unknown[]).includes(name));
      if (unknown.length > 0) warnings.push(`Unknown permissions in the manifest tag: ${unknown.join(", ")}.`);
    } catch {
      warnings.push("The claude-artifacts-manifest tag does not hold valid JSON, so no permission is declared.");
    }
  }
  return { title, permissions, warnings };
}
