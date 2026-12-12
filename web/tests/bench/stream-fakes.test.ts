// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DESKTOP_BYTES_PER_SEC, TERM_BYTES_PER_SEC, ansiSource, owed, startFixtureServer } from './stream-fakes.ts';

/**
 * C-03: each fake holds its rate within ±5% over 10 s, measured by a real
 * WebSocket client against the fixture server.
 */

/** Synthetic JPEG-sized frames (the pacing is by bytes, so content doesn't matter). */
const frames = Array.from({ length: 10 }, (_, i) => Buffer.alloc(24_000 + i * 400, i));
let srv: Awaited<ReturnType<typeof startFixtureServer>>;

beforeAll(async () => {
  srv = await startFixtureServer({ port: 0, hosts: ['127.0.0.1'], frames });
});
afterAll(async () => {
  await srv.close();
});

function measure(path: string, ms: number): Promise<{ bytes: number; messages: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}${path}`);
    ws.binaryType = 'arraybuffer';
    let bytes = 0;
    let messages = 0;
    ws.onerror = () => reject(new Error(`socket error on ${path}`));
    ws.onopen = () => {
      setTimeout(() => {
        ws.close();
        resolve({ bytes, messages });
      }, ms);
    };
    ws.onmessage = (e) => {
      messages++;
      bytes += typeof e.data === 'string' ? Buffer.byteLength(e.data, 'utf8') : (e.data as ArrayBuffer).byteLength;
    };
  });
}

describe('stream fakes', () => {
  it('the terminal stream and the desktop stream each hold their rate within ±5% over 10 s', async () => {
    const [term, desk] = await Promise.all([measure('/term?seed=3', 10_000), measure('/desktop?seed=1', 10_000)]);
    const termRate = term.bytes / 10;
    const deskRate = desk.bytes / 10;
    console.log(`terminal ${termRate.toFixed(0)} B/s in ${term.messages} writes; desktop ${deskRate.toFixed(0)} B/s (${((deskRate * 8) / 1e6).toFixed(2)} Mbps) in ${desk.messages} frames`);
    expect(Math.abs(termRate / TERM_BYTES_PER_SEC - 1)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(deskRate / DESKTOP_BYTES_PER_SEC - 1)).toBeLessThanOrEqual(0.05);
    // About 10 frames a second at this frame size: a frame stream, not one burst.
    expect(desk.messages).toBeGreaterThan(80);
  }, 20_000);

  it('the ANSI source is seeded: the same seed gives the same bytes, another seed does not', () => {
    const a = ansiSource(7).next(20_000);
    expect(ansiSource(7).next(20_000)).toBe(a);
    expect(ansiSource(8).next(20_000)).not.toBe(a);
    expect(a).toContain('\u001b[');
  });

  it('owed() pays by the clock', () => {
    expect(owed(5000, 1000, 0)).toBe(5000);
    expect(owed(5000, 1000, 4000)).toBe(1000);
    expect(owed(5000, 500, 4000)).toBe(0);
  });
});
