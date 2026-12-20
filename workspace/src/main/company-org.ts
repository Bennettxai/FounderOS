import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { optimalLabel, OptimalPathSchema, type OptimalNode, type OptimalWorkspace } from '../shared/optimal-map';
import { AgentsResponseSchema, DepartmentsResponseSchema } from '../shared/org';
import { BACKEND_PATHS, getJson, type Fetcher } from './backend';
import { readHead } from './files/read';
import { WORKSPACE_ID_RE } from '../shared/ids';

function validRoster(rows: { id: string }[]) {
  return rows.length <= 512 && new Set(rows.map(row => row.id)).size === rows.length;
}
const departmentsSchema = DepartmentsResponseSchema.refine(r => validRoster(r.departments));
const agentsSchema = AgentsResponseSchema.refine(r => validRoster(r.agents) && r.agents.every(a => a.tools.length <= 64));
const toolsSchema = z.object({ tools: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })).refine(validRoster) });

async function text(file: string) {
  if (await fs.realpath(file).catch(() => '') !== file) return '';
  const read = await readHead(file, 64 * 1024);
  return read.ok && read.buf.length === read.size ? read.buf.toString().replace(/\r\n/g, '\n') : '';
}

// Only the marked records written by lib/brain-docs.ts, never contacts or arbitrary notes.
async function records(root: string, folder: string, kind: string) {
  const dir = path.join(root, folder);
  const docs = new Map<string, { name: string; body: string; path?: string }>();
  if (await fs.realpath(dir).catch(() => '') !== dir) return docs;
  const files = await fs.readdir(dir).catch(() => []);
  for (const file of files.filter(f => /^[a-z0-9][\w-]{0,95}\.md$/.test(f)).sort().slice(0, 512)) {
    const body = await text(path.join(dir, file));
    const meta = body.match(/^---\ntitle: (.+)\nkind: (\w+)\ngenerated: founderos\n---\n/);
    if (!meta || meta[2] !== kind) continue;
    const source = safe(file) ? OptimalPathSchema.safeParse(folder + '/' + file).data : undefined;
    docs.set(file.slice(0, -3), { name: meta[1]!.replace(/^"|"$/g, ''), body, path: source });
  }
  return docs;
}

function section(body: string, heading: string) {
  return body.split('\n## ' + heading + '\n')[1]?.split('\n## ')[0]?.trim() ?? '';
}

function references(body: string) {
  return [...body.matchAll(/^- \[\[([\w-]+)\]\]/gm)].map(m => m[1]!);
}

function safe(value: string) {
  if (/(?:\d[ .()+-]*){7}/.test(value)) return '';
  return optimalLabel(value.replace(/^Marketing\/Growth$/i, 'Marketing & Growth').replace(/^brain-store\/$/, 'brain-store'), '');
}

