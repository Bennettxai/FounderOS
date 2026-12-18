import { z } from 'zod';
import type { ProjectAvatarsResult, WorkspaceProject, WorkspaceSource } from '../../shared/workspace-data';
import { createGit, gitFailure } from '../git/run';
import { runParadev, type ListDeps } from './list';
import { readJson } from './paradev';

const project = z.object({ id: z.string(), repo: z.string() });
const github = /^(?:(?:https?|git):\/\/github\.com\/|git@github\.com:|ssh:\/\/git@(?:github\.com(?::22)?|ssh\.github\.com:443)\/)([a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38})\/([a-z0-9._-]{1,100})$/i;

async function thumbnail(owner: string) {
  const response = await fetch('https://avatars.githubusercontent.com/' + owner + '?s=64', {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !response.body || !type || !/^image\/(png|jpeg|webp|gif)$/.test(type)) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65_536) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return size ? 'data:' + type + ';base64,' + Buffer.concat(chunks).toString('base64') : null;
}

type Cached<T> = { until: number; read: Promise<T | null> };

/** Share pending reads. Try failed ones again on the next normal workspace refresh. */
function cache<T>(request: Promise<T | null>): Cached<T> {
  const entry: Cached<T> = {
    until: Infinity,
    read: request.catch(() => null).then(value => {
      entry.until = Date.now() + (value === null ? 30_000 : 300_000);
      return value;
    }),
  };
  return entry;
}

type Listing = {
  source: WorkspaceSource;
  ids: Set<string>;
  owners?: Cached<[string, string][]>;
};

/** Picture reads are separate so neither GitHub nor project metadata delays opening a terminal. */
export function createProjectAvatars(deps: ListDeps) {
  const listings = new Map<string | undefined, Listing>();
  const pictures = new Map<string, Cached<string>>();

  function picture(owner: string) {
    const current = pictures.get(owner);
    if (current && current.until > Date.now()) return current.read;
    if (pictures.size >= 128) pictures.delete(pictures.keys().next().value!);
    const entry = cache(thumbnail(owner));
    pictures.set(owner, entry);
    return entry.read;
  }

  function register(hostId: string | undefined, projects: WorkspaceProject[], source: WorkspaceSource) {
    const ids = new Set(projects.map(p => p.id));
    const old = listings.get(hostId);
    if (old?.source === source && ids.size === old.ids.size && projects.every(p => old.ids.has(p.id))) return;
    listings.set(hostId, { source, ids });
  }

  async function repositories(hostId: string | undefined, { source, ids }: Listing) {
    const tools = await deps.tools();
    if (source === 'git-worktree') {
      const git = createGit({ exec: deps.exec, binary: tools.git, env: tools.env, cwd: deps.repoPath });
      const r = await git(['config', '--local', '--get', 'remote.origin.url'], { maxBytes: 4096 });
      if (gitFailure(r, 'config') || r.code !== 0) return [];
      return [{ id: [...ids][0]!, repo: r.stdout.toString().trim() }];
    }
    const target = hostId ? ['--host', hostId] : ['--local'];
    const r = await runParadev(deps, tools, ['projects', 'list', ...target, '--json']);
    return r.ok ? z.array(project.nullable().catch(null)).parse(readJson(r.stdout)) : null;
  }

  async function projectOwners(hostId: string | undefined, listing: Listing) {
    const rows = await repositories(hostId, listing);
    if (!rows) return null;
    const owners = new Map<string, string>();
    for (const row of rows) {
      if (!row || !listing.ids.has(row.id)) continue;
      const match = github.exec(row.repo.replace(/\/$/, '').replace(/\.git$/i, ''));
      if (!match || /^\.+$/.test(match[2]!)) continue;
      owners.set(row.id, match[1]!.toLowerCase());
    }
    return [...owners];
  }

  async function read(hostId?: string): Promise<ProjectAvatarsResult> {
    const listing = listings.get(hostId);
    if (!listing) return { ok: false, error: 'List this device’s projects first.' };
    if (!listing.ids.size) return { ok: true, avatars: [] };
    if (!listing.owners || listing.owners.until <= Date.now()) {
      listing.owners = cache(projectOwners(hostId, listing));
    }
    const owners = await listing.owners.read;
    if (!owners) return { ok: false, error: 'Project pictures are unavailable.' };
    const avatars: [string, string][] = [];
    for (let i = 0; i < owners.length; i += 6) {
      const batch = owners.slice(i, i + 6);
      const images = await Promise.all(batch.map(([, owner]) => picture(owner)));
      images.forEach((image, j) => {
        if (image) avatars.push([batch[j]![0], image]);
      });
    }
    return { ok: true, avatars };
  }

  return { register, read };
}
