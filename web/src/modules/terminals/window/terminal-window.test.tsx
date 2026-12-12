// T-21: the renderer slot for both terminal kinds, and titles that say where
// a terminal runs, never a path.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { rendererFor } from '@/canvas/kinds/registry';
import { registerTerminalRenderers, screenText, terminalLocalRenderer, TITLE_LOCAL, unregisterTerminalRenderers } from './terminal-window';

afterEach(() => {
  unregisterTerminalRenderers();
  vi.unstubAllGlobals();
});

describe('terminal windows', () => {
  it('registers both kinds', () => {
    expect(rendererFor('terminal_local')).toBeUndefined();
    registerTerminalRenderers();
    registerTerminalRenderers();
    expect(rendererFor('terminal_local')?.kind).toBe('terminal_local');
    expect(rendererFor('terminal_cloud')?.kind).toBe('terminal_cloud');
    unregisterTerminalRenderers();
    expect(rendererFor('terminal_local')).toBeUndefined();
  });

  it('title has no path', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    vi.stubGlobal('fos', { term: { open: async () => ({ sessionId: id }) } });
    const made = await terminalLocalRenderer.create!(undefined);
    expect(made.title).toBe(TITLE_LOCAL);
    expect(made.title).not.toMatch(/[/~\\]/);
    expect(made.ref).toEqual({ type: 'pty_session', id });
    // Props hold session ids only (K1, P-T-5): no path, cwd or command.
    expect(made.props).toEqual({ session_ids: [id] });
    expect(JSON.stringify(made.props)).not.toMatch(/\/Users|\/home|cwd|path|command/);
  });

  it('the cold snapshot is the screen as text', () => {
    const rows = ['$ ls', 'a.txt  b.txt', '$ ', '', ''];
    const x = { rows: 3, buffer: { active: { length: rows.length, getLine: (i: number) => ({ translateToString: () => rows[i]! }) } } };
    expect(screenText(x as never)).toBe('$ ls\na.txt  b.txt\n$ ');
  });
});
