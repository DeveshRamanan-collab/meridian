/**
 * A vault file system across a message port. The installed app's vault lives on disk behind
 * `desktop.fs`, which only the page can reach, while the core runs in a worker: `serveFs` answers
 * file calls on the page's side and `PortFs` is the worker's `VaultFs` that sends them (S15).
 * File contents cross by transfer of a copy, so neither side keeps a detached buffer.
 */
import type { VaultFs } from "../store/fs";
import type { Port } from "./rpc";

type FsOp = "readFile" | "writeFile" | "appendFile" | "rename" | "list" | "exists" | "remove";
const OPS: FsOp[] = ["readFile", "writeFile", "appendFile", "rename", "list", "exists", "remove"];

type Msg = { f: "call"; id: number; op: FsOp; args: unknown[] } | { f: "ok"; id: number; value: unknown } | { f: "err"; id: number; message: string };

const isMsg = (x: unknown): x is Msg => typeof x === "object" && x !== null && typeof (x as { f?: unknown }).f === "string";

/** Port with the optional transfer list that `MessagePort` and `Worker` accept. */
export interface TransferPort extends Port {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

/** Answers file calls arriving on `port` with `fs`. Returns a function that stops serving. */
export function serveFs(fs: VaultFs, port: TransferPort): () => void {
  const on = (e: { data: unknown }) => {
    const m = e.data;
    if (!isMsg(m) || m.f !== "call" || !OPS.includes(m.op)) return;
    const fn = fs[m.op] as (...a: unknown[]) => Promise<unknown>;
    fn.apply(fs, m.args).then(
      (value) => {
        if (value instanceof Uint8Array) {
          const copy = value.slice();
          port.postMessage({ f: "ok", id: m.id, value: copy } satisfies Msg, [copy.buffer]);
        } else port.postMessage({ f: "ok", id: m.id, value } satisfies Msg);
      },
      (err: unknown) => port.postMessage({ f: "err", id: m.id, message: err instanceof Error ? err.message : String(err) } satisfies Msg),
    );
  };
  port.addEventListener("message", on);
  port.start?.();
  return () => port.removeEventListener?.("message", on);
}

/** The worker's side: every call is a message to `serveFs`. */
export class PortFs implements VaultFs {
  private next = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(private readonly port: TransferPort) {
    port.addEventListener("message", (e) => {
      const m = e.data;
      if (!isMsg(m) || m.f === "call") return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.f === "ok") p.resolve(m.value);
      else p.reject(new Error(m.message));
    });
    port.start?.();
  }

  private send<T>(op: FsOp, args: unknown[], transfer: Transferable[] = []): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = this.next++;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.port.postMessage({ f: "call", id, op, args } satisfies Msg, transfer);
    });
  }

  readFile(path: string): Promise<Uint8Array | null> {
    return this.send("readFile", [path]);
  }
  writeFile(path: string, data: Uint8Array): Promise<void> {
    const copy = data.slice();
    return this.send("writeFile", [path, copy], [copy.buffer]);
  }
  appendFile(path: string, data: Uint8Array): Promise<void> {
    const copy = data.slice();
    return this.send("appendFile", [path, copy], [copy.buffer]);
  }
  rename(from: string, to: string): Promise<void> {
    return this.send("rename", [from, to]);
  }
  list(dir: string): Promise<string[]> {
    return this.send("list", [dir]);
  }
  exists(path: string): Promise<boolean> {
    return this.send("exists", [path]);
  }
  remove(path: string): Promise<void> {
    return this.send("remove", [path]);
  }
}
