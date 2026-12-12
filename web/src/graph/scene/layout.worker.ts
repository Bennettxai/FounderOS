/**
 * The layout worker (W06-10). A layout that would take more than 5 ms on the
 * main thread runs here: today the core dive (up to 1,000 pages). It can
 * fetch and parse the payload itself, so the main thread never parses or
 * clones the big payload either.
 */
import { brainCore } from '../layout/brain-core';
import { brainRadial } from '../layout/brain-radial';
import type { GraphPayload, Size } from '../types';

export type LayoutRequest = { id: number; kind: 'core' | 'radial'; size: Size; url?: string; payload?: Pick<GraphPayload, 'nodes' | 'edges'> };
/** `receivedAt` is wall-clock ms (timeOrigin + now): worker and page clocks have different origins. */
export type LayoutResponse = { id: number; result?: unknown; ms: number; parseMs: number; receivedAt: number; error?: string };

self.onmessage = async (e: MessageEvent<LayoutRequest>) => {
  const { id, kind, size, url } = e.data;
  try {
    let payload = e.data.payload;
    let received = performance.now();
    let parseMs = 0;
    if (!payload) {
      const text = await (await fetch(url!)).text();
      received = performance.now();
      payload = JSON.parse(text) as GraphPayload;
      parseMs = performance.now() - received;
    }
    const t0 = performance.now();
    const result = kind === 'core' ? brainCore(payload, size) : brainRadial(payload, size);
    const msg: LayoutResponse = { id, result, ms: performance.now() - t0, parseMs, receivedAt: performance.timeOrigin + received };
    (self as unknown as Worker).postMessage(msg);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ms: 0, parseMs: 0, receivedAt: 0, error: String(err) } satisfies LayoutResponse);
  }
};
