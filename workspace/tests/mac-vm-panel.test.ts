import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { MacVMPanel, MacVMForm, macRequest, observeMacHost } from '../src/renderer/machines/MacVMPanel';
import { macLimits, MIN_MAC_DISK, type MacHostResult } from '../src/shared/mac-vms';

const machine = { placed: ['a'], allowed: (key: string) => key === 'a', full: true, vmNames: { b: 'My Editor' } };
vi.mock('../src/renderer/machines/Machines', () => ({ useMachines: () => machine }));
const macHost = vi.hoisted(() => vi.fn<() => Promise<MacHostResult>>());
vi.mock('../src/renderer/api', () => ({ founderos: { machines: { macHost } } }));

const info = {
  ok: true, host: 'local', ramGiB: 32, cpus: 12, usedGiB: 6, usedCpus: 2, freeDiskGiB: 140,
  version: '26.5', installed: true, busy: false,
  vms: [
    { key: 'a', name: 'studio', state: 'running', ramGiB: 6, cpus: 2 },
    { key: 'b', name: 'editor', state: 'stopped', ramGiB: 4, cpus: 2 },
  ],
} satisfies Extract<MacHostResult, { ok: true }>;
const draft = { name: 'ios-tests', ramGiB: 8, cpus: 4 };
const form = (options: Partial<Parameters<typeof MacVMForm>[0]> = {}) => renderToStaticMarkup(
  createElement(MacVMForm, { info, draft, onDraft: vi.fn(), submit: vi.fn(), pending: null, reading: false, ...options }));
const button = (html: string, attribute: string) => html.match(new RegExp('<button [^>]*' + attribute + '[^>]*>'))?.[0] ?? '';

test('starts on This Mac, offers Mac mini and never presents unverified host data', () => {
  const first = renderToStaticMarkup(createElement(MacVMPanel));
  expect(first).toMatch(/data-mac-host="local"[^>]*aria-pressed="true"/);
  expect(first).toContain('This Mac');
  expect(first).toContain('Mac mini');
  expect(first).toContain('data-mac-refresh');
  expect(first).not.toMatch(/data-mac-submit|data-mac-install|data-mac-ram|MIOSA/);
});

test('opening resource editing for a Mac mini guest selects that host before showing any sliders', () => {
  const html = renderToStaticMarkup(createElement(MacVMPanel, { initialHost: 'mini', resizeKey: 'b' }));
  expect(html).toMatch(/data-mac-host="mini"[^>]*aria-pressed="true"/);
  expect(html).not.toContain('data-mac-submit');
});

test('switching hosts drops stale reads and rejects mismatched results', async () => {
  const report = vi.fn();
  macHost.mockResolvedValue(info);
  observeMacHost('local', report)();
  await Promise.resolve();
  expect(report).not.toHaveBeenCalled();
  const close = observeMacHost('mini', report);
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(expect.objectContaining({ ok: false })));
  close();
});

test('host read failures suppress private diagnostics and permit a fresh read', async () => {
  const report = vi.fn();
  macHost.mockReset().mockRejectedValueOnce(Error('private CLI output')).mockResolvedValue(info);
  const close = observeMacHost('local', report);
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(expect.objectContaining({ ok: false })));
  expect(JSON.stringify(report.mock.calls)).not.toContain('private CLI output');
  close();
  const retry = observeMacHost('local', report);
  await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith(info));
  retry();
});

