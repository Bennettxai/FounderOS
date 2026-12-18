import { describe, expect, test } from 'vitest';
import { appDestination, initialTab, parseLayer, pressTab } from '../src/renderer/shell/nav';
import { TAB_IDS } from '../src/shared/channels';

describe('the main sidebar', () => {
  test('Agents, Memory and Computers have no secondary list and preserve the canvas preference', () => {
    expect(TAB_IDS).toEqual(['build', 'terminal', 'apps', 'agents', 'memory', 'computers']);
    for (const tab of ['agents', 'memory', 'computers'] as const) {
      const opened = pressTab({ tab: 'build', layer: false }, tab);
      expect(opened).toEqual({ tab, layer: false });
      expect(pressTab(opened, tab)).toEqual(opened);
    }
  });

  test('the agent-memory launch link opens Memory while live machines and normal launches keep their screens', () => {
    expect(initialTab('#agent-memory')).toBe('memory');
    expect(initialTab('#live-machines')).toBe('computers');
    expect(initialTab('')).toBe('build');
  });

  test('legacy agent and settings links open the right Agents section without taking over Apps', () => {
    for (const page of ['/agents', '/skills', '/org']) expect(appDestination(page)).toEqual({ tab: 'agents', page });
  });

  test('the brain route opens Memory, preserving the exact-route check for app commands', () => {
    expect(appDestination('/brain')).toEqual({ tab: 'memory' });
    expect(appDestination('/finances')).toEqual({ tab: 'apps' });
    expect(appDestination('/integrations')).toEqual({ tab: 'apps' });
    expect(appDestination('/brain/subpage')).toBeNull();
    expect(appDestination('/skills/unregistered')).toBeNull();
    expect(appDestination('https://other.test/brain')).toBeNull();
  });

  test('pressing another screen opens it with its second layer showing', () => {
    expect(pressTab({ tab: 'build', layer: true }, 'apps')).toEqual({ tab: 'apps', layer: true });
    expect(pressTab({ tab: 'build', layer: false }, 'terminal')).toEqual({ tab: 'terminal', layer: true });
  });

  test('pressing the open screen folds its layer away, and again brings it back', () => {
    const folded = pressTab({ tab: 'apps', layer: true }, 'apps');
    expect(folded).toEqual({ tab: 'apps', layer: false });
    expect(pressTab(folded, 'apps')).toEqual({ tab: 'apps', layer: true });
  });

  test('the layer shows unless it was folded last time', () => {
    expect(parseLayer('0')).toBe(false);
    expect(parseLayer('1')).toBe(true);
    expect(parseLayer(null)).toBe(true);
    expect(parseLayer('nonsense')).toBe(true);
  });
});
