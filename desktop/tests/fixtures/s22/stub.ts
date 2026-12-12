// A stand-in for the FounderOS Go server in S's Electron suites
// (s22-harness, s22-daemon, s22-import-canary). Loopback only, on a port the
// OS picks. It serves the main window's page (FOS_WEB_URL points here), the
// operator route (true only for the launch's secret, while `operator` is on,
// and never for the demo workspace), this Mac's own_machine row, the
// terminals routes the importer and the scripts sheet call, and it keeps
// every request's path, headers and body, and a log line per request, so a
// test can scan everything the server saw.

import http from "node:http";
import type { AddressInfo } from "node:net";

export const S22_WORKSPACE = "6f1c2c4e-1d2b-4b7a-9a8e-0c1d2e3f4a5b";
export const S22_DEMO_WORKSPACE = "6f1c2c4e-1d2b-4b7a-9a8e-0c1d2e3f4a5c";
export const S22_MACHINE = "0193a1b2-c3d4-7e5f-8a6b-0000000000aa";

export interface StubState {
  operator: boolean;
  projects: Record<string, unknown>[];
  workspaces: Record<string, unknown>[];
  /** projectId -> the approved config sha256. */
  approvals: Record<string, string>;
}

export interface S22Stub {
  url: string;
  state: StubState;
  requests: { method: string; path: string; headers: http.IncomingHttpHeaders; body: string }[];
  log: string[];
  close(): Promise<void>;
}

export async function s22Stub(secret: string): Promise<S22Stub> {
  const state: StubState = { operator: true, projects: [], workspaces: [], approvals: {} };
  const requests: S22Stub["requests"] = [];
  const log: string[] = [];
  const json = (res: http.ServerResponse, status: number, v: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(v));
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const u = new URL(req.url || "/", "http://x");
      const p = u.pathname;
      requests.push({ method: req.method ?? "GET", path: req.url ?? "/", headers: req.headers, body });
      log.push(`${req.method} ${req.url} ${body}`);
      const ws = String(req.headers["x-workspace-id"] ?? "");
      if (p === "/health") return json(res, 200, { status: "ok" });
      if (p === "/api/v1/fos/local/operator") {
        const ok = req.headers["x-fos-operator"] === secret && state.operator && ws !== S22_DEMO_WORKSPACE;
        return json(res, 200, { operator: ok, reason: ok ? "ok" : ws === S22_DEMO_WORKSPACE ? "demo_workspace" : "not_electron" });
      }
      if (p === "/api/v1/fos/compute/machines" && req.method === "POST") {
        return json(res, 201, { computer: { id: S22_MACHINE, kind: "own_machine", status: "online" } });
      }
      if (p.startsWith("/api/v1/fos/compute/computers/")) return json(res, 200, { computer: { id: S22_MACHINE, kind: "own_machine", status: "online" } });
      if (p === "/api/v1/fos/terminals/projects" && req.method === "GET") return json(res, 200, state.projects);
      if (p === "/api/v1/fos/terminals/workspaces" && req.method === "GET") return json(res, 200, state.workspaces);
      const approval = /^\/api\/v1\/fos\/terminals\/projects\/([^/]+)\/config-approval$/.exec(p);
      if (approval) {
        if (req.method === "GET") return json(res, 200, { approved: state.approvals[approval[1]!] === u.searchParams.get("sha256") });
        return json(res, 200, {});
      }
      if (p === "/api/v1/fos/terminals/import" && req.method === "POST") {
        let n = 0;
        try {
          n = (JSON.parse(body) as { projects?: unknown[] }).projects?.length ?? 0;
        } catch {
          n = 0;
        }
        return json(res, 200, { created: { projects: n }, updated: {}, skipped: [] });
      }
      if (p.startsWith("/api/")) return json(res, 200, {});
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<!doctype html><html><head><meta charset="utf-8"><title>FounderOS</title></head><body><h1>FounderOS</h1></body></html>');
    });
  });
  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    requests,
    log,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}