test('a busy host refreshes without overlapping and stops on completion or close', async () => {
  vi.useFakeTimers();
  try {
    const report = vi.fn();
    const busy = { ...info, busy: true };
    macHost.mockReset().mockResolvedValueOnce(busy).mockResolvedValue(info);
    const close = observeMacHost('local', report);
    await vi.advanceTimersByTimeAsync(30000);
    expect(report.mock.calls).toEqual([[busy], [info]]);
    close();
    macHost.mockResolvedValue(busy);
    const stop = observeMacHost('local', report);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(30000);
    expect(report).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

test('maps the two integer sliders and accounts for host, running guest and proposed memory separately', () => {
  const html = form();
  for (const value of ['data-mac-name', 'data-mac-ram', 'data-mac-cpus', '32 GiB', '140 GiB', 'macOS 26.5',
    '6 GiB', '8 GiB', '18 GiB', '19.8 GB', '64 GiB', 'Apple']) expect(html).toContain(value);
  expect(html.match(/step="1"/g)).toHaveLength(2);
  expect(html).toMatch(/data-mac-memory="guests"[^>]*18.75%/);
  expect(html).toMatch(/data-mac-memory="draft"[^>]*25%/);
  expect(html).toMatch(/data-mac-memory="host"[^>]*56.25%/);
  expect(button(html, 'data-mac-submit="create"')).not.toContain('disabled');
  expect(macRequest({ ...info, host: 'mini' }, draft)).toEqual({ action: 'create', host: 'mini', ...draft });
});

test('a storage shortfall shows the selected Mac’s disk space and keeps guest RAM separate', () => {
  const low = { ...info, freeDiskGiB: 29 };
  const message = macRequest(low, draft);
  expect(message).toMatch(/50 GiB of free disk space.*29 GiB.*21 GiB/);
  const html = form({ info: low });
  expect(html).toContain('29 GiB free on disk');
  expect(html).toContain('32 GiB total RAM');
  expect(html).toContain(String(message));
  expect(button(html, 'data-mac-submit')).toContain('disabled');
  expect(macRequest({ ...low, freeDiskGiB: 50 }, draft)).toMatchObject({ action: 'create', ramGiB: 8 });
});

test('host reserves include VMs in transition without promising all allocated cores are running', () => {
  const html = form({ info: { ...info, vms: [{ ...info.vms[0]!, state: 'starting' }] } });
  expect(html).toContain('Other VMs');
  expect(html).toContain('Host reserve');
  expect(html).toContain('8 GiB and 2 cores');
  expect(html).not.toMatch(/assigned to running|Running VMs/);
});

test('only explicitly selected, stopped and changed VMs can be resized even after host state refreshes', () => {
  const resize = { ...draft, key: 'b', name: 'editor' };
  const thin = { ...info, freeDiskGiB: 2 };
  expect(macRequest(thin, resize)).toEqual({ action: 'resize', key: 'b', host: 'local', ramGiB: 8, cpus: 4 });
  expect(macRequest(info, { ...resize, ramGiB: 4, cpus: 2 })).toEqual(expect.any(String));
  expect(macRequest(info, { ...resize, key: 'missing' })).toEqual(expect.any(String));
  expect(macRequest(info, { ...resize, key: 'a', name: 'studio' })).toEqual(expect.any(String));
  const html = form({ info: thin, draft: resize });
  expect(html).toContain('data-mac-cancel');
  expect(html).toContain('data-mac-submit="resize"');
  expect(html).not.toMatch(/data-mac-name|multi-GB|data-mac-submit="create"/);
});

test('invalid names, duplicate names, inadequate disk and out-of-range resource choices never enable creation', () => {
  const limits = macLimits(info);
  for (const change of [{ name: '' }, { name: 'ios tests' }, { name: 'editor' }, { ramGiB: 3 },
    { ramGiB: 4.5 }, { cpus: 1 }, { cpus: NaN }, { ramGiB: limits.maxGiB + 1 }, { cpus: limits.maxCpus + 1 }]) {
    expect(macRequest(info, { ...draft, ...change })).toEqual(expect.any(String));
  }
  for (const change of [{ busy: true }, { installed: false }, { freeDiskGiB: MIN_MAC_DISK - 1 }]) {
    expect(macRequest({ ...info, ...change }, draft)).toEqual(expect.any(String));
  }
  const tight = form({ info: { ...info, usedGiB: 31, usedCpus: 12 } });
  expect(button(tight, 'data-mac-submit')).toContain('disabled');
  expect(tight).not.toMatch(/NaN|Infinity|width:-|[-]\d+ GiB/);
  expect(tight).toMatch(/data-mac-memory="draft"[^>]*width:0%/);
  expect(tight).toContain('Insufficient RAM');
});

test('stale resource selections show a warning without silently altering the slider values', () => {
  const html = form({ info: { ...info, usedGiB: 20, usedCpus: 8 } });
  expect(html).toContain('Adjust resources');
  expect(html).toMatch(/data-mac-ram[^>]*max="8"[^>]*value="8"/);
  expect(html).toMatch(/data-mac-cpus[^>]*max="4"[^>]*value="4"/);
  expect(button(html, 'data-mac-submit')).toContain('disabled');
});

test('creation provides an explicit progress message during a long Apple image download', () => {
  const html = form({ pending: 'create' });
  expect(html).toMatch(/role="status"[^>]*>[^<]*several minutes/);
  expect(button(html, 'data-mac-submit')).toContain('disabled');
});

test('setup, refresh, and writes have explicit non-overlapping actions', () => {
  const setup = form({ info: { ...info, installed: false, vms: [] } });
  expect(setup).toContain('Homebrew');
  expect(setup).toContain('data-mac-install');
  expect(setup).not.toContain('data-mac-submit');
  for (const html of [form({ reading: true }), form({ pending: 'create' }), form({ info: { ...info, busy: true } })]) {
    expect(button(html, 'data-mac-submit')).toContain('disabled');
  }
});

test('keeps the full-canvas locate action, blocks new placements and offers resize only when stopped', () => {
  const html = form();
  expect(html).toContain('Canvas full');
  expect(button(html, 'data-mac-place="locate"')).not.toContain('disabled');
  expect(button(html, 'data-mac-place="add"')).toContain('disabled');
  expect(html.match(/data-mac-resize/g)).toHaveLength(1);
  expect(html).toMatch(/data-mac-vm="b".+data-mac-resize/);
  expect(html).not.toMatch(/data-machine-action|data-machine-console/);
});
test('Mac guests have editable display names even when running, while resizing uses the real stopped guest', () => {
  const html = form({ draft: { ...draft, key: 'b', name: 'editor' } });
  expect(html.match(/data-machine-edit="[^"]+"/g)).toEqual(['data-machine-edit="a"', 'data-machine-edit="b"']);
  expect(html).toContain('Resize My Editor');
  expect(html).toContain('aria-label="Add My Editor on the canvas"');
  expect(button(html, 'data-mac-submit="resize"')).not.toContain('disabled');
});
test('the selected Apple image shows the approximate initial download before committing storage', () => {
  expect(form()).toContain('19.8 GB');
  expect(form({info: {...info,version:'15.6.1'}})).toContain('16.8 GB');
  expect(form({info: {...info,version:'27.2'}})).not.toMatch(/19\.8 GB|16\.8 GB/);
  expect(form()).toContain('First login');
});

test('incomplete installs and missing images are actionable without hiding older guests', () => {
  const partial = { ...info, incomplete:['ios-tests'] };
  expect(form({info:partial})).toContain('Incomplete');
  expect(macRequest(partial,draft)).toMatch(/incomplete/i);
  expect(button(form({info:partial}), 'data-mac-submit')).toContain('disabled');
  const noImage = form({info:{...info,version:null}});
  expect(noImage).toContain('compatible macOS image');
  expect(noImage).toContain('data-mac-resize');
  expect(button(noImage,'data-mac-submit')).toContain('disabled');
});
