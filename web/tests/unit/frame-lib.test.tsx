import * as React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startWorkspaceEvents } from '@/api/events';
import { setWorkspaceId } from '@/api/workspace';
import { AppearanceProvider, useAppearance } from '@/components/ui/appearance';
import { NAV } from '@/app/nav';
import { fromFosAppearance, toFosAppearance, useAppearanceSync, type AppearanceStore, type FosAppearance } from '@/lib/appearance-sync';
import { isChatDockOpen, setChatDockOpen, toggleChatDock } from '@/lib/chat-dock';
import { isTypingTarget } from '@/lib/keyboard';
import { railDigit } from '@/app/nav';
import { isModuleOn, visibleNav } from '@/lib/modules';
import { isOnboardingUnfinished } from '@/lib/onboarding';
import { displayUser, isAuthPath, isFramelessPath, isOpenPath, isPublicPath, safeRedirect } from '@/lib/session';
import { clearWelcomeCheck, markWelcomeChecked, welcomeChecked } from '@/lib/welcome-check';
import { fakesOf } from '@/lib/system';
import { pickWorkspace } from '@/lib/workspaces';
import { FakeEventSource, asEventSource } from './fake-event-source';

describe('session helpers', () => {
  it('knows the public paths', () => {
    expect(isPublicPath('/login')).toBe(true);
    expect(isPublicPath('/register/')).toBe(true);
    expect(isPublicPath('/join')).toBe(true);
    expect(isPublicPath('/join/ws1.secret')).toBe(true);
    expect(isPublicPath('/')).toBe(false);
    expect(isPublicPath('/welcome')).toBe(false);
    expect(isPublicPath('/login-help')).toBe(false);
    expect(isPublicPath('/joinery')).toBe(false);
  });

  it('bounces signed-in users only off the sign-in screens, and keeps /join open', () => {
    expect(isAuthPath('/login')).toBe(true);
    expect(isAuthPath('/join')).toBe(false);
    expect(isOpenPath('/join/ws1.secret')).toBe(true);
    expect(isOpenPath('/login')).toBe(false);
  });

  it('renders /login, /register, /join and /welcome without the shell', () => {
    for (const p of ['/login', '/register', '/join', '/join/ws1.secret', '/welcome']) expect(isFramelessPath(p)).toBe(true);
    for (const p of ['/', '/settings', '/settings/setup', '/welcomes']) expect(isFramelessPath(p)).toBe(false);
  });

  it('follows only same-app redirects', () => {
    expect(safeRedirect('/studio?x=1#y')).toBe('/studio?x=1#y');
    expect(safeRedirect('//evil.example')).toBeNull();
    expect(safeRedirect('/\\evil.example')).toBeNull();
    expect(safeRedirect('https://evil.example')).toBeNull();
    expect(safeRedirect('/login?redirect=/x')).toBeNull();
    expect(safeRedirect('/register')).toBeNull();
    expect(safeRedirect('/join')).toBe('/join');
    expect(safeRedirect('/join/ws1.secret')).toBe('/join/ws1.secret');
    expect(safeRedirect(undefined)).toBeNull();
  });

  it('shows the name, or the email when there is none', () => {
    expect(displayUser({ id: 'u', email: 'ada@example.com', name: 'Ada King Lovelace' })).toEqual({ name: 'Ada King Lovelace', email: 'ada@example.com', initials: 'AL' });
    expect(displayUser({ id: 'u', email: 'ada@example.com', name: null })).toEqual({ name: 'ada@example.com', email: undefined, initials: 'A' });
    expect(displayUser({ id: 'u', email: 'ada@example.com', name: '  ' }).name).toBe('ada@example.com');
  });
});

describe('first-run check', () => {
  afterEach(() => clearWelcomeCheck());

  it('treats onboarding as unfinished until completed_at is set', () => {
    expect(isOnboardingUnfinished({ completed_at: null })).toBe(true);
    expect(isOnboardingUnfinished({ completed_at: '2026-11-22T10:00:00Z' })).toBe(false);
    expect(isOnboardingUnfinished(null)).toBe(false);
  });

  it('records the check per session and forgets it on sign-out', () => {
    expect(welcomeChecked('s1')).toBe(false);
    markWelcomeChecked('s1');
    expect(welcomeChecked('s1')).toBe(true);
    expect(welcomeChecked('s2')).toBe(false);
    clearWelcomeCheck();
    expect(welcomeChecked('s1')).toBe(false);
  });
});

describe('workspace choice', () => {
  const list = [{ id: 'a' }, { id: 'b' }];
  it('keeps the stored workspace while the user belongs to it', () => expect(pickWorkspace(list, 'b')).toBe('b'));
  it('falls back to the first one', () => expect(pickWorkspace(list, 'gone')).toBe('a'));
  it('has none without workspaces', () => expect(pickWorkspace([], 'a')).toBeNull());
});

