import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { listBuildPlugins } from '../src/main/build-plugins';
import { BuildPluginIdSchema, BuildPluginListSchema } from '../src/shared/build-plugins';

let home: string;
let roots: { codex: string; claude: string };
beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'build-plugins-'));
  roots = { codex: path.join(home, '.codex'), claude: path.join(home, '.claude') };
});
afterEach(() => rm(home, { recursive: true, force: true }));

async function put(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}
const plugin = { name: 'review', source: './plugins/review', description: 'Review code.' };
const market = { name: 'team', plugins: [plugin, { name: 'test', source: { source: 'url', url: 'https://example.com/org/test.git' } }] };

test('each agent gets its own list when a marketplace publishes two manifests', async () => {
  for (const base of [roots.claude + '/plugins/marketplaces/team', roots.codex + '/.tmp/marketplaces/team']) {
    await put(base + '/.claude-plugin/marketplace.json', { name: 'team', plugins: [{ ...plugin, name: 'claude-only' }] });
    await put(base + '/.agents/plugins/marketplace.json', { name: 'team', plugins: [{ ...plugin, name: 'codex-only' }] });
  }
  expect((await listBuildPlugins(roots)).plugins.map(p => [p.agent, p.name]))
    .toEqual([['claude', 'claude-only'], ['codex', 'codex-only']]);
});

test('only bounded qualified IDs and display data cross IPC', () => {
  expect(BuildPluginIdSchema.parse('frontend-design@claude-plugins-official')).toBe('frontend-design@claude-plugins-official');
  for (const value of ['unqualified', 'x@a@b', '--all@team', 'x@../bad', 'x@-a', 'x@ghp_private', 'demo@team&&run', 'x@team\n']) {
    expect(BuildPluginIdSchema.safeParse(value).success).toBe(false);
  }
  const item = { name: 'demo', id: 'demo@team', agent: 'claude', installed: true, description: '' };
  for (const extra of [{ installPath: 'private' }, { description: 'secret=private' }, { name: 'mismatch' }, { description: 'a'.repeat(161) }]) {
    expect(BuildPluginListSchema.safeParse({ plugins: [{ ...item, ...extra }], unavailable: [] }).success).toBe(false);
  }
});

test('Claude joins marketplace metadata to installed IDs without exposing install paths or settings', async () => {
  await put(roots.claude + '/plugins/installed_plugins.json', { version: 2, plugins: {
    'review@team': [{ scope: 'user', installPath: '/private/location' }], 'bad;cat@team': [{}], 'nothing@team': [],
  } });
  await put(roots.claude + '/settings.json', { env: { SECRET: 'private' }, enabledPlugins: { 'review@team': false } });
  await put(roots.claude + '/plugins/marketplaces/team/.claude-plugin/marketplace.json', market);
  expect(await listBuildPlugins(roots)).toEqual({ unavailable: ['codex'], plugins: [
    { agent: 'claude', id: 'review@team', name: 'review', description: 'Review code.', installed: true, enabled: false },
    { agent: 'claude', id: 'test@team', name: 'test', description: '', installed: false },
  ] });
});

test('Codex uses configured installs, native and compatible manifests, and managed remote installs', async () => {
  await put(roots.codex + '/config.toml', '[plugins."review@team"]\nenabled = true\n[plugins."tools@team"]\nenabled = false\n[mcp_servers.private]\nenabled = true\n');
  await put(roots.codex + '/.tmp/marketplaces/team/.claude-plugin/marketplace.json', market);
  await put(roots.codex + '/.tmp/plugins/.agents/plugins/marketplace.json', {
    name: 'openai-curated', plugins: [{ name: 'mail', source: { source: 'local', path: './plugins/mail' } }],
  });
  await put(roots.codex + '/plugins/cache/openai-curated-remote/chat/1.0/.codex-plugin/plugin.json', {
    name: 'chat', interface: { shortDescription: 'Start a chat.' }, hooks: { secret: 'private' },
  });
  await put(roots.codex + '/plugins/cache/team/tools/1.9/.codex-plugin/plugin.json', { name: 'tools', description: 'Old tools.' });
  await put(roots.codex + '/plugins/cache/team/tools/1.10/.codex-plugin/plugin.json', { name: 'tools', description: 'Use tools.' });
  await put(roots.codex + '/plugins/cache/team/removed/1.0/.codex-plugin/plugin.json', { name: 'removed' });
  await put(roots.codex + '/.tmp/plugins/plugins/mail/.codex-plugin/plugin.json', { name: 'mail', description: 'Read mail.' });
  const result = await listBuildPlugins(roots);
  expect(result.unavailable).toEqual(['claude']);
  expect(result.plugins).toHaveLength(5);
  expect(result.plugins).toEqual(expect.arrayContaining([
    expect.objectContaining({ agent: 'codex', id: 'review@team', description: 'Review code.', installed: true, enabled: true }),
    expect.objectContaining({ id: 'tools@team', installed: true, enabled: false, description: 'Use tools.' }),
    expect.objectContaining({ id: 'chat@openai-curated-remote', description: 'Start a chat.', installed: true }),
    expect.objectContaining({ id: 'mail@openai-curated', installed: false, description: 'Read mail.' }),
  ]));
  expect(JSON.stringify(result)).not.toContain('private');
});

