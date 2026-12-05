/**
 * One tooltip for the whole app. Any element with `data-tip="…"` gets it; `data-keys="⌘ K"`
 * adds key caps and `data-tip-side="right"` picks a side (default: below, flipping above
 * when there is no room). It appears after a short pause on hover and at once on keyboard
 * focus, and never traps the pointer. Text is set with `textContent`.
 *
 * Call `installTooltips()` once from the app shell.
 */

const HOVER_DELAY_MS = 380;
const GAP = 8;

export function installTooltips(host: HTMLElement = document.body): () => void {
  const tip = document.createElement("div");
  tip.className = "tip surface-float";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("aria-hidden", "true");
  tip.id = "meridian-tip";
  const text = document.createElement("span");
  const keys = document.createElement("span");
  keys.className = "keys";
  tip.append(text, keys);
  host.append(tip);

  let current: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The element the tip describes, while it is shown. Only an element without a description of its own is linked.
  let described: HTMLElement | null = null;

  // While a tip is shown, its element can change its words (a "Hide" that becomes "Close" when the work ends) or leave the page.
  const watch = new MutationObserver((records) => {
    const el = current;
    if (!el || tip.dataset.show !== "1") return;
    if (!el.isConnected || !el.dataset.tip) hide();
    else if (records.some((r) => r.type === "attributes")) show(el);
  });

  function unlink(): void {
    if (described?.getAttribute("aria-describedby") === tip.id) described.removeAttribute("aria-describedby");
    described = null;
  }

  function place(el: HTMLElement): void {
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const side = el.dataset.tipSide ?? "bottom";
    let x: number;
    let y: number;
    if (side === "right" && r.right + GAP + t.width < vw) {
      x = r.right + GAP;
      y = r.top + r.height / 2 - t.height / 2;
    } else if (side === "left" && r.left - GAP - t.width > 0) {
      x = r.left - GAP - t.width;
      y = r.top + r.height / 2 - t.height / 2;
    } else {
      x = r.left + r.width / 2 - t.width / 2;
      y = side === "top" || r.bottom + GAP + t.height > vh ? r.top - GAP - t.height : r.bottom + GAP;
    }
    x = Math.min(vw - t.width - 6, Math.max(6, x));
    y = Math.min(vh - t.height - 6, Math.max(6, y));
    tip.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  function show(el: HTMLElement): void {
    const label = el.dataset.tip;
    if (!label) return;
    current = el;
    text.textContent = label;
    keys.replaceChildren(
      ...(el.dataset.keys ?? "")
        .split(" ")
        .filter(Boolean)
        .map((k) => {
          const cap = document.createElement("kbd");
          cap.textContent = k;
          return cap;
        }),
    );
    keys.hidden = keys.childElementCount === 0;
    place(el);
    tip.dataset.show = "1";
    tip.removeAttribute("aria-hidden");
    watch.disconnect();
    watch.observe(el, { attributes: true, attributeFilter: ["data-tip", "data-keys"] });
    watch.observe(host, { childList: true, subtree: true });
    unlink();
    if (!el.hasAttribute("aria-describedby") && label.trim() !== (el.getAttribute("aria-label") ?? el.textContent ?? "").trim()) {
      el.setAttribute("aria-describedby", tip.id);
      described = el;
    }
  }

  function hide(): void {
    clearTimeout(timer);
    watch.disconnect();
    current = null;
    tip.dataset.show = "0";
    tip.setAttribute("aria-hidden", "true");
    unlink();
  }

  function target(e: Event): HTMLElement | null {
    const t = e.target;
    return t instanceof Element ? t.closest<HTMLElement>("[data-tip]") : null;
  }

  function onOver(e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    const el = target(e);
    if (el === current) return;
    clearTimeout(timer);
    if (!el) {
      hide();
      return;
    }
    // Moving between neighbours (along the rail, say) swaps the tip without the pause.
    if (current) show(el);
    else timer = setTimeout(() => show(el), HOVER_DELAY_MS);
  }

  function onFocus(e: FocusEvent): void {
    const el = target(e);
    if (el && el.matches(":focus-visible")) show(el);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") hide();
  };

  document.addEventListener("pointerover", onOver, { passive: true });
  document.addEventListener("pointerdown", hide, { passive: true });
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", hide);
  document.addEventListener("keydown", onKey);
  window.addEventListener("scroll", hide, { passive: true, capture: true });
  window.addEventListener("blur", hide);

  return () => {
    document.removeEventListener("pointerover", onOver);
    document.removeEventListener("pointerdown", hide);
    document.removeEventListener("focusin", onFocus);
    document.removeEventListener("focusout", hide);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("scroll", hide, { capture: true });
    window.removeEventListener("blur", hide);
    clearTimeout(timer);
    watch.disconnect();
    unlink();
    tip.remove();
  };
}
