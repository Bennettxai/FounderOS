/**
 * What the main process answers about workspaces: the list of folders the
 * TERMINAL tab can work in, the git changes and diffs of one, its file tree
 * and file contents. Zod schemas (strict, so the shape is pinned) and the
 * types inferred from them; the renderer imports the types.
 *
 * Every result is `{ ok: true, ... } | { ok: false, error }`. `ok: false` is a
 * refusal or a failure with the reason as a sentence; a state that is simply
 * true (a folder that is not a git repository) is `ok: true`.
 */
import { z } from 'zod';
import { WORKSPACE_ID_RE } from './ids';
import { PRESET_IDS } from './presets';

const Failure = z.strictObject({ ok: z.literal(false), error: z.string() });

// ---------------------------------------------------------------- workspaces

/** One folder the TERMINAL tab can work in. `path` is its root. */
export const WorkspaceSchema = z.strictObject({
  /** Paradev's workspace id; `worktree-<hash>` from the git fallback; `home` / `repo` for the built-ins. */
  id: z.string(),
  /** As named in Paradev; may start with an emoji. */
  name: z.string(),
  projectId: z.string().nullable(),
  projectName: z.string(),
  /** Null when unknown or detached. */
  branch: z.string().nullable(),
  /** Absolute. Only local workspaces can pass this back as `root`. */
  path: z.string(),
  /** Paradev's own word ("local", "worktree", "session", ...), or "builtin". */
  type: z.string(),
  /** Whether the folder is there right now. */
  exists: z.boolean(),
  /** Epoch milliseconds, or null when not known. */
  lastActivityAt: z.number().nullable(),
});

export const WorkspaceProjectSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  workspaces: z.array(WorkspaceSchema),
});

export const WORKSPACE_SOURCES = ['paradev', 'git-worktree', 'none'] as const;

export const WorkspacesResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    /** Who answered: the Paradev CLI, `git worktree list` in the repo, or nobody. */
    source: z.enum(WORKSPACE_SOURCES),
    /** Why the Paradev CLI did not answer; null when it did. */
    paradevError: z.string().nullable(),
    /** Why the git fallback did not answer either; set only when `source` is "none". */
    worktreeError: z.string().nullable(),
    /** Home and the FounderOS repo, always present. */
    builtins: z.array(WorkspaceSchema),
    /** Sorted by name; each project's workspaces by most recent activity. */
    projects: z.array(WorkspaceProjectSchema),
    fetchedAt: z.string(),
    ms: z.number(),
  }),
  Failure,
]);

export const HostIdSchema = z.string().regex(WORKSPACE_ID_RE);

/** Project ID and inline thumbnail. No clone URL or remote image URL crosses IPC. */
const thumbnail = z.string().max(90_000).regex(/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/);
export const ProjectAvatarsResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), avatars: z.array(z.tuple([z.string(), thumbnail])) }),
  Failure,
]);

const DeviceHostSchema = z.strictObject({
  id: HostIdSchema,
  name: z.string(),
  online: z.boolean(),
  local: z.boolean(),
});

export const HostsResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), hosts: z.array(DeviceHostSchema) }),
  Failure,
]);

export const LocalTerminalRefSchema = z.strictObject({
  /** Omitted for sessions on this Mac. */
  hostId: HostIdSchema.optional(),
  workspaceId: z.string().regex(WORKSPACE_ID_RE),
  terminalId: z.string().regex(WORKSPACE_ID_RE),
});

const LocalTerminalSchema = LocalTerminalRefSchema.extend({
  title: z.string(),
  agent: z.string().nullable(),
  state: z.string().nullable(),
});

export const LocalTerminalsResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), terminals: z.array(LocalTerminalSchema) }),
  Failure,
]);

export const RemoteResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    projects: z.array(WorkspaceProjectSchema),
    terminals: z.array(LocalTerminalSchema),
  }),
  Failure,
]);

export const RemoteCreateSchema = z.strictObject({
  hostId: HostIdSchema,
  workspaceId: LocalTerminalRefSchema.shape.workspaceId,
  preset: z.enum(PRESET_IDS),
});

export const RemoteCreateResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), terminalId: LocalTerminalRefSchema.shape.terminalId }),
  Failure,
]);

/** Reveal in Finder, open in Paradev, end a session. */
export const ActionResultSchema = z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true) }), Failure]);

// ---------------------------------------------------------------- git

export const GIT_SCOPES = ['all', 'uncommitted'] as const;
export const GitScopeSchema = z.enum(GIT_SCOPES);

const NotARepo = z.strictObject({
  ok: z.literal(true),
  isRepo: z.literal(false),
  /** A sentence: not a repository, or inside one but not its top level. */
  reason: z.string(),
});

export const GitSummaryResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    isRepo: z.literal(true),
    /** Null when HEAD is detached. */
    branch: z.string().nullable(),
    detached: z.boolean(),
    /** The commit HEAD points at; null in a repository with no commits yet. */
    head: z.string().nullable(),
    /** The remote's default branch this one is compared with ("origin/main"); null when there is none. */
    baseBranch: z.string().nullable(),
    /** The commit where this branch left the base; null when there is no base. */
    mergeBase: z.string().nullable(),
  }),
  NotARepo,
  Failure,
]);

