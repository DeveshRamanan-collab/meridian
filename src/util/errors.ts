/** The contract's error objects (`CoreError`), made and recognised the same way everywhere in the core. */
import type { CoreError, CoreErrorCode } from "../contracts/types";

export function coreError(code: CoreErrorCode, message: string, detail?: unknown): CoreError {
  return detail === undefined ? { code, message } : { code, message, detail };
}

export function isCoreError(e: unknown): e is CoreError {
  return typeof e === "object" && e !== null && typeof (e as CoreError).code === "string" && typeof (e as CoreError).message === "string";
}

/** Converts anything thrown inside the mock to a CoreError. */
export function toCoreError(e: unknown): CoreError {
  if (isCoreError(e)) return e;
  return coreError("internal", e instanceof Error ? e.message : String(e));
}
