import { API_BASE_URL } from '@/api/config';
import { CSRF_HEADER, getCsrfToken } from '@/api/csrf';
import { getWorkspaceId } from '@/api/workspace';
import { errorBodyMessage, reach } from '@/lib/api-error';
import type { FosLocalFs } from '@/lib/launch';

/**
 * Where the IDE editor reads and writes (W13-16, W13-18): M06's files routes
 * for cloud computers and sandboxes, or window.fos.local.fs for This Mac.
 * Saves carry the file's tag, so a change made underneath is never
 * overwritten without asking.
 */

/** Text files up to this size open in the editor; larger ones offer Download (§4.3). */
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;

/** The tag of a file that doesn't exist yet. */
export const NEW_FILE_ETAG = 'new';

export type IdeEntry = { name: string; path: string; isDir: boolean; size: number };

export type ReadResult =
  | { kind: 'text'; text: string; etag: string | null; size: number }
  | { kind: 'too_large'; size: number }
  | { kind: 'binary'; size: number };

export type WriteResult = { kind: 'saved'; etag: string | null; size: number } | { kind: 'conflict'; currentEtag: string | null };

export interface FileSource {
  /** Stable per target, for the listing's query key. */
  key: string;
  /** The tree's root path and its label. */
  root(): Promise<{ path: string; label: string }>;
  list(dir: string): Promise<IdeEntry[]>;
  /** `size` is the listing's, so a large file is refused before any byte moves. */
  read(path: string, size: number): Promise<ReadResult>;
  write(path: string, text: string, etag: string | null): Promise<WriteResult>;
  /** Present when the file can leave as a download (cloud machines). */
  download?: (path: string) => Promise<void>;
}

/** Text, or null for binary: a NUL byte, or bytes that aren't UTF-8. */
export function decodeText(bytes: Uint8Array): string | null {
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export class IdeFileError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'IdeFileError';
    this.status = status;
    this.code = code;
  }
}

const P = '/api/v1/fos/compute';

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '', ...extra };
}

async function failure(res: Response, what: string): Promise<IdeFileError> {
  const body: unknown = await res.json().catch(() => null);
  const { message, code } = errorBodyMessage(body);
  return new IdeFileError(message ?? `${what} failed (HTTP ${res.status}).`, res.status, code);
}

/** M06's /files and /files/content for one running cloud machine. */
export function computeFiles(id: string, fetcher: typeof fetch = (...a) => globalThis.fetch(...a)): FileSource {
  const base = `${API_BASE_URL}${P}/computers/${encodeURIComponent(id)}`;
  return {
    key: `compute:${id}`,
    root: async () => ({ path: '/workspace', label: '/workspace' }),
    list: async (dir) => {
      const res = await reach(() => fetcher(`${base}/files?${new URLSearchParams({ path: dir })}`, { credentials: 'include', headers: headers() }));
      if (!res.ok) throw await failure(res, 'Listing files');
      const body = (await res.json()) as { items: { name: string; path: string; size: number; is_dir: boolean }[] };
      return body.items.map((f) => ({ name: f.name, path: f.path, isDir: f.is_dir, size: f.size }));
    },
    read: async (path, size) => {
      if (size > MAX_EDIT_BYTES) return { kind: 'too_large', size };
      const res = await reach(() => fetcher(`${base}/files/content?${new URLSearchParams({ path })}`, { credentials: 'include', headers: headers() }));
      if (!res.ok) throw await failure(res, 'Opening the file');
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > MAX_EDIT_BYTES) return { kind: 'too_large', size: bytes.byteLength };
      const text = decodeText(bytes);
      if (text === null) return { kind: 'binary', size: bytes.byteLength };
      return { kind: 'text', text, etag: res.headers.get('ETag'), size: bytes.byteLength };
    },
    write: async (path, text, etag) => {
      const token = await getCsrfToken();
      const h = headers({ 'Content-Type': 'application/octet-stream' });
      if (token) h[CSRF_HEADER] = token;
      // No tag (the server sent none) keeps today's plain upload.
      if (etag) h['If-Match'] = etag;
      const res = await reach(() => fetcher(`${base}/files/content?${new URLSearchParams({ path })}`, { method: 'PUT', credentials: 'include', headers: h, body: text }));
      const body: unknown = await res.json().catch(() => null);
      if (res.status === 409) {
        const err = body && typeof body === 'object' ? (body as { error?: { code?: string; detail?: { current_etag?: string } } }).error : undefined;
        if (err?.code === 'file_changed') return { kind: 'conflict', currentEtag: err.detail?.current_etag ?? null };
      }
      if (!res.ok) {
        const { message, code } = errorBodyMessage(body);
        throw new IdeFileError(message ?? `Saving failed (HTTP ${res.status}).`, res.status, code);
      }
      const b = (body ?? {}) as { size?: number; etag?: string };
      return { kind: 'saved', etag: b.etag ?? res.headers.get('ETag'), size: b.size ?? new TextEncoder().encode(text).byteLength };
    },
    download: async (path) => {
      const res = await reach(() => fetcher(`${base}/files/content?${new URLSearchParams({ path })}`, { credentials: 'include', headers: headers() }));
      if (!res.ok) throw await failure(res, 'Downloading');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = path.split('/').pop() ?? 'file';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    },
  };
}

/**
 * This Mac's files (window.fos.local.fs), rooted at the FounderOS home
 * folder. Paths are relative to the root ('' is the root). Electron main
 * resolves every path with realpath and refuses anything outside it.
 */
export function localFiles(fs: FosLocalFs): FileSource {
  return {
    key: 'local',
    root: async () => {
      const r = await fs.root();
      return { path: '', label: r.name || r.root };
    },
    list: async (dir) => (await fs.list(dir)).items.map((f) => ({ name: f.name, path: f.path, isDir: f.isDir, size: f.size })),
    read: async (path, size) => {
      if (size > MAX_EDIT_BYTES) return { kind: 'too_large', size };
      const r = await fs.read(path);
      if ('error' in r) return { kind: r.error, size: r.size };
      return { kind: 'text', text: r.text, etag: r.etag, size: r.size };
    },
    write: async (path, text, etag) => {
      const r = await fs.write(path, text, etag ?? NEW_FILE_ETAG);
      if ('error' in r) return { kind: 'conflict', currentEtag: r.currentEtag };
      return { kind: 'saved', etag: r.etag, size: r.size };
    },
  };
}

export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
