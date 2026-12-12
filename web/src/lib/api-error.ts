import { API_BASE_URL } from '@/api/config';

/**
 * An API call that failed, with its HTTP status (0 when the server could not
 * be reached). Frame hooks throw these; the frame sends the user to /login on
 * any query that fails with 401.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** The message in an error body: upstream `{error: string}` or FounderOS `{error: {code, message}}`. */
export function errorBodyMessage(body: unknown): { message?: string; code?: string } {
  if (!body || typeof body !== 'object') return {};
  const e = (body as { error?: unknown; code?: unknown }).error;
  if (typeof e === 'string' && e) return { message: e, code: typeof (body as { code?: unknown }).code === 'string' ? ((body as { code: string }).code) : undefined };
  if (e && typeof e === 'object') {
    const o = e as { message?: unknown; code?: unknown };
    return { message: typeof o.message === 'string' && o.message ? o.message : undefined, code: typeof o.code === 'string' ? o.code : undefined };
  }
  return {};
}

export function apiError(status: number, body: unknown, fallback: string): ApiError {
  const { message, code } = errorBodyMessage(body);
  return new ApiError(message ?? fallback, status, code);
}

export function unreachable(): ApiError {
  return new ApiError(`FounderOS can't reach its server at ${API_BASE_URL}.`, 0, 'unreachable');
}

export function isUnauthorized(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { status?: unknown }).status === 401;
}

/** Run an API call, turning a network failure (fetch throws) into an ApiError with status 0. */
export async function reach<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof TypeError) throw unreachable();
    throw err;
  }
}
