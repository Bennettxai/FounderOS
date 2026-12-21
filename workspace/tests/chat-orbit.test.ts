import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cloneElement, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ChatPanel } from '../src/renderer/build/ChatPanel';
import { initialChat, runIndicator } from '../src/renderer/build/chat-log';
import { ConductorDock } from '../src/renderer/space/ConductorDock';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

test.each([false, true])('Build keeps the Blueprint light on both prompts when running is %s', running => {
  const state = { ...initialChat, running };
  const chat = {
    state, cwd: 'home' as const, cwdPath: '/home', status: null, indicator: runIndicator(state), blocked: null,
    screens: [], setScreens() {}, send() {}, cancel() {}, reset() {}, choose() {},
  };
  const dock = renderToStaticMarkup(createElement(ConductorDock, {
    chat, home: '/home', sessions: [], cards: 1, onNewTerminal() {}, onShare() {}, onJump() {}, onAdd() {}, onOpenChat() {},
  }));
  const panelElement = createElement(ChatPanel, {
    chat, config: {
      baseUrl: 'https://example.test', baseUrlSource: 'default', baseUrlWarning: null, home: '/home', repoPath: null,
      chatCwd: '/home', platform: 'darwin', smoke: true, versions: { app: '1', electron: '1', chrome: '1', node: '22' },
    },
  });
  const panel = renderToStaticMarkup(panelElement);
  const compact = renderToStaticMarkup(cloneElement(panelElement, { compact: true }));
  expect(panel).toContain('New chat');
  expect(compact).toContain('Build chat · Claude');
  expect(compact).toContain('aria-label="Message Conductor"');
  expect(compact).not.toContain('New chat');
  expect(compact).toContain(running ? 'Cancel' : 'Send');
  for (const html of [dock, panel, compact]) {
    const prompt = html.match(/<div [^>]*\bchat-orbit\b[^>]*>/g) ?? [];
    expect(prompt).toHaveLength(1);
    expect(prompt[0]).toContain(`data-running="${running}"`);
    expect(html).toContain('<textarea');
  }
  expect(dock).toContain('chat-prompt');
  expect(dock).toMatch(/<img [^>]*founderos-mark/);
  expect(dock).toContain('class="founderos-mark ');
  expect(dock).not.toContain('placeholder:text-g-dim');
});

test('the canvas prompt has a bright edge and readable text independent of the moving light', () => {
  const css = readFileSync(join(__dirname, '../src/renderer/build/chat.css'), 'utf8');
  expect(css).toMatch(/\.chat-prompt\s*\{[^}]*outline: 1px solid [^;]*var\(--g-ink\)/);
  expect(css).toMatch(/\.chat-prompt textarea::placeholder\s*\{[^}]*color: [^;]*var\(--g-ink\)/);
  expect(css).toMatch(/\.chat-orbit::after\s*\{[^}]*var\(--gl-layer-2\)/);
});

test('the Blueprint light leaves clicks to the prompt and respects reduced motion', () => {
  const css = readFileSync(join(__dirname, '../src/renderer/build/chat.css'), 'utf8');
  const orbit = css.match(/\.chat-orbit::before\s*\{([^}]*)\}/)?.[1] ?? '';
  expect(orbit).toContain('conic-gradient(');
  expect(orbit).toContain('6s linear infinite');
  expect(css).toMatch(/\.chat-orbit\[data-running=.true.\]::before\s*\{[^}]*animation-duration: 1\.6s/);
  expect(css).toMatch(/\.chat-orbit::before,\s*\.chat-orbit::after\s*\{[^}]*pointer-events: none/);
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.chat-orbit::before\s*\{[^}]*animation: none/);
});
