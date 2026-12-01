/**
 * The request to quit the app and open it again (PLAN.md 14, "Window"). During the install
 * the window's options are only saved, so the window keeps its plain title bar until the app
 * is opened again. The request is made once per run of the app and can be put away.
 */
import type { VaultInfo } from "@/contracts";
import { Button, Icon } from "@/ui/kit";
import { core, useResource } from "../core";
import { closeReopen, reopenAsked } from "../mac-app";
import { reopenWords } from "../views/prefs/mac-rules";

export function WindowNote() {
  const c = core.value;
  const vault = useResource<VaultInfo>(c ? "vault.info" : null, () => c!.vault.info());
  if (!reopenAsked.value) return null;
  const v = vault.data;
  const words = reopenWords(!!v && v.location !== "desktop" && !v.persistent && v.head !== null);
  return (
    <aside class="window-note surface-float" role="status" aria-label={words.title}>
      <span class="window-note-icon" aria-hidden="true">
        <Icon name="refresh" size={20} />
      </span>
      <div class="window-note-text">
        <p class="t-13 w-600">{words.title}</p>
        <p class="t-12 c-2">{words.body}</p>
      </div>
      <Button size="sm" variant="ghost" onClick={closeReopen}>
        {words.close}
      </Button>
    </aside>
  );
}
