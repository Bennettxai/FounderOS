import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { BuildPluginDescriptionSchema, BuildPluginIdSchema, type BuildPlugin, type BuildPluginList } from '../shared/build-plugins';
import { usageLabel } from '../shared/usage-label';
import { readHead } from './files/read';
import { readJson } from './workspaces/paradev';

const metadata = z.object({
  name: z.string(), description: z.string().optional(),
  interface: z.object({ shortDescription: z.string().optional() }).nullish(),
});
const relative = z.string().regex(/^(?:\.\/)?[\w-]+(?:\/[\w.-]+)*$/).refine(s => !s.split('/').includes('..'));
const entry = metadata.extend({
  source: z.union([
    z.literal('.'), relative, z.object({ source: z.literal('local'), path: relative }),
    z.object({ source: z.enum(['url', 'git-subdir']), url: z.string().regex(/^https:\/\/[\w.-]+\/[\w./-]+$/), path: relative.optional() }),
    z.object({ source: z.literal('github'), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/) }),
  ]),
  policy: z.object({ installation: z.enum(['AVAILABLE', 'INSTALLED_BY_DEFAULT']).optional() }).optional(),
});
const marketplace = z.object({ name: z.string(), plugins: z.array(z.unknown()).max(2048) });
const claudeInstalls = z.object({ plugins: z.record(z.string(), z.array(z.unknown())) });
const claudeSettings = z.object({ enabledPlugins: z.record(z.string(), z.boolean()) });
const blocklist = z.object({ plugins: z.array(z.object({ plugin: z.string() })) });

// Never follow a link or a location read from a manifest or agent settings.
async function text(file: string, limit = 512 * 1024) {
  if (await fs.realpath(file).catch(() => '') !== file) return '';
  const read = await readHead(file, limit);
  return read.ok && read.size <= limit ? read.buf.toString() : '';
}

async function folders(dir: string, max = 16) {
  const result: string[] = [];
  if (await fs.realpath(dir).catch(() => '') !== dir) return result;
  let visited = 0;
  for await (const child of await fs.opendir(dir)) {
    if (child.isDirectory() && /^[a-z0-9][\w.-]{0,79}$/i.test(child.name)) result.push(child.name);
    if (++visited >= max) break;
  }
  return result;
}

async function discover(agent: BuildPlugin['agent'], dir: string) {
  const root = await fs.realpath(dir);
  const json = async (file: string) => readJson(await text(path.join(root, file)));
  const records = new Map<string, BuildPlugin>();
  const blocked = new Set<string>();
  function add(id: string, installed: boolean, enabled?: boolean, info?: z.infer<typeof metadata>) {
    if (blocked.has(id) || !BuildPluginIdSchema.safeParse(id).success) return;
    const previous = records.get(id);
    if (!previous && records.size >= 2048) return;
    const label = usageLabel(info?.interface?.shortDescription ?? info?.description ?? '', '');
    const description = BuildPluginDescriptionSchema.safeParse(label).success ? label : '';
    records.set(id, { agent, id, name: id.split('@')[0]!, description: description || previous?.description || '',
      installed: installed || !!previous?.installed, enabled: enabled ?? previous?.enabled });
  }

  async function describe(folder: string, id: string, installed: boolean) {
    const file = path.join(folder, '.' + agent + '-plugin/plugin.json');
    const info = metadata.safeParse(readJson(await text(file, 65536))).data;
    if (info?.name === id.split('@')[0]) add(id, installed, undefined, info);
  }

  async function catalog(folder: string, source: string) {
    let data = agent === 'codex' ? marketplace.safeParse(await json(folder + '/.agents/plugins/marketplace.json')).data : undefined;
    if (data?.name !== source) data = marketplace.safeParse(await json(folder + '/.claude-plugin/marketplace.json')).data;
    if (data?.name !== source) return;
    for (const raw of data.plugins) {
      const plugin = entry.safeParse(raw).data;
      if (!plugin) continue;
      const id = plugin.name + '@' + source;
      add(id, false, undefined, plugin);
      if (source === 'openai-curated' && records.has(id) && !plugin.description &&
          typeof plugin.source === 'object' && plugin.source.source === 'local' &&
          plugin.source.path === './plugins/' + plugin.name) {
        await describe(path.join(root, folder, 'plugins', plugin.name), id, false);
      }
    }
  }

  if (agent === 'claude') {
    const denied = blocklist.safeParse(await json('plugins/blocklist.json')).data;
    for (const row of denied?.plugins ?? []) blocked.add(row.plugin);
    const installed = claudeInstalls.safeParse(await json('plugins/installed_plugins.json')).data;
    const flags = claudeSettings.safeParse(await json('settings.json')).data?.enabledPlugins;
    for (const [id, installs] of Object.entries(installed?.plugins ?? {})) {
      if (installs.length) add(id, true, flags?.[id]);
    }
  } else {
    // Read only explicit plugin sections, never execute Codex or fetch the remote catalog.
    const config = await text(path.join(root, 'config.toml'));
    for (const section of config.split(/(?=^\[)/m)) {
      const id = section.match(/^\[plugins\."([^"\n]+)"\]\s*$/m)?.[1];
      const enabled = section.match(/^enabled\s*=\s*(true|false)\s*$/m)?.[1];
      if (id && enabled) add(id, true, enabled === 'true');
    }
  }
  const installed = [...records.keys()].slice(0, 128);
  if (agent === 'codex') {
    // Managed installs have a local manifest but no user config section.
    const names = await folders(path.join(root, 'plugins/cache/openai-curated-remote'), 128);
    for (const name of names) installed.push(name + '@openai-curated-remote');
    await catalog('.tmp/plugins', 'openai-curated');
  }
  const dirs = agent === 'claude' ? ['plugins/marketplaces'] : ['.tmp/marketplaces', '.tmp/bundled-marketplaces'];
  for (const dir of dirs) {
    for (const source of await folders(path.join(root, dir))) await catalog(dir + '/' + source, source);
  }
  for (const id of installed) {
    if (records.get(id)?.description || !BuildPluginIdSchema.safeParse(id).success) continue;
    const [name, market] = id.split('@');
    const folder = path.join(root, 'plugins/cache', market!, name!);
    const version = (await folders(folder)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
    if (version) await describe(path.join(folder, version), id, true);
  }
  return [...records.values()];
}

export async function listBuildPlugins(roots = {
  codex: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  claude: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
}): Promise<BuildPluginList> {
  const agents = ['codex', 'claude'] as const;
  const lists = await Promise.all(agents.map(agent => discover(agent, roots[agent]).catch(() => [])));
  const plugins = lists.flat().sort((a, b) => Number(b.installed) - Number(a.installed) || a.id.localeCompare(b.id));
  return { plugins, unavailable: agents.filter((_, i) => !lists[i]?.length) };
}
