// Stub servers for the W13 Electron specs (desktop-window, this-mac). All
// listen on 127.0.0.1 only, on ports the OS picks. Nothing here is a shell:
// the PTY in this-mac.spec.ts is Electron's own, reached over IPC from a
// hidden window, never over the network.
//
// - api: stands in for the FounderOS Go server. It serves the main window's
//   page (FOS_WEB_URL points here, as under D9), answers
//   GET /api/v1/fos/local/operator ({operator: true} only when X-FOS-Operator
//   is the launch's secret and `operator` is on), serves a /canopy/ page that
//   opens a WebSocket to /canopy/socket/websocket, and records the headers of
//   every request and upgrade.
// - desktop: stands in for the desktop listener (/window).
// - other: an echo server on another port, to prove the header never goes there.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { tempDir } from "./helpers";

export interface Seen {
  path: string;
  headers: http.IncomingHttpHeaders;
  upgrade: boolean;
}

export interface Stub {
  url: string;
  port: number;
  seen: Seen[];
  close(): Promise<void>;
}

const PAGE = (title: string, body = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

async function listen(handler: http.RequestListener, onUpgrade?: (req: http.IncomingMessage, socket: import("node:net").Socket) => void): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  if (onUpgrade) server.on("upgrade", onUpgrade);
  // Upgraded sockets aren't the server's any more; keep them to close.
  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  (server as unknown as { fosSockets: typeof sockets }).fosSockets = sockets;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

function closer(server: http.Server) {
  return () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      for (const s of (server as unknown as { fosSockets: Set<import("node:net").Socket> }).fosSockets) s.destroy();
      server.close(() => resolve());
    });
}

export async function apiStub(opts: { secret: string; operator: () => boolean }): Promise<Stub> {
  const seen: Seen[] = [];
  const { server, port } = await listen(
    (req, res) => {
      const p = new URL(req.url || "/", "http://x").pathname;
      seen.push({ path: req.url || "/", headers: req.headers, upgrade: false });
      if (p === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end('{"status":"ok"}');
      }
      if (p === "/api/v1/fos/local/operator") {
        const ok = req.headers["x-fos-operator"] === opts.secret && opts.operator();
        res.writeHead(200, { "Content-Type": "application/json" });
        // Like the real route: the header is never echoed.
        return res.end(JSON.stringify({ operator: ok, reason: ok ? "ok" : "not_electron" }));
      }
      if (p === "/canopy" || p.startsWith("/canopy/")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(
          PAGE(
            "Canopy",
            `<script>window.__ws = new Promise((r) => { const ws = new WebSocket("ws://" + location.host + "/canopy/socket/websocket?vsn=2.0.0"); ws.onopen = () => r("open"); ws.onerror = () => r("error"); });</script>`,
          ),
        );
      }
      res.writeHead(200, { "Content-Type": p.startsWith("/api/") ? "application/json" : "text/html; charset=utf-8" });
      res.end(p.startsWith("/api/") ? "{}" : PAGE("FounderOS"));
    },
    (req, socket) => {
      seen.push({ path: req.url || "/", headers: req.headers, upgrade: true });
      const key = String(req.headers["sec-websocket-key"] ?? "");
      const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    },
  );
  return { url: `http://127.0.0.1:${port}`, port, seen, close: closer(server) };
}

export async function plainStub(title: string): Promise<Stub> {
  const seen: Seen[] = [];
  const { server, port } = await listen((req, res) => {
    seen.push({ path: req.url || "/", headers: req.headers, upgrade: false });
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    res.end(PAGE(title));
  });
  return { url: `http://127.0.0.1:${port}`, port, seen, close: closer(server) };
}

// The dev stack's operator secret file (dev.sh writes .run/operator-secret
// at 0600); the app reads it through FOS_OPERATOR_SECRET_FILE.
export function secretFile(): { file: string; secret: string } {
  const secret = crypto.randomBytes(32).toString("base64url");
  const file = path.join(tempDir("opsecret"), "operator-secret");
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return { file, secret };
}

export const WORKSPACE = "6f1c2c4e-1d2b-4b7a-9a8e-0c1d2e3f4a5b";
