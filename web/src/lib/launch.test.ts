import { afterEach, describe, expect, it, vi } from 'vitest';
import { COPY, desktopUrl, fosBridge, inElectron, localBridge, openCanopy, openDesktop, type CanopyStatus, type DesktopApps } from './launch';

const apps = (o: Partial<DesktopApps> = {}): DesktopApps => ({ available: true, url: 'http://127.0.0.1:5273/window', reason: null, apps: [], ...o });
const status = (state: CanopyStatus['state'], reason: string | null = null): CanopyStatus => ({ state, reason, version: null, url: state === 'ready' ? '/canopy/' : null, health_at: null });

afterEach(() => {
  delete (globalThis as { fos?: unknown }).fos;
  vi.unstubAllGlobals();
});

describe('launch (W13 §4.1, §4.4)', () => {
  it('knows Electron by window.fos, and the local bridge only when both halves are there', () => {
    expect(inElectron()).toBe(false);
    expect(localBridge()).toBeNull();
    (globalThis as { fos?: unknown }).fos = { openDesktop: vi.fn() };
    expect(inElectron()).toBe(true);
    expect(fosBridge()).not.toBeNull();
    expect(localBridge()).toBeNull();
    (globalThis as { fos?: unknown }).fos = { local: { pty: {}, fs: {} } };
    expect(localBridge()).not.toBeNull();
  });

  it('builds a desktop deep link with open and app', () => {
    expect(desktopUrl('http://127.0.0.1:5273/window', 'terminal')).toBe('http://127.0.0.1:5273/window?open=terminal');
    expect(desktopUrl('http://127.0.0.1:5273/window', 'notes', 'n1')).toBe('http://127.0.0.1:5273/window?open=notes&app=n1');
  });

  it('opens the desktop in a new tab in a browser, on the URL the server reports', async () => {
    const open = vi.fn();
    expect(await openDesktop('terminal', undefined, { fetchApps: async () => apps(), open })).toEqual({ ok: true });
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:5273/window?open=terminal');
  });

  it('says why when the server has no desktop, and refuses names that are not ids', async () => {
    const open = vi.fn();
    expect(await openDesktop(undefined, undefined, { fetchApps: async () => apps({ available: false, url: null, reason: 'No desktop build is served.' }), open })).toEqual({ ok: false, reason: 'No desktop build is served.' });
    expect((await openDesktop('../x', undefined, { open })).ok).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('asks Electron main for the desktop window inside the app', async () => {
    const openDesktopFn = vi.fn(async () => undefined);
    (globalThis as { fos?: unknown }).fos = { openDesktop: openDesktopFn };
    const fetchApps = vi.fn();
    expect(await openDesktop('terminal', undefined, { fetchApps })).toEqual({ ok: true });
    expect(openDesktopFn).toHaveBeenCalledWith('terminal', undefined);
    expect(fetchApps).not.toHaveBeenCalled();
  });

  it('never opens Canopy outside Electron, and says it opens in the app on this Mac', async () => {
    const s = vi.fn();
    expect(await openCanopy('ws1', s)).toEqual({ ok: false, reason: COPY.canopyElsewhere });
    expect(s).not.toHaveBeenCalled();
  });

  it('opens Canopy in Electron only when ready, with the workspace', async () => {
    const openCanopyFn = vi.fn(async () => undefined);
    (globalThis as { fos?: unknown }).fos = { openCanopy: openCanopyFn };
    expect(await openCanopy('ws1', async () => status('not_set_up'))).toMatchObject({ ok: false, state: 'not_set_up', reason: 'Canopy is not set up in this workspace yet.' });
    expect(await openCanopy('ws1', async () => status('starting', 'Waiting for its database.'))).toMatchObject({ ok: false, reason: 'Waiting for its database.' });
    expect(openCanopyFn).not.toHaveBeenCalled();
    expect(await openCanopy('ws1', async () => status('ready'))).toMatchObject({ ok: true });
    expect(openCanopyFn).toHaveBeenCalledWith('ws1');
  });

  it('launches nothing below 600 px', async () => {
    vi.stubGlobal('innerWidth', 390);
    const open = vi.fn();
    expect(await openDesktop(undefined, undefined, { fetchApps: async () => apps(), open })).toEqual({ ok: false, reason: COPY.phone });
    (globalThis as { fos?: unknown }).fos = { openCanopy: vi.fn() };
    expect(await openCanopy('ws1', async () => status('ready'))).toEqual({ ok: false, reason: COPY.phone });
    expect(open).not.toHaveBeenCalled();
  });
});
