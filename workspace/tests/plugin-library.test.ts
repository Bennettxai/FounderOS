import { expect, test } from 'vitest';
import type { BuildPlugin } from '../src/shared/build-plugins';
import { connections, ownServerUrl, pluginCommand, matchingPlugins } from '../src/renderer/build/plugin-library';

const example: BuildPlugin = {
  id: 'frontend-design@claude-plugins-official', agent: 'claude', name: 'frontend-design',
  description: 'Design interfaces', installed: false,
};

test('Doop has the public HTTP endpoint for each agent and clear user scope', () => {
  expect(pluginCommand('claude', 'doop')).toBe('claude mcp add --scope user --transport http doop https://doop.design/mcp');
  expect(pluginCommand('codex', 'doop')).toBe('codex mcp add doop --url https://doop.design/mcp');
  for (const [id, { url }] of Object.entries(connections)) {
    if (url) expect(pluginCommand('claude', id)).toMatch(/^claude mcp add --scope user --transport http [a-z]+ https:\/\/[a-z./]+$/);
  }
});

test('a self-hosted server has a command only for a safe address of its own', () => {
  const url = 'https://brewser.example.com/mcp';
  for (const typed of ['https://brewser.example.com', ' https://Brewser.example.com/take-over?x=1 ', url]) {
    expect(ownServerUrl(typed)).toBe(url);
  }
  expect(ownServerUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/mcp');
  expect(pluginCommand('claude', 'brewser', url)).toBe('claude mcp add --scope user --transport http brewser ' + url);
  expect(pluginCommand('codex', 'brewser', url)).toBe('codex mcp add brewser --url ' + url);
  for (const bad of ['', 'brewser.example.com', 'http://brewser.example.com', 'http://localhost.example.com',
    'https://me:key@example.com', 'https://$(id).example.com', 'https://a;id', 'https://a&id', 'https://`id`', 'file:///etc/hosts']) {
    expect(pluginCommand('claude', 'brewser', bad)).toBeNull();
  }
  expect(pluginCommand('codex', 'doop', 'https://other.example.com')).toBe('codex mcp add doop --url https://doop.design/mcp');
});

test('use only qualified CLI-safe plugin names and static MCP endpoints', () => {
  expect(pluginCommand('claude', example.id)).toBe('claude plugin install ' + example.id);
  expect(pluginCommand('codex', example.id)).toBe('codex plugin add ' + example.id);
  for (const bad of ['--help@source', 'p@m;bad', 'p@bad\nrun', 'toString', 'slack https://example.test', 'p@$(bad)']) {
    expect(pluginCommand('codex', bad)).toBeNull();
  }
});

test('filter by current agent, installed state, name, source and description before paging', () => {
  const installed: BuildPlugin = { ...example, installed: true, enabled: false, agent: 'codex' };
  const items = [example, installed];
  expect(matchingPlugins(items, 'codex', '  Design OFFICIAL  interfaces', true)).toEqual([installed]);
  expect(matchingPlugins(items, 'claude', 'frontend design', false)).toEqual([example]);
  expect(matchingPlugins(items, 'claude', '', true)).toEqual([]);
  expect(matchingPlugins(items, 'codex', 'github', false)).toEqual([]);
});
