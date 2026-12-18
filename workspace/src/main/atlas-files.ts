import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { optimalLabel, OptimalPathSchema, type OptimalNode, type OptimalWorkspace } from '../shared/optimal-map';
import { createExec } from './exec';
import { readHead } from './files/read';
import { looksBinary } from './files/text';
import { parseLsFilesZ } from './git/parse';
import { createGit, GIT_WORKTREE_TIMEOUT_MS } from './git/run';

export type AtlasRoot = {
  name: string;
  source: 'company' | 'repository' | 'knowledge' | 'drive' | 'folder';
  root: string;
};

const MAX_NODES = 15_000;
const MAX_EDGES = 35_000;
const cache = /^(?:node_modules|__pycache__|venv|coverage|cache|caches|logs?|dist|out|smoke-out|target)$/i;
const privateName = /(?:^|[-_. ])(?:credentials?|creds|secrets?|passwords?|tokens?|api[-_ ]?keys?|cookies?|service[-_ ]?account|id_(?:rsa|ed25519|ecdsa|dsa))(?:$|[-_. ])|^(?:keys|(?:auth|session)\.(?:json|ya?ml))$/i;
const privateExt = /\.(?:env|log|db|sqlite3?|pem|key|p8|p12|pfx|kdbx?|keystore|crt|cer|jks|dump)(?:$|[.-])/i;
const markdown = /\.(?:md|mdx|markdown)$/i;
const document = /\.(?:txt|rtf|pdf|docx?|xlsx?|pptx?|csv|od[pts]|pages|keynote|numbers|gdoc|gsheet|gslides)$/i;

function entryTitle(value: string) {
  if (/^[.~]/.test(value) || privateName.test(value) || privateExt.test(value)) return '';
  // Imported meeting notes often end in a UUID. Keep their topic, never the opaque suffix.
  return optimalLabel(value.replace(/[-_ ]+(?:[a-f\d]{8}-[a-f\d-]{27}|\w{32,})(?=\.\w+$)/i, ''), '');
}