describe('module switches', () => {
  const studio = { id: 'studio' as const, switchable: true };
  it('shows everything while M12 reports nothing', () => {
    expect(isModuleOn(null, studio)).toBe(true);
    expect(isModuleOn(undefined, studio)).toBe(true);
    expect(visibleNav(null)).toEqual(NAV);
  });

  it('hides switched-off modules by their fos_modules key and drops empty groups', () => {
    const nav = visibleNav({ studio: false, contentlab: false, funnel: false, brain: false, agents: false });
    expect(nav.map((s) => s.label ?? null)).toEqual([null, 'Workforce', 'System']);
    expect(nav.flatMap((s) => s.items.map((i) => i.id))).toEqual(['home', 'chat', 'skills', 'compute', 'connections', 'usage', 'blueprint', 'settings']);
  });

  it('switches Chat by its own `chat` key, apart from Agents', () => {
    const ids = (states: Record<string, boolean>) => visibleNav(states).flatMap((s) => s.items.map((i) => i.id));
    expect(ids({ chat: false })).not.toContain('chat');
    expect(ids({ chat: false })).toContain('agents');
    expect(ids({ agents: false })).toContain('chat');
  });

  it('never hides Home, Connections or Settings', () => {
    const nav = visibleNav({ home: false, connections: false, settings: false });
    expect(nav.flatMap((s) => s.items.map((i) => i.id))).toEqual(NAV.flatMap((s) => s.items.map((i) => i.id)));
  });
});

describe('Fakes on', () => {
  it('follows fakes_on and names the fakes', () => {
    expect(fakesOf({ fakes_on: true, fakes: ['llm', 'miosa'] })).toEqual({ on: true, names: ['llm', 'miosa'] });
    expect(fakesOf({ fakes_on: true, fakes: [] })).toEqual({ on: true, names: [] });
  });

  it('is off when the report says so, or is unknown', () => {
    expect(fakesOf({ fakes_on: false, fakes: [] })).toEqual({ on: false, names: [] });
    expect(fakesOf(null)).toEqual({ on: false, names: [] });
    expect(fakesOf(undefined)).toEqual({ on: false, names: [] });
  });
});

describe('keys', () => {
  const key = (k: string, init: KeyboardEventInit = {}, target?: Element) => {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });
    if (target) Object.defineProperty(e, 'target', { value: target });
    return e;
  };

  it('takes the rail keys only: Alt 1 to 6 in a browser, never a bare digit (CR80)', () => {
    const digit = (k: string, init: KeyboardEventInit = {}) => key(k, { code: `Digit${k}`, ...init });
    expect(railDigit(digit('3', { altKey: true }), false)).toBe(3);
    expect(railDigit(digit('3'), false)).toBeNull();
    expect(railDigit(digit('0', { altKey: true }), false)).toBeNull();
    expect(railDigit(digit('3', { altKey: true, shiftKey: true }), false)).toBeNull();
    expect(railDigit(key('a', { altKey: true }), false)).toBeNull();
  });

  it('leaves digits alone while typing or inside a dialog', () => {
    const input = document.createElement('input');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inner = document.createElement('button');
    dialog.append(inner);
    document.body.append(input, dialog);
    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(inner)).toBe(true);
    expect(isTypingTarget(document.body)).toBe(false);
    input.remove();
    dialog.remove();
  });

  it('toggles the chat dock state', () => {
    setChatDockOpen(false);
    toggleChatDock();
    expect(isChatDockOpen()).toBe(true);
    toggleChatDock();
    expect(isChatDockOpen()).toBe(false);
  });
});

describe('workspace stream reset', () => {
  beforeEach(() => FakeEventSource.reset());

  it('refetches everything on a reset event', () => {
    const qc = new QueryClient();
    qc.setQueryData(['agents'], []);
    qc.setQueryData(['studio', 'jobs'], []);
    const stop = startWorkspaceEvents(qc, 'ws1', { EventSource: asEventSource, baseUrl: 'http://api.test' });
    const es = FakeEventSource.last();
    expect(new URL(es.url).searchParams.get('workspace_id')).toBe('ws1');
    es.emit({ reason: 'too_far_behind' }, { event: 'reset' });
    expect(qc.getQueryState(['agents'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['studio', 'jobs'])?.isInvalidated).toBe(true);
    stop();
  });
});

describe('appearance sync', () => {
  const server: FosAppearance = { ground: 'system', accent: 'mint', transparency: 'auto', motion: 'reduced' };

  beforeEach(() => {
    localStorage.clear();
    document.cookie = 'fos-appearance=; max-age=0; path=/';
    // The sync asks the server only once a workspace is chosen (7117a5c).
    setWorkspaceId('ws-unit');
  });
  afterEach(() => {
    localStorage.clear();
    setWorkspaceId(null);
  });

  function harness(store: AppearanceStore) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>
        <AppearanceProvider>{children}</AppearanceProvider>
      </QueryClientProvider>
    );
    return renderHook(
      () => {
        useAppearanceSync(store);
        return useAppearance();
      },
      { wrapper },
    );
  }

  it('maps the stored `system` ground to the library `auto` and back', () => {
    expect(fromFosAppearance(server).ground).toBe('auto');
    expect(toFosAppearance(fromFosAppearance(server))).toEqual(server);
  });

  it('applies the server copy on load, then saves what the user changes, once', async () => {
    const save = vi.fn(async () => {});
    const { result } = harness({ load: async () => server, save });
    await waitFor(() => expect(result.current.prefs.accent).toBe('mint'));
    expect(result.current.prefs.ground).toBe('auto');
    expect(save).not.toHaveBeenCalled();
    act(() => result.current.setAccent('ember'));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({ ...server, accent: 'ember' });
    // the cookie mirror the pre-paint script reads
    expect(decodeURIComponent(document.cookie)).toContain('"accent":"ember"');
  });

  it('keeps only the cookie while the server has no store (404)', async () => {
    const save = vi.fn(async () => {});
    const load = vi.fn(async () => null);
    const { result } = harness({ load, save });
    await waitFor(() => expect(load).toHaveBeenCalled());
    act(() => result.current.setGround('black'));
    await waitFor(() => expect(decodeURIComponent(document.cookie)).toContain('"ground":"black"'));
    expect(save).not.toHaveBeenCalled();
  });
});
