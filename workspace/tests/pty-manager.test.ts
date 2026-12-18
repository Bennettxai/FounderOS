import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PtyManager, type PtyLike, type SpawnPty } from '../src/main/pty/manager';

type FakePty = PtyLike & {
  written: string[];
  sizes: Array<[number, number]>;
  signals: string[];
  emitData(d: string): void;
  emitExit(code: number, signal?: number): void;
};

function fakePty(pid: number): FakePty {
  let onData: ((d: string) => void) | null = null;
  let onExit: ((e: { exitCode: number; signal?: number }) => void) | null = null;
  const p: FakePty = {
    pid,
    written: [],
    sizes: [],
    signals: [],
    onData(cb) {
      onData = cb;
      return { dispose: () => (onData = null) };
    },
    onExit(cb) {
      onExit = cb;
      return { dispose: () => (onExit = null) };
    },
    write(d) {
      p.written.push(d);
    },
    resize(c, r) {
      p.sizes.push([c, r]);
    },
    kill(signal) {
      p.signals.push(signal ?? 'SIGHUP');
    },
    emitData: (d) => onData?.(d),
    emitExit: (code, signal) => onExit?.({ exitCode: code, signal }),
  };
  return p;
}

function setup() {
  const ptys: FakePty[] = [];
  const spawns: Array<{ file: string; args: string[]; cwd: string; env: Record<string, string> }> = [];
  const spawn: SpawnPty = (file, args, opts) => {
    spawns.push({ file, args, cwd: opts.cwd, env: opts.env });
    const p = fakePty(1000 + ptys.length);
    ptys.push(p);
    return p;
  };
  const groupSignals: Array<[number, string]> = [];
  const data: Array<[number, string, string]> = [];
  const exits: Array<[number, string, { exitCode: number | null; signal: number | null }]> = [];
  const mgr = new PtyManager({
    spawn,
    signalGroup: (pid, sig) => groupSignals.push([pid, sig]),
    onData: (owner, id, d) => data.push([owner, id, d]),
    onExit: (owner, id, info) => exits.push([owner, id, info]),
    killGraceMs: 500,
  });
  const create = (owner = 1, preset: 'shell' | 'claude' | 'codex' = 'shell') =>
    mgr.create({ owner, preset, cwd: '/Users/b', cwdLabel: '~', cols: 80, rows: 24, shell: '/bin/zsh', env: { HOME: '/Users/b' } });
  return { mgr, ptys, spawns, groupSignals, data, exits, create };
}

