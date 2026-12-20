import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Fetcher } from '../src/main/backend';
import { fetchCompanyOrg } from '../src/main/company-org';
import { OptimalMapResultSchema, type OptimalWorkspace } from '../src/shared/optimal-map';

const base = 'https://mini.example.test/os';
let home: string;
beforeEach(async () => { home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'company-org-'))); });
afterEach(() => rm(home, { recursive: true, force: true }));

async function put(file: string, text: string) {
  await mkdir(path.dirname(path.join(home, file)), { recursive: true });
  await writeFile(path.join(home, file), text);
}

function doc(file: string, kind: string, title: string, body = '') {
  return put('founderos-agent/brain-store/' + file + '.md',
    `---\ntitle: ${title}\nkind: ${kind}\ngenerated: founderos\n---\n\n# ${title}\n\n${body}\n`);
}

async function directory() {
  await doc('org/pillar-growth', 'pillar', 'Marketing/Growth',
    '## Roster\n\n- [[person-a]]\n- [[lead]]\n- [[writer]]\n- [[retired]]\n\n## SOPs\n\n- [[sop-edit]]\n- [[sop-old]]');
  await doc('people/person-a', 'person', 'Alex', 'Editor in [[pillar-growth]].\n\n## Works with\n\n- [[press]]');
  await doc('agents/lead', 'agent', 'Editor bot', 'Editor in [[pillar-growth]].');
  await doc('agents/writer', 'agent', 'Offline writer',
    'Author in [[pillar-growth]].\n\n## Harness\n\n- Reports to: [[lead]]\n\n## Tools\n\n- [[press]]');
  await doc('agents/retired', 'agent', 'Former bot', 'Author in [[pillar-growth]].');
  await doc('agents/orphan', 'agent', 'Stale bot', 'Author in [[pillar-growth]].');
  await doc('tools/press', 'tool', 'Offline Press');
  await doc('sops/sop-edit', 'sop', 'Edit releases',
    '## Owner\n\n[[person-a]]\n\n## Steps\n\nprivate instructions [[lead]]\n\n## Pillar\n\n[[pillar-growth]]');
  await doc('sops/sop-old', 'sop', '"Legacy: Old release"', '## Owner\n\n[[retired]]\n\n## Pillar\n\n[[pillar-growth]]');
}

const offline: Fetcher = async () => { throw new Error('private address'); };
const load = (fetcher: Fetcher = offline) => fetchCompanyOrg(fetcher, base, home, home + '/repo');

function links(group: OptimalWorkspace) {
  const names = new Map(group.nodes.map(n => [n.id, n.title]));
  expect(group.total).toBe(names.size);
  expect(group.nodes.every(n => /^[a-f0-9]{64}$/.test(n.id))).toBe(true);
  expect(group.edges.every(e => names.has(e.source) && names.has(e.target) && e.source !== e.target)).toBe(true);
  return group.edges.map(e => [names.get(e.source), e.kind, names.get(e.target)]);
}

test('merges only the three roster GETs with local people and SOPs, retaining real graph relationships', async () => {
  await directory();
  const calls: string[] = [];
  const routes: Record<string, unknown> = {
    '/api/departments': { departments: [{ id: 'dept-1', slug: 'growth', name: 'Growth' }] },
    '/api/agents': { agents: [
      { id: 'lead', name: 'Chief', departmentId: 'dept-1', description: 'private' },
      { id: 'writer', name: 'Writer', departmentId: 'dept-1', tools: ['press', 'press'], parentId: 'lead' },
      { id: 'retired', name: 'Former bot', departmentId: 'dept-1' },
    ] },
    '/api/tools': { tools: [
      { id: 'tool-press', name: 'Press', category: 'Social', description: 'private' },
      { id: 'tool-desk', name: 'Desk', category: 'Office' },
    ] },
  };
  const result = await load(async (url, init) => {
    calls.push(url);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
    return { ok: true, status: 200, json: async () => routes[url.slice(base.length)] };
  });
  expect(calls.sort()).toEqual(Object.keys(routes).map(route => base + route).sort());
  const group = result.workspaces[0]!;
  expect(group.source).toBe('organization');
  expect(group.nodes.find(n=>n.title==='Writer')?.agentId).toBe('writer');
  expect(group.nodes.find(n=>n.title==='Alex')?.agentId).toBeUndefined();
  expect(links(group)).toEqual(expect.arrayContaining([
    ['Alex', 'member', 'Growth'], ['Alex', 'uses', 'Press'], ['Writer', 'uses', 'Press'],
    ['Writer', 'reports', 'Chief'], ['Writer', 'member', 'Growth'], ['Growth', 'sop', 'Edit releases'],
    ['Edit releases', 'does', 'Alex'], ['FounderOS', 'contains', 'Desk'],
  ]));
  expect(group.edges.filter(e => e.kind === 'uses')).toHaveLength(2);
  expect(JSON.stringify(result)).not.toMatch(/private|Former bot|Old release|Offline|Stale bot/);
  expect(OptimalMapResultSchema.safeParse({ ...result, ok: true, partial: true, fetchedAt: new Date().toISOString() }).success).toBe(true);
});