export async function fetchCompanyOrg(fetcher: Fetcher, baseUrl: string, home: string, repo: string):
  Promise<{ workspaces: OptimalWorkspace[]; warnings: string[] }> {
  const store = path.join(home, 'founderos-agent/brain-store');
  const company = async (file: string) => await text(path.join(home, 'FounderOS', file))
    || (repo && await text(path.join(repo, 'encoded-businesses', file)));
  const readOnly: Fetcher = (url, init) => {
    const options = { ...init, redirect: 'error', credentials: 'omit' } as const;
    return fetcher(url, options);
  };
  const get = (route: string) => getJson(readOnly, baseUrl + route, 5000).catch(() => null);
  const offersPath = 'FounderOS/OFFERS.md';
  const [departments, agents, tools, pillars, staff, bots, tasks, catalog, studio, product, primaryOffers] = await Promise.all([
    get(BACKEND_PATHS.departments).then(data => departmentsSchema.safeParse(data).data?.departments),
    get(BACKEND_PATHS.agents).then(data => agentsSchema.safeParse(data).data?.agents),
    get('/api/tools').then(data => toolsSchema.safeParse(data).data?.tools),
    records(store, 'org', 'pillar'), records(store, 'people', 'person'), records(store, 'agents', 'agent'),
    records(store, 'sops', 'sop'), records(store, 'tools', 'tool'),
    company('Studio/company.yaml'), company('FounderOS/company.yaml'), text(path.join(home, 'FounderOS', offersPath)),
  ]);
  const source = primaryOffers ? offersPath : 'encoded-businesses/' + offersPath;
  const offers = primaryOffers || (repo && await text(path.join(repo, source)));

  const warnings: string[] = [];
  if (!departments || !agents || !tools) warnings.push('Some live directory records are unavailable. Showing local records where available.');
  if (!staff.size || !pillars.size) warnings.push('The local staff directory is unavailable.');
  if (!studio || !product) warnings.push('Some company profiles are unavailable.');
  const nodes = new Map<string, OptimalNode>();
  const edges: OptimalWorkspace['edges'] = [];
  const add = (key: string, kind: OptimalNode['kind'], name: string, folder: string, path?: string) => {
    const title = safe(name);
    if (!title || nodes.has(key)) return;
    const id = createHash('sha256').update('organization:' + key).digest('hex');
    nodes.set(key, { id, title, kind, folder, path });
  };
  const link = (from: string, kind: typeof edges[number]['kind'], to: string) => {
    const source = nodes.get(from)?.id;
    const target = nodes.get(to)?.id;
    if (source && target && source !== target) edges.push({ source, target, kind });
  };

  const teams = new Map<string, string>();
  for (const d of departments ?? [...pillars].map(([key, doc]) => ({ id: key, name: doc.name, slug: key.slice(7) }))) {
    const key = 'pillar-' + (d.slug || d.id.replace(/^dept-/, ''));
    teams.set(d.id, key);
    add(key, 'team', d.name, 'Teams', pillars.get(key)?.path);
  }
  if (nodes.size) add('org', 'workspace', 'FounderOS', 'Organization');
  for (const key of teams.values()) link('org', 'pillar', key);

  // Generated files can outlive the worker. The pillar roster determines current membership.
  const roster = new Map<string, string>();
  const jobs = new Map<string, string>();
  for (const [key, doc] of pillars) {
    for (const id of references(section(doc.body, 'Roster'))) roster.set(id, key);
    for (const id of references(section(doc.body, 'SOPs'))) jobs.set(id, key);
  }
  const owners = new Map<string, string>();
  const retired = new Set<string>();
  for (const [key, doc] of tasks) {
    if (!jobs.has(key)) continue;
    const owner = section(doc.body, 'Owner').match(/^\[\[([\w-]+)\]\]/)?.[1];
    if (!owner) continue;
    if (/^Legacy:/.test(doc.name)) retired.add(owner);
    else owners.set(key, owner);
  }
  for (const id of owners.values()) retired.delete(id);

  const unused = new Set<string>();
  for (const t of tools ?? [...catalog].map(([id, doc]) => ({ id, name: doc.name }))) {
    const slug = t.id.replace(/^tool-/, '');
    add('tool:' + slug, 'tool', t.name, 'Tools', catalog.get(slug)?.path);
    unused.add('tool:' + slug);
  }
  const localWorkers = (docs: typeof staff, heading: string) => [...docs].filter(([id]) => roster.has(id)).map(([id, doc]) => ({
    id, name: doc.name, departmentId: roster.get(id)!, tools: references(section(doc.body, heading)).slice(0, 64),
    parentId: doc.body.match(/^- Reports to: \[\[([\w-]+)\]\]/m)?.[1],
  }));
  const workers = [
    ...localWorkers(staff, 'Works with').map(w => ({ ...w, human: true })),
    ...(agents ?? localWorkers(bots, 'Tools')).map(w => ({ ...w, human: false })),
  ].filter(w => !retired.has(w.id));
  for (const w of workers) {
    const doc = (w.human ? staff : bots).get(w.id);
    add('worker:' + w.id, w.human ? 'person' : 'agent', w.name, w.human ? 'People' : 'Agents', doc?.path);
    const worker = nodes.get('worker:' + w.id);
    if (worker && !w.human && WORKSPACE_ID_RE.test(w.id)) worker.agentId = w.id;
  }
  for (const w of workers) {
    const key = 'worker:' + w.id;
    if (!nodes.has(key)) continue;
    link(key, 'member', teams.get(w.departmentId ?? '') ?? roster.get(w.id) ?? '');
    if (w.parentId) link(key, 'reports', 'worker:' + w.parentId);
    for (const slug of new Set(w.tools)) {
      const tool = 'tool:' + slug;
      const doc = catalog.get(slug);
      if (/^[a-z][\w-]{0,63}$/.test(slug)) add(tool, 'tool', doc?.name ?? slug, 'Tools', doc?.path);
      link(key, 'uses', tool);
      unused.delete(tool);
    }
  }
  // Inventory records without a worker belong to the directory, with no inferred user.
  for (const tool of unused) link('org', 'contains', tool);
  for (const [key, owner] of owners) {
    if (!nodes.has('worker:' + owner)) continue;
    const doc = tasks.get(key)!;
    add(key, 'task', doc.name, 'SOPs', doc.path);
    link(jobs.get(key)!, 'sop', key);
    link(key, 'does', 'worker:' + owner);
  }

  // Read only the active named rows in the two encoded company profiles.
  const studioName = studio.match(/^name: "([^"\n]+)"/m)?.[1];
  if (studioName) add('studio', 'workspace', studioName, 'Companies');
  if (/^name: "FounderOS"/m.test(product) || offers) add('product', 'workspace', 'FounderOS', 'Companies');
  if (/^  - product_id: "founderos"/m.test(studio)) link('studio', 'contains', 'product');
  for (const w of workers) {
    if (w.name === 'FounderOS') link('product', 'shared_entity', 'worker:' + w.id);
  }
  for (const [, slug, name] of product.matchAll(/^  - \{partner_id: "([\w-]+)", name: "([^"\n(]+)/gm)) {
    add('partner:' + slug, 'workspace', name!, 'Partners');
    link('product', 'links', 'partner:' + slug);
  }
  function people(rows: string, organization: string) {
    for (const [, name] of rows.matchAll(/^ +- \{name: "([^"\n]+)"/gm)) {
      const key = 'person:' + name;
      add(key, 'person', name!, 'People');
      link(key, 'member', organization);
    }
  }
  people(product.match(/^    founders:.*(?:\n      - .*)+/m)?.[0] ?? '', 'product');
  people(studio.match(/^  partners:.*(?:\n    - .*)+/m)?.[0] ?? '', 'studio');
  const contractors = studio.match(/^  non_owners:.*(?:\n    - .*)+/m)?.[0] ?? '';
  people(contractors.split('\n').filter(s => s.includes('of: "FounderOS"')).join('\n'), 'product');

  function table(heading: string, column: string) {
    const rows = section('\n' + offers, heading).split('\n');
    const start = rows.findIndex(row => row.startsWith('| ' + column + ' |'));
    if (start < 0 || !rows[start + 1]?.startsWith('|---')) return [];
    const labels: string[] = [];
    for (const row of rows.slice(start + 2)) {
      if (!row.startsWith('|')) break;
      const title = row.split('|')[1]?.trim();
      if (title) labels.push(title);
    }
    return labels;
  }
  const ladder = table('The ladder', 'Offer');
  if (!ladder.length) warnings.push('The FounderOS offer directory is unavailable.');
  for (const name of ladder) {
    add('offer:' + name, 'offer', name, 'Offers', source);
    link('product', 'contains', 'offer:' + name);
  }
  for (const name of table('The platform', 'Plan')) {
    add('plan:' + name, 'offer', name + ' plan', 'Platform plans', source);
    link('offer:FounderOS platform', 'contains', 'plan:' + name);
  }
  const workspaces: OptimalWorkspace[] = nodes.size ? [
    { name: 'Company directory', source: 'organization', nodes: [...nodes.values()], edges, total: nodes.size },
  ] : [];
  return { workspaces, warnings };
}
