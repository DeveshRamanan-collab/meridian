/**
 * Meridian Lab: the F0 feasibility page (PLAN.md section 3). One click runs every test in
 * order; each result is written to ~/Downloads/Meridian/f0-report.json as it lands.
 *
 * Outside the installed app window the page shows one line and, where Claude offers it,
 * an Install as app button. Inside it, nothing that needs a permission runs on load: the
 * load only draws the Dock icon and, if full access already reads granted, appends one line
 * to the launch log (test 14).
 */

import "./style.css";
import { drawIcon } from "./icon";
import {
  absolutePath,
  addSecret,
  count,
  errorInfo,
  join,
  now,
  randomToken,
  seconds,
  withTimeout,
  type LabContext,
  type Shared,
  type Status,
  type TestDef,
  type TestResult,
} from "./lab";
import { LAUNCH_LOG, logLaunch, readLaunches, REPORT_FILENAME, REPORT_PATH, ReportWriter } from "./report";
import { environment, offlineLaunch, OFFLINE_STEPS, readStorageMarkers, shortcutsLogging, storage, supportingFile, worker } from "./tests/basics";
import { claude as claudeTest } from "./tests/claude";
import { makeExtras } from "./tests/extras";
import { iCloudDrive, readCap } from "./tests/files";
import { macCommands, network, scanBenchmark, spawnThroughput, sqlite } from "./tests/processes";
import { probeDictation, speech } from "./tests/voice";
import { webgl } from "./tests/webgl";

/** Replaced by spike/f0/build.mjs with a hash of the built page. */
const BUILD = "__F0_BUILD_ID__";
const DEFAULT_ZIP = "~/Downloads/export.zip";

const STATUS_WORDS: Record<Status, string> = {
  waiting: "Waiting",
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  skipped: "Skipped",
  external: "From export",
};

// ----- small DOM helpers (all text goes in with textContent) -----

