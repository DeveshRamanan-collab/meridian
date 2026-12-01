/**
 * The offer to install Meridian as a Mac app (PLAN.md 14, "Install"), shared by Settings and
 * the first-run setup. It shows only outside the app's own window: a button where Claude can
 * install the app from this page, a sentence where the app is already on this Mac, and one
 * line where this window cannot install it. The state is in `src/app/mac-app.ts` and the
 * words are in `mac-rules.ts`.
 */
import { useEffect, useRef } from "preact/hooks";
import { Button } from "@/ui/kit";
import { installMeridian, installRun, installShown, installWanted, macApp } from "../../mac-app";
import { MAC_APP_LINE, installWords, showsMacAppLine } from "./mac-rules";

export function MacAppOffer() {
  const app = macApp.value;
  const words = installWords(app, installRun.value);
  const block = useRef<HTMLDivElement>(null);
  // "Install Meridian for Mac" in search goes to Settings and asks for this row by name.
  const wanted = installWanted.value;
  useEffect(() => {
    if (!wanted || !block.current) return;
    // After the new screen has taken focus and gone to its top, and the search box has closed.
    const timer = setTimeout(() => {
      const row = block.current?.querySelector<HTMLElement>(".pf-row");
      row?.scrollIntoView({ block: "center" });
      block.current?.querySelector<HTMLElement>(".pf-mac-install")?.focus({ preventScroll: true });
      installShown();
    }, 160);
    return () => clearTimeout(timer);
  }, [wanted, words !== null]);
  if (!words) return showsMacAppLine(app) ? <p class="pf-fineprint pf-mac-line t-12 c-3 prose">{MAC_APP_LINE}</p> : null;
  return (
    <div class="pf-mac" id="pf-mac" ref={block}>
      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">{words.title}</p>
          <p class="t-12 c-3">{words.note}</p>
        </div>
        {words.button ? (
          <div class="pf-row-control">
            {/* Claude takes the request only from a click, so nothing is awaited between the press and the request. */}
            <Button variant="primary" size="sm" icon="arrowDown" class="pf-mac-install" disabled={words.waiting} onClick={installMeridian}>
              {words.button}
            </Button>
          </div>
        ) : null}
      </div>
      {words.result ? (
        <p class={"pf-mac-result t-12" + (words.result.tone === "bad" ? " pf-problem" : words.result.tone === "good" ? "" : " c-3")} role={words.result.tone === "bad" ? "alert" : "status"}>
          {words.result.text}
        </p>
      ) : null}
    </div>
  );
}
