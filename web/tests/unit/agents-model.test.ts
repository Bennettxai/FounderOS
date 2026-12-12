import { describe, expect, it } from 'vitest';
import { ago, autoApproveShown, cost, duration, groupByDepartment, initials, overdue, popStack, pushStack, sortTasks, WORKS_WITH_DEPTH } from '@/modules/agents/model';
import { railThreads, threadName } from '@/modules/agents/chats';
import { reduceThread, emptyThread } from '@/modules/agents/thread-state';
import type { Task, Thread } from '@/modules/agents/api';

// M05-U04 to U07: the pure rules the roster, the sheet and /chat share.

describe('the roster', () => {
  it('groups by department in order, then Support', () => {
    const agents = [
      { id: '1', name: 'Zed', department_id: 'd2' },
      { id: '2', name: 'Amy', department_id: 'd1' },
      { id: '3', name: 'Conductor', department_id: null },
      { id: '4', name: 'Ghost', department_id: 'gone' },
    ];
    const g = groupByDepartment(agents, [
      { id: 'd1', name: 'Growth' },
      { id: 'd2', name: 'Ops' },
      { id: 'd3', name: 'Empty' },
    ]);
    expect(g.map((x) => [x.name, x.agents.map((a) => a.name)])).toEqual([
      ['Growth', ['Amy']],
      ['Ops', ['Zed']],
      ['Support', ['Conductor', 'Ghost']],
    ]);
  });

  it('formats honestly: unknown is null, never 0', () => {
    expect(cost(null)).toBeNull();
    expect(cost(0.4)).toBe('under $0.01');
    expect(cost(250)).toBe('$2.50');
    expect(duration(undefined)).toBeNull();
    expect(duration(1200)).toBe('1.2 s');
    expect(ago(null)).toBeNull();
    expect(ago('2026-11-22T10:00:00Z', Date.parse('2026-11-22T10:30:00Z'))).toBe('30 min ago');
    expect(initials('Ada Lovelace')).toBe('AL');
  });

  it('hides the auto-approve switch for send and destroy tools', () => {
    expect(['read', 'write', 'spend', 'send', 'destroy'].filter(autoApproveShown)).toEqual(['read', 'write', 'spend']);
  });
});

describe('the Works with stack', () => {
  it('pushes, pops and stops at 10 deep', () => {
    let s = ['a'];
    s = pushStack(s, 'b');
    s = pushStack(s, 'b');
    expect(s).toEqual(['a', 'b']);
    expect(popStack(popStack(popStack(s)))).toEqual(['a']);
    for (let i = 0; i < 20; i++) s = pushStack(s, `x${i}`);
    expect(s).toHaveLength(WORKS_WITH_DEPTH);
    expect(s[s.length - 1]).toBe('x19');
  });
});

describe('tasks', () => {
  const t = (over: Partial<Task>): Task => ({ id: over.title ?? 't', status: 'open', priority: 'normal', due_at: null, created_at: '2026-11-22T10:00:00Z', ...over }) as Task;
  it('puts work in flight first, then priority, then due date', () => {
    const list = sortTasks([t({ title: 'done', status: 'done' }), t({ title: 'low', priority: 'low' }), t({ title: 'doing', status: 'doing' }), t({ title: 'high', priority: 'high' }), t({ title: 'due', due_at: '2026-11-01T00:00:00Z' })]);
    expect(list.map((x) => x.title)).toEqual(['doing', 'high', 'due', 'low', 'done']);
    expect(overdue(t({ due_at: '2026-11-01T00:00:00Z' }), Date.parse('2026-11-02T00:00:00Z'))).toBe(true);
    expect(overdue(t({ due_at: '2026-11-01T00:00:00Z', status: 'done' }), Date.parse('2026-11-02T00:00:00Z'))).toBe(false);
  });
});

describe('/chat', () => {
  const th = (over: Partial<Thread>): Thread => ({ id: over.id ?? 'x', kind: 'direct', agent: null, title: '', preview: '', last_message_at: null, ...over }) as Thread;
  it('pins Team, then newest; search filters on name and preview', () => {
    const list = [
      th({ id: 'old', agent: { id: 'a', slug: 'ada', name: 'Ada', state: 'active', builtin_key: null }, last_message_at: '2026-11-20T00:00:00Z', preview: 'pricing' }),
      th({ id: 'team', kind: 'team', title: 'Team', last_message_at: '2026-11-01T00:00:00Z' }),
      th({ id: 'new', agent: { id: 'b', slug: 'bo', name: 'Bo', state: 'active', builtin_key: null }, last_message_at: '2026-11-21T00:00:00Z' }),
    ];
    expect(railThreads(list, '').map((x) => x.id)).toEqual(['team', 'new', 'old']);
    expect(railThreads(list, 'pric').map((x) => x.id)).toEqual(['old']);
    expect(threadName(list[1]!)).toBe('Team');
  });

  it('the stream keeps the last run usage for the context meter', () => {
    let s = reduceThread(emptyThread, { id: '1.1', event: 'run.started', data: { run_id: 'r', agent_id: 'a', message_id: 'm', model: 'claude-sonnet-5-5' } });
    expect(s.model).toBe('claude-sonnet-5-5');
    s = reduceThread(s, { id: '1.2', event: 'run.done', data: { run_id: 'r', status: 'done', steps: 1, usage: { tokens_in: 900, tokens_out: 20, cost_cents: null } } });
    expect(s.usage).toEqual({ tokens_in: 900, tokens_out: 20, cost_cents: null, model: 'claude-sonnet-5-5' });
    // A run with no usage (the stub reports 0) leaves the meter unknown.
    const z = reduceThread(emptyThread, { id: '1.3', event: 'run.done', data: { run_id: 'r', status: 'done', steps: 1, usage: { tokens_in: 0, tokens_out: 0, cost_cents: 0 } } });
    expect(z.usage).toBeNull();
  });
});
