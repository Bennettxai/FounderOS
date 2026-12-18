import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { OptimalMapResult, OptimalWorkspace } from '../shared/optimal-map';
import type { ActionResult } from '../shared/workspace-data';
import { scanAtlasFiles, type AtlasRoot } from './atlas-files';
import type { Fetcher } from './backend';
import { fetchCompanyOrg } from './company-org';
import { fetchOptimalMap } from './optimal-map';

async function scan(source: AtlasRoot) {
  const unavailable = { root: '', workspace: undefined, warnings: [source.name + ' is unavailable.'] };
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = async () => {
      const root = await realpath(source.root);
      return { root, ...await scanAtlasFiles(source, { signal: abort.signal }) };
    };
    return await Promise.race([read(), new Promise<typeof unavailable>(resolve => {
      timer = setTimeout(() => { abort.abort(); resolve(unavailable); }, 12_000);
    })]);
  } catch {
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
}

/** Only file metadata and relationships leave the main process. Finder accepts IDs from the last scan. */
export function createCompanyMemory({ home, repo, baseUrl, fetcher, show }: {
  home: string; repo: string; baseUrl: string; fetcher: Fetcher; show(path: string): void;
}) {
  const roots: AtlasRoot[] = [
    { source: 'company', name: 'Company library', root: path.join(home, 'FounderOS') },
    { source: 'knowledge', name: 'Knowledge store', root: path.join(home, 'founderos-agent/brain-store') },
    { source: 'repository', name: 'FounderOS code', root: repo },
    { source: 'drive', name: 'FounderOS Drive', root: path.join(home, 'Google Drive/My Drive/FounderOS') },
  ];
  let locations = new Map<string, string>();
  let pending: Promise<OptimalMapResult> | undefined;

  async function load(): Promise<OptimalMapResult> {
    const [engine, org, files] = await Promise.all([
      fetchOptimalMap(fetcher),
      fetchCompanyOrg(fetcher, baseUrl, home, repo).catch(() => ({ workspaces: [], warnings: ['Company directory is unavailable.'] })),
      Promise.all(roots.map(scan)),
    ]);
    const warnings = [...org.warnings, ...files.flatMap(f => f.warnings)];
    if (!engine.ok) warnings.push('The local memory engine is unavailable.');
    else if (engine.partial) warnings.push('Some engine workspaces or connections are unavailable.');
    const indexed = new Map<string, string>();
    const workspaces: OptimalWorkspace[] = [...org.workspaces, ...(engine.ok ? engine.workspaces : [])];
    for (const f of files) {
      if (!f.workspace?.nodes.length) continue;
      workspaces.push(f.workspace);
      for (const n of f.workspace.nodes) {
        if (!n.path || n.kind === 'branch') continue;
        const location = path.resolve(f.root, n.path);
        if (location.startsWith(f.root + path.sep)) indexed.set(n.id, location);
      }
    }
    const notes = new Map(workspaces.find(w => w.source === 'knowledge')?.nodes.map(n => [n.path, n.id]));
    for (const dir of org.workspaces) {
      for (const record of dir.nodes) {
        if (!record.path) continue;
        const origin = record.path.startsWith('encoded-businesses/') ? 'repository' : 'company';
        const target = record.kind === 'offer'
          ? workspaces.find(w => w.source === origin)?.nodes.find(n => n.path === record.path)?.id
          : notes.get(record.path);
        if (target) dir.edges.push({source: record.id, target, kind: 'links'});
      }
    }
    locations = indexed;
    return { ok: true, fetchedAt: new Date().toISOString(), partial: !!warnings.length, warnings, workspaces };
  }

  return {
    read: () => pending ??= load().finally(() => { pending = undefined; }),
    async reveal(id: string): Promise<ActionResult> {
      const location = locations.get(id);
      if (!location || await realpath(location).catch(() => '') !== location)
        return { ok: false, error: 'File unavailable. Refresh Memory and try again.' };
      try {
        show(location);
        return { ok: true };
      } catch {
        return { ok: false, error: 'Could not show the item in Finder.' };
      }
    },
  };
}
