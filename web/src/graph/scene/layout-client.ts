/**
 * Where layouts run (W06-10). Every main-thread layout is wrapped in a User
 * Timing measure named `kg:layout`; a kind measured over 5 ms moves to the
 * worker from then on, and the core dive starts there (it is the one that
 * grows to 1,000 pages), as does a radial layout over RADIAL_MAIN_MAX nodes.
 * So the longest main-thread layout span stays at or under 5 ms at every size.
 */
import type { CoreLayout } from '../layout/brain-core';
import type { BrainRadialLayout } from '../layout/brain-radial';
import type { GraphPayload, Size } from '../types';
import { HOOKS, installStats } from './hooks';
import type { LayoutRequest, LayoutResponse } from './layout.worker';

export const MAIN_THREAD_BUDGET_MS = 5;
/** The most nodes a radial layout lays out on the main thread before its first measure (about 3 ms at 400). */
export const RADIAL_MAIN_MAX = 400;
type Kind = 'core' | 'radial';

export class LayoutClient {
  private worker: Worker | null = null;
  private seq = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  /** Kinds measured over budget on the main thread (or sent there by the caller): they run in the worker from then on. */
  readonly offMain = new Set<Kind>();
  /** When the worker last finished receiving a payload (page clock, ms). */
  lastReceived = 0;

  /** Start the worker early, so its first job doesn't wait for it to load. */
  warm(): void {
    if (this.worker || typeof Worker === 'undefined') return;
    this.worker = new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module', name: 'kg-layout' });
    this.worker.onmessage = (e: MessageEvent<LayoutResponse>) => {
      const w = this.waiting.get(e.data.id);
      if (!w) return;
      this.waiting.delete(e.data.id);
      if (e.data.error) w.reject(new Error(e.data.error));
      else {
        if (e.data.receivedAt) this.lastReceived = e.data.receivedAt - performance.timeOrigin;
        if (HOOKS) installStats()?.layout.push({ name: 'worker', ms: e.data.ms, where: 'worker' });
        w.resolve(e.data.result);
      }
    };
  }

  /** Run a layout on the main thread, measured; a kind over budget moves to the worker. */
  main<T>(kind: Kind | string, fn: () => T): T {
    const t0 = performance.now();
    const out = fn();
    const ms = performance.now() - t0;
    performance.measure('kg:layout', { start: t0, duration: ms, detail: { kind } });
    if (HOOKS) installStats()?.layout.push({ name: kind, ms, where: 'main' });
    if (ms > MAIN_THREAD_BUDGET_MS && (kind === 'core' || kind === 'radial')) this.offMain.add(kind);
    return out;
  }

  private post<T>(req: Omit<LayoutRequest, 'id'>): Promise<T> {
    this.warm();
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ ...req, id });
    });
  }

  /**
   * The dive. From a URL, the worker fetches, parses and lays it out (the
   * 1,000-page dive never touches the main thread). From a payload already
   * here, it runs on the main thread unless it has measured over budget.
   */
  core(src: { url: string } | { payload: Pick<GraphPayload, 'nodes' | 'edges'> }, size: Size, sync?: () => CoreLayout): Promise<CoreLayout> {
    if ('payload' in src && sync && !this.offMain.has('core')) return Promise.resolve(this.main('core', sync));
    return this.post<CoreLayout>({ kind: 'core', size, ...src });
  }

  radial(payload: Pick<GraphPayload, 'nodes' | 'edges'>, size: Size, sync: () => BrainRadialLayout): Promise<BrainRadialLayout> {
    // A scene past RADIAL_MAIN_MAX starts in the worker: measuring it first on the main thread cost the
    // 530-node org layer 3.7 to 5.4 ms there before it moved (W06-10's 5 ms).
    if (!this.offMain.has('radial') && payload.nodes.length <= RADIAL_MAIN_MAX) return Promise.resolve(this.main('radial', sync));
    return this.post<BrainRadialLayout>({ kind: 'radial', size, payload });
  }

  /**
   * The rest layout off the main thread whatever it measured (W06-46: the exact layout after a live
   * resize never takes a main-thread frame). Without workers, it runs here.
   */
  radialOff(payload: Pick<GraphPayload, 'nodes' | 'edges'>, size: Size, sync: () => BrainRadialLayout): Promise<BrainRadialLayout> {
    if (typeof Worker === 'undefined') return Promise.resolve(this.main('radial', sync));
    return this.post<BrainRadialLayout>({ kind: 'radial', size, payload });
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const w of this.waiting.values()) w.reject(new Error('layout client closed'));
    this.waiting.clear();
  }
}
