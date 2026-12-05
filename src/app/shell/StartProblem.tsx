/**
 * What the app shows in place of a screen when no core could be started: what happened, in
 * the core's own words, and the two things that can be done about it.
 */
import { useState } from "preact/hooks";
import type { CoreError } from "@/contracts";
import { Button, Icon } from "@/ui/kit";
import { announce } from "../ui";
import { hasDemo, hasOwnVault, openDemoVault, openOwnVault, startWords } from "../vaults";

export function StartProblem(props: { problem: CoreError }) {
  const words = startWords(props.problem);
  const [busy, setBusy] = useState(false);
  const run = async (open: () => Promise<boolean>, done: string) => {
    setBusy(true);
    const ok = await open();
    setBusy(false);
    if (ok) announce(done);
  };
  return (
    <div class="view-soon">
      <section class="view-soon-card surface-glass lit" role="alert" aria-labelledby="start-problem-title">
        <Icon name="warning" size={24} />
        <div>
          <p class="eyebrow">Nothing is open</p>
          <h2 id="start-problem-title" class="t-28">
            {words.title}
          </h2>
        </div>
        <p class="t-15 c-2 prose">{words.body}</p>
        <p class="t-13 c-3 prose">{words.next}</p>
        <div class="start-problem-actions">
          {hasOwnVault.value && words.retry ? (
            <Button variant="primary" icon="refresh" disabled={busy} onClick={() => void run(openOwnVault, "Your vault is open.")}>
              Try again
            </Button>
          ) : null}
          {hasDemo.value ? (
            <Button variant={words.retry ? "secondary" : "primary"} disabled={busy} onClick={() => void run(openDemoVault, "Demo data loaded. Everything you see is invented.")}>
              Look around with demo data
            </Button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