export const CHANGE_STATUSES = ['added', 'modified', 'deleted', 'renamed', 'untracked'] as const;

export const ChangedFileSchema = z.strictObject({
  /** Relative to the root, forward slashes. */
  path: z.string(),
  /** Where a renamed file was. */
  oldPath: z.string().optional(),
  status: z.enum(CHANGE_STATUSES),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  binary: z.boolean(),
  /** False when the line counts are not known (binary, or too big to count): they read 0. */
  counted: z.boolean(),
});

export const GitChangesResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    isRepo: z.literal(true),
    scope: GitScopeSchema,
    /** The base branch "all" was compared with; null when there is none (then "all" is "uncommitted"). */
    baseBranch: z.string().nullable(),
    /** The commit the working tree was compared with; null in a repository with no commits. */
    comparedWith: z.string().nullable(),
    files: z.array(ChangedFileSchema),
    totals: z.strictObject({
      /** Every changed file, including any past the cap on `files`. */
      files: z.number().int().min(0),
      additions: z.number().int().min(0),
      deletions: z.number().int().min(0),
      /** Files whose lines are not in the two sums. */
      uncounted: z.number().int().min(0),
    }),
    /** More files changed than `files` holds. */
    truncated: z.boolean(),
  }),
  NotARepo,
  Failure,
]);

export const GitDiffResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    path: z.string(),
    oldPath: z.string().nullable(),
    status: z.enum(CHANGE_STATUSES),
    /** A unified diff. Empty for a binary file. */
    patch: z.string(),
    /** The file before ("" when it did not exist) and now ("" when it is gone). Empty for a binary file. */
    oldText: z.string(),
    newText: z.string(),
    binary: z.boolean(),
    /** A side or the patch was over its size cap and was cut. */
    truncated: z.boolean(),
  }),
  Failure,
]);

// ---------------------------------------------------------------- files

export const FILE_KINDS = ['file', 'dir', 'symlink'] as const;

export const FileEntrySchema = z.strictObject({
  name: z.string(),
  /** Relative to the root, forward slashes. */
  path: z.string(),
  kind: z.enum(FILE_KINDS),
  /** Bytes, for files. */
  size: z.number().int().min(0).optional(),
  /** Git ignores it. False when git was not asked (see `ignoreChecked`). */
  ignored: z.boolean(),
  /** For a symlink: what it leads to. "outside" is never followed. */
  linkTo: z.enum(['file', 'dir', 'outside', 'missing']).optional(),
});

export const FilesListResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    /** The directory listed, relative to the root ("" is the root itself). */
    dir: z.string(),
    /** One level, directories first, `.git` left out. */
    entries: z.array(FileEntrySchema),
    /** The directory holds more entries than the cap. */
    truncated: z.boolean(),
    /** Whether git answered which entries it ignores. */
    ignoreChecked: z.boolean(),
  }),
  Failure,
]);

export const FileReadResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    path: z.string(),
    /** The file as text. Empty for a binary file. */
    text: z.string(),
    /** The whole file's size in bytes. */
    size: z.number().int().min(0),
    binary: z.boolean(),
    /** The file is bigger than the cap; `text` is its beginning. */
    truncated: z.boolean(),
  }),
  Failure,
]);

export type Workspace = z.infer<typeof WorkspaceSchema>;
export type WorkspaceProject = z.infer<typeof WorkspaceProjectSchema>;
export type ProjectAvatarsResult = z.infer<typeof ProjectAvatarsResultSchema>;
export type WorkspaceSource = (typeof WORKSPACE_SOURCES)[number];
export type WorkspacesResult = z.infer<typeof WorkspacesResultSchema>;
export type DeviceHost = z.infer<typeof DeviceHostSchema>;
export type HostsResult = z.infer<typeof HostsResultSchema>;
export type RemoteResult = z.infer<typeof RemoteResultSchema>;
export type RemoteCreate = z.infer<typeof RemoteCreateSchema>;
export type RemoteCreateResult = z.infer<typeof RemoteCreateResultSchema>;
export type LocalTerminalRef = z.infer<typeof LocalTerminalRefSchema>;
export type LocalTerminal = z.infer<typeof LocalTerminalSchema>;
export type LocalTerminalsResult = z.infer<typeof LocalTerminalsResultSchema>;
export type ActionResult = z.infer<typeof ActionResultSchema>;
export type GitScope = z.infer<typeof GitScopeSchema>;
export type GitSummaryResult = z.infer<typeof GitSummaryResultSchema>;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export type ChangedFile = z.infer<typeof ChangedFileSchema>;
export type GitChangesResult = z.infer<typeof GitChangesResultSchema>;
export type GitDiffResult = z.infer<typeof GitDiffResultSchema>;
export type FileEntry = z.infer<typeof FileEntrySchema>;
export type FilesListResult = z.infer<typeof FilesListResultSchema>;
export type FileReadResult = z.infer<typeof FileReadResultSchema>;
