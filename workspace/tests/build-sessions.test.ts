import { describe, expect, test, vi } from 'vitest';
import { sessionLabel, sessionsFor, togglePinned, nextPane, watchSessions } from '../src/renderer/space/sessions';
import { createPaneSignals } from '../src/renderer/terminal/pane-signals';
import { mergeWorkspaces, workspacesFromList } from '../src/renderer/terminal/workspaces';
import type { Workspace } from '../src/renderer/terminal/workspaces';

const repo: Workspace = { id: 'repo', name: 'FounderOS', cwd: 'repo', projectName: 'This Mac', path: '/repo', type: 'builtin' };
const dev: Workspace = { id: 'dev', name: '💻 Work', cwd: { root: '/work' }, path: '/work', listedBy: 'paradev', projectName: 'Client' };
const local = { paneId: 'one', workspaceId: 'repo', cwd: 'repo', preset: 'shell' } as const;
const external = { workspaceId: 'dev', terminalId: 'one', agent: 'claude', state: 'idle', title: 'Fix signup' };

describe('the live session list', () => {
  test('resamples activity only while the map is on screen, without overlapping snapshots', async () => {
    vi.useFakeTimers();
    try {
      let visible = true;
      const read = vi.fn(() => new Promise<void>(resolve => setTimeout(resolve, 6500)));
      const stop = watchSessions(read, () => visible);
      await vi.advanceTimersByTimeAsync(5200);
      expect(read).toHaveBeenCalledTimes(1);
      visible = false;
      await vi.advanceTimersByTimeAsync(11000);
      expect(read).toHaveBeenCalledTimes(1);
      visible = true;
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(2);
      stop();
      await vi.advanceTimersByTimeAsync(15000);
      expect(read).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  test('joins on workspace ID and keeps the two session owners distinct', () => {
    const signals = createPaneSignals();
    signals.setTitle('one', 'a shell');
    const sessions = sessionsFor([repo, dev], [local], [external, { ...external, workspaceId: 'repo' }, { ...external, workspaceId: 'gone' }], signals);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({ paneId: 'one', title: 'a shell', cwd: 'repo' });
    expect(sessions[0]?.attach).toBeUndefined();
    expect(sessions[1]).toMatchObject({ paneId: 'paradev/dev/one', title: 'Fix signup', workspace: 'Work',
      state: 'idle', agent: 'claude', cwd: { root: '/work' }, preset: 'shell', attach: { workspaceId: 'dev', terminalId: 'one' } });
  });

  test('keeps a remote session separate even with identical local IDs and records the machine in its label', () => {
    const mini = { name: 'Mac mini', id: 'mini' };
    const rows = workspacesFromList({
      source: 'paradev', builtins: [],
      projects: [{ id: 'p', name: 'Client', workspaces: [{
        ...dev, projectId: 'p', branch: null, lastActivityAt: null, exists: true, type: 'worktree',
      }] }],
    }, mini.id);
    expect(rows[0]?.cwd).toEqual({ hostId: 'mini', workspaceId: 'dev' });
    const signals = createPaneSignals();
    signals.setEnded('paradev/dev/one', true);
    const studio = { ...rows[0]!, cwd: { hostId: 'studio', workspaceId: 'dev' } };
    expect(mergeWorkspaces(rows, [studio], () => false)[0]).toBe(studio);
    const [remote] = sessionsFor(rows, [], [external], signals, mini);
    expect(remote).toMatchObject({
      paneId: 'paradev/mini/dev/one', attach: { hostId: 'mini', workspaceId: 'dev', terminalId: 'one' },
      cwd: { hostId: 'mini', workspaceId: 'dev' }, state: 'idle', device: 'Mac mini',
    });
    expect(sessionLabel(remote!)).toBe('Fix signup · Mac mini · Client / Work');
  });

  test('distinguishes duplicate names and a disconnected bridge from an ended shell', () => {
    const signals = createPaneSignals();
    signals.setEnded('one', true);
    signals.setEnded('paradev/dev/one', true);
    const list = sessionsFor([repo, dev], [local, { ...local, paneId: 'two' }], [external], signals);
    expect(list[0]?.title).not.toBe(list[1]?.title);
    expect(list.map(s => s.state)).toEqual(['ended', 'live', 'disconnected']);
  });

  test('distinguishes the same workspace and terminal names across projects', () => {
    const other = { ...dev, id: 'next', projectName: 'Studio' };
    const list = sessionsFor([dev, other], [{ ...local, workspaceId: 'next' }], [external], createPaneSignals());
    expect(list.map(sessionLabel)).toEqual(['Shell · Studio / Work', 'Fix signup · Client / Work']);
  });
});

describe('quick navigation', () => {
  test('pinning is reversible and never displaces one of three sessions', () => {
    expect(togglePinned(['b', 'c'], 'a')).toEqual(['b', 'c', 'a']);
    expect(togglePinned(['b', 'c', 'a'], 'd')).toEqual(['b', 'c', 'a']);
    expect(togglePinned(['b', 'c', 'a'], 'c')).toEqual(['b', 'a']);
  });
  test('next and previous wrap, including with no current terminal', () => {
    expect(nextPane(['a', 'b'], 'b', 1)).toBe('a');
    expect(nextPane(['a', 'b'], 'a', -1)).toBe('b');
    expect(nextPane(['a', 'b'], null, -1)).toBe('b');
    expect(nextPane([], null, 1)).toBeNull();
  });
});