async function checkout(root: string) {
  const git = createGit({ exec: createExec(), binary: 'git', cwd: root,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' } });
  const top = await git(['rev-parse', '--show-toplevel']);
  if (top.code !== 0 || top.stdout.toString().trimEnd() !== root) return null;
  const [listing, refs] = await Promise.all([
    git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { timeoutMs: GIT_WORKTREE_TIMEOUT_MS }),
    git(['for-each-ref', '--format=%(refname)%09%(symref)', 'refs/heads', 'refs/remotes']),
  ]);
  if (listing.code !== 0) return null;
  const paths = new Set<string>();
  for (const file of parseLsFilesZ(listing.stdout.toString())) {
    paths.add(file);
    for (let i = file.indexOf('/'); i >= 0; i = file.indexOf('/', i + 1)) paths.add(file.slice(0, i));
  }
  const branches = refs.code === 0 ? refs.stdout.toString().split('\n')
    .filter(row => row.endsWith('\t') && !row.endsWith('/HEAD\t')).map(row => row.slice(0, -1)) : null;
  return { paths, branches };
}

function prose(text: string) {
  return text.replace(/^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/, '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*\r?$|(?![\s\S]))/gm, '')
    .replace(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?%%|<(pre|code)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/(`+)[^\n]*?\1|^(?: {4}|\t).*$/gm, '');
}

// An unqualified wiki name must identify exactly one page in this root.
function noteKey(value: string) {
  return value.trim().toLowerCase().replace(markdown, '').replace(/\s+/g, '-');
}

function* targets(rel: string, text: string) {
  const links = /(?<!\\)(?:\[\[([^\[\]{}"\n]{1,1024})\]\]|\[[^\[\]\n]{0,256}\]\(([^()\n]{1,1024})\))/g;
  for (const [, wiki, href] of text.matchAll(links)) {
    const raw = wiki ?? href!.trim().replace(/\s+["'].*["']$/, '').replace(/^<|>$/g, '');
    let target: string;
    try { target = decodeURIComponent(raw.split(/[|#?]/, 1)[0]!.trim()); } catch { continue; }
    if (!target || /^(?:[a-z][\w+.-]*:|[~/])|\\/i.test(target)) continue;
    const resolved = path.posix.join(path.posix.dirname(rel), target);
    if (!wiki) yield 'file:' + resolved;
    else if (/^\.{1,2}\//.test(target)) yield 'page:' + noteKey(resolved);
    else yield 'wiki:' + noteKey(target);
  }
}

export async function scanAtlasFiles(
  spec: AtlasRoot, { maxNodes = MAX_NODES, maxEdges = MAX_EDGES, signal }: {
    maxNodes?: number; maxEdges?: number; signal?: AbortSignal;
  } = {},
): Promise<{ workspace: OptimalWorkspace; warnings: string[] }> {
  const { source } = spec;
  signal?.throwIfAborted();
  const name = optimalLabel(spec.name, 'Workspace') || 'Workspace';
  const workspace: OptimalWorkspace = { name, source, nodes: [], edges: [], total: 0 };
  const { nodes, edges } = workspace;
  const warnings = new Set<string>();
  const warn = (reason: string) => warnings.add(name.slice(0, 80) + ' ' + reason);
  const unavailable = () => ({
    workspace: { name, source, nodes: [], edges: [], total: 0 }, warnings: [name.slice(0, 80) + ' is unavailable.'],
  });
  if (!path.isAbsolute(spec.root)) return unavailable();
  const root = await fs.realpath(spec.root).catch(() => '');
  if (!root || root === path.parse(root).root) return unavailable();
  if (root !== path.resolve(spec.root)) {
    // The Drive mount itself can be a symlink. Nothing under it may redirect the scan.
    const parent = path.dirname(spec.root);
    if (source !== 'drive' || path.basename(parent) !== 'My Drive') return unavailable();
    const mount = await fs.realpath(path.dirname(parent)).catch(() => '');
    if (!mount || root !== path.join(mount, 'My Drive', path.basename(spec.root))) return unavailable();
  }
  const repo = source === 'repository' ? await checkout(root) : null;
  if (source === 'repository' && !repo) return unavailable();

  function add(rel: string, title: string, folder: string, kind: OptimalNode['kind'], parent?: string) {
    const id = createHash('sha256').update(JSON.stringify([source, root, kind, rel])).digest('hex');
    const node: OptimalNode = { id, title, folder, kind, path: rel ? OptimalPathSchema.safeParse(rel).data : undefined };
    nodes.push(node);
    if (parent) edges.push({ source: parent, target: id, kind: 'contains' });
    return node;
  }
  const limit = Math.min(MAX_NODES, maxNodes, maxEdges + 1);
  function full() {
    if (nodes.length < limit) return false;
    warn('reached the file map limit.');
    return true;
  }
  if (full()) return { workspace, warnings: [...warnings] };
  const base = add('', name, name, repo ? 'repository' : 'workspace');
  if (repo && !repo.branches) warn('branches are unavailable.');
  for (const ref of repo?.branches ?? []) {
    if (full()) break;
    const local = ref.startsWith('refs/heads/');
    const parts = ref.split('/').slice(2).map(entryTitle);
    if (parts.every(Boolean) && OptimalPathSchema.safeParse(ref).success) {
      add(ref, parts.join(' › ').slice(0, 160), local ? 'Local branches' : 'Remote branches', 'branch', base.id);
    }
  }

  const index = new Map<string, string | null>();
  const pending = new Map<string, Set<string>>();
  let references = 0;
  function register(alias: string, id: string) {
    index.set(alias, index.has(alias) && index.get(alias) !== id ? null : id);
  }

  async function readLinks(abs: string, rel: string, id: string, stored: boolean) {
    register('page:' + noteKey(rel), id);
    register('wiki:' + noteKey(rel), id);
    register('wiki:' + noteKey(path.basename(rel)), id);
    // Opening an iCloud placeholder can stall the entire workspace until download.
    if (!stored) { warn('skipped links in notes not available locally.'); return; }
    if (await fs.realpath(abs).catch(() => '') !== abs) return;
    const head = await readHead(abs, 2 * 1024 * 1024);
    if (!head.ok) { warn('has unreadable notes.'); return; }
    if (looksBinary(head.buf)) return;
    if (head.size > head.buf.length) warn('has long notes with partial link coverage.');
    const text = prose(head.buf.toString());
    const title = text.match(/^#\s+(.{1,160})$/m)?.[1];
    if (title) register('wiki:' + noteKey(title), id);
    const unique = new Set<string>();
    for (const target of targets(rel, text)) {
      if (unique.has(target)) continue;
      // Bound unresolved candidates separately. Only resolved links spend the edge budget.
      if (references >= MAX_EDGES) { warn('reached the note link limit.'); break; }
      unique.add(target);
      references++;
    }
    if (unique.size) pending.set(id, unique);
  }

  async function walk(dir: string, parent: OptimalNode) {
    signal?.throwIfAborted();
    const abs = path.join(root, dir);
    if (await fs.realpath(abs).catch(() => '') !== abs) return false;
    const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => null);
    if (!entries) return false;
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : 1)) {
      signal?.throwIfAborted();
      if (!entry.isDirectory() && !entry.isFile()) continue;
      const rel = dir ? dir + '/' + entry.name : entry.name;
      if (repo && !repo.paths.has(rel)) continue;
      if (entry.isDirectory() && (cache.test(entry.name) || (!repo && entry.name === 'build'))) continue;
      const title = entryTitle(entry.name);
      if (!title) continue;
      if (full()) break;
      const folder = dir ? parent.folder : entry.isDirectory() ? title : name;
      if (entry.isDirectory()) {
        const child = add(rel, title, folder, 'folder', parent.id);
        if (!await walk(rel, child)) warn('has unreadable folders.');
        continue;
      }
      const file = path.join(root, rel);
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile()) { warn('has unavailable files.'); continue; }
      const kind = markdown.test(entry.name) ? 'markdown' : document.test(entry.name) ? 'document' : 'file';
      const node = add(rel, title, folder, kind, parent.id);
      node.modifiedAt = stat.mtime.toISOString();
      register('file:' + rel, node.id);
      if (source !== 'drive' && kind === 'markdown') await readLinks(file, rel, node.id, !stat.size || stat.blocks !== 0);
    }
    return true;
  }
  if (!await walk('', base)) return unavailable();
  for (const [from, keys] of pending) {
    const seen = new Set<string>();
    for (const key of keys) {
      const target = index.get(key);
      if (!target || target === from || seen.has(target)) continue;
      if (edges.length >= Math.min(MAX_EDGES, maxEdges)) { warn('reached the note link limit.'); break; }
      seen.add(target);
      edges.push({ source: from, target, kind: 'links' });
    }
  }
  workspace.total = nodes.length;
  return { workspace, warnings: [...warnings] };
}
