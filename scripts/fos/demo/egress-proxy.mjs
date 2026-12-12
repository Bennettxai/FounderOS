#!/usr/bin/env node
// The SEC-10 suite's egress proxy (W12 §3.17): HTTP_PROXY, HTTPS_PROXY and
// ALL_PROXY point here for the Go server, the Content Lab fork and the
// browser. It records every connection it is asked to make that isn't
// loopback (CONNECT host:port, or an absolute http:// URL) as one JSON line,
// and refuses all of them: nothing it is asked for ever leaves this Mac.
// Loopback requests are refused too (NO_PROXY keeps them off the proxy).
//
//   import { startEgressProxy } from "./egress-proxy.mjs";
//   const p = await startEgressProxy({ log: "/tmp/egress.jsonl" });
//   p.url; p.entries(); p.reset(); await p.stop();
import fs from "node:fs";
import http from "node:http";
import net from "node:net";

const LOOP = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);

export async function startEgressProxy({ log, port = 0 } = {}) {
  if (!log) throw new Error("egress proxy: a log path is required");
  fs.writeFileSync(log, "");
  // scope is the egressaudit build's X-Fos-Egress-Scope ("demo <ws>",
  // "real <ws>" or "install"); a request without it came from code that
  // isn't on the guarded transport (upstream's, or a browser).
  const record = (kind, target, headers) => {
    const host = target.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    const scope = String(headers["x-fos-egress-scope"] ?? "");
    fs.appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), kind, target, scope, loopback: LOOP.has(host), from: headers["user-agent"] ?? "" }) + "\n");
  };
  const server = http.createServer((req, res) => {
    let target = req.url ?? "";
    try {
      const u = new URL(target);
      target = u.host;
    } catch {
      /* origin-form: a direct request to the proxy itself */
    }
    record("http", target, req.headers);
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("egress refused by the SEC-10 suite\n");
  });
  server.on("connect", (req, socket) => {
    record("connect", req.url ?? "", req.headers);
    socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
  });
  // A raw socket (ALL_PROXY as SOCKS or anything else) is refused at once.
  server.on("clientError", (_e, socket) => socket.destroy());
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const addr = server.address();
  const entries = () =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => !e.loopback);
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    entries,
    reset: () => fs.writeFileSync(log, ""),
    stop: () => new Promise((r) => server.close(() => r())),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const log = process.argv[2] ?? "egress.jsonl";
  const p = await startEgressProxy({ log, port: Number(process.env.PORT || 0) });
  console.log(p.url);
  process.on("SIGINT", async () => {
    await p.stop();
    process.exit(0);
  });
  void net;
}
