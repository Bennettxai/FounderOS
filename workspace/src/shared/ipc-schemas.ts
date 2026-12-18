/**
 * Zod schemas for every payload the renderer sends the main process. Main
 * validates each one before acting (src/main/ipc-handlers.ts). Objects are
 * strict, so nothing extra rides along, and nothing here takes a command, a
 * URL to open or a git ref: the renderer picks from fixed choices and main
 * maps them to real values.
 *
 * The workspace calls do carry paths, under two rules main enforces against
 * the real filesystem (src/main/workspaces/roots.ts): a `root` must be one of
 * the folders main itself listed, and a `path` or `dir` is relative to its
 * root and must really be inside it. The schemas here only check the shape.
 */
import { z } from 'zod';
import { MachineKeySchema } from './machines';
import { PTY_ID_RE, RUN_ID_RE, SESSION_UUID_RE, WORKSPACE_ID_RE } from './ids';
import { PRESET_IDS } from './presets';
import { MAX_PASTED_MEDIA_BYTES } from './terminal-media';
import { isSafeExternalUrl } from './urls';
import { GitScopeSchema, HostIdSchema, LocalTerminalRefSchema } from './workspace-data';

export const MAX_PTY_WRITE = 1_000_000;
export const MAX_CHAT_MESSAGE = 100_000;
export const MAX_PATH = 4096;

const PtyId = z.string().regex(PTY_ID_RE);
const RunId = z.string().regex(RUN_ID_RE);
const Cols = z.number().int().min(2).max(1000);
const Rows = z.number().int().min(1).max(500);

const noNul = (s: string) => !s.includes('\0');

/** A workspace root as main handed it out: an absolute path. Main checks it is a listed one. */
const Root = z
  .string()
  .min(1)
  .max(MAX_PATH)
  .refine((s) => s.startsWith('/') && noNul(s), 'not a workspace root');
/** A path below a root. Main checks it stays inside. */
const RelPath = z.string().max(MAX_PATH).refine(noNul, 'not a path');

export const CwdChoiceSchema = z.enum(['home', 'repo']);

/** A remote folder is addressed by identity only. Never resolve its path here. */
export const PtyCwdSchema = z.union([
  CwdChoiceSchema,
  z.strictObject({ root: Root }),
  z.strictObject({ hostId: HostIdSchema, workspaceId: z.string().regex(WORKSPACE_ID_RE) }),
]);

export const PtyCreateSchema = z.strictObject({
  preset: z.enum(PRESET_IDS),
  cwd: PtyCwdSchema,
  attach: LocalTerminalRefSchema.optional(),
  machineKey: MachineKeySchema.optional(),
  cols: Cols,
  rows: Rows,
}).refine(({ cwd, preset, attach, machineKey }) => {
  if (machineKey) return !attach && preset === 'shell' && cwd === 'home';
  if (typeof cwd === 'string') return !attach;
  if (attach && preset !== 'shell') return false;
  if ('root' in cwd) return !attach?.hostId;
  return attach?.hostId === cwd.hostId && attach.workspaceId === cwd.workspaceId;
});

export const PtyWriteSchema = z.strictObject({ id: PtyId, data: z.string().max(MAX_PTY_WRITE) });
export const PtyResizeSchema = z.strictObject({ id: PtyId, cols: Cols, rows: Rows });
export const PtyKillSchema = z.strictObject({ id: PtyId });
export const PtyMediaSchema = z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= MAX_PASTED_MEDIA_BYTES);

export const ChatSendSchema = z.strictObject({
  message: z
    .string()
    .max(MAX_CHAT_MESSAGE)
    .refine((s) => s.trim().length > 0, 'empty message'),
  cwd: CwdChoiceSchema,
  sessionId: z.string().regex(SESSION_UUID_RE).nullable(),
});

export const ChatCancelSchema = z.strictObject({ runId: RunId });

export const OpenExternalSchema = z.strictObject({
  url: z.string().max(4096).refine(isSafeExternalUrl, 'not a web or mail link'),
});

/** reveal, git summary: a call that names a root and nothing else. */
export const RootRequestSchema = z.strictObject({ root: Root });
export const WorkspaceOpenSchema = z.strictObject({ id: z.string().regex(WORKSPACE_ID_RE) });
export const GitChangesRequestSchema = z.strictObject({ root: Root, scope: GitScopeSchema });
export const GitDiffRequestSchema = z.strictObject({ root: Root, path: RelPath.min(1), scope: GitScopeSchema });
/** `dir` is "" for the root itself. */
export const FilesListRequestSchema = z.strictObject({ root: Root, dir: RelPath });
export const FilesReadRequestSchema = z.strictObject({ root: Root, path: RelPath.min(1) });

export type CwdChoice = z.infer<typeof CwdChoiceSchema>;
export type PtyCwd = z.infer<typeof PtyCwdSchema>;
export type GitChangesRequest = z.infer<typeof GitChangesRequestSchema>;
export type GitDiffRequest = z.infer<typeof GitDiffRequestSchema>;
export type FilesListRequest = z.infer<typeof FilesListRequestSchema>;
export type FilesReadRequest = z.infer<typeof FilesReadRequestSchema>;
export type PtyCreate = z.infer<typeof PtyCreateSchema>;
export type ChatSend = z.infer<typeof ChatSendSchema>;
