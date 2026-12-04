/**
 * The import layer: the Portal while a file is chosen and read, and the receipt or review
 * afterwards (PLAN.md 8 steps 3 and 4). It covers the window but never blocks the import:
 * closing it while a file is being read leaves a pill in the top bar.
 *
 * Dragging a file anywhere over the window opens it.
 */
import { useEffect, useRef } from "preact/hooks";
import { IconButton } from "@/ui/kit";
import { Portal } from "@/ui/portal/Portal";
import { FoundCard } from "./FoundCard";
import { ReceiptView } from "./ReceiptView";
import { backToPortal, cancelImport, closeImport, importOpen, importView, isImporting, openImport, openReceipt, portalFrozen, receiptShown, retryImport, setDragOver, startImport } from "./state";
import "./import.css";

function carriesFiles(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  return !!types && Array.from(types).includes("Files");
}

/** Opens the layer when a file is dragged over the window, and keeps the browser from opening the file itself. */
export function installWindowDrop(): () => void {
  let depth = 0;
  const enter = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    depth++;
    if (!importOpen.peek() && !isImporting()) openImport();
    setDragOver(true);
  };
  const over = (e: DragEvent) => {
    if (carriesFiles(e)) e.preventDefault();
  };
  const leave = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) setDragOver(false);
  };
  const drop = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    depth = 0;
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    // The Portal handles a drop on itself; this covers a drop anywhere else in the window.
    if (file && !e.defaultPrevented) startImport(file);
    else if (file) queueMicrotask(() => !isImporting() && startImport(file));
  };
  window.addEventListener("dragenter", enter);
  window.addEventListener("dragover", over);
  window.addEventListener("dragleave", leave);
  window.addEventListener("drop", drop);
  return () => {
    window.removeEventListener("dragenter", enter);
    window.removeEventListener("dragover", over);
    window.removeEventListener("dragleave", leave);
    window.removeEventListener("drop", drop);
  };
}

export function ImportOverlay() {
  const open = importOpen.value;
  const v = importView.value;
  const receiptId = receiptShown.value;
  const layer = useRef<HTMLDivElement>(null);
  const returnTo = useRef<Element | null>(null);

  useEffect(() => {
    if (!open) return;
    returnTo.current = document.activeElement;
    layer.current?.focus();
    // The layer scrolls by itself; the page behind it stays where it was.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
      if (returnTo.current instanceof HTMLElement) returnTo.current.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  const working = v.state === "importing";
  return (
    <div class="import-layer" role="dialog" aria-modal="true" aria-label={receiptId ? "Import receipt" : "Import a Health export"} tabIndex={-1} ref={layer}>
      <div class="import-close">
        <IconButton icon="close" label={working ? "Hide. The import keeps running." : "Close"} onClick={closeImport} />
      </div>
      {receiptId ? (
        <div class="import-receipt">
          <ReceiptView importId={receiptId} onBack={v.receipt?.importId === receiptId ? backToPortal : undefined} onDone={closeImport} />
        </div>
      ) : (
        <Portal
          class="import-portal"
          state={v.state}
          progress={v.progress}
          receipt={v.receipt}
          fileName={v.fileName}
          problem={v.problem ?? undefined}
          frozen={portalFrozen.value}
          onFile={startImport}
          onCancel={cancelImport}
          onRetry={v.retryable ? retryImport : undefined}
          onOpenReceipt={v.receipt ? () => openReceipt(v.receipt!.importId) : undefined}
          onReview={v.receipt ? () => openReceipt(v.receipt!.importId) : undefined}
        />
      )}
      {/* An export waiting in Downloads is offered while nothing else is going on in the layer. */}
      {!receiptId && (v.state === "idle" || v.state === "over") ? <FoundCard /> : null}
    </div>
  );
}
