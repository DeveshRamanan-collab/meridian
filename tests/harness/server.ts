/**
 * The local web server one opened artifact is served from. It answers three kinds of request:
 *   - `/`: the page, wrapped in the publishing skeleton (read from disk on every load, so a
 *     rebuild followed by a reload shows the new page);
 *   - a published path of a supporting file, so the page's relative `fetch()` works;
 *   - `BULK_PREFIX/<token>/...`: the mock's own data channel for file contents, process
 *     output and saved downloads (see `protocol.ts`).
 * It listens on 127.0.0.1 only, on a port the system picks, plus `STREAM_LANES` more ports
 * that carry only process streams (Chromium allows six connections per host and port, and
 * a running process holds one for its whole life).
 */

import { promises as fsp } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { BULK_PREFIX, type SpawnRequest } from "./protocol";
import type { Capabilities } from "./host/capabilities";
import { toWireError } from "./host/errors";
import type { Files } from "./host/files";
import type { Host } from "./host/host";
import type { Processes } from "./host/processes";
import { wrapFragment } from "./skeleton";

// The supporting-file types the artifact host serves, as its publish refusal lists them
// (30 Nov 2026). Anything else, such as .bin or .glb, is refused at publish, so the mock
// refuses it too.
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".map": "application/json",
  ".geojson": "application/geo+json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

export interface ArtifactServerOptions {
  pagePath: string;
  files: Record<string, string>;
  token: string;
  crossOriginIsolated: boolean;
  host: Host;
  filesModule: Files;
  processes: Processes;
  capabilities: Capabilities;
}

/** Extra ports for process streams: 8 x 6 connections covers the 32 shared slots. */
const STREAM_LANES = 8;

export class ArtifactServer {
  private readonly server: Server;
  private readonly lanes: Server[] = [];
  origin = "";
  /** Origins of the extra ports that carry process streams. */
  streamOrigins: string[] = [];

  constructor(private readonly options: ArtifactServerOptions) {
    for (const published of Object.keys(options.files)) {
      if (!CONTENT_TYPES[path.extname(published).toLowerCase()]) {
        throw new Error(`The artifact host does not serve "${published}": its type is not one it publishes`);
      }
    }
    this.server = createServer((request, response) => {
      this.route(request, response).catch((error) => {
        if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
        response.end(String((error as Error)?.stack ?? error));
      });
    });
    for (let i = 0; i < STREAM_LANES; i++) {
      this.lanes.push(
        createServer((request, response) => {
          this.streamLane(request, response).catch((error) => {
            if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
            response.end(String((error as Error)?.stack ?? error));
          });
        }),
      );
    }
  }

  async listen(): Promise<void> {
    const listen = (server: Server): Promise<string> =>
      new Promise((resolve) =>
        server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
      );
    this.origin = await listen(this.server);
    this.streamOrigins = await Promise.all(this.lanes.map(listen));
  }

  async close(): Promise<void> {
    for (const server of [this.server, ...this.lanes]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /** A stream port: cross-origin to the page, so it answers with CORS headers. */
  private async streamLane(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("access-control-allow-origin", this.origin);
    response.setHeader("cross-origin-resource-policy", "cross-origin");
    if (request.method === "OPTIONS") {
      response.writeHead(204, { "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" });
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", this.origin);
    if (request.method !== "POST" || url.pathname !== `${BULK_PREFIX}/${this.options.token}/proc/spawn`) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("This port carries process streams only");
      return;
    }
    const spawn = JSON.parse((await readBody(request)).toString("utf8")) as SpawnRequest;
    await this.options.processes.stream(spawn, response);
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.origin);
    const bulkRoot = `${BULK_PREFIX}/${this.options.token}/`;
    if (url.pathname.startsWith(bulkRoot)) {
      await this.bulk(url.pathname.slice(bulkRoot.length), url, request, response);
      return;
    }
    const headers: Record<string, string> = { "cache-control": "no-store" };
    if (this.options.crossOriginIsolated) {
      headers["cross-origin-opener-policy"] = "same-origin";
      headers["cross-origin-embedder-policy"] = "require-corp";
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      const fragment = await fsp.readFile(this.options.pagePath, "utf8");
      response.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" });
      response.end(wrapFragment(fragment));
      return;
    }
    const published = decodeURIComponent(url.pathname.slice(1));
    const local = this.options.files[published];
    if (local) {
      const body = await fsp.readFile(local);
      const type = CONTENT_TYPES[path.extname(published).toLowerCase()]!;
      response.writeHead(200, { ...headers, "content-type": type, "content-length": String(body.length) });
      response.end(body);
      return;
    }
    response.writeHead(404, { ...headers, "content-type": "text/plain" });
    response.end(`No published file at ${url.pathname}`);
  }

  /** The mock's data channel. A failure is a 400 whose JSON body carries the wire error. */
  private async bulk(what: string, url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { host, filesModule, processes, capabilities } = this.options;
    if (what === "proc/spawn") {
      const spawn = JSON.parse((await readBody(request)).toString("utf8")) as SpawnRequest;
      await processes.stream(spawn, response);
      return;
    }

    const seq = host.logSeq(Number(url.searchParams.get("seq")));
    const args = JSON.parse(url.searchParams.get("args") ?? "[]") as unknown[];
    const fail = (call: ReturnType<Host["record"]>, error: unknown): void => {
      host.settle(call, { error });
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: toWireError(error) }));
    };
    const ok = (call: ReturnType<Host["record"]>, value: unknown): void => {
      host.settle(call, { value });
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ value: value ?? null }));
    };

    if (what === "fs/read") {
      const call = host.record(seq, "desktop.fs.readFile", args);
      try {
        const bytes = await filesModule.sendFile(args[0], args[1], response);
        host.settle(call, { value: { $bytes: bytes } });
      } catch (error) {
        fail(call, error);
      }
    } else if (what === "fs/write" || what === "fs/append") {
      const body = await readBody(request);
      const logged = [args[0], url.searchParams.get("data") === "text" ? `(text, ${body.length} bytes)` : { $bytes: body.length }, args[1]];
      const call = host.record(seq, what === "fs/append" ? "desktop.fs.appendFile" : "desktop.fs.writeFile", logged);
      try {
        await filesModule.receiveFile(args[0], body, args[1], what === "fs/append");
        ok(call, null);
      } catch (error) {
        fail(call, error);
      }
    } else if (what === "downloads/save") {
      const body = await readBody(request);
      const call = host.record(seq, "downloads.save", [{ filename: args[0], data: { $bytes: body.length } }]);
      try {
        ok(call, await capabilities.saveDownload(String(args[0]), body));
      } catch (error) {
        fail(call, error);
      }
    } else {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end(`The mock has no data channel named ${what}`);
    }
  }
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}
