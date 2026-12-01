/**
 * Reading aloud with the Mac's own `say` (PLAN.md 12.7, 13): the offline voice for the weekly
 * briefing, and the voice F0 found the installed window needs, since `tts` is not offered there
 * (NOTES P14, P16). The briefing's lines are spoken one `say` at a time, so `onLine` can light up
 * each card as it starts, the same way `tts` would.
 *
 * The text goes on standard input (`say -f -`), never in the arguments, so a line that begins
 * with "-" cannot pass for an option. Speech commands embedded in text (`[[rate 300]]` and the
 * like) are broken up, so text from the Log cannot change the voice. A voice must be one that
 * `say -v ?` lists. Starting a new reading stops the one before.
 */
import type { Commands } from "./commands";
import { errorCode } from "./desktop";

export interface Voice {
  /** As `say -v` takes it: "Samantha", "Bad News", "Eddy (English (UK))". */
  name: string;
  /** "en_US", "en_GB", "es_419". */
  locale: string;
  /** The voice's own sample sentence. */
  sample: string;
}

export interface SpeakOptions {
  /** A name from `voices()`; the Mac's spoken-content voice when absent. */
  voice?: string;
  /** 0.7 to 1.5 times the usual pace (175 words a minute), as `tts` takes it. */
  rate?: number;
  /** Stops the reading: the line being spoken is cut off and the rest are skipped. */
  signal?: AbortSignal;
  /** Called with a line's index as it starts. */
  onLine?: (index: number) => void;
}

export const MAX_SPEECH_LINES = 200;
export const MAX_SPEECH_LINE = 2000;
const USUAL_WPM = 175;

/** Parses `say -v ?`: "Eddy (English (UK)) en_GB    # Hello! My name is Eddy." */
export function parseVoices(text: string): Voice[] {
  const out: Voice[] = [];
  for (const line of text.split("\n")) {
    const m = /^(.*?)\s+([a-z]{2,3}(?:[_-][A-Za-z0-9]+)+)\s+#\s?(.*)$/.exec(line.trimEnd());
    if (m && m[1]!.trim()) out.push({ name: m[1]!.trim(), locale: m[2]!, sample: m[3]! });
  }
  return out;
}

/** Breaks up `[[…]]` speech commands so they are read (or skipped) as text, never obeyed. */
export function speakable(text: string): string {
  return text.replace(/\[\[/g, "[ [").replace(/\]\]/g, "] ]");
}

export class Speech {
  private voiceList: Promise<Voice[]> | null = null;
  private current: AbortController | null = null;

  constructor(private readonly commands: Pick<Commands, "run">) {}

  /** The voices this Mac has, from `say -v ?` (read once). */
  voices(): Promise<Voice[]> {
    this.voiceList ??= this.commands.run("say", ["-v", "?"], { timeoutMs: 15_000 }).then((r) => {
      if (r.code !== 0) throw new Error(`EIO: say could not list its voices (${r.stderr.trim().slice(0, 200)})`);
      return parseVoices(r.stdout);
    });
    this.voiceList.catch(() => (this.voiceList = null));
    return this.voiceList;
  }

  /**
   * Speaks the lines in order. Resolves "done", or "stopped" when `stop()`, the signal or a newer
   * reading ended it. Rejects `EINVAL` for lines, a voice or a rate it will not take, and `EIO`
   * when `say` fails.
   */
  async speak(lines: string | readonly string[], o: SpeakOptions = {}): Promise<"done" | "stopped"> {
    const list = typeof lines === "string" ? [lines] : lines;
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_SPEECH_LINES) throw new Error(`EINVAL: speak takes 1 to ${MAX_SPEECH_LINES} lines`);
    for (const l of list) if (typeof l !== "string" || l.length > MAX_SPEECH_LINE) throw new Error(`EINVAL: each line is text of at most ${MAX_SPEECH_LINE} characters`);
    const args: string[] = [];
    if (o.voice !== undefined) {
      if (typeof o.voice !== "string" || !(await this.voices()).some((v) => v.name === o.voice)) throw new Error(`EINVAL: this Mac has no voice called "${String(o.voice).slice(0, 60)}"`);
      args.push("-v", o.voice);
    }
    const rate = o.rate ?? 1;
    if (typeof rate !== "number" || !(rate >= 0.7 && rate <= 1.5)) throw new Error("EINVAL: rate runs from 0.7 to 1.5");
    if (o.rate !== undefined) args.push("-r", String(Math.round(USUAL_WPM * rate)));
    args.push("-f", "-");

    this.current?.abort();
    const mine = new AbortController();
    this.current = mine;
    const stopFromCaller = () => mine.abort();
    if (o.signal?.aborted) mine.abort();
    o.signal?.addEventListener("abort", stopFromCaller, { once: true });
    try {
      for (let i = 0; i < list.length; i++) {
        const text = speakable(list[i]!).trim();
        if (!text) continue;
        if (mine.signal.aborted) return "stopped";
        o.onLine?.(i);
        let r;
        try {
          r = await this.commands.run("say", args, { input: text, signal: mine.signal, timeoutMs: 30_000 + Math.ceil((text.length * 150) / rate) });
        } catch (e) {
          if (errorCode(e) === "ECANCELED") return "stopped";
          throw e;
        }
        if (r.code !== 0) throw new Error(`EIO: say could not speak (${r.stderr.trim().slice(0, 200) || `exit ${String(r.code)}`})`);
      }
      return mine.signal.aborted ? "stopped" : "done";
    } finally {
      o.signal?.removeEventListener("abort", stopFromCaller);
      if (this.current === mine) this.current = null;
    }
  }

  /** Stops the reading in progress, if any. */
  stop(): void {
    this.current?.abort();
  }
}
