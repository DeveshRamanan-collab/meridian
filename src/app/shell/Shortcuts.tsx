/**
 * The shortcut overlay (`?`). It lists the bindings that are live right now, read from the
 * hotkey registry, so it can never promise a key that does nothing.
 */
import { useEffect, useRef } from "preact/hooks";
import { IconButton, Keys, useFocusReturn } from "@/ui/kit";
import { bindings, comboLabel, type Binding } from "../hotkeys";
import { shortcutsOpen } from "../ui";

const order: Binding["group"][] = ["Go to", "Selection", "Time", "View", "Tools", "General"];

export function Shortcuts() {
  const open = shortcutsOpen.value;
  const ref = useRef<HTMLDivElement>(null);
  useFocusReturn(open, ref);
  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => ref.current?.focus(), 20);
    return () => clearTimeout(id);
  }, [open]);
  const list = bindings.value.filter((b) => !b.hidden);
  return (
    <div class="overlay" data-open={open ? "1" : "0"} {...(open ? {} : { inert: true })} onPointerDown={(e) => e.target === e.currentTarget && (shortcutsOpen.value = false)}>
      <div
        ref={ref}
        class="shortcuts surface-float"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            shortcutsOpen.value = false;
          }
        }}
      >
        <div class="shortcuts-head">
          <div>
            <p class="eyebrow">Keyboard</p>
            <h2 class="t-20">Everything works without a pointer</h2>
          </div>
          <IconButton icon="close" label="Close" keys="Esc" onClick={() => (shortcutsOpen.value = false)} />
        </div>
        <div class="shortcuts-grid">
          {order.map((group) => {
            const rows = list.filter((b) => b.group === group);
            if (rows.length === 0) return null;
            return (
              <section key={group}>
                <h3 class="eyebrow">{group}</h3>
                <dl>
                  {rows.map((b) => {
                    const combos = typeof b.combo === "string" ? [b.combo] : b.combo;
                    return (
                      <div class="shortcut-row" key={b.label}>
                        <dt class="t-13">{b.label}</dt>
                        <dd>
                          <Keys>{comboLabel(combos[0]!)}</Keys>
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