test('attaches only verified relative source paths for matching generated records', async () => {
  await directory();
  await doc('tools/' + 'a'.repeat(40), 'tool', 'Safe tool');
  const result = await load();
  const paths = Object.fromEntries(result.workspaces[0]!.nodes.map(n => [n.title, n.path]));
  expect(paths).toMatchObject({
    Alex: 'people/person-a.md', 'Marketing & Growth': 'org/pillar-growth.md',
    'Offline writer': 'agents/writer.md', 'Edit releases': 'sops/sop-edit.md',
    'Offline Press': 'tools/press.md', 'Safe tool': undefined,
  });
});

test('offline reads only the generated roster, skips obsolete records, and keeps shared tools connected', async () => {
  await directory();
  const result = await load();
  expect(result.warnings.length).toBeGreaterThan(0);
  expect(links(result.workspaces[0]!)).toEqual(expect.arrayContaining([
    ['Offline writer', 'reports', 'Editor bot'], ['Offline writer', 'uses', 'Offline Press'],
    ['Alex', 'uses', 'Offline Press'], ['Alex', 'member', 'Marketing & Growth'],
  ]));
  expect(JSON.stringify(result)).not.toMatch(/private|Stale bot|Former bot|Old release/);
});

test('a conflicting live roster falls back independently without merging two workers or dropping valid live tools', async () => {
  await directory();
  const routes: Record<string, unknown> = {
    '/api/departments': { departments: [{ id: 'live', name: 'Studio', slug: 'growth' }] },
    '/api/agents': { agents: [
      { id: 'writer', name: 'Duplicate', tools: ['private'] },
      { id: 'writer', name: 'Conflict', tools: ['hidden'] },
    ] },
    '/api/tools': { tools: [{ id: 'tool-press', name: 'Active Press' }] },
  };
  const result = await load(async url => ({ ok: true, status: 200, json: async () => routes[url.slice(base.length)] }));
  expect(result.warnings.some(w => w.includes('live'))).toBe(true);
  expect(links(result.workspaces[0]!)).toEqual(expect.arrayContaining([
    ['Offline writer', 'member', 'Studio'], ['Offline writer', 'uses', 'Active Press'],
  ]));
  expect(JSON.stringify(result)).not.toMatch(/Duplicate|Conflict|private|hidden/);
});

test('connects actual founders, companies and the current offer table without historic or private details', async () => {
  await put('FounderOS/FounderOS/company.yaml', [
    'name: "FounderOS"', 'company_identity:', '  basic_info:', '    founders:',
    '      - {name: "Taylor", role: "private"}', 'partners:',
    '  - {partner_id: "kestrel", name: "Kestrel (private)"}',
  ].join('\n'));
  await put('repo/encoded-businesses/Studio/company.yaml', [
    'name: "Northwind"', 'ownership:', '  partners:', '    - {name: "Taylor", held_through: "private"}',
    'portfolio:', '  - product_id: "founderos"', '    name: "FounderOS"',
    'people:', '  non_owners:', '    - {name: "Jules", relationship: "closer", of: "FounderOS"}',
    '  former:', '    - {name: "Former", note: "private"}',
  ].join('\n'));
  await put('repo/encoded-businesses/FounderOS/OFFERS.md', '## The ladder\n\n| Offer | Price |\n|---|---|\n| Outdated | Free |');
  await put('FounderOS/FounderOS/OFFERS.md', [
    '## The ladder', '', '| Offer | Price | What it is |', '|---|---|---|', '| Studio access | Free | private |',
    '| FounderOS platform | Free | private |', '', '## The platform', '', '| Plan | Spend |', '|---|---|',
    '| $20 | private |', '', '## Dead (never quote)', '| Offer | Price |', '|---|---|', '| Obsolete | Free |',
  ].join('\n'));
  const result = await load();
  const group = result.workspaces[0]!;
  expect(links(group)).toEqual(expect.arrayContaining([
    ['Northwind', 'contains', 'FounderOS'], ['FounderOS', 'links', 'Kestrel'],
    ['Taylor', 'member', 'FounderOS'], ['Taylor', 'member', 'Northwind'], ['Jules', 'member', 'FounderOS'],
    ['FounderOS', 'contains', 'Studio access'], ['FounderOS platform', 'contains', '$20 plan'],
  ]));
  expect(group.nodes.filter(n => n.kind === 'person')).toHaveLength(2);
  expect(group.nodes.filter(n => n.kind === 'offer')).toHaveLength(3);
  expect(JSON.stringify(result)).not.toMatch(/private|Former|Obsolete|Outdated/);
});

test('never passes unsafe labels, unmarked contacts, symlinks, file contents or transport errors to the renderer', async () => {
  await put('founderos-agent/brain-store/people/person-secret.md', '---\ntitle: private\nkind: person\n---\n');
  await doc('tools/secret', 'tool', 'private@example.test');
  await doc('tools/phone', 'tool', '+1 (555) 123-0987');
  await doc('tools/key', 'tool', 'token=private');
  await put('outside', '---\ntitle: private\nkind: tool\ngenerated: founderos\n---\n');
  await symlink(home + '/outside', home + '/founderos-agent/brain-store/tools/link.md');
  const result = await load();
  expect(result.workspaces).toEqual([]);
  expect(result.warnings.length).toBeGreaterThan(0);
  expect(JSON.stringify(result)).not.toMatch(/private|123-0987|example\.test/);
});
