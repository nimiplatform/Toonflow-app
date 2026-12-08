import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
  type RemoteTunnelRouteRule,
} from "@nimiplatform/kit/shell/electron/main";
import { TOONFLOW_MANIFEST_TUNNEL_ROUTES } from "./workspaceContract.js";

export const TOONFLOW_TUNNEL_ROUTES: readonly RemoteTunnelRouteRule[] = Object.freeze(
  TOONFLOW_MANIFEST_TUNNEL_ROUTES.map((entry) =>
    Object.freeze({
      path: entry.path,
      methods: Object.freeze([...entry.methods]),
      websocket: false,
    }),
  ),
);

export type TunnelWorkspaceForwarder = Readonly<{
  baseUrl: string;
  close: () => Promise<void>;
}>;

const REJECTED_BROWSER_HEADERS = new Set(["origin", "referer", "cookie", "authorization"]);
const FORWARDED_REQUEST_HEADERS = ["content-type", "range", "accept-language", "if-match", "x-toonflow-settings-revision"] as const;
const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "cache-control",
  "x-toonflow-file-revision",
  "x-toonflow-file-encoding",
] as const;

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === "127.0.0.1" || remoteAddress === "::ffff:127.0.0.1";
}

function hasForbiddenBrowserHeader(headers: IncomingHttpHeaders): boolean {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (REJECTED_BROWSER_HEADERS.has(lower) || lower.startsWith("sec-fetch-")) {
      return true;
    }
  }
  return false;
}

/**
 * Localhost-only HTTP forwarder used as the `baseUrl` target of Kit's
 * `startLocalAppTunnel()`. Enforces Toonflow's exact workspace route allowlist,
 * rejects browser CSRF headers, and forwards into the session-scoped Bun worker.
 */
export async function createTunnelWorkspaceForwarder(options: {
  readonly dispatch: (request: Request) => Promise<Response>;
  readonly routes?: readonly RemoteTunnelRouteRule[];
}): Promise<TunnelWorkspaceForwarder> {
  const routes = options.routes ?? TOONFLOW_TUNNEL_ROUTES;
  let boundHost = "";
  let closed = false;

  const server: Server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = (req.method ?? "GET").toUpperCase();
    const pathAndQuery = req.url ?? "";
    if (
      closed ||
      !isLoopbackAddress(req.socket.remoteAddress) ||
      !boundHost ||
      req.headers.host !== boundHost ||
      hasForbiddenBrowserHeader(req.headers) ||
      !matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, pathAndQuery)
    ) {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Route forbidden by Nimi tunnel allowlist." }));
      return;
    }

    const controller = new AbortController();
    req.on("aborted", () => controller.abort());
    res.on("close", () => {
      if (!res.writableFinished) controller.abort();
    });

    void (async () => {
      const url = new URL(pathAndQuery, "http://toonflow.localhost");
      const headers = new Headers();
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const raw = req.headers[name];
        if (typeof raw === "string") headers.set(name, raw);
        else if (Array.isArray(raw) && raw.length > 0) headers.set(name, raw.join(", "));
      }
      headers.set("x-toonflow-workspace", url.pathname === "/api/nodes/get" ? "0" : "1");

      const hasBody = method !== "GET" && method !== "HEAD";
      const webReq = new Request(url, {
        method,
        headers,
        body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
        duplex: hasBody ? "half" : undefined,
        signal: controller.signal,
      } as RequestInit);

      const upstreamRes = await options.dispatch(webReq);
      if (closed || res.destroyed) return;
      const outHeaders: Record<string, string> = {};
      for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstreamRes.headers.get(name);
        if (value !== null) outHeaders[name] = value;
      }
      res.writeHead(upstreamRes.status, outHeaders);
      if (!upstreamRes.body || method === "HEAD") {
        res.end();
        return;
      }
      const reader = upstreamRes.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (res.destroyed) {
            await reader.cancel().catch(() => undefined);
            return;
          }
          if (!res.write(value)) {
            await new Promise<void>((resolve) => res.once("drain", resolve));
          }
        }
        res.end();
      } catch {
        await reader.cancel().catch(() => undefined);
        if (!res.destroyed) res.destroy();
      }
    })().catch((cause: unknown) => {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ code: 503, message: cause instanceof Error ? cause.message : String(cause) }));
      } else if (!res.destroyed) {
        res.destroy();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  if (!address || typeof address !== "object" || !address.port) {
    server.close();
    throw new Error("Toonflow tunnel forwarder failed to bind 127.0.0.1");
  }
  boundHost = `127.0.0.1:${address.port}`;
  const baseUrl = `http://${boundHost}`;

  return Object.freeze({
    baseUrl,
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        server.closeAllConnections();
      } catch {
        // ignore if already closed
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  });
}
