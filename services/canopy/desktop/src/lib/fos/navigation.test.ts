// FounderOS patch (a), W13-22: goto and friends follow paths.base.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const kit = vi.hoisted(() => ({
  goto: vi.fn(async () => {}),
  preloadData: vi.fn(async () => ({ type: 'loaded', status: 200, data: {} })),
  preloadCode: vi.fn(async () => {}),
  pushState: vi.fn(),
  replaceState: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock('$app/navigation', () => kit);

import {
  goto,
  invalidate,
  preloadCode,
  preloadData,
  pushState,
  replaceState,
} from './navigation.js';

describe('base-aware navigation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('prefixes root-absolute paths', async () => {
    await goto('/sessions/abc');
    expect(kit.goto).toHaveBeenCalledWith('/canopy/sessions/abc', undefined);
    await goto('/canopy/workspaces');
    expect(kit.goto).toHaveBeenLastCalledWith('/canopy/workspaces', undefined);
    await preloadData('/runtimes');
    expect(kit.preloadData).toHaveBeenCalledWith('/canopy/runtimes');
    await preloadCode('/a');
    expect(kit.preloadCode).toHaveBeenCalledWith('/canopy/a');
    pushState('/x', {});
    replaceState('', {});
    expect(kit.pushState).toHaveBeenCalledWith('/canopy/x', {});
    expect(kit.replaceState).toHaveBeenCalledWith('', {});
  });

  it('passes URL objects and the rest of the module through', async () => {
    const u = new URL('http://127.0.0.1/canopy/sessions');
    await goto(u);
    expect(kit.goto).toHaveBeenCalledWith(u, undefined);
    expect(invalidate).toBe(kit.invalidate);
  });
});
