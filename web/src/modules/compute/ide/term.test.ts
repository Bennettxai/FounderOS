// T-14: the daemonSession transport. Snapshot first, then only newer
// output; detach leaves the session running; close ends it.

import { describe, expect, it } from 'vitest';
import { daemonSession, type DaemonTermLike } from './term';

function fakeTerm() {
  const out = new Set<(e: { id: string; seq: number; data: string }) => void>();
  const ex = new Set<(e: { id: string; code: number | null; reason: 'exit' | 'daemon_stopped' | 'killed' }) => void>();
  const calls: string[] = [];
  let release: (() => void) | null = null;
  const t: DaemonTermLike & { emit(seq: number, data: string): void; exit(reason: 'exit' | 'daemon_stopped'): void; calls: string[]; releaseAttach(): void } = {
    calls,
    open: async () => {
      calls.push('open');
      return { sessionId: 's1' };
    },
    attach: (id) => {
      calls.push(`attach:${id}`);
      return new Promise((res) => {
        release = () => res({ snapshot: '\x1b[Hscreen at 5\r\n', seq: 5 });
      });
    },
    detach: async (id) => void calls.push(`detach:${id}`),
    input: async (id, d) => void calls.push(`input:${id}:${d}`),
    resize: async (id, c, r) => void calls.push(`resize:${id}:${c}x${r}`),
    kill: async (id) => void calls.push(`kill:${id}`),
    onOutput: (cb) => {
      out.add(cb);
      return () => out.delete(cb);
    },
    onExit: (cb) => {
      ex.add(cb);
      return () => ex.delete(cb);
    },
    emit(seq, data) {
      for (const cb of out) cb({ id: 's1', seq, data });
    },
    exit(reason) {
      for (const cb of ex) cb({ id: 's1', code: null, reason });
    },
    releaseAttach() {
      release?.();
    },
  };
  return t;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('daemonSession', () => {
  it('daemon session attaches with snapshot', async () => {
    const t = fakeTerm();
    const written: string[] = [];
    const statuses: string[] = [];
    const s = daemonSession(t, { output: (d) => written.push(d), status: (st) => statuses.push(st), exit: () => {} }, { cols: 100, rows: 30 });
    s.send('typed early');
    await tick();
    // Output racing the attach: 4 and 5 are in the snapshot, 6 is newer.
    t.emit(4, 'old4');
    t.emit(5, 'old5');
    t.emit(6, 'new6');
    t.releaseAttach();
    await tick();
    t.emit(6, 'dup6');
    t.emit(7, 'new7');
    expect(written).toEqual(['\x1b[Hscreen at 5\r\n', 'new6', 'new7']);
    expect(statuses).toContain('connected');
    expect(t.calls).toEqual(['open', 'attach:s1', 'resize:s1:100x30', 'input:s1:typed early']);
  });

  it('detach keeps the session', async () => {
    const t = fakeTerm();
    const written: string[] = [];
    const s = daemonSession(t, { output: (d) => written.push(d), status: () => {}, exit: () => {} }, { cols: 80, rows: 24 }, 's1');
    t.releaseAttach();
    await tick();
    s.detach();
    await tick();
    t.emit(9, 'after detach');
    expect(t.calls).toContain('detach:s1');
    expect(t.calls).not.toContain('kill:s1');
    expect(written).not.toContain('after detach');
    // close() ends the session.
    const t2 = fakeTerm();
    const s2 = daemonSession(t2, { output: () => {}, status: () => {}, exit: () => {} }, { cols: 80, rows: 24 }, 's1');
    t2.releaseAttach();
    await tick();
    s2.close();
    await tick();
    expect(t2.calls).toContain('kill:s1');
  });

  it('a stopped terminal service ends the session honestly', async () => {
    const t = fakeTerm();
    const ended: string[] = [];
    daemonSession(t, { output: () => {}, status: () => {}, exit: () => {}, ended: (r) => ended.push(r) }, { cols: 80, rows: 24 }, 's1');
    t.releaseAttach();
    await tick();
    t.exit('daemon_stopped');
    expect(ended).toEqual(['daemon_stopped']);
  });
});
