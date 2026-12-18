import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Popover } from '@/components/ui/popover';
import { CanvasMenu, CanvasPicker, type CanvasChoice } from '../src/renderer/space/CanvasPicker';

const items: CanvasChoice[] = [
  { id: 'all', kind: 'overview', name: 'All projects', count: 5 },
  { id: 'p', kind: 'project', projectId: 'mac:p', name: 'FounderOS', count: 3 },
  { id: 'p2', kind: 'project', projectId: 'mac:p2', name: 'FounderOS', project: 'Partnerships', count: 2 },
  { id: 'm', kind: 'custom', projectId: 'mac:p', project: 'FounderOS', name: 'Marketing 1', count: 1 },
  { id: 'r', kind: 'custom', projectId: 'mini:p', project: 'FounderOS', name: 'Review', count: 0, unavailable: true },
];
const props = { current: 'm', items, onSelect() {}, onCreate() {}, onRename() {}, onDelete() {} };
const menu = (panel: Parameters<typeof CanvasMenu>[0]['panel'], current = props.current) => renderToStaticMarkup(
  createElement(Popover, null, createElement(CanvasMenu, { ...props, current, panel, setPanel() {} })));
const button = (html: string, attr: string) => html.match(/<button [^>]*>/g)?.find(b => b.includes(attr));

test('the sidebar exposes direct creation and the compact picker keeps the current name accessible', () => {
  const picker = (compact: boolean) => renderToStaticMarkup(createElement(CanvasPicker, { ...props, compact }));
  expect(button(picker(false), 'data-canvas-create')).toContain('New canvas');
  expect(button(picker(true), 'data-canvas-picker')).toContain('Marketing 1');
  expect(button(picker(true), 'data-canvas-create')).toBeUndefined();
});

test('canvas choices indicate the selection, live session counts and unavailable projects', () => {
  const html = menu({ mode: 'list', text: '' });
  expect(button(html, 'data-canvas-choice="m"')).toContain('aria-current="true"');
  expect(button(html, 'data-canvas-choice="r"')).toContain('disabled');
  expect(html).toContain('1 live terminal session');
  expect(html).toContain('5 live terminal sessions');
  for (const action of ['rename', 'delete']) {
    expect(button(html, `data-canvas-${action}="m"`)).toBeDefined();
    expect(button(html, `data-canvas-${action}="p"`)).toBeUndefined();
    expect(button(html, `data-canvas-${action}="all"`)).toBeUndefined();
  }
});

test('search matches words across canvas and project names without changing the selection', () => {
  const html = menu({ mode: 'list', text: '  Founder  REV ' });
  expect(html).toContain('data-canvas-choice="r"');
  expect(html).not.toContain('data-canvas-choice="m"');
  expect(html).not.toContain('data-canvas-choice="p"');
});

test('matching project names are distinguishable by their workspace subtitle', () => {
  const html = menu({ mode: 'list', text: 'Partnerships' });
  expect(button(html, 'data-canvas-choice="p2"')).toContain('FounderOS · Partnerships');
  expect(html).toContain('>Partnerships</span>');
  expect(html).not.toContain('data-canvas-choice="p"');
});

test('creation rejects empty, overlong and duplicate names in the selected scope only', () => {
  const save = (text: string, current = 'p') => button(menu({ mode: 'create', text }, current), 'data-canvas-save');
  for (const name of [' ', 'a'.repeat(65), '  MARKETING 1  ', 'FounderOS']) expect(save(name)).toContain('disabled');
  for (const name of ['a'.repeat(64), 'Marketing 2', 'Review']) expect(save(name)).not.toContain('disabled');
  expect(save('Marketing 1', 'all')).not.toContain('disabled');
});

test('rename checks the target project and allows case changes even from a different scope', () => {
  const rename = (text: string) => button(menu({ mode: 'rename', id: 'm', text }, 'all'), 'data-canvas-save');
  expect(rename('marketing 1')).not.toContain('disabled');
  expect(rename(' founderOS ')).toContain('disabled');
});

test('deletion names the custom canvas, confirms session safety and offers no action for a missing target', () => {
  const remove = (id: string) => menu({ mode: 'delete', id, text: '' }, 'all');
  expect(remove('m')).toMatch(/Marketing 1.*sessions keep running/i);
  expect(remove('m')).toContain('data-canvas-confirm-delete');
  expect(remove('missing')).not.toContain('data-canvas-confirm-delete');
});
