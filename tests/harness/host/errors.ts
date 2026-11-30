/**
 * The two failure shapes of the artifact runtime, as the Node half of the mock throws them.
 * `protocol.ts` describes how each crosses to the page.
 */

import type { WireError } from "../protocol";

/** A `desktop` failure: the page sees `Error("CODE: detail")`. */
export class ErrnoError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
    this.name = "ErrnoError";
    this.code = code;
  }
}

/** A `sample`, `tts`, `dictation` or `downloads` failure: the page sees `{code, message, ...extra}`. */
export class CodedError extends Error {
  readonly code: string;
  readonly extra?: Record<string, unknown>;
  constructor(code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "CodedError";
    this.code = code;
    this.extra = extra;
  }
}

/** Node reports `ENOENT: no such file or directory, open '/x'`: already the runtime's format. */
export function fromNodeError(error: unknown): ErrnoError {
  if (error instanceof ErrnoError) return error;
  const e = error as { code?: unknown; message?: unknown };
  const message = typeof e?.message === "string" ? e.message : String(error);
  if (typeof e?.code === "string" && /^E[A-Z0-9]+$/.test(e.code)) {
    const detail = message.startsWith(`${e.code}: `) ? message.slice(e.code.length + 2) : message;
    return new ErrnoError(e.code, detail);
  }
  return new ErrnoError("EIO", message);
}

export function toWireError(error: unknown): WireError {
  if (error instanceof CodedError) {
    return { style: "coded", code: error.code, message: error.message, extra: error.extra };
  }
  const errno = fromNodeError(error);
  return { style: "errno", code: errno.code, message: errno.message };
}

export function einval(detail: string): ErrnoError {
  return new ErrnoError("EINVAL", detail);
}
