// T-15: the ported panes core. Upstream's utils cases are in utils.test.ts;
// these cover the FounderOS reducer and its limits.

import { describe, expect, it } from 'vitest';
import {
  addTab,
  closePane,
  closeTab,
  cyclePane,
  emptyWorkspace,
  LIMITS,
  LayoutLimitError,
  mergeTab,
  renameTab,
  reorderTab,
  resizeSplit,
  sessionIds,
  splitPane,
  validateWorkspace,
} from './layout';
import { getPaneIdsInLayout } from './utils';

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';

describe('split, close, ratio, merge', () => {
  it('splits right and down, and closes back to one pane', () => {
    let s = addTab(emptyWorkspace(), { sessionId: S1, tabId: 't1', paneId: 'a' });
    s = splitPane(s, { tabId: 't1', paneId: 'a', position: 'right', sessionId: S2, newPaneId: 'b' });
    expect(s.tabs[0]!.layout).toEqual({ type: 'split', direction: 'horizontal', first: { type: 'pane', paneId: 'a' }, second: { type: 'pane', paneId: 'b' } });
    expect(s.tabs[0]!.activePaneId).toBe('b');
    s = splitPane(s, { tabId: 't1', paneId: 'b', position: 'bottom', sessionId: S3, newPaneId: 'c' });
    expect(getPaneIdsInLayout(s.tabs[0]!.layout)).toEqual(['a', 'b', 'c']);
    expect(sessionIds(s).sort()).toEqual([S1, S2, S3]);
    s = closePane(s, { tabId: 't1', paneId: 'b' });
    expect(getPaneIdsInLayout(s.tabs[0]!.layout)).toEqual(['a', 'c']);
    expect(s.tabs[0]!.activePaneId).toBe('c');
    s = closePane(s, { tabId: 't1', paneId: 'c' });
    expect(s.tabs[0]!.layout).toEqual({ type: 'pane', paneId: 'a' });
    // The last pane closes the tab.
    s = closePane(s, { tabId: 't1', paneId: 'a' });
    expect(s.tabs).toEqual([]);
    expect(s.activeTabId).toBeNull();
  });

  it('resizes a split, clamped to 10..90', () => {
    let s = addTab(emptyWorkspace(), { sessionId: S1, tabId: 't', paneId: 'a' });
    s = splitPane(s, { tabId: 't', paneId: 'a', position: 'right', sessionId: S2, newPaneId: 'b' });
    s = resizeSplit(s, { tabId: 't', path: [], percentage: 30 });
    expect((s.tabs[0]!.layout as { splitPercentage?: number }).splitPercentage).toBe(30);
    s = resizeSplit(s, { tabId: 't', path: [], percentage: 2 });
    expect((s.tabs[0]!.layout as { splitPercentage?: number }).splitPercentage).toBe(10);
    s = resizeSplit(s, { tabId: 't', path: [], percentage: Number.NaN });
    expect((s.tabs[0]!.layout as { splitPercentage?: number }).splitPercentage).toBe(50);
  });

  it('merges a tab beside a pane of another', () => {
    let s = addTab(emptyWorkspace(), { sessionId: S1, tabId: 't1', paneId: 'a' });
    s = addTab(s, { sessionId: S2, tabId: 't2', paneId: 'b' });
    s = mergeTab(s, { fromTabId: 't2', intoTabId: 't1', paneId: 'a', position: 'left' });
    expect(s.tabs.map((t) => t.id)).toEqual(['t1']);
    expect(getPaneIdsInLayout(s.tabs[0]!.layout)).toEqual(['b', 'a']);
    expect(s.activeTabId).toBe('t1');
  });

  it('renames, reorders and cycles', () => {
    let s = addTab(emptyWorkspace(), { sessionId: S1, tabId: 't1', paneId: 'a' });
    s = addTab(s, { sessionId: S2, tabId: 't2', paneId: 'b' });
    s = addTab(s, { sessionId: S3, tabId: 't3', paneId: 'c' });
    s = renameTab(s, 't2', '  build   watcher  ');
    expect(s.tabs[1]!.titleOverride).toBe('build watcher');
    s = reorderTab(s, 't3', 0);
    expect(s.tabs.map((t) => t.id)).toEqual(['t3', 't1', 't2']);
    s = splitPane(s, { tabId: 't1', paneId: 'a', position: 'right', sessionId: null, newPaneId: 'd' });
    s = cyclePane(s, 't1', 1);
    expect(s.tabs.find((t) => t.id === 't1')!.activePaneId).toBe('a');
    s = closeTab(s, 't1');
    expect(s.tabs.map((t) => t.id)).toEqual(['t3', 't2']);
  });
});

describe('limits', () => {
  it('16 panes a tab', () => {
    let s = addTab(emptyWorkspace(), { sessionId: null, tabId: 't', paneId: 'p0' });
    for (let i = 1; i < LIMITS.panesPerTab; i++) s = splitPane(s, { tabId: 't', paneId: `p${i - 1}`, position: 'right', sessionId: null, newPaneId: `p${i}` });
    expect(Object.keys(s.tabs[0]!.panes)).toHaveLength(16);
    expect(() => splitPane(s, { tabId: 't', paneId: 'p0', position: 'bottom', sessionId: null })).toThrow(LayoutLimitError);
    let m = addTab(s, { sessionId: null, tabId: 'u', paneId: 'q' });
    expect(() => (m = mergeTab(m, { fromTabId: 'u', intoTabId: 't', paneId: 'p0', position: 'left' }))).toThrow(LayoutLimitError);
  });

  it('32 tabs a workspace', () => {
    let s = emptyWorkspace();
    for (let i = 0; i < LIMITS.tabs; i++) s = addTab(s, { sessionId: null });
    expect(() => addTab(s, { sessionId: null })).toThrow(LayoutLimitError);
  });

  it('a stored state is checked: v1, terminal panes, session ids only, 64 KB', () => {
    const s = addTab(emptyWorkspace(), { sessionId: S1, tabId: 't', paneId: 'a' });
    expect(validateWorkspace(s).ok).toBe(true);
    const withPath = JSON.parse(JSON.stringify(s));
    withPath.tabs[0].panes.a.data.cwd = '/Users/x/code';
    expect(validateWorkspace(withPath)).toEqual({ ok: false, reason: 'a pane holds a session id only' });
    const chat = JSON.parse(JSON.stringify(s));
    chat.tabs[0].panes.a.kind = 'chat';
    expect(validateWorkspace(chat).ok).toBe(false);
    const big = JSON.parse(JSON.stringify(s));
    big.tabs[0].titleOverride = 'x'.repeat(70_000);
    expect(validateWorkspace(big)).toEqual({ ok: false, reason: 'over 64 KB' });
    const dangling = JSON.parse(JSON.stringify(s));
    dangling.tabs[0].layout = { type: 'pane', paneId: 'zzz' };
    expect(validateWorkspace(dangling).ok).toBe(false);
  });
});
