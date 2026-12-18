import { Dialog } from '@base-ui/react/dialog';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { PluginSetup } from '../src/renderer/build/BuildPlugins';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));
vi.mock('../src/renderer/machines/Machines', () => ({ useMachines: () => ({ full: true }) }));

test('a full canvas keeps setup open with only the separate Copy command available', () => {
  const html = renderToStaticMarkup(createElement(Dialog.Root, { open: true },
    createElement(PluginSetup, { target: 'doop', agent: 'codex', onShell() {} })));
  expect(html).toContain('Canvas full');
  const buttons = html.match(/<button [^>]*>.*?<\/button>/g) ?? [];
  expect(buttons.find(b => b.includes('open shell'))).toContain(' disabled=""');
  expect(buttons.find(b => b.includes('>Copy</span>'))).not.toContain(' disabled=""');
});
