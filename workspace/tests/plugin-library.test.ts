import { expect, test } from 'vitest';
import type { BuildPlugin } from '../src/shared/build-plugins';
import { connections, pluginCommand, matchingPlugins } from '../src/renderer/build/plugin-library';

const example: BuildPlugin = {
  id: 'frontend-design@claude-plugins-official', agent: 'claude', name: 'frontend-design',
  description: 'Design interfaces', installed: false,
};

test('Doop has the public HTTP endpoint for each agent and clear user scope', () => {
  expect(pluginCommand('claude', 'doop')).toBe('claude mcp add --scope user --transport http doop https://doop.design/mcp');
  expect(pluginCommand('codex', 'doop')).toBe('codex mcp add doop --url https://doop.design/mcp');
  for (const id of Object.keys(connections)) {
    expect(pluginCommand('claude', id)).toMatch(/^claude mcp add --scope user --transport http [a-z]+ https:\/\/[a-z./]+$/);
  }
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
