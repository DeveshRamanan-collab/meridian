/**
 * The Transparency Ledger (PLAN.md 24.14): every Claude call, logged in the vault at
 * `ai/ledger.jsonl` with its time, lane, feature, model requested and applied, input and output
 * size, the full payload, the raw reply and every tool call with its stored result. It exists so
 * the person can always see exactly what Claude was given. Payloads and replies are kept for
 * `retentionDays` (90 by default) and then blanked, leaving the rest of the entry; an entry can
 * be deleted whole.
 */
import type { AiCall, AiCallSummary, AiToolCall } from "../contracts/types";
import { readText, writeAtomic, type VaultFs } from "../store/fs";

export const LEDGER_PATH = "ai/ledger.jsonl";

/** The ledger's rows are the contract's types (src/contracts/types.ts). */
export type LedgerToolCall = AiToolCall;
export type LedgerEntry = AiCall;

/** A row without the large fields, for the ledger's list. */
export function summaryOf(e: LedgerEntry): AiCallSummary {
  const { payload, reply, tools, ...rest } = e;
  return { ...rest, toolCount: tools.length, expired: payload === null && reply === null };
}

export class Ledger {
  private entries: LedgerEntry[] = [];
  private seq = 0;

  private constructor(
    private readonly fs: VaultFs,
    private readonly clock: () => number,
  ) {}

  static async open(fs: VaultFs, clock: () => number, retentionDays = 90): Promise<Ledger> {
    const l = new Ledger(fs, clock);
    const text = await readText(fs, LEDGER_PATH);
    if (text) {
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line) as LedgerEntry;
          l.entries.push(e);
          const n = /^ai:(\d+)$/.exec(e.id);
          if (n) l.seq = Math.max(l.seq, Number(n[1]));
        } catch {
          // a torn last line from a crash: the entries before it stand
        }
      }
    }
    const cutoff = clock() - retentionDays * 86400;
    let expired = false;
    for (const e of l.entries) {
      if (e.at < cutoff && (e.payload !== null || e.reply !== null)) {
        e.payload = null;
        e.reply = null;
        for (const t of e.tools) t.result = "";
        expired = true;
      }
    }
    if (expired) await l.rewrite();
    return l;
  }

  private async rewrite(): Promise<void> {
    await writeAtomic(this.fs, LEDGER_PATH, this.entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  }

  nextId(): string {
    return `ai:${++this.seq}`;
  }

  async append(e: Omit<LedgerEntry, "at"> & { at?: number }): Promise<LedgerEntry> {
    const entry: LedgerEntry = { ...e, at: e.at ?? this.clock() };
    await this.fs.appendFile(LEDGER_PATH, new TextEncoder().encode(`${JSON.stringify(entry)}\n`));
    this.entries.push(entry);
    return entry;
  }

  /** Newest first. */
  list(q: { feature?: LedgerEntry["feature"]; from?: number; to?: number } = {}): LedgerEntry[] {
    return this.entries
      .filter((e) => (!q.feature || e.feature === q.feature) && (q.from === undefined || e.at >= q.from) && (q.to === undefined || e.at < q.to))
      .slice()
      .reverse()
      .map((e) => structuredClone(e));
  }

  get(id: string): LedgerEntry | null {
    const e = this.entries.find((x) => x.id === id);
    return e ? structuredClone(e) : null;
  }

  async remove(id: string): Promise<boolean> {
    const n = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    if (this.entries.length === n) return false;
    await this.rewrite();
    return true;
  }
}
