/**
 * The note at the foot of the installed app's window while the vault is held in memory
 * (PLAN.md 14): what it means, and the one press that keeps the vault in its folder on this
 * Mac, or opens it again after an update. It is on every screen, the import layer included,
 * because an import into memory is what would be lost. The first-run setup says the same in
 * its own step, so the note waits while the setup is open. "Not now" puts it away until the
 * app is opened again.
 */
import { signal } from "@preact/signals";
import type { VaultInfo } from "@/contracts";
import { Button, Icon } from "@/ui/kit";
import { core, useResource } from "../core";
import { diskBusy, diskProblem, diskVault, keepOnThisMac, vaultWasOnMac } from "../disk-vault";
import { importView } from "../import/state";
import { reopenAsked } from "../mac-app";
import { onDemo } from "../vaults";
import { diskBusyWords, keepNoteWords } from "../views/prefs/disk-rules";
import { onboardingOpen } from "../views/prefs/onboarding-state";

const putAway = signal(false);
const confirming = signal(false);

export function KeepNote() {
  const c = core.value;
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  const words = keepNoteWords(diskVault.value, vault.data, onDemo.value || c?.mode === "mock", vaultWasOnMac());
  if (!words || putAway.value || onboardingOpen.value || reopenAsked.value) return null;
  const busy = diskBusy.value;
  const problem = diskProblem.value;
  const importing = importView.value.state === "importing";
  const asking = confirming.value && words.warning !== null;
  const press = () => {
    // With data in memory the first press only says what stays behind; the second one asks.
    if (words.warning && !confirming.peek()) {
      confirming.value = true;
      return;
    }
    // The question to the person is asked from this click, so nothing is awaited before it.
    void keepOnThisMac().then(() => (confirming.value = false));
  };
  return (
    <aside class="window-note keep-note surface-float" role="region" aria-label={words.title}>
      <span class="window-note-icon" aria-hidden="true">
        <Icon name="lock" size={20} />
      </span>
      <div class="window-note-text">
        <p class="t-13 w-600">{words.title}</p>
        <p class="t-12 c-2">{asking ? words.warning : words.body}</p>
        {importing ? <p class="t-12 c-3">An import is running. This can be done once it has finished.</p> : null}
        {problem ? (
          <p class="t-12 keep-note-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </div>
      <div class="keep-note-actions">
        <Button size="sm" variant="primary" disabled={busy !== null || importing} onClick={press}>
          {busy === "access" ? diskBusyWords.access : asking ? "Keep it without that data" : words.action}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy !== null}
          onClick={() => {
            if (asking) confirming.value = false;
            else putAway.value = true;
          }}
        >
          {asking ? "Cancel" : "Not now"}
        </Button>
      </div>
    </aside>
  );
}
