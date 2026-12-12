#!/usr/bin/env node
// serve-dist.mjs (W03-23): web/dist plus /health on a loopback port, the way
// the Go server serves it under D9 (W15-04), for the packaged visual run.
// Client routes fall back to index.html; /api/** answers 404 here because the
// test answers it with the e2e mocks (context.route) before it reaches us.
//
//   node web/tests/visual/serve-dist.mjs [--dir web/dist] [--port 0]
//
// Prints `listening http://127.0.0.1:<port>` once ready. Also importable:
// `serveDist({ dir, port })` resolves to `{ url, close }`.
import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
};

export function serveDist({ dir = path.resolve(here, '../../dist'), port = 0 } = {}) {
  const root = path.resolve(dir);
  if (!existsSync(path.join(root, 'index.html'))) return Promise.reject(new Error(`no web build at ${root}: run npm --prefix web run build`));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"status":"ok"}');
    }
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end('{"error":"serve-dist answers no API"}');
    }
    let file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(root + path.sep) && file !== root) {
      res.writeHead(400);
      return res.end();
    }
    if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(root, 'index.html');
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': file.endsWith('index.html') ? 'no-store' : 'max-age=3600' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ url: `http://127.0.0.1:${addr.port}`, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name, d) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : d;
  };
  serveDist({ dir: arg('--dir', undefined), port: Number(arg('--port', '0')) })
    .then((s) => console.log(`listening ${s.url}`))
    .catch((e) => {
      console.error(String(e.message ?? e));
      process.exit(1);
    });
}
