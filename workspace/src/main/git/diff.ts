/**
 * One file's diff for a scope: the unified patch, and the file before and now
 * as text, so the UI can draw it from either. Each side is capped at 400 KB
 * and the patch at 800 KB; past a cap the text is cut and `truncated` is set,
 * never an error. A binary file is flagged and none of its bytes are sent.
 *
 * The "before" is the blob in the commit the scope compares with (the
 * merge-base for "all", HEAD for "uncommitted"); the "now" is the working
 * tree. A link is diffed the way git stores it, as the text of where it
 * points: what it points at is never opened.
 */
import { promises as fs } from 'node:fs';
import type { ChangeStatus, GitDiffResult, GitScope } from '../../shared/workspace-data';
import { readHead } from '../files/read';
import { decodeCapped, looksBinary } from '../files/text';
import { resolveInside } from '../workspaces/roots';
import { DIFF_FLAGS } from './changes';
import { parseLsFilesZ, parseNameStatusZ } from './parse';
import { GIT_WORKTREE_TIMEOUT_MS, gitComplaint, gitFailure, type Git } from './run';
import { comparedWith, readRepo } from './summary';

export const DIFF_SIDE_CAP = 400 * 1024;
export const DIFF_PATCH_CAP = 800 * 1024;

export type DiffCaps = { side?: number; patch?: number };

type Side = { buf: Buffer; mode: string };
const NOTHING: Side = { buf: Buffer.alloc(0), mode: '100644' };

/** The working-tree file, at most `max` bytes. A link gives where it points; a folder gives nothing. */
async function workingSide(abs: string, max: number): Promise<Side | { error: string }> {
  try {
    const stat = await fs.lstat(abs);
    if (stat.isSymbolicLink()) return { buf: Buffer.from(await fs.readlink(abs), 'utf8'), mode: '120000' };
    if (stat.isDirectory()) return NOTHING;
    const head = await readHead(abs, max);
    if (!head.ok) return { error: head.error };
    return { buf: head.buf, mode: stat.mode & 0o111 ? '100755' : '100644' };
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return NOTHING;
    return { error: `That file cannot be read (${code ?? (err as Error).message}).` };
  }
}

