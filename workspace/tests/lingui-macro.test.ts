import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Trans, useLingui } from '../src/renderer/paradev/lingui-macro';

/**
 * Paradev's pane engine imports `Trans` and `useLingui` from
 * `@lingui/react/macro`, a compile-time macro we do not run. The build points
 * that specifier at this stand-in instead, so the vendored files stay as they
 * are and their English text shows as written.
 */
describe('the @lingui/react/macro stand-in', () => {
  const { t } = useLingui();

  test('Trans renders its children as they are', () => {
    const html = renderToStaticMarkup(createElement(Trans, null, 'Unknown pane type: ', createElement('b', null, 'diff')));
    expect(html).toBe('Unknown pane type: <b>diff</b>');
  });

  test('t returns the message of a descriptor, which is how the vendored files call it', () => {
    expect(t({ message: 'New tab' })).toBe('New tab');
    const title = 'Shell';
    expect(t({ message: `Close ${title}` })).toBe('Close Shell');
  });

  test('t works as a tagged template and fills its values in', () => {
    const n = 3;
    expect(t`Tab ${n}`).toBe('Tab 3');
    expect(t`No tabs open`).toBe('No tabs open');
    expect(t`${'a'}${'b'}`).toBe('ab');
  });

  test('t given a plain string returns it', () => {
    expect(t('Close pane')).toBe('Close pane');
  });

  test('a descriptor with no message falls back to its id', () => {
    expect(t({ id: 'tab.close' })).toBe('tab.close');
    expect(t({})).toBe('');
  });

  test('useLingui hands back the same t every time, so it is safe in hook dependencies', () => {
    expect(useLingui().t).toBe(t);
  });
});
