/**
 * A cancellable long operation with progress (the contract's `Handle`), shared by the real core
 * and the mock. Plain TypeScript: runs in a worker and under Node.
 */
import type { Handle, Unsubscribe } from "../contracts/clients";
import type { CoreError } from "../contracts/types";
import { coreError, toCoreError } from "./errors";

/** A cancellable long operation with progress. `run` receives an emitter and a cancel probe. */
export function createHandle<T, P>(
  id: string,
  run: (ctx: { emit: (p: P) => void; cancelled: () => boolean; signalCancelled: () => CoreError }) => Promise<T>,
  opts: { replayLast?: boolean } = {},
): Handle<T, P> {
  const subs = new Set<(p: P) => void>();
  let last: P | undefined;
  let isCancelled = false;
  const emit = (p: P) => {
    last = p;
    for (const cb of [...subs]) {
      try {
        cb(p);
      } catch {
        // a subscriber's error never breaks the operation
      }
    }
  };
  const done = (async () => {
    await Promise.resolve();
    try {
      return await run({
        emit,
        cancelled: () => isCancelled,
        signalCancelled: () => coreError("cancelled", "The operation was cancelled."),
      });
    } catch (e) {
      throw toCoreError(e);
    }
  })();
  // Avoid unhandled-rejection noise when nobody awaits a cancelled handle.
  done.catch(() => undefined);
  return {
    id,
    done,
    onProgress(cb: (p: P) => void): Unsubscribe {
      subs.add(cb);
      if (opts.replayLast !== false && last !== undefined) {
        try {
          cb(last);
        } catch {
          // ignore
        }
      }
      return () => {
        subs.delete(cb);
      };
    },
    cancel() {
      isCancelled = true;
    },
  };
}