/** git quotes a name in a diff header only when it holds a control character, a quote or a backslash. */
function headerName(name: string): string {
  if (!/[\x00-\x1f\x7f"\\]/.test(name)) return name;
  const escaped = name.replace(/[\x00-\x1f\x7f"\\]/g, (c) => {
    if (c === '"' || c === '\\') return `\\${c}`;
    if (c === '\n') return '\\n';
    if (c === '\t') return '\\t';
    return `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`;
  });
  return `"${escaped}"`;
}

/** The patch git would print for a file it does not track yet: every line added. */
export function newFilePatch(rel: string, text: string, mode: string): string {
  const a = headerName(`a/${rel}`);
  const b = headerName(`b/${rel}`);
  const head = `diff --git ${a} ${b}\nnew file mode ${mode}\n`;
  if (text === '') return head;
  const noNewline = !text.endsWith('\n');
  const lines = (noNewline ? text : text.slice(0, -1)).split('\n');
  const range = lines.length === 1 ? '+1' : `+1,${lines.length}`;
  return `${head}--- /dev/null\n+++ ${b}\n@@ -0,0 ${range} @@\n${lines.map((l) => `+${l}`).join('\n')}\n${noNewline ? '\\ No newline at end of file\n' : ''}`;
}

export async function gitDiff(git: Git, realRoot: string, rel: unknown, scope: GitScope, caps: DiffCaps = {}): Promise<GitDiffResult> {
  const sideCap = caps.side ?? DIFF_SIDE_CAP;
  const patchCap = caps.patch ?? DIFF_PATCH_CAP;

  // The last name is not followed: a link is a file to git.
  const where = await resolveInside(realRoot, rel, 'leaf');
  if (!where.ok) return where;
  if (where.rel === '') return { ok: false, error: 'That is a folder, not a file.' };

  const repo = await readRepo(git, realRoot);
  if (repo.kind === 'error') return { ok: false, error: repo.error };
  if (repo.kind === 'not-repo') return { ok: false, error: repo.reason };
  const against = comparedWith(repo, scope);

  // The whole tree is asked, not just this path: a rename is only seen as one with both ends in view.
  const names = await git(['diff', '--name-status', '-z', ...DIFF_FLAGS, against.treeish, '--'], { timeoutMs: GIT_WORKTREE_TIMEOUT_MS });
  const namesFailed = gitFailure(names, 'diff');
  if (namesFailed) return { ok: false, error: `${namesFailed}.` };
  if (names.code !== 0) return { ok: false, error: `git diff: ${gitComplaint(names)}.` };
  const entry = parseNameStatusZ(names.stdout.toString('utf8')).find((e) => e.path === where.rel);

  let status: ChangeStatus;
  let oldPath: string | null = null;
  if (entry) {
    status = entry.status;
    oldPath = entry.oldPath ?? null;
  } else {
    const others = await git(['ls-files', '--others', '--exclude-standard', '-z', '--', where.rel]);
    const othersFailed = gitFailure(others, 'ls-files');
    if (othersFailed) return { ok: false, error: `${othersFailed}.` };
    if (others.code !== 0 || !parseLsFilesZ(others.stdout.toString('utf8')).includes(where.rel)) {
      return { ok: false, error: 'There are no changes in that file for this scope.' };
    }
    status = 'untracked';
  }

  let truncated = false;

  // Before: the blob in the commit compared with.
  let before = NOTHING.buf;
  if (status !== 'added' && status !== 'untracked') {
    const blob = await git(['cat-file', 'blob', `${against.treeish}:${oldPath ?? where.rel}`], { maxBytes: sideCap + 1 });
    if (blob.error !== null || blob.timedOut) return { ok: false, error: `${gitFailure(blob, 'cat-file')}.` };
    // Not a blob there (a submodule, say): the patch still tells the story.
    if (blob.overflow || blob.code === 0) before = blob.stdout;
  }

  // Now: the working tree.
  let now = NOTHING;
  if (status !== 'deleted') {
    const side = await workingSide(where.abs, sideCap + 1);
    if ('error' in side) return { ok: false, error: side.error };
    now = side;
  }

  const done = (patch: string, oldText: string, newText: string, binary: boolean): GitDiffResult => ({
    ok: true,
    path: where.rel,
    oldPath,
    status,
    patch,
    oldText,
    newText,
    binary,
    truncated,
  });

  if (looksBinary(before) || looksBinary(now.buf)) return done('', '', '', true);

  const oldSide = decodeCapped(before, sideCap);
  const newSide = decodeCapped(now.buf, sideCap);
  truncated = oldSide.truncated || newSide.truncated;

  let patch: string;
  if (status === 'untracked') {
    // git has no patch for a file it does not track; this is the one it would print once added.
    const built = decodeCapped(Buffer.from(newFilePatch(where.rel, newSide.text, now.mode), 'utf8'), patchCap);
    patch = built.text;
    truncated ||= built.truncated;
  } else {
    const paths = oldPath !== null ? [oldPath, where.rel] : [where.rel];
    const out = await git(['diff', ...DIFF_FLAGS, against.treeish, '--', ...paths], {
      maxBytes: patchCap + 1,
      timeoutMs: GIT_WORKTREE_TIMEOUT_MS,
    });
    if (out.error !== null || out.timedOut) return { ok: false, error: `${gitFailure(out, 'diff')}.` };
    if (!out.overflow && out.code !== 0) return { ok: false, error: `git diff: ${gitComplaint(out)}.` };
    const cut = decodeCapped(out.stdout, patchCap);
    patch = cut.text;
    truncated ||= cut.truncated;
  }

  return done(patch, oldSide.text, newSide.text, false);
}
