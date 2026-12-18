import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createParadevUsage } from '../src/main/paradev-usage';

test('reads only validated PID and workspace pairs from the trusted local host', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hardware-workspaces-')));
  try {
    const info = { healthy: true, running: true, endpoint: 'http://127.0.0.1:53002', pid: 44,
      organizationId: '10000000-1111-4000-8000-0123456789ab' };
    const dir = join(home, '.paradev/host', info.organizationId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...info, authToken: 'test-only' }), { mode: 0o600 });
    const get = vi.fn(async () => Response.json({ sessions: [
      { pid: 9, workspaceId: 'abc', terminalId: 'z', title: 'not for the renderer' },
      { pid: -9, workspaceId: 'def' }, { pid: 11, workspaceId: '/bad' }, null,
    ] }));
    const api = createParadevUsage(home, async () => ({
      code: 0, stdout: Buffer.from(JSON.stringify(info)), timedOut: false, overflow: false, error: null, stderr: '',
    }), get);
    expect(await api.sessions()).toEqual([{ pid: 9, workspaceId: 'abc' }]);
    expect(get).toHaveBeenCalledWith(info.endpoint + '/terminal/resource-sessions', expect.objectContaining({ method: 'GET', redirect: 'error' }));
    writeFileSync(join(dir, 'manifest.json'), '{}');
    expect(await api.sessions()).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
