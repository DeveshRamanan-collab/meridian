export declare const PROBE_BYTES: number;
export declare const PROBE_WASM: string;
export declare const PROBE_BASE64: string;
export declare const PROBE_SECTION: string;
export declare function makeProbe(): Uint8Array;
export declare function wrapWasm(payload: Uint8Array, name?: string): Uint8Array;
export declare function unwrapWasm(bytes: Uint8Array, name?: string): Uint8Array;
export declare function toBase64(bytes: Uint8Array): string;
export declare function fromBase64(text: string): Uint8Array;
