/**
 * Backups and restore in Settings (PLAN.md 14, B12). Shown where the person's own vault is
 * open from its folder on this Mac; elsewhere Settings says in a line why there is nothing to
 * back up. What each button does is in `src/app/backups.ts`; the words are in
 * `backup-rules.ts`.
 *
 * Names of backup images come from a folder and are shown as text. The passphrase is fetched
 * only when the person asks to see it, lives in this component while it is on screen, and is
 * gone when it is hidden or Settings is left.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { VaultInfo } from "@/contracts";
import { Button, Switch } from "@/ui/kit";
import { askRestore, backUpNow, discardPendingBackup, backupAfterImport, backupAuto, backupFolder, backupList, backupRun, backupWorking, backupsOn, closeRestore, readBackupPassphrase, refreshBackups, restoreBackup, restoreRun, setBackupAfterImport, setBackupFolder, showInFinder, type BackupFile } from "../../backups";
import { comboLabel } from "../../hotkeys";
import { importView } from "../../import/state";
import { displayZone } from "../../selection";
import { announce } from "../../ui";
import { BACKUPS_SHOWN, FOLDER_HELP, KEPT_COPY_NOTE, PASSPHRASE_HELP, afterImportWords, backupRowWords, backupRunWords, cleanFolder, olderWords, restoreConfirmWords, restoreRunWords, type RunWords } from "./backup-rules";

function RunLine(props: { words: RunWords; children?: ComponentChildren }) {
  return (
    <div class="pf-backup-run">
      <p class={"t-12" + (props.words.tone === "bad" ? " pf-problem" : props.words.tone === "good" ? "" : " c-3")} role={props.words.tone === "bad" ? "alert" : "status"}>
        {props.words.text}
      </p>
      {props.children}
    </div>
  );
}

function Folder(props: { off: boolean }) {
  const folder = backupFolder.value;
  const [draft, setDraft] = useState(folder);
  const [refused, setRefused] = useState(false);
  useEffect(() => setDraft(folder), [folder]);
  const clean = cleanFolder(draft);
  const changed = clean !== null && clean !== folder;
  const apply = () => {
    if (props.off) return;
    const ok = setBackupFolder(draft);
    setRefused(!ok);
    if (ok) announce("Backup folder changed.");
  };
  return (
    <div class="pf-row pf-row-stack">
      <div class="pf-row-text">
        <label class="t-13 w-500" for="pf-backup-folder">
          Backup folder
        </label>
        <p class="t-12 c-3">Backups are written here, and the list below is read from here. The folder is created when it is missing. An external drive or iCloud Drive keeps a copy away from this disk.</p>
      </div>
      <div class="pf-row-control pf-backup-folder">
        <input
          id="pf-backup-folder"
          type="text"
          value={draft}
          spellcheck={false}
          autocomplete="off"
          autocapitalize="off"
          aria-invalid={clean === null}
          aria-describedby={clean === null || refused ? "pf-backup-folder-help" : undefined}
          onInput={(e) => {
            setDraft((e.currentTarget as HTMLInputElement).value);
            setRefused(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && changed) apply();
          }}
        />
        <Button size="sm" disabled={!changed || props.off} onClick={apply}>
          Use this folder
        </Button>
        <Button size="sm" variant="ghost" iconRight="arrowRight" disabled={props.off} onClick={() => showInFinder(folder)} data-tip="Shows the folder if it exists">
          Show in Finder
        </Button>
      </div>
      {clean === null || refused ? (
        <p id="pf-backup-folder-help" class="t-12 pf-problem">
          {FOLDER_HELP}
        </p>
      ) : null}
    </div>
  );
}

function Passphrase() {
  const [shown, setShown] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const show = async () => {
    setBusy(true);
    setProblem(null);
    const r = await readBackupPassphrase();
    if (!alive.current) return;
    setBusy(false);
    if ("passphrase" in r) setShown(r.passphrase);
    else setProblem(r.problem);
  };
  const copy = async () => {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown);
      announce("Passphrase copied.");
    } catch {
      announce("The passphrase could not be copied. Select it and copy it yourself.");
    }
  };
  return (
    <div class="pf-row">
      <div class="pf-row-text">
        <p class="t-13 w-500">Backup passphrase</p>
        <p class="t-12 c-3">Every backup is locked with one passphrase, made on this Mac and kept in its Keychain. Restoring on another Mac needs it, so keep a copy somewhere safe, such as a password manager.</p>
        {shown ? (
          <code class="pf-secret t-12" aria-label="Backup passphrase">
            {shown}
          </code>
        ) : null}
        {problem ? (
          <p class="t-12 pf-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </div>
      <div class="pf-row-control">
        {shown ? (
          <>
            <Button size="sm" onClick={() => void copy()}>
              Copy
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setShown(null)}>
              Hide
            </Button>
          </>
        ) : (
          <Button size="sm" icon="lock" disabled={busy} onClick={() => void show()}>
            {busy ? "Reading the Keychain" : "Show passphrase"}
          </Button>
        )}
      </div>
    </div>
  );
}

function Confirm(props: { backup: BackupFile; hasData: boolean; askPassphrase: boolean; problem: string | null; zone: string }) {
  const [passphrase, setPassphrase] = useState("");
  const words = restoreConfirmWords(props.backup, props.hasData, props.zone);
  const go = () => void restoreBackup(props.askPassphrase ? passphrase : undefined).then(() => setPassphrase(""));
  return (
    <div class="pf-disk-confirm" role="group" aria-label="Restore this backup">
      <p class="t-13 w-500">{words.title}</p>
      <p class="t-12 prose">{words.body}</p>
      {props.askPassphrase ? (
        <div class="pf-backup-pass">
          <label class="t-12 c-3" for="pf-backup-pass">
            {PASSPHRASE_HELP}
          </label>
          <input
            id="pf-backup-pass"
            type="password"
            value={passphrase}
            autocomplete="off"
            spellcheck={false}
            placeholder="Backup passphrase"
            onInput={(e) => setPassphrase((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && passphrase) go();
            }}
          />
        </div>
      ) : null}
      {props.problem ? (
        <p class="t-12 pf-problem" role="alert">
          {props.problem}
        </p>
      ) : null}
      <div class="pf-disk-actions">
        <Button variant="primary" size="sm" disabled={props.askPassphrase && !passphrase} onClick={go}>
          Restore this backup
        </Button>
        <Button variant="ghost" size="sm" onClick={closeRestore}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function Backups(props: { info: VaultInfo }) {
  const on = backupsOn.value;
  const folder = backupFolder.value;
  const list = backupList.value;
  const run = backupRun.value;
  const restore = restoreRun.value;
  const working = backupWorking.value;
  const importing = importView.value.state === "importing";
  const zone = displayZone.value;
  const [all, setAll] = useState(false);
  const block = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (on) void refreshBackups();
  }, [on, folder]);

  // A backup started from the keyboard or the search command is brought into view; one that follows an import leaves the page where it is.
  const auto = backupAuto.value;
  useEffect(() => {
    if (run.kind === "copying" && !auto) block.current?.scrollIntoView({ block: "nearest" });
  }, [run.kind]);

  if (!on) return null;
  const off = working || importing;
  const runWords = backupRunWords(run, zone, auto);
  const after = afterImportWords(backupAfterImport.value);
  const restoreWords = restoreRunWords(restore, zone);
  const images = all ? list.images : list.images.slice(0, BACKUPS_SHOWN);
  const hidden = list.images.length - images.length;

  return (
    <div class="pf-backups" id="pf-backups" ref={block}>
      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">Backups</p>
          <p class="t-12 c-3">A backup is an encrypted image (AES-256) of everything in the vault. The image is checked against the vault before it counts.</p>
        </div>
        <div class="pf-row-control">
          <Button variant="primary" size="sm" icon="lock" keys={comboLabel("mod+shift+b")} disabled={off} onClick={() => void backUpNow()}>
            {run.kind === "copying" || run.kind === "sealing" ? "Backing up" : run.kind === "failed" && run.pending ? "Try again" : "Back up now"}
          </Button>
        </div>
      </div>
      {importing ? <p class="pf-disk-note t-12 c-3">An import is running. Backups and restore wait until it has finished.</p> : null}
      {runWords ? (
        <RunLine words={runWords}>
          {run.kind === "done" ? (
            <Button size="sm" variant="ghost" iconRight="arrowRight" onClick={() => showInFinder(run.image)}>
              Show in Finder
            </Button>
          ) : null}
          {run.kind === "failed" && run.pending ? (
            <div class="pf-backup-kept">
              <p class="t-12 c-3">{KEPT_COPY_NOTE}</p>
              <Button size="sm" variant="ghost" icon="trash" disabled={off} onClick={() => void discardPendingBackup()}>
                Discard this copy
              </Button>
            </div>
          ) : null}
        </RunLine>
      ) : null}

      <div class="pf-row">
        <div class="pf-row-text">
          <p class="t-13 w-500">{after.title}</p>
          <p class="t-12 c-3">{after.note}</p>
        </div>
        <div class="pf-row-control">
          <Switch checked={backupAfterImport.value} onChange={setBackupAfterImport} label={after.title} />
        </div>
      </div>
      <Folder off={off} />
      <Passphrase />

      <div class="pf-row pf-row-stack">
        <div class="pf-row-text">
          <p class="t-13 w-500">Backups in this folder</p>
          <p class="t-12 c-3">
            {list.state === "failed"
              ? null
              : list.state !== "ready"
                ? "Reading the folder."
                : list.images.length === 0
                  ? "There are no backups in this folder yet."
                  : "Restoring one puts the vault back to how it was then. Every file is checked before anything is written."}
          </p>
          {list.state === "failed" && list.problem ? (
            <p class="t-12 pf-problem" role="alert">
              {list.problem}
            </p>
          ) : null}
        </div>
        {images.length ? (
          <ul class="pf-backup-list">
            {images.map((b) => {
              const w = backupRowWords(b, zone);
              const asked = restore.kind !== "idle" && restore.backup.image === b.image;
              return (
                <li key={b.image} class="pf-backup-item" data-on={asked ? "1" : "0"}>
                  <div class="pf-backup-what">
                    <p class="t-13">{w.when}</p>
                    <p class="t-12 c-3">{w.detail}</p>
                  </div>
                  <Button size="sm" disabled={off || restore.kind === "confirm"} onClick={() => askRestore(b)}>
                    Restore…
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {hidden > 0 ? (
          <div class="pf-backup-more">
            <p class="t-12 c-3">{olderWords(hidden)}</p>
            <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
              Show all
            </Button>
          </div>
        ) : null}
        {restore.kind === "confirm" ? <Confirm backup={restore.backup} hasData={props.info.head !== null} askPassphrase={restore.askPassphrase} problem={restore.problem} zone={zone} /> : null}
        {restoreWords ? (
          <RunLine words={restoreWords}>
            {restore.kind === "done" || restore.kind === "failed" ? (
              <Button size="sm" variant="ghost" onClick={closeRestore}>
                Close
              </Button>
            ) : null}
          </RunLine>
        ) : null}
      </div>
    </div>
  );
}
