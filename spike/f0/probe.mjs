// The supporting file F0 test 6 fetches: 1 MiB of deterministic bytes. The build writes it
// as dist/f0-probe.bin and the page regenerates the same bytes to check what it fetched.
// Plain JavaScript so that both build.mjs (Node) and the page (bundled) can import it.

export const PROBE_FILE = "f0-probe.bin";
export const PROBE_BYTES = 1024 * 1024;

/** xorshift32 from a fixed seed: the same bytes on every build and in every browser. */
export function makeProbe() {
  const out = new Uint8Array(PROBE_BYTES);
  let x = 0x9e3779b9;
  for (let i = 0; i < out.length; i += 4) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
    out[i + 1] = (x >>> 8) & 0xff;
    out[i + 2] = (x >>> 16) & 0xff;
    out[i + 3] = x >>> 24;
  }
  return out;
}
