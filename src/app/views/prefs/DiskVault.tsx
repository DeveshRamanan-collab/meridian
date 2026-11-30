/**
 * The controls for keeping the vault on this Mac (PLAN.md 14), shared by Settings and the
 * first-run setup: "Create local vault", which asks for full access from the click; the
 * encrypted volume where FileVault is off; and "Check again". What each one does is in
 * `src/app/disk-vault.ts`; what is offered and its words are in `disk-rules.ts`.
 *
 * Opening the vault from another place replaces the core on screen, which closes the
 * first-run setup. When one of these buttons was pressed inside the setup, the setup is
 * opened again on the step it was on.
 */
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { VaultInfo } from "@/contracts";
import { Button } from "@/ui/kit";
import { diskBusy, diskProblem, diskVault, keepOnThisMac, recheckProtection, createEncryptedVolume, type DiskOutcome } from "../../disk-vault";
import { importView } from "../../import/state";
import { diskBusyWords, diskOffer } from "./disk-rules";
import { onboardingOpen, onboardingStep, openOnboarding } from "./onboarding-state";

function Line(props: { title: string; note: string; children: ComponentChildren }) {
  return (
    <div class="pf-row pf-disk-row">
      <div class="pf-row-text">
        <p class="t-13 w-500">{props.title}</p>
        <p class="t-12 c-3">{props.note}</p>
      </div>
      <div class="pf-row-control">{props.children}</div>
    </div>
  );
}

/** Runs one of the disk actions and, when it replaced the vault under the first-run setup, opens the setup again where it was. */
async function staying(run: () => Promise<DiskOutcome>): Promise<void> {
  const step = onboardingOpen.peek() ? onboardingStep.peek() : null;
  const outcome = await run();
  // Not over a vault that failed to open: that screen says why and offers another try.
  if (step && outcome !== "failed" && !onboardingOpen.peek()) openOnboarding(step);
}

export function DiskVault(props: { info: VaultInfo; demo: boolean }) {
  const busy = diskBusy.value;
  const problem = diskProblem.value;
  const offer = diskOffer(diskVault.value, props.info, props.demo, importView.value.state === "importing");
  const [confirming, setConfirming] = useState(false);
  if (!offer.create && !offer.volume && !offer.recheck && !problem) return null;
  const off = busy !== null || offer.blocked !== null;

  return (
    <div class="pf-disk">
      {offer.create ? (
        <Line title={offer.create.title} note={offer.create.note}>
          {confirming && offer.create.warning ? null : (
            <Button
              variant="primary"
              size="sm"
              icon="lock"
              disabled={off}
              onClick={() => {
                // With data in memory the first press only says what is left behind; the second one asks.
                if (offer.create?.warning) setConfirming(true);
                else void staying(keepOnThisMac);
              }}
            >
              {busy === "access" ? diskBusyWords.access : "Create local vault"}
            </Button>
          )}
        </Line>
      ) : null}
      {offer.create?.warning && confirming ? (
        <div class="pf-disk-confirm" role="group" aria-label="Create the vault on this Mac without the data in memory">
          <p class="t-12 prose">{offer.create.warning}</p>
          <div class="pf-disk-actions">
            <Button
              variant="primary"
              size="sm"
              disabled={off}
              onClick={() => {
                // The question to the person is asked from this click, so nothing is awaited before it.
                void staying(keepOnThisMac).then(() => setConfirming(false));
              }}
            >
              {busy === "access" ? diskBusyWords.access : "Create it without that data"}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setConfirming(false)}>
              Keep the vault in memory
            </Button>
          </div>
        </div>
      ) : null}
      {offer.recheck ? (
        <Line title={offer.recheck.title} note={offer.recheck.note}>
          <Button size="sm" icon="refresh" disabled={off} onClick={() => void staying(() => recheckProtection(props.info.encrypted))}>
            {busy === "check" ? diskBusyWords.check : "Check again"}
          </Button>
        </Line>
      ) : null}
      {offer.volume ? (
        <Line title={offer.volume.title} note={offer.volume.note}>
          <Button size="sm" icon="lock" disabled={off} onClick={() => void staying(createEncryptedVolume)}>
            {busy === "volume" ? diskBusyWords.volume : "Create encrypted volume"}
          </Button>
        </Line>
      ) : null}
      {offer.blocked ? <p class="pf-disk-note t-12 c-3">{offer.blocked}</p> : null}
      {problem ? (
        <p class="pf-disk-note pf-problem t-12" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
