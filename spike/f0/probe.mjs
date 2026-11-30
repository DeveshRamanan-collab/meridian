// The supporting files F0 test 6 fetches: 1 MiB of deterministic bytes, published beside the
// page in the two forms the artifact host serves that can carry binary data. The host refuses
// .bin and .glb at publish (30 Nov 2026), so the 3D meshes will travel in one of these:
//
//   f0-probe.wasm         a valid WebAssembly module whose only section is a custom section
//                         holding the bytes unchanged (served as application/wasm);
//   f0-probe-base64.txt   the same bytes as base64 text (served as text/plain).
//
// The build writes both and the page regenerates the bytes to check what it fetched.
// Plain JavaScript so that both build.mjs (Node) and the page (bundled) can import it.

export const PROBE_BYTES = 1024 * 1024;
export const PROBE_WASM = "f0-probe.wasm";
export const PROBE_BASE64 = "f0-probe-base64.txt";
export const PROBE_SECTION = "meridian-probe";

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

/** Unsigned LEB128, as WebAssembly writes sizes. */
function leb128(n) {
  const out = [];
  do {
    let byte = n & 0x7f;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return out;
}

function readLeb128(bytes, at) {
  let value = 0;
  let scale = 1;
  for (let i = at; i < bytes.length && i < at + 5; i++) {
    value += (bytes[i] & 0x7f) * scale;
    scale *= 128;
    if ((bytes[i] & 0x80) === 0) return { value, next: i + 1 };
  }
  throw new Error("WASM_FORMAT: bad size");
}

const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/** A WebAssembly module whose one custom section, named `name`, holds `payload` as it is. */
export function wrapWasm(payload, name = PROBE_SECTION) {
  const nameBytes = new TextEncoder().encode(name);
  const body = [...leb128(nameBytes.length), ...nameBytes];
  const size = leb128(body.length + payload.length);
  const out = new Uint8Array(WASM_HEADER.length + 1 + size.length + body.length + payload.length);
  let at = 0;
  out.set(WASM_HEADER, at);
  at += WASM_HEADER.length;
  out[at++] = 0; // custom section
  out.set(size, at);
  at += size.length;
  out.set(body, at);
  at += body.length;
  out.set(payload, at);
  return out;
}

/** The payload of the first custom section named `name`, without copying it. */
export function unwrapWasm(bytes, name = PROBE_SECTION) {
  for (let i = 0; i < WASM_HEADER.length; i++) {
    if (bytes[i] !== WASM_HEADER[i]) throw new Error("WASM_FORMAT: not a WebAssembly module");
  }
  let at = WASM_HEADER.length;
  while (at < bytes.length) {
    const id = bytes[at];
    const size = readLeb128(bytes, at + 1);
    const end = size.next + size.value;
    if (end > bytes.length) throw new Error("WASM_FORMAT: section runs past the end");
    if (id === 0) {
      const nameLength = readLeb128(bytes, size.next);
      const found = new TextDecoder().decode(bytes.subarray(nameLength.next, nameLength.next + nameLength.value));
      if (found === name) return bytes.subarray(nameLength.next + nameLength.value, end);
    }
    at = end;
  }
  throw new Error(`WASM_FORMAT: no custom section named ${name}`);
}

/** Base64 without line breaks, in Node and in the browser. */
export function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromBase64(text) {
  const binary = atob(text.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
