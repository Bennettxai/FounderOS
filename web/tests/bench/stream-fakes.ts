import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';

/**
 * C-03 (spec/v3/workstreams/C-canvas.md §3.8, §4.1): the load fakes for the
 * canvas benchmark, and the fixture origin that serves them.
 *
 * - The terminal stream: seeded ANSI (coloured log lines, carriage-return
 *   progress bars, line clears) at 5,000 bytes a second per connection.
 * - The fake desktop stream: JPEG frames over a WebSocket, paced to
 *   250,000 bytes a second (2 Mbps), the shape of a MIOSA desktop view
 *   (`03` §5.6, CP-C-9).
 * - The iframe page: a small live web app (a table, a ticking clock, a
 *   canvas sparkline redrawn twice a second, a CSS progress animation),
 *   seeded, so each iframe is a real page with real work in its own process.
 *
 * Pacing is by bytes against the clock, never by message count, so the rate
 * holds whatever the chunk or frame size. The WebSocket side is a minimal
 * server-to-client implementation (RFC 6455 handshake and unmasked frames),
 * so the fakes depend on nothing outside Node.
 */

export const TERM_BYTES_PER_SEC = 5_000;
export const DESKTOP_BYTES_PER_SEC = 250_000;
const TICK_MS = 10;

/** Seeded PRNG (mulberry32), the same as the fixture generator's. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ESC = '\u001b[';
const FILES = ['src/app/main.ts', 'src/canvas/plane.ts', 'internal/api/routes.go', 'web/tests/e2e/flow.spec.ts', 'cmd/server/main.go', 'lib/render/queue.ts'];
const VERBS = ['compiled', 'linted', 'bundled', 'tested', 'formatted', 'checked'];

/** An endless, seeded ANSI text source: next(n) returns the next n characters. */
export function ansiSource(seed: number): { next(n: number): string } {
  const r = rng(seed);
  let buf = '';
  let line = 0;
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
  const refill = () => {
    line++;
    const roll = r();
    if (roll < 0.55) {
      const ok = r() > 0.1;
      buf += `${ESC}${ok ? '32' : '31'}m${ok ? 'ok  ' : 'FAIL'}${ESC}0m ${pick(VERBS)} ${ESC}36m${pick(FILES)}${ESC}0m in ${Math.floor(r() * 900) + 3}ms\r\n`;
    } else if (roll < 0.8) {
      // A progress bar redrawn in place with carriage returns.
      for (let p = 0; p <= 20; p += 4) buf += `\r${ESC}2K${ESC}33m[${'#'.repeat(p)}${'.'.repeat(20 - p)}]${ESC}0m ${p * 5}%`;
      buf += '\r\n';
    } else if (roll < 0.95) {
      buf += `${ESC}90m${String(line).padStart(5, ' ')}${ESC}0m  ${ESC}1m${pick(['GET', 'POST', 'PUT'])}${ESC}22m /api/v1/${pick(['spaces', 'windows', 'ops', 'agents'])} ${ESC}${r() > 0.2 ? '32m200' : '33m409'}${ESC}0m ${(r() * 40).toFixed(1)}ms\r\n`;
    } else {
      buf += `${ESC}1;35m== step ${line} ==${ESC}0m\r\n`;
    }
  };
  return {
    next(n: number) {
      while (buf.length < n) refill();
      const out = buf.slice(0, n);
      buf = buf.slice(n);
      return out;
    },
  };
}

/** Bytes owed at `elapsedMs` for a stream at `rate` bytes a second, given `sent` so far. */
export function owed(rate: number, elapsedMs: number, sent: number): number {
  return Math.max(0, Math.floor((rate * elapsedMs) / 1000) - sent);
}

type Sink = { send(data: string | Buffer): void; closed(): boolean };

/** Stream seeded ANSI to `sink` at `rate` bytes a second until stopped. */
export function startTermStream(sink: Sink, seed: number, rate = TERM_BYTES_PER_SEC, now = () => performance.now()): () => void {
  const src = ansiSource(seed);
  const t0 = now();
  let sent = 0;
  const timer = setInterval(() => {
    if (sink.closed()) return clearInterval(timer);
    // Chunks of at least 50 bytes: a terminal gets a write about every 10 ms.
    const n = owed(rate, now() - t0, sent);
    if (n < 50) return;
    sink.send(src.next(n));
    sent += n;
  }, TICK_MS);
  return () => clearInterval(timer);
}

/** Send `frames` in a loop at `rate` bytes a second (a frame goes once the clock has paid for it). */
export function startDesktopStream(sink: Sink, frames: readonly Buffer[], rate = DESKTOP_BYTES_PER_SEC, now = () => performance.now()): () => void {
  if (!frames.length) throw new Error('desktop stream: no frames');
  const t0 = now();
  let sent = 0;
  let i = 0;
  const timer = setInterval(() => {
    if (sink.closed()) return clearInterval(timer);
    const elapsed = now() - t0;
    while (owed(rate, elapsed, sent) >= frames[i % frames.length]!.length) {
      const f = frames[i++ % frames.length]!;
      sink.send(f);
      sent += f.length;
    }
  }, TICK_MS);
  return () => clearInterval(timer);
}

