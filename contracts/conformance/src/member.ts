// A member's HTTP client for the behavioural checks.
//
// The member credential (`--member`, or FOS_CONFORMANCE_MEMBER) is
// "<workspace-id>:<session>". FounderOS sends the session as its session
// cookie and the workspace as X-Workspace-ID, and fetches a CSRF token for
// writes from /api/v1/auth/csrf. Another server may read the same pair from
// `Authorization: Bearer <session>`, which is sent too. Nothing here is
// written to the report.
import type { CheckContext } from './runner.ts';

export const SESSION_COOKIE = 'better-auth.session_token';

export type Res = { status: number; body: unknown; text: string };

export class Member {
  readonly base: URL;
  readonly workspace: string;
  private readonly session: string;
  private csrf: { token: string; cookie: string } | null = null;

  constructor(base: URL, credential: string) {
    this.base = base;
    const i = credential.indexOf(':');
    if (i <= 0) throw new Error('the member credential is <workspace-id>:<session>');
    this.workspace = credential.slice(0, i);
    this.session = credential.slice(i + 1);
  }

  static of(ctx: CheckContext): Member {
    return new Member(ctx.base, ctx.member);
  }

  private url(path: string): string {
    return new URL(path.replace(/^\//, ''), this.base.href.endsWith('/') ? this.base : new URL(this.base.href + '/')).href;
  }

  private async csrfFor(): Promise<{ token: string; cookie: string } | null> {
    if (this.csrf) return this.csrf;
    const res = await fetch(this.url('/api/v1/auth/csrf'), { headers: this.headers(false) });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { csrf_token?: string } | null;
    const set = res.headers.get('set-cookie') ?? '';
    const m = /csrf_token=([^;]+)/.exec(set);
    const token = body?.csrf_token ?? m?.[1];
    if (!token) return null;
    this.csrf = { token, cookie: m ? `csrf_token=${m[1]}` : `csrf_token=${token}` };
    return this.csrf;
  }

  private headers(json: boolean, csrf?: { token: string; cookie: string } | null): Record<string, string> {
    const h: Record<string, string> = {
      'X-Workspace-ID': this.workspace,
      Authorization: `Bearer ${this.session}`,
      Cookie: [`${SESSION_COOKIE}=${encodeURIComponent(this.session)}`, csrf?.cookie].filter(Boolean).join('; '),
      Accept: 'application/json',
    };
    if (json) h['Content-Type'] = 'application/json';
    if (csrf) h['X-CSRF-Token'] = csrf.token;
    return h;
  }

  async call(method: string, path: string, body?: unknown): Promise<Res> {
    const write = method !== 'GET' && method !== 'HEAD';
    const csrf = write ? await this.csrfFor() : null;
    const res = await fetch(this.url(path), {
      method,
      headers: this.headers(body !== undefined, csrf),
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed, text };
  }
}

/** A UUID v7 (K1 ids the client makes). */
export function uuidv7(now = Date.now()): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  let t = now;
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function errCode(r: Res): { code?: string; reason?: string } {
  const e = (r.body as { error?: { code?: string; reason?: string } } | null)?.error;
  return { code: e?.code, reason: e?.reason };
}
