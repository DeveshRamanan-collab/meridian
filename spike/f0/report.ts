/**
 * The F0 report and the launch log, both in `~/Downloads/Meridian/` where Claude reads them
 * through folder access (NOTES.md P2).
 *
 * The report is rewritten whole after every test, so a crash loses nothing. Before each
 * write the whole text passes `scrubReportText`, a last net behind the per-field `scrub`.
 * When the file cannot be written the report still lives in the page, for Copy report and
 * for the Save report button (`downloads.save`).
 */

import { codeOf, errorInfo, scrubReportText, type ErrorInfo, type TestResult } from "./lab";

export const REPORT_DIR = "~/Downloads/Meridian";
export const REPORT_PATH = `${REPORT_DIR}/f0-report.json`;
export const LAUNCH_LOG = `${REPORT_DIR}/f0-launches.jsonl`;
export const REPORT_FILENAME = "f0-report.json";

export interface ReportEntry extends TestResult {
  title: string;
}

export interface Report {
  kind: "meridian-f0-report";
  version: 1;
  build: string;
  /** The runtime contract the page was written against. */
  contract: "0.2.99";
  startedAt: string;
  updatedAt: string;
  finished: boolean;
  /** Whether the path field still held its default when the run started. The path itself is never kept. */
  zipPathIsDefault: boolean;
  results: Record<string, ReportEntry>;
  /** How writing this file went, as of the write before this one. */
  file: { writes: number; lastError?: ErrorInfo };
}

export class ReportWriter {
  readonly report: Report;
  private chain: Promise<void> = Promise.resolve();
  private folderReady = false;
  /** `true` once a write succeeded; the code of the last failure otherwise. */
  written = false;
  lastError: ErrorInfo | null = null;

  constructor(
    private readonly desktop: ClaudeDesktop,
    build: string,
    zipPathIsDefault: boolean,
  ) {
    const at = new Date().toISOString();
    this.report = {
      kind: "meridian-f0-report",
      version: 1,
      build,
      contract: "0.2.99",
      startedAt: at,
      updatedAt: at,
      finished: false,
      zipPathIsDefault,
      results: {},
      file: { writes: 0 },
    };
  }

  set(id: string, entry: ReportEntry): void {
    this.report.results[id] = entry;
    this.report.updatedAt = new Date().toISOString();
  }

  /** The report as it is written and copied: indented JSON, scrubbed once more. */
  text(): string {
    return scrubReportText(JSON.stringify(this.report, null, 2));
  }

  /**
   * Writes the whole report, after any write still under way. Never rejects. Writes only
   * while `"full-access"` reads granted, so a write never opens the permission dialog by
   * itself; the run's first test asks for it.
   */
  save(): Promise<void> {
    this.chain = this.chain.then(() => this.write());
    return this.chain;
  }

  private async write(): Promise<void> {
    try {
      const state = await this.desktop.permissions.state("full-access");
      if (state !== "granted") {
        this.lastError = { code: "EPERM", message: `full access reads ${state}` };
        return;
      }
      if (!this.folderReady) {
        await this.desktop.fs.mkdir(REPORT_DIR, { recursive: true });
        this.folderReady = true;
      }
      this.report.file = { writes: this.report.file.writes + 1, ...(this.lastError ? { lastError: this.lastError } : {}) };
      await this.desktop.fs.writeFile(REPORT_PATH, this.text(), "utf8");
      this.written = true;
      this.lastError = null;
    } catch (error) {
      this.lastError = errorInfo(error);
    }
  }
}

// ----- launch log (test 14) -----

export interface LaunchLine {
  at: string;
  onLine: boolean;
  build: string;
  /** `"load"`: written as the page loaded; `"run"`: the first run of a launch whose load could not write yet. */
  when: "load" | "run";
  /** Markers found in page storage at that launch (test 5), read without writing. */
  storage?: Record<string, unknown>;
}

/** Appends one line to the launch log. Call only while `"full-access"` reads granted. */
export async function logLaunch(desktop: ClaudeDesktop, line: LaunchLine): Promise<string | null> {
  try {
    await desktop.fs.mkdir(REPORT_DIR, { recursive: true });
    await desktop.fs.appendFile(LAUNCH_LOG, `${JSON.stringify(line)}\n`, "utf8");
    return null;
  } catch (error) {
    return codeOf(error);
  }
}

export interface LaunchCounts {
  launches: number;
  offline: number;
  builds: number;
  unreadable: number;
}

export async function readLaunches(desktop: ClaudeDesktop): Promise<LaunchCounts> {
  const text = await desktop.fs.readFile(LAUNCH_LOG, "utf8").catch((error: unknown) => {
    if (codeOf(error) === "ENOENT") return "";
    throw error;
  });
  const counts: LaunchCounts = { launches: 0, offline: 0, builds: 0, unreadable: 0 };
  const builds = new Set<string>();
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const line = JSON.parse(raw) as Partial<LaunchLine>;
      counts.launches += 1;
      if (line.onLine === false) counts.offline += 1;
      if (typeof line.build === "string") builds.add(line.build);
    } catch {
      counts.unreadable += 1;
    }
  }
  counts.builds = builds.size;
  return counts;
}