test('marketplace roots can host a single plugin, and indirection cannot escape the configured cache', async () => {
  await put(roots.claude + '/plugins/marketplaces/solo/.claude-plugin/marketplace.json', {
    name: 'solo', plugins: [{ name: 'solo', source: '.', description: 'Solo plugin.' }],
  });
  await put(roots.codex + '/config.toml', '[plugins."tools@team"]\nenabled = true\n');
  await put(roots.codex + '/plugins/cache/team/tools/1.0/.codex-plugin/plugin.json', { name: 'fake', description: 'Private' });
  const result = await listBuildPlugins(roots);
  expect(result.plugins.map(x => [x.id, x.description])).toEqual([['tools@team', ''], ['solo@solo', 'Solo plugin.']]);
});

test('malicious IDs, untrusted sources, blocked plugins and sensitive descriptions never reach the renderer', async () => {
  await put(roots.claude + '/plugins/blocklist.json', { plugins: [{ plugin: 'blocked@team' }] });
  await put(roots.claude + '/plugins/marketplaces/team/.claude-plugin/marketplace.json', {
    name: 'team', plugins: [
      ...['--flag', 'plug@other', 'ghp_private', 'blocked', 'p;echo', 'a/b', 'a\nb', 'X'.repeat(512)].map(name => ({ ...plugin, name })),
      ...['../outside', '/etc', { source: 'command' }, { source: 'url', url: 'file:///tmp' }].map(source => ({ ...plugin, name: 'unsafe', source })),
      { ...plugin, name: 'credentials', description: 'token=private' }, { ...plugin, name: 'control', description: 'private\u202e' },
      { ...plugin, name: 'label', description: 'private@work.test' }, { ...plugin, name: 'link', description: 'https://private' },
    ],
  });
  await put(roots.claude + '/plugins/marketplaces/other/.claude-plugin/marketplace.json', { ...market, name: 'spoofed' });
  const { plugins } = await listBuildPlugins(roots);
  expect(plugins.map(p => p.id).sort()).toEqual(['control@team', 'credentials@team', 'label@team', 'link@team']);
  expect(plugins.every(p => p.description === '')).toBe(true);
});

test('discovery is isolated by agent and ignores malformed, oversized and linked manifests', async () => {
  expect(await listBuildPlugins(roots)).toEqual({ plugins: [], unavailable: ['codex', 'claude'] });
  await put(roots.codex + '/.tmp/marketplaces/team/.claude-plugin/marketplace.json', '{');
  await put(roots.codex + '/.tmp/marketplaces/big/.claude-plugin/marketplace.json', { ...market, name: 'big', extra: 'x'.repeat(2 ** 20) });
  await put(home + '/linked/.claude-plugin/marketplace.json', { ...market, name: 'linked' });
  await symlink(home + '/linked', roots.codex + '/.tmp/marketplaces/linked');
  await put(roots.claude + '/plugins/marketplaces/team/.claude-plugin/marketplace.json', market);
  const result = await listBuildPlugins(roots);
  expect(result.unavailable).toEqual(['codex']);
  expect(result.plugins.map(p => p.id)).toEqual(['review@team', 'test@team']);
});
