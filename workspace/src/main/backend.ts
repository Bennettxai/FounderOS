/**
 * Reads the org from FounderOS on the mini. GET only, three allowlisted
 * paths, a timeout, and zod on the way in. A failure comes back as a reason
 * the BUILD tab shows as is; nothing is ever filled in. Departments and agents
 * are the org: either failing fails the read. Activity is extra: when it
 * fails the org still comes back, with the reason the feed is missing.
 */
import { ActivityResponseSchema, type ActivityEvent } from '../shared/activity';
import type { OrgResult } from '../shared/channels';
import { AgentsResponseSchema, DepartmentsResponseSchema } from '../shared/org';

export const BACKEND_PATHS = {
  departments: '/api/departments',
  agents: '/api/agents',
  activity: '/api/agents/activity',
} as const;

export type FetchResponse = { ok: boolean; status: number; json(): Promise<unknown> };
export type Fetcher = (
  url: string,
  init: { method: 'GET'; signal: AbortSignal; headers: Record<string, string> },
) => Promise<FetchResponse>;

type Reason = 'unreachable' | 'http' | 'invalid';

class Failure extends Error {
  readonly reason: Reason;
  constructor(reason: Reason, message: string) {
    super(message);
    this.reason = reason;
  }
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: string } | undefined)?.code;
  return code && !err.message.includes(code) ? `${err.message} (${code})` : err.message;
}

export async function getJson(fetcher: Fetcher, url: string, timeoutMs: number): Promise<unknown> {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, timeoutMs);
  const tooSlow = () => new Failure('unreachable', `${url} timed out after ${timeoutMs} ms`);
  try {
    let res: FetchResponse;
    try {
      res = await fetcher(url, { method: 'GET', signal: ctl.signal, headers: { accept: 'application/json' } });
    } catch (err) {
      throw timedOut ? tooSlow() : new Failure('unreachable', `${url}: ${describe(err)}`);
    }
    if (!res.ok) throw new Failure('http', `${url} answered HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw timedOut ? tooSlow() : new Failure('invalid', `${url} did not return JSON`);
    }
  } finally {
    clearTimeout(timer);
  }
}

function firstIssue(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}` : 'unexpected shape';
}

export async function fetchOrg(fetcher: Fetcher, baseUrl: string, timeoutMs = 8000): Promise<OrgResult> {
  const started = Date.now();
  const fetchedAt = new Date(started).toISOString();
  const fail = (reason: Reason, message: string): OrgResult => ({ ok: false, reason, message, url: baseUrl, fetchedAt });

  // All in parallel; the first org failure in path order is the one reported.
  const [deps, agents, feed] = await Promise.allSettled([
    getJson(fetcher, baseUrl + BACKEND_PATHS.departments, timeoutMs),
    getJson(fetcher, baseUrl + BACKEND_PATHS.agents, timeoutMs),
    getJson(fetcher, baseUrl + BACKEND_PATHS.activity, timeoutMs),
  ]);
  for (const r of [deps, agents]) {
    if (r.status === 'rejected') {
      const err = r.reason;
      return err instanceof Failure ? fail(err.reason, err.message) : fail('unreachable', describe(err));
    }
  }
  const d = DepartmentsResponseSchema.safeParse((deps as PromiseFulfilledResult<unknown>).value);
  if (!d.success) return fail('invalid', `${BACKEND_PATHS.departments} ${firstIssue(d.error)}`);
  const a = AgentsResponseSchema.safeParse((agents as PromiseFulfilledResult<unknown>).value);
  if (!a.success) return fail('invalid', `${BACKEND_PATHS.agents} ${firstIssue(a.error)}`);

  let activity: ActivityEvent[] | null = null;
  let activityError: string | null = null;
  if (feed.status === 'rejected') {
    activityError = feed.reason instanceof Error ? feed.reason.message : String(feed.reason);
  } else {
    const f = ActivityResponseSchema.safeParse(feed.value);
    if (f.success) activity = f.data.events;
    else activityError = `${BACKEND_PATHS.activity} ${firstIssue(f.error)}`;
  }

  return {
    ok: true,
    departments: d.data.departments,
    agents: a.data.agents,
    activity,
    activityError,
    url: baseUrl,
    fetchedAt,
    ms: Date.now() - started,
  };
}
