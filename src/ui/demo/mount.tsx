/**
 * Shared scaffolding for demo pages (`demo.tsx` files built by tests/ui/preview.mjs).
 *
 *   import { mountDemo, DemoSection } from "@/ui/demo/mount";
 *   mountDemo("Chart kit", () => (
 *     <>
 *       <DemoSection title="Line with baseline band" note="what to look for">…</DemoSection>
 *     </>
 *   ));
 *
 * It loads the design tokens and base styles, renders into #app, adds a small theme and
 * motion switch (bottom right, for looking at the demo by hand) and marks the page ready
 * for the screenshot tool after two frames. Pass `ready: false` and call `markReady()`
 * yourself when the demo needs longer (for example after a WebGL scene has drawn).
 */
import "@/design/tokens.css";
import "@/design/base.css";
import "./demo.css";
import { render, type ComponentChildren } from "preact";

export function markReady(): void {
  document.documentElement.dataset.ready = "1";
}

function cycle(attr: string, values: (string | null)[]): void {
  const root = document.documentElement;
  const at = values.indexOf(root.getAttribute(attr));
  const next = values[(at + 1) % values.length] ?? null;
  if (next === null) root.removeAttribute(attr);
  else root.setAttribute(attr, next);
}

function DemoSwitches() {
  return (
    <div class="demo-switches surface-float">
      <button type="button" onClick={() => cycle("data-theme", [null, "light", "dark"])} title="System, Daylight, Night">
        Theme
      </button>
      <button type="button" onClick={() => cycle("data-motion", [null, "reduced", "full"])} title="System, reduced, full">
        Motion
      </button>
    </div>
  );
}

export function DemoSection(props: { title: string; note?: string; children: ComponentChildren; wide?: boolean }) {
  return (
    <section class={"demo-section" + (props.wide ? " demo-wide" : "")}>
      <header>
        <h2 class="t-15 w-600">{props.title}</h2>
        {props.note ? <p class="t-12 c-3">{props.note}</p> : null}
      </header>
      <div class="demo-body">{props.children}</div>
    </section>
  );
}

export function mountDemo(
  title: string,
  view: () => ComponentChildren,
  opts: { ready?: boolean; bare?: boolean } = {},
): void {
  const host = document.getElementById("app");
  if (!host) throw new Error("demo page has no #app element");
  const Body = view;
  render(
    opts.bare ? (
      <>
        <Body />
        <DemoSwitches />
      </>
    ) : (
      <main class="demo-page">
        <header class="demo-head">
          <p class="eyebrow">Meridian preview</p>
          <h1 class="t-28">{title}</h1>
        </header>
        <Body />
        <DemoSwitches />
      </main>
    ),
    host,
  );
  if (opts.ready !== false) requestAnimationFrame(() => requestAnimationFrame(markReady));
}
