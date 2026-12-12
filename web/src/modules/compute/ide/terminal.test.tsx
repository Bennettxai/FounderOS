import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { MAX_TABS, SCROLLBACK, execSession, localSession, type SessionEvents } from './term';
import { TerminalTabs, type OpenSession } from './terminal';

/** Every write() the view makes to the kit terminal, in order. */
const written: string[] = [];

/**
 * The kit's TerminalSession stands in here as its contract (xterm needs a real
 * layout): write() on the ref, onData out, onResize after the fit, onReady with
 * the instance. The real one runs in the compute-ide e2e spec.
 */
vi.mock('@/components/ui/terminal-session', () => {
  type P = { onData?: (d: string) => void; onResize?: (s: { cols: number; rows: number }) => void; onReady?: (x: unknown) => void; scrollback?: number };
  const TerminalSession = React.forwardRef<unknown, P>(function Fake({ onData, onResize, onReady, scrollback }, ref) {
    const ta = React.useRef<HTMLTextAreaElement>(null);
    React.useImperativeHandle(ref, () => ({ write: (d: string) => written.push(d), clear: () => undefined, focus: () => undefined, xterm: null }), []);
    React.useEffect(() => {
      onResize?.({ cols: 120, rows: 30 });
      onReady?.({ textarea: ta.current, focus: () => undefined });
      // once, as the real one does after loading
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div data-testid="kit-terminal-session" data-scrollback={scrollback}>
        <textarea ref={ta} />
        <button type="button" onClick={() => ['l', 's', '\r'].forEach((k) => onData?.(k))}>
          emit ls
        </button>
        <button type="button" onClick={() => onData?.('pwd\r')}>
          emit paste
        </button>
        <button type="button" onClick={() => onResize?.({ cols: 90, rows: 20 })}>
          emit resize
        </button>
      </div>
    );
  });
  return { TerminalSession };
});

afterEach(cleanup);

const events = (): SessionEvents & { out: string[]; statuses: string[]; exits: number[] } => {
  const out: string[] = [];
  const statuses: string[] = [];
  const exits: number[] = [];
  return { out, statuses, exits, output: (d) => out.push(d), status: (s) => statuses.push(s), exit: (c) => exits.push(c) };
};

describe('sessions', () => {
  it('exec stream: resize on open, stdin and resize frames, output and exit frames, close frame', () => {
    const sent: string[] = [];
    const sock = { readyState: 0, send: (d: string) => sent.push(d), close: vi.fn(), onopen: null, onmessage: null, onerror: null, onclose: null } as {
      readyState: number;
      send: (d: string) => void;
      close: () => void;
      onopen: ((e: unknown) => void) | null;
      onmessage: ((e: { data: unknown }) => void) | null;
      onerror: ((e: unknown) => void) | null;
      onclose: ((e: unknown) => void) | null;
    };
    const ev = events();
    const s = execSession('ws://x', ev, { cols: 90, rows: 30 }, () => sock);
    sock.readyState = 1;
    sock.onopen?.({});
    expect(ev.statuses).toEqual(['connected']);
    expect(JSON.parse(sent[0]!)).toEqual({ type: 'resize', cols: 90, rows: 30 });
    s.send('l');
    s.resize(100, 40);
    expect(sent.slice(1).map((x) => JSON.parse(x))).toEqual([
      { type: 'stdin', data: 'l' },
      { type: 'resize', cols: 100, rows: 40 },
    ]);
    sock.onmessage?.({ data: JSON.stringify({ type: 'stdout', data: 'hi\n' }) });
    sock.onmessage?.({ data: JSON.stringify({ type: 'exit', code: 2 }) });
    sock.onmessage?.({ data: 'not json' });
    expect(ev.out).toEqual(['hi\n']);
    expect(ev.exits).toEqual([2]);
    s.close();
    expect(JSON.parse(sent.at(-1)!)).toEqual({ type: 'close' });
    expect(sock.close).toHaveBeenCalled();
  });

  it('This Mac: creates the PTY at the size, sends input to its own id only, kills it on close, and shows a refusal', async () => {
    let data: ((e: { id: string; data: string }) => void) | null = null;
    const pty = {
      create: vi.fn(async () => ({ id: 'p1' })),
      input: vi.fn(async () => undefined),
      resize: vi.fn(async () => undefined),
      kill: vi.fn(async () => undefined),
      onData: (cb: (e: { id: string; data: string }) => void) => ((data = cb), () => (data = null)),
      onExit: () => () => undefined,
    };
    const ev = events();
    const s = localSession(pty, ev, { cols: 80, rows: 24 });
    s.send('e');
    await Promise.resolve();
    await Promise.resolve();
    expect(pty.create).toHaveBeenCalledWith({ cols: 80, rows: 24 });
    expect(pty.input).toHaveBeenCalledWith('p1', 'e');
    data!({ id: 'other', data: 'not mine' });
    data!({ id: 'p1', data: 'mine' });
    expect(ev.out).toEqual(['mine']);
    s.close();
    expect(pty.kill).toHaveBeenCalledWith('p1');

    const refused = events();
    localSession({ ...pty, create: async () => Promise.reject(new Error("This Mac's terminal opens only for the install operator, in the FounderOS app on this Mac.")) }, refused, { cols: 80, rows: 24 });
    await new Promise((r) => setTimeout(r, 0));
    expect(refused.statuses).toEqual(['error']);
  });
});

describe('TerminalTabs (the view on the kit TerminalSession)', () => {
  it('opens the shell at the fitted size, writes its bytes untouched, sends keys and paste, resizes, and caps tabs at five', async () => {
    const sends: string[] = [];
    const resizes: [number, number][] = [];
    const sizes: { cols: number; rows: number }[] = [];
    let emit: SessionEvents | null = null;
    const open: OpenSession = (ev, size) => {
      emit = ev;
      sizes.push(size);
      queueMicrotask(() => ev.status('connected'));
      return { send: (d) => sends.push(d), resize: (c, r) => resizes.push([c, r]), close: vi.fn() };
    };
    render(
      <TooltipProvider>
        <TerminalTabs title="Render box" open={open} />
      </TooltipProvider>,
    );
    await act(async () => undefined);
    // The shell opens only once the terminal has fitted its box.
    expect(sizes).toEqual([{ cols: 120, rows: 30 }]);
    expect(screen.getByLabelText('Render box: Shell 1 input').getAttribute('data-testid')).toBe('ide-terminal-input');
    expect(screen.getAllByTestId('kit-terminal-session')[0]!.dataset.scrollback).toBe(String(SCROLLBACK));
    // Keys and paste reach the shell as xterm emits them (raw bytes, paste as one chunk).
    fireEvent.click(screen.getByText('emit ls'));
    fireEvent.click(screen.getByText('emit paste'));
    expect(sends).toEqual(['l', 's', '\r', 'pwd\r']);
    // Output goes to the terminal as it came, escape sequences and all.
    await act(async () => emit!.output('\x1b[1;32mtotal 0\x1b[0m\r\n$ ', 'stdout'));
    expect(written.at(-1)).toBe('\x1b[1;32mtotal 0\x1b[0m\r\n$ ');
    // A new grid from the box goes to the shell.
    fireEvent.click(screen.getByText('emit resize'));
    expect(resizes).toEqual([[90, 20]]);
    expect(screen.getByTestId('ide-terminal-screen').dataset.cols).toBe('90');
    await act(async () => emit!.exit(0));
    expect(written.at(-1)).toContain('The shell exited (0).');
    const add = screen.getByTestId('ide-terminal-new');
    for (let i = 1; i < MAX_TABS; i++) fireEvent.click(add);
    expect(screen.getAllByTestId('ide-terminal-tab')).toHaveLength(MAX_TABS);
    expect(add.hasAttribute('disabled') || add.getAttribute('aria-disabled') === 'true').toBe(true);
    fireEvent.click(screen.getByTestId('ide-terminal-close'));
    expect(screen.getAllByTestId('ide-terminal-tab')).toHaveLength(MAX_TABS - 1);
  });
});
