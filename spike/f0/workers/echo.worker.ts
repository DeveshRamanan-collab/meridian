/**
 * F0 test 1: a worker started from a Blob URL. It answers an echo, hands a transferred
 * buffer straight back, and reports which APIs exist inside a worker in the installed
 * window. A nested worker is started from a Blob URL of its own.
 */

/// <reference lib="webworker" />

const scope = self as unknown as DedicatedWorkerGlobalScope;

async function nestedWorkerRuns(): Promise<boolean | string> {
  if (typeof Worker === "undefined") return false;
  try {
    const url = URL.createObjectURL(new Blob(["postMessage('nested-ok')"], { type: "text/javascript" }));
    const nested = new Worker(url);
    const answer = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), 3000);
      nested.onmessage = (event) => {
        clearTimeout(timer);
        resolve(String(event.data));
      };
      nested.onerror = () => {
        clearTimeout(timer);
        resolve("error");
      };
    });
    nested.terminate();
    URL.revokeObjectURL(url);
    return answer === "nested-ok" ? true : answer;
  } catch (error) {
    return `throws: ${(error as Error)?.name ?? "Error"}`;
  }
}

scope.onmessage = async (event: MessageEvent) => {
  const message = event.data as { kind: string; buffer?: ArrayBuffer };
  if (message.kind === "echo") {
    scope.postMessage({ kind: "echo", text: "echo-ok" });
  } else if (message.kind === "buffer" && message.buffer) {
    const view = new Uint8Array(message.buffer);
    // Touch the first and last bytes so the buffer is really here, then send it back.
    const first = view[0];
    const last = view[view.length - 1];
    scope.postMessage({ kind: "buffer", buffer: message.buffer, first, last }, [message.buffer]);
  } else if (message.kind === "features") {
    scope.postMessage({
      kind: "features",
      decompressionStream: typeof DecompressionStream === "function",
      offscreenCanvas: typeof OffscreenCanvas === "function",
      cryptoSubtle: typeof crypto?.subtle?.digest === "function",
      nestedWorker: await nestedWorkerRuns(),
      sharedArrayBuffer: typeof SharedArrayBuffer === "function",
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    });
  }
};
