import { afterEach, describe, expect, test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Agent files on /agents (Needs You, Deliverables) come from the
 * `<workspace>/deliverables/` folders under AGENT_WORKSPACES_DIR. Unset means
 * this machine holds no agent workspaces: an honest empty list, and no file
 * key resolves to a path.
 */

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function load(dir: string) {
  vi.resetModules();
  vi.stubEnv('AGENT_WORKSPACES_DIR', dir);
  return import('@/founderos/lib/board-deliverables');
}

describe('the agent workspaces folder', () => {
  test('is read from AGENT_WORKSPACES_DIR, trimmed; unset or blank means none', async () => {
    expect((await load('  /srv/agents/workspaces  ')).WORKSPACES_DIR).toBe('/srv/agents/workspaces');
    expect((await load('')).WORKSPACES_DIR).toBeNull();
    expect((await load('   ')).WORKSPACES_DIR).toBeNull();
  });

  test('none configured: an honest empty list, and no file key resolves', async () => {
    const { listDeliverables, resolveDeliverable } = await load('');
    expect(listDeliverables()).toEqual([]);
    expect(listDeliverables(null)).toEqual([]);
    expect(resolveDeliverable('ws1/brief.md')).toBeNull();
    expect(resolveDeliverable('ws1/brief.md', null)).toBeNull();
  });

  test('configured: lists each workspace deliverables file and resolves only inside the folder', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'agent-workspaces-'));
    try {
      mkdirSync(path.join(root, 'ws1', 'deliverables'), { recursive: true });
      writeFileSync(path.join(root, 'ws1', 'deliverables', 'brief.md'), '# Launch brief\n\nWhat ships on Friday.\n');
      const { listDeliverables, resolveDeliverable } = await load(root);
      expect(listDeliverables().map((d) => [d.id, d.title])).toEqual([['ws1/brief.md', 'Launch brief']]);
      expect(resolveDeliverable('ws1/brief.md')).toBe(path.join(root, 'ws1', 'deliverables', 'brief.md'));
      expect(resolveDeliverable('ws1/../brief.md')).toBeNull();
      expect(resolveDeliverable('../ws1/brief.md')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
