/** A vault file system for crash tests. */
import type { MemoryFs, VaultFs } from "@/store/fs";

/** A vault file system that stops working for good once `stopped` is set: the machine lost power. */
export class StoppingFs implements VaultFs {
  stopped = false;
  constructor(readonly inner: MemoryFs, readonly stopWhen: (op: string, path: string) => boolean = () => false) {}
  private gate(op: string, path: string): void {
    if (!this.stopped && this.stopWhen(op, path)) this.stopped = true;
    if (this.stopped) throw Object.assign(new Error(`EIO: the machine stopped (${op} ${path})`), { code: "EIO" });
  }
  async readFile(p: string) {
    this.gate("readFile", p);
    return this.inner.readFile(p);
  }
  async writeFile(p: string, d: Uint8Array) {
    this.gate("writeFile", p);
    return this.inner.writeFile(p, d);
  }
  async appendFile(p: string, d: Uint8Array) {
    this.gate("appendFile", p);
    return this.inner.appendFile(p, d);
  }
  async rename(a: string, b: string) {
    this.gate("rename", `${a} -> ${b}`);
    return this.inner.rename(a, b);
  }
  async list(p: string) {
    this.gate("list", p);
    return this.inner.list(p);
  }
  async exists(p: string) {
    this.gate("exists", p);
    return this.inner.exists(p);
  }
  async remove(p: string) {
    this.gate("remove", p);
    return this.inner.remove(p);
  }
}