/** Server side of a WebSocket: the handshake and unmasked frames out; client frames are only read for close. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex): Sink | null {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || (req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'));
  let closed = false;
  const close = () => {
    closed = true;
  };
  socket.on('close', close);
  socket.on('error', close);
  socket.on('data', (d: Buffer) => {
    // Opcode 8 is a close frame: answer it and end.
    if (d.length && (d[0]! & 0x0f) === 8 && !closed) {
      closed = true;
      socket.end(Buffer.from([0x88, 0]));
    }
  });
  return {
    closed: () => closed || socket.destroyed,
    send(data) {
      if (closed || socket.destroyed) return;
      const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
      const op = typeof data === 'string' ? 0x81 : 0x82;
      let head: Buffer;
      if (payload.length < 126) head = Buffer.from([op, payload.length]);
      else if (payload.length < 65536) {
        head = Buffer.alloc(4);
        head[0] = op;
        head[1] = 126;
        head.writeUInt16BE(payload.length, 2);
      } else {
        head = Buffer.alloc(10);
        head[0] = op;
        head[1] = 127;
        head.writeBigUInt64BE(BigInt(payload.length), 2);
      }
      socket.write(Buffer.concat([head, payload]));
    },
  };
}

/** The iframe page: a seeded live web app. Plain colours: this page is a fixture and never ships. */
export function framePage(seed: number): string {
  const r = rng(seed * 7919 + 1);
  const rows: string[] = [];
  for (let i = 0; i < 24; i++) rows.push(`<tr><td>${1000 + Math.floor(r() * 9000)}</td><td>${FILES[Math.floor(r() * FILES.length)]}</td><td>${(r() * 100).toFixed(1)}%</td><td>${r() > 0.3 ? 'ready' : 'queued'}</td></tr>`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Fixture site ${seed}</title>
<style>
body{margin:0;font:13px system-ui,sans-serif;background:white;color:black}
header{display:flex;gap:12px;align-items:center;padding:10px 14px;background:whitesmoke;border-bottom:1px solid gainsboro}
header b{flex:1}
.bar{height:4px;background:gainsboro;overflow:hidden}.bar i{display:block;height:4px;width:30%;background:steelblue;animation:run 1.6s linear infinite}
@keyframes run{from{transform:translateX(-100%)}to{transform:translateX(340%)}}
main{padding:12px 14px}canvas{width:100%;height:80px;display:block;border:1px solid gainsboro}
table{border-collapse:collapse;width:100%;margin-top:10px}td{border-bottom:1px solid whitesmoke;padding:4px 6px}
</style></head><body>
<header><b>Fixture site ${seed}</b><span id="clock"></span></header><div class="bar"><i></i></div>
<main><canvas id="c" width="600" height="80"></canvas><table>${rows.join('')}</table></main>
<script>
(function(){
  var s=${seed}>>>0;function r(){s=(s+0x6d2b79f5)>>>0;var t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296}
  var c=document.getElementById('c'),g=c.getContext('2d'),pts=[];for(var i=0;i<60;i++)pts.push(r());
  function draw(){pts.shift();pts.push(r());g.clearRect(0,0,600,80);g.strokeStyle='steelblue';g.lineWidth=2;g.beginPath();
    for(var i=0;i<pts.length;i++){var x=i*10,y=75-pts[i]*70;i?g.lineTo(x,y):g.moveTo(x,y)}g.stroke()}
  var k=document.getElementById('clock');function tick(){k.textContent=new Date().toLocaleTimeString()}
  draw();tick();setInterval(draw,500);setInterval(tick,1000);
})();
</script></body></html>`;
}

/** Read the desktop stream's JPEG frames from the media folder (made by make-canvas-fixtures.mjs). */
export function readDesktopFrames(mediaDir: string): Buffer[] {
  const dir = path.join(mediaDir, 'desktop');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.jpg'))
    .sort()
    .map((f) => readFileSync(path.join(dir, f)));
}

export type FixtureServerOptions = { port: number; hosts: string[]; frames: Buffer[]; termRate?: number; desktopRate?: number };

/**
 * The fixture origin (http://localhost:5393 in perf-canvas): GET /health,
 * GET /frame.html?seed=N, and WebSockets on /term?seed=N and /desktop.
 * It listens on each host given (127.0.0.1 and ::1 for localhost), never on
 * every interface.
 */
export async function startFixtureServer(opts: FixtureServerOptions): Promise<{ servers: Server[]; port: number; close(): Promise<void> }> {
  const stops = new Set<() => void>();
  const servers: Server[] = [];
  let port = opts.port;
  for (const host of opts.hosts) {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://fixture');
      if (url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      } else if (url.pathname === '/frame.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(framePage(Number(url.searchParams.get('seed') ?? 1)));
      } else {
        res.writeHead(404).end();
      }
    });
    server.on('upgrade', (req, socket) => {
      const url = new URL(req.url ?? '/', 'http://fixture');
      const seed = Number(url.searchParams.get('seed') ?? 1);
      if (url.pathname !== '/term' && url.pathname !== '/desktop') {
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      const sink = acceptWebSocket(req, socket);
      if (!sink) return;
      const stop = url.pathname === '/term' ? startTermStream(sink, seed, opts.termRate) : startDesktopStream(sink, opts.frames, opts.desktopRate);
      stops.add(stop);
      socket.on('close', () => {
        stop();
        stops.delete(stop);
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve());
    });
    const addr = server.address();
    if (addr && typeof addr === 'object') port = addr.port;
    servers.push(server);
  }
  return {
    servers,
    port,
    close: async () => {
      for (const s of stops) s();
      await Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => {
              s.closeAllConnections();
              s.close(() => resolve());
            }),
        ),
      );
    },
  };
}