type Child = Node | string | null | undefined | false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string | boolean>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value === undefined) continue;
    if (key === "class") node.className = String(value);
    else if (key === "text") node.textContent = String(value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

// ----- outside the app window -----

async function renderOutside(app: HTMLElement, desktop: { install: ClaudeDesktop.Install } | null): Promise<void> {
  const note = el("p", { class: "lede", text: "Meridian Lab measures what Meridian can do as a Mac app. It runs in its own app window." });
  const main = el("main", { class: "lab outside" }, el("header", { class: "masthead" }, el("h1", { text: "Meridian Lab" }), note));
  app.replaceChildren(main);
  const state = await desktop?.install.state().catch(() => "unavailable" as const);
  if (desktop && state === "available") {
    const button = el("button", { class: "primary", type: "button", text: "Install as app" });
    const said = el("p", { class: "status", "aria-live": "polite" });
    button.addEventListener("click", () => {
      desktop.install.request().then(
        (answer) => (said.textContent = answer === "installed" ? "Installing. Open Meridian Lab from the Dock when it is ready." : `Not installed (${answer}).`),
        (error: unknown) => (said.textContent = `Not installed (${errorInfo(error).code}).`),
      );
    });
    main.append(el("div", { class: "actions" }, button), said);
  } else if (state === "installed") {
    main.append(el("p", { class: "status", text: "Meridian Lab is installed on this Mac. Open it from the Dock or Applications to run the tests." }));
  } else {
    main.append(
      el("p", {
        class: "status",
        text: "This page works only in its desktop app. In the Claude desktop app, open this artifact's menu and choose Install as app.",
      }),
    );
  }
}

// ----- the lab -----

interface Row {
  test: TestDef;
  item: HTMLLIElement;
  pill: HTMLSpanElement;
  time: HTMLSpanElement;
  result: HTMLParagraphElement;
  error: HTMLParagraphElement;
  extra: HTMLParagraphElement;
  stage: HTMLDivElement;
}

function makeRow(test: TestDef): Row {
  const pill = el("span", { class: "pill", text: STATUS_WORDS.waiting });
  const time = el("span", { class: "time" });
  const result = el("p", { class: "result" });
  const error = el("p", { class: "error", hidden: true });
  const extra = el("p", { class: "result extra", hidden: true });
  const stage = el("div", { class: "stage", hidden: true });
  const item = el(
    "li",
    { class: "test", "data-status": "waiting", "data-test": test.id },
    el("span", { class: "num", text: test.id === "extras" ? "+" : test.id }),
    el(
      "div",
      { class: "body" },
      el("div", { class: "head" }, el("h3", { text: test.title }), el("span", { class: "meta" }, pill, time)),
      el("p", { class: "purpose", text: test.purpose }),
      result,
      extra,
      error,
      stage,
    ),
  );
  return { test, item, pill, time, result, error, extra, stage };
}

function show(row: Row, status: Status, result?: Partial<TestResult>): void {
  row.item.dataset.status = status;
  row.pill.textContent = STATUS_WORDS[status];
  row.time.textContent = result?.ms !== undefined && status !== "running" && status !== "external" ? seconds(result.ms) : "";
  if (result?.summary !== undefined) row.result.textContent = result.summary;
  row.error.hidden = !result?.error;
  row.error.textContent = result?.error ? `${result.error.code}${result.error.message ? `: ${result.error.message}` : ""}` : "";
}

async function boot(): Promise<void> {
  const app = document.getElementById("app");
  if (!app) return;
  const runtime = (window as Window & { claude?: Claude }).claude;
  const found = runtime ? await runtime.use("desktop").catch(() => null) : null;
  if (!runtime || !found?.fs) {
    await renderOutside(app, found ?? null);
    return;
  }
  const desktop: ClaudeDesktop = found;

  desktop.app.dock.setIcon(drawIcon()).catch(() => undefined);
  const names = ["sample", "tts", "dictation", "downloads"] as const;
  const resolved = await Promise.all(names.map((name) => runtime.use(name).catch(() => null)));
  const [sample, tts, dictation, downloads] = resolved as [
    typeof Claude.sample | null,
    typeof Claude.tts | null,
    typeof Claude.dictation | null,
    typeof Claude.downloads | null,
  ];
  const capabilities: Record<string, boolean> = { desktop: true };
  names.forEach((name, i) => (capabilities[name] = resolved[i] !== null));

  let running = false;
  const actions = { runAll: () => void runAll(), copyReport: () => void copyReport() };
  const tests: TestDef[] = [
    environment,
    worker,
    readCap,
    spawnThroughput,
    scanBenchmark,
    claudeTest,
    storage,
    supportingFile,
    sqlite,
    macCommands,
    speech,
    webgl,
    iCloudDrive,
    shortcutsLogging,
    network,
    offlineLaunch,
    makeExtras(actions, drawIcon),
  ];
  const rows = tests.map(makeRow);
  const rowOf = (id: string): Row => rows.find((row) => row.test.id === id)!;
  rowOf("14").result.textContent = OFFLINE_STEPS;

  // Controls.
  const zipField = el("input", { id: "zip-path", type: "text", value: DEFAULT_ZIP, spellcheck: "false", autocomplete: "off" });
  const fileField = el("input", { id: "zip-file", type: "file", accept: ".zip,application/zip" });
  const runButton = el("button", { class: "primary", type: "button", id: "run-all", text: "Run all tests" });
  const dictationButton = el("button", { type: "button", id: "test-dictation", text: "Test dictation" });
  const copyButton = el("button", { type: "button", id: "copy-report", text: "Copy report" });
  const saveButton = el("button", { type: "button", id: "save-report", text: "Save report file", hidden: true });
  const status = el("p", { class: "status", id: "run-status", "aria-live": "polite", text: "Ready. Nothing runs until you press Run all tests." });
  // Copy and save outcomes go on their own line, so the run's summary stays in view.
  const note = el("p", { class: "status note", id: "action-note", "aria-live": "polite", hidden: true });
  const say = (text: string): void => {
    note.textContent = text;
    note.hidden = false;
  };
  const reportWhere = el("p", { class: "where" });
  const reportText = el("pre", { class: "report-text", id: "report-text" });
  const copyFallback = el("textarea", { id: "copy-fallback", readonly: true, hidden: true, rows: "8", "aria-label": "Report text to copy" });

  const writer = new ReportWriter(desktop, BUILD, true);
  for (const test of tests) writer.set(test.id, { title: test.title, status: "waiting", summary: "", data: {} });
  const refreshReport = (): void => {
    reportText.textContent = writer.text();
    reportWhere.textContent = writer.written
      ? `Written to ${REPORT_PATH.replace("~/", "")} after every test.`
      : writer.lastError
        ? `Not written to a file (${writer.lastError.code}). Use Copy report${downloads ? " or Save report file" : ""}.`
        : `Written to ${REPORT_PATH.replace("~/", "")} after every test once the run starts.`;
  };
  refreshReport();

  app.replaceChildren(
    el(
      "main",
      { class: "lab" },
      el(
        "header",
        { class: "masthead" },
        el("p", { class: "eyebrow", text: "Meridian · F0 feasibility" }),
        el("h1", { text: "Meridian Lab" }),
        el("p", {
          class: "lede",
          text: "One run measures what Meridian can do in this window: files, programs, Claude, storage, speech and graphics. Results stay on this Mac.",
        }),
      ),
      el(
        "section",
        { class: "bench", "aria-label": "Run" },
        el("label", { for: "zip-path", text: "Apple Health export" }),
        zipField,
        el("label", { class: "optional", for: "zip-file", text: "Optional: choose the same file here too, to time reads through the file picker." }),
        fileField,
        el("div", { class: "actions" }, runButton, dictationButton, copyButton, saveButton),
        status,
        note,
      ),
      el("ol", { class: "tests", "aria-label": "Tests" }, ...rows.map((row) => row.item)),
      el(
        "section",
        { class: "report", "aria-label": "Report" },
        el("h2", { text: "Report" }),
        reportWhere,
        el("p", { class: "where", text: "It holds counts, sizes, timings, versions and error codes only: no file names, no paths, no health values." }),
        copyFallback,
        el("details", {}, el("summary", { text: "Show the report" }), reportText),
      ),
      el("footer", {}, el("p", { text: `Build ${BUILD}. Launch log: ${LAUNCH_LOG.replace("~/", "")}.` })),
    ),
  );

  // On load: only reads that need no prompt, and the launch line when full access is already granted.
  let launchLogged = false;
  let secretsCollected = false;
  const logThisLaunch = async (when: "load" | "run"): Promise<void> => {
    if (launchLogged) return;
    const storageMarkers = await readStorageMarkers().catch(() => undefined);
    const failed = await logLaunch(desktop, { at: new Date().toISOString(), onLine: navigator.onLine, build: BUILD, when, storage: storageMarkers });
    launchLogged = failed === null;
  };
  const fullAccess = (): Promise<ClaudeDesktop.PermissionState> => desktop.permissions.state("full-access").catch(() => "unavailable" as const);
  if ((await fullAccess()) === "granted") {
    await collectSecrets();
    await logThisLaunch("load");
    const counts = await readLaunches(desktop).catch(() => null);
    if (counts) rowOf("14").result.textContent = `${count(counts.launches, "launch", "launches")} logged so far, ${counts.offline} offline. ${OFFLINE_STEPS}`;
  }

  async function collectSecrets(): Promise<void> {
    if (secretsCollected) return;
    try {
      const info = await desktop.os.info();
      for (const value of [info.homedir, info.username, info.hostname, info.tmpdir, `/private${info.tmpdir}`]) addSecret(value);
      addSecret(info.hostname.replace(/\.local$/, ""));
      secretsCollected = true;
    } catch {
      // Full access is not granted yet; try again after the next test.
    }
  }

  async function copyReport(): Promise<void> {
    const text = writer.text();
    try {
      await navigator.clipboard.writeText(text);
      say("Report copied.");
      copyFallback.hidden = true;
    } catch {
      copyFallback.value = text;
      copyFallback.hidden = false;
      copyFallback.focus();
      copyFallback.select();
      say("The clipboard is refused here. The report is selected below: press Command-C.");
    }
  }

  async function saveReport(): Promise<void> {
    if (!downloads) return;
    try {
      await downloads.save({ filename: REPORT_FILENAME, data: writer.text() });
      say("Report saved.");
    } catch (error) {
      say(`The report was not saved (${errorInfo(error).code}). Use Copy report.`);
    }
  }

  async function runAll(): Promise<void> {
    if (running) return;
    running = true;
    runButton.disabled = true;
    saveButton.hidden = true;
    const zipPath = zipField.value.trim() || DEFAULT_ZIP;
    addSecret(zipPath);
    writer.report.zipPathIsDefault = zipPath === DEFAULT_ZIP;
    writer.report.startedAt = new Date().toISOString();
    writer.report.finished = false;
    const startedAt = now();
    const shared: Shared = {};
    let tmpFolder: string | null = null;
    const tally: Record<Status, number> = { waiting: 0, running: 0, passed: 0, failed: 0, skipped: 0, external: 0 };
    for (const row of rows) show(row, "waiting", { summary: row.test.id === "14" ? OFFLINE_STEPS : "" });

    try {
      for (const [index, row] of rows.entries()) {
        const { test } = row;
        status.textContent = `Running ${index + 1} of ${rows.length}: ${test.title}.`;
        show(row, "running", { summary: "Running." });
        writer.set(test.id, { title: test.title, status: "running", summary: "", data: {} });
        await writer.save();
        refreshReport();

        const controller = new AbortController();
        const ctx: LabContext = {
          desktop,
          sample,
          tts,
          dictation,
          downloads,
          capabilities,
          build: BUILD,
          pickedFile: fileField.files?.[0] ?? null,
          zipPath,
          zipArg: () => absolutePath(desktop, zipPath),
          signal: controller.signal,
          shared,
          stage: row.stage,
          progress: (text) => (row.result.textContent = text),
          async tmp() {
            if (tmpFolder) return tmpFolder;
            const base = await desktop.os.tmpdir();
            let candidate = join(base, `meridian-f0-${randomToken(6)}`);
            while (await desktop.fs.exists(candidate)) candidate = join(base, `meridian-f0-${randomToken(6)}`);
            await desktop.fs.mkdir(candidate);
            tmpFolder = candidate;
            return candidate;
          },
        };

        const t0 = now();
        let result: TestResult;
        const access = test.needsFullAccess ? await fullAccess() : "granted";
        if (access === "denied" || access === "unavailable") {
          result = {
            status: "skipped",
            summary: access === "denied" ? "Full access was not allowed, so this test cannot run." : "Full access is not available in this window.",
            data: { fullAccess: access },
          };
        } else {
          try {
            result = { ...(await withTimeout(test.run(ctx), test.timeoutMs, `test ${test.id}`)) };
          } catch (error) {
            const info = errorInfo(error);
            result = { status: "failed", summary: `Stopped: ${info.code}.`, data: {}, error: info };
          } finally {
            controller.abort();
          }
        }
        result.ms = Math.round(now() - t0);
        await collectSecrets();
        if ((await fullAccess()) === "granted") await logThisLaunch("run");
        tally[result.status] += 1;
        show(row, result.status, result);
        writer.set(test.id, { title: test.title, ...result });
        await writer.save();
        refreshReport();
      }
    } finally {
      const cleanup: Record<string, unknown> = { tempFolderMade: tmpFolder !== null };
      if (tmpFolder) {
        cleanup.tempFolderRemoved = await desktop.fs
          .rm(tmpFolder, { recursive: true, force: true })
          .then(() => desktop.fs.exists(tmpFolder!))
          .then((stillThere) => !stillThere, (error: unknown) => errorInfo(error).code);
      }
      writer.set("cleanup", { title: "Clean-up", status: cleanup.tempFolderRemoved === false ? "failed" : "passed", summary: "", data: cleanup });
      writer.report.finished = true;
      await writer.save();
      refreshReport();
      const took = seconds(now() - startedAt);
      const where = writer.written ? `Report written to ${REPORT_PATH.replace("~/", "")}.` : "The report could not be written to a file: use Copy report or Save report file.";
      const external = tally.external ? `, ${tally.external} answered from the export` : "";
      status.textContent = `Finished in ${took}: ${tally.passed} passed, ${tally.failed} failed, ${tally.skipped} skipped${external}. ${where}`;
      saveButton.hidden = writer.written || !downloads;
      running = false;
      runButton.disabled = false;
    }
  }

  runButton.addEventListener("click", () => void runAll());
  copyButton.addEventListener("click", () => void copyReport());
  saveButton.addEventListener("click", () => void saveReport());
  dictationButton.addEventListener("click", () => {
    const row = rowOf("9");
    row.extra.hidden = false;
    if (!dictation) {
      row.extra.textContent = "Dictation test. Not offered in this window.";
      writer.set("9d", { title: "Dictation", status: "skipped", summary: "Not offered in this window.", data: { dictationResolved: false } });
      void writer.save().then(refreshReport);
      return;
    }
    dictationButton.disabled = true;
    row.extra.textContent = "Dictation test. Listening for five seconds: say a short sentence.";
    // probeDictation calls dictation.start() synchronously, inside this click.
    void probeDictation(dictation).then(async (result) => {
      row.extra.textContent = `Dictation test. ${result.summary}`;
      writer.set("9d", { title: "Dictation", ...result });
      await writer.save();
      refreshReport();
      dictationButton.disabled = false;
    });
  });
}

void boot();
