import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { UsagePanel, UsageProvider } from '../src/renderer/shell/UsageCenter';
vi.mock('../src/renderer/api', () => ({ founderos: {} }));

test('settings uses both Usage screens, with its own heading and no nested close action', () => {
  for (const initialMachine of [false, true]) {
    const html = renderToStaticMarkup(createElement(UsageProvider, { children: createElement(UsagePanel, { initialMachine }) }));
    expect(html).toContain('>Usage</h2>');
    expect(html).toContain('data-usage-resources="true" aria-pressed="' + initialMachine + '"');
    expect(html).toContain('data-usage-tokens="true" aria-pressed="' + !initialMachine + '"');
    expect(html).not.toContain('data-usage-close');
    expect(html.includes('Show emails')).toBe(!initialMachine);
    expect(html.includes('Refreshes every 5 min')).toBe(false);
  }
});
