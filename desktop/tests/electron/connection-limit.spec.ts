// The API's long-lived streams don't queue the window's other requests
// (src/main/connection-limit.ts). Chromium allows six HTTP/1.1 connections
// per host; a window's event, notification and thread streams, plus the
// hidden Quick Chat popup's, used to fill them, and a Save then waited for a
// stream to end. Six open streams here, then one more request must answer.
// The window stays hidden.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { fixtureDir, launch } from "./helpers";

// One loopback origin for the web app and the API: /stream never ends,
// /ping answers at once, anything else is the fixture's index.html.
async function serveStreams() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://x");
    if (url.pathname === "/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      res.write(": open\n\n");
      return;
    }
    if (url.pathname === "/ping") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("pong");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    fs.createReadStream(path.join(fixtureDir, "index.html")).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("six open API streams leave room for another request", async () => {
  const srv = await serveStreams();
  const { app } = await launch({ FOS_WEB_URL: `${srv.url}/`, FOUNDEROS_API_URL: srv.url });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const answeredInMs = await page.evaluate(async () => {
      const opened = Array.from({ length: 6 }, (_, i) => {
        const es = new EventSource(`/stream?n=${i}`);
        return new Promise<void>((resolve) => (es.onopen = () => resolve()));
      });
      await Promise.all(opened);
      const start = performance.now();
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 5000);
      try {
        await fetch("/ping", { signal: stop.signal });
        return Math.round(performance.now() - start);
      } catch {
        return -1; // still queued after 5 s
      } finally {
        clearTimeout(timer);
      }
    });
    expect(answeredInMs, "the seventh request was queued behind the streams").toBeGreaterThanOrEqual(0);
    expect(answeredInMs).toBeLessThan(5000);
  } finally {
    await app.close();
    await srv.close();
  }
});
