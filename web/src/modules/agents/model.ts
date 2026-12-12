import type { AgentSummary, ConnectedTool, Task } from './api';

/**
 * Pure helpers for the roster, the sheet and the work tabs (unit tested).
 * Numbers that aren't known stay absent: callers get null, never 0.
 */
export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
export type AgentStatus = AgentSummary['status'];

export const STATUS_LABEL: Record<AgentStatus, string> = {
  running: 'Running',
  idle: 'Idle',
  paused: 'Paused',
  archived: 'Archived',
  needs_setup: 'Needs setup',
  error: 'Last run failed',
};

export function statusTone(s: AgentStatus): Tone {
  switch (s) {
    case 'running':
      return 'accent';
    case 'idle':
      return 'ok';
    case 'error':
      return 'err';
    case 'needs_setup':
      return 'warn';
    default:
      return 'neutral';
  }
}

/** The avatar status dot's tone (the library's avatar status palette). */
export function dotTone(s: AgentStatus): 'ok' | 'accent' | 'warn' | 'err' | 'idle' {
  switch (s) {
    case 'running':
      return 'accent';
    case 'idle':
      return 'ok';
    case 'error':
      return 'err';
    case 'needs_setup':
      return 'warn';
    default:
      return 'idle';
  }
}

export const TIER_LABEL: Record<string, string> = { lead: 'Lead', specialist: 'Specialist', worker: 'Worker' };

export const CONN_LABEL: Record<ConnectedTool['state'], string> = {
  live: 'Live',
  key_saved: 'Key saved',
  error: 'Error',
  not_set_up: 'Not set up',
  none: 'No connection needed',
};

export function connTone(s: ConnectedTool['state']): Tone {
  return s === 'live' ? 'ok' : s === 'key_saved' ? 'accent' : s === 'error' ? 'err' : 'neutral';
}

export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join('') || 'A'
  );
}

/** "3 min ago", "2 h ago", "4 d ago"; null when there's no time. */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function when(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** A run's length, "1.2 s" or "3 min"; null when it hasn't finished. */
export function duration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || ms < 0) return null;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Cents to dollars; null (absent) when the cost isn't known. */
export function cost(cents: number | null | undefined): string | null {
  if (cents === null || cents === undefined) return null;
  if (cents > 0 && cents < 1) return 'under $0.01';
  return `$${(cents / 100).toFixed(2)}`;
}

/** Roster groups: each department in order, then Support (no department). */
export function groupByDepartment<A extends { department_id: string | null; name: string }>(
  agents: A[],
  departments: { id: string; name: string }[],
): { id: string | null; name: string; agents: A[] }[] {
  const out: { id: string | null; name: string; agents: A[] }[] = [];
  for (const d of departments) {
    const list = agents.filter((a) => a.department_id === d.id).sort((a, b) => a.name.localeCompare(b.name));
    if (list.length) out.push({ id: d.id, name: d.name, agents: list });
  }
  const known = new Set(departments.map((d) => d.id));
  const support = agents.filter((a) => !a.department_id || !known.has(a.department_id)).sort((a, b) => a.name.localeCompare(b.name));
  if (support.length) out.push({ id: null, name: 'Support', agents: support });
  return out;
}

/** Open work first, then by priority and due date. */
export function sortTasks(list: Task[]): Task[] {
  const pri: Record<string, number> = { high: 0, normal: 1, low: 2 };
  const st: Record<string, number> = { doing: 0, open: 1, blocked: 2, done: 3 };
  return [...list].sort(
    (a, b) =>
      (st[a.status] ?? 9) - (st[b.status] ?? 9) ||
      (pri[a.priority] ?? 9) - (pri[b.priority] ?? 9) ||
      (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999') ||
      b.created_at.localeCompare(a.created_at),
  );
}

export function overdue(t: Pick<Task, 'due_at' | 'status'>, now = Date.now()): boolean {
  return !!t.due_at && t.status !== 'done' && Date.parse(t.due_at) < now;
}

/** The Works with stack (§3.5): push an agent, Back pops, at most 10 deep. */
export const WORKS_WITH_DEPTH = 10;

export function pushStack(stack: string[], id: string): string[] {
  if (stack[stack.length - 1] === id) return stack;
  const next = [...stack, id];
  return next.length > WORKS_WITH_DEPTH ? next.slice(next.length - WORKS_WITH_DEPTH) : next;
}

export function popStack(stack: string[]): string[] {
  return stack.length > 1 ? stack.slice(0, -1) : stack;
}

/** A tool's auto-approve switch shows only where it can be on (§5.1): never for send or destroy. */
export function autoApproveShown(cls: string): boolean {
  return cls !== 'send' && cls !== 'destroy';
}