describe('PtyManager', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('create spawns the preset in the cwd and names the tab', () => {
    const { create, spawns } = setup();
    const s = create(1, 'claude');
    expect(s).toMatchObject({ id: 'pty-1', preset: 'claude', title: 'Claude · ~', cwd: '/Users/b', pid: 1000, owner: 1 });
    expect(spawns[0]).toMatchObject({ file: '/bin/zsh', args: ['-l', '-i', '-c', 'claude; exec "$SHELL" -l'], cwd: '/Users/b' });
  });

  test('ids are unique', () => {
    const { create } = setup();
    expect(create().id).not.toBe(create().id);
  });

  test('idle protection lasts until the machine console exits and stays private to main', () => {
    const { mgr, ptys } = setup();
    const key = 'a'.repeat(64);
    const session = mgr.create({
      owner: 7, preset: 'shell', cwd: '/Users/b', cwdLabel: '~', cols: 100, rows: 30,
      shell: '/bin/zsh', env: {}, attach: { file: '/bin/miosa', args: ['console', 'box'], machineKey: key },
    });
    expect(mgr.hasConsole(key)).toBe(true);
    expect(mgr.hasConsole('b'.repeat(64))).toBe(false);
    expect(JSON.stringify([session, mgr.list()])).not.toContain(key);
    ptys[0]!.emitExit(0);
    expect(mgr.hasConsole(key)).toBe(false);
  });

  test('a local attachment runs just the interactive CLI and cleanup hangs up only that bridge', () => {
    const { mgr, spawns, ptys, groupSignals } = setup();
    const attach = { file: '/Local bin/paradev', args: ['terminals', 'attach', '--local', '--workspace', 'ws', '--terminal', 'term-1'] };
    const s = mgr.create({
      owner: 7, preset: 'shell', cwd: '/Users/b', cwdLabel: '~', cols: 100, rows: 30,
      shell: '/bin/zsh', env: { CI: '1' }, attach,
    });
    expect(spawns).toMatchObject([{ ...attach, env: { CI: '0' } }]);
    expect(mgr.kill(7, s.id)).toBe(true);
    expect(groupSignals).toEqual([[s.pid, 'SIGHUP']]);
    expect(ptys[0]!.written).toEqual([]);
    expect(spawns).toHaveLength(1);
  });

  test('output goes to the owner, batched', () => {
    const { create, ptys, data } = setup();
    const s = create(7);
    ptys[0]!.emitData('he');
    ptys[0]!.emitData('llo');
    vi.advanceTimersByTime(20);
    expect(data).toEqual([[7, s.id, 'hello']]);
  });

  test('an idle Paradev screen is restored once after the client clears the display, never as input', () => {
    const { mgr, ptys, spawns, data } = setup();
    const s = mgr.create({
      owner: 7, preset: 'shell', cwd: '/Users/b', cwdLabel: '~', cols: 100, rows: 30,
      shell: '/bin/zsh', env: {}, attach: { file: 'paradev', args: ['terminals', 'attach'], screen: 'old\r\nready' },
    });
    ptys[0]!.emitData('Attaching\r\n\x1b[?1049h\x1b[');
    ptys[0]!.emitData('H\x1b[?1lnew output\x1b[?1049h\x1b[H');
    vi.advanceTimersByTime(20);
    expect(data).toEqual([[7, s.id, 'Attaching\r\n\x1b[?1049h\x1b[Hold\r\nready\x1b[?1lnew output\x1b[?1049h\x1b[H']]);
    expect(ptys[0]!.written).toEqual([]);
    expect(JSON.stringify([s, spawns, mgr.list()])).not.toContain('ready');
  });

  test('only the owner may write, resize or kill', () => {
    const { mgr, create, ptys } = setup();
    const s = create(1);
    expect(mgr.write(2, s.id, 'x')).toBe(false);
    expect(mgr.resize(2, s.id, 100, 30)).toBe(false);
    expect(mgr.kill(2, s.id)).toBe(false);
    expect(mgr.write(1, s.id, 'ls\r')).toBe(true);
    expect(mgr.resize(1, s.id, 100, 30)).toBe(true);
    expect(ptys[0]!.written).toEqual(['ls\r']);
    expect(ptys[0]!.sizes).toEqual([[100, 30]]);
  });

  test('exit flushes pending output first, then reports and forgets the session', () => {
    const { mgr, create, ptys, data, exits } = setup();
    const s = create(1);
    ptys[0]!.emitData('bye');
    ptys[0]!.emitExit(0);
    expect(data).toEqual([[1, s.id, 'bye']]);
    expect(exits).toEqual([[1, s.id, { exitCode: 0, signal: null }]]);
    expect(mgr.list()).toEqual([]);
  });

  test('kill hangs up the process group, then SIGKILLs it if it lingers', () => {
    const { mgr, create, ptys, groupSignals } = setup();
    const s = create(1);
    expect(mgr.kill(1, s.id)).toBe(true);
    expect(groupSignals).toEqual([[1000, 'SIGHUP']]);
    expect(ptys[0]!.signals).toEqual(['SIGHUP']);
    vi.advanceTimersByTime(500);
    expect(groupSignals).toEqual([
      [1000, 'SIGHUP'],
      [1000, 'SIGKILL'],
    ]);
    expect(ptys[0]!.signals).toEqual(['SIGHUP', 'SIGKILL']);
  });

  test('a session that exits on SIGHUP is not SIGKILLed', () => {
    const { mgr, create, ptys, groupSignals } = setup();
    const s = create(1);
    mgr.kill(1, s.id);
    ptys[0]!.emitExit(0, 1);
    vi.advanceTimersByTime(1000);
    expect(groupSignals).toEqual([[1000, 'SIGHUP']]);
  });

  test('killOwner ends every session of a closed window', () => {
    const { mgr, create, groupSignals } = setup();
    create(1);
    create(1);
    create(2);
    expect(mgr.killOwner(1)).toBe(2);
    expect(groupSignals.map(([pid]) => pid)).toEqual([1000, 1001]);
  });

  test('killAll resolves once every session is gone', async () => {
    const { mgr, create, ptys } = setup();
    create(1);
    create(2);
    let done = false;
    const p = mgr.killAll().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    ptys[0]!.emitExit(0);
    ptys[1]!.emitExit(0);
    await p;
    expect(done).toBe(true);
  });

  test('killAll still resolves when a session never exits', async () => {
    const { mgr, create, groupSignals } = setup();
    create(1);
    const p = mgr.killAll();
    vi.advanceTimersByTime(2000);
    await p;
    expect(groupSignals.map(([, s]) => s)).toContain('SIGKILL');
  });
});
