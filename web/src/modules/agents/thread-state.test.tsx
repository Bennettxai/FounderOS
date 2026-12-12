import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentAvatar } from '@/avatars';
import { deriveState, type AvatarState } from '@/avatars/state';
import { emptyThread, reduceThread, threadAvatarInput, type StreamEvent, type ThreadState } from './thread-state';

/** W05-04: the avatar's data-state changes once per stream start and end, never per token. */
afterEach(cleanup);
const AGENT = 'agent-ada';
let n = 0;
const ev = (event: string, data: Record<string, unknown>): StreamEvent => ({ id: `1.${++n}`, event, data });
const msg = (over: Record<string, unknown>) => ({
  id: 'm-reply', thread_id: 't', seq: 2, role: 'assistant', content: 'done', parts: [], author_user_id: null, agent_id: AGENT, run_id: 'r1', routed_agent_id: AGENT,
  route_reason: 'direct', route_note: null, screen_context: null, status: 'done', error_code: null, error_message: null, edited_at: null, created_at: '2026-11-22T10:00:00Z', ...over,
});

function states(events: StreamEvent[]): AvatarState[] {
  let s: ThreadState = emptyThread;
  const out: AvatarState[] = [deriveState({ status: 'idle', ...threadAvatarInput(s, AGENT) })];
  for (const e of events) {
    s = reduceThread(s, e);
    out.push(deriveState({ status: 'idle', ...threadAvatarInput(s, AGENT) }));
  }
  return out;
}
const changes = (xs: AvatarState[]) => xs.filter((x, i) => i > 0 && x !== xs[i - 1]);

const reply = (tokens: number): StreamEvent[] => [
  ev('run.started', { run_id: 'r1', agent_id: AGENT, message_id: 'm-reply', model: 'm' }),
  ...Array.from({ length: tokens }, (_, i) => ev('token', { run_id: 'r1', message_id: 'm-reply', text: ` w${i}` })),
  ev('message.done', msg({})),
  ev('run.done', { run_id: 'r1', status: 'done' }),
];

describe('avatar state from the thread stream', () => {
  it('talks from stream start to end: two changes for 200 tokens', () => {
    const xs = states(reply(200));
    expect(changes(xs)).toEqual(['talking', 'idle']);
  });

  it('works while a tool runs, then talks, then rests', () => {
    const xs = states([
      ev('run.started', { run_id: 'r1', agent_id: AGENT, message_id: 'm-reply', model: 'm' }),
      ev('tool.call', { run_id: 'r1', step: 1, tool: 'brain_search', class: 'read', args_summary: 'q' }),
      ev('tool.result', { run_id: 'r1', step: 1, tool: 'brain_search', status: 'ok', summary: '2 notes' }),
      ...Array.from({ length: 30 }, (_, i) => ev('token', { run_id: 'r1', text: `t${i}` })),
      ev('run.done', { run_id: 'r1', status: 'done' }),
    ]);
    expect(changes(xs)).toEqual(['talking', 'working', 'talking', 'idle']);
  });

  it('waits on approval while a tool row is pending', () => {
    const tool = msg({ id: 'm-tool', seq: 1, role: 'tool', content: 'Waiting', parts: [{ type: 'tool', run_id: 'r1', step: 1, tool: 'x', class: 'write', status: 'pending_approval', summary: '' }] });
    const xs = states([
      ev('run.started', { run_id: 'r1', agent_id: AGENT, message_id: 'm-reply', model: 'm' }),
      ev('tool.call', { run_id: 'r1', step: 1, tool: 'x', class: 'write' }),
      ev('approval.required', { run_id: 'r1', step: 1 }),
      ev('message.created', tool),
      ev('run.done', { run_id: 'r1', status: 'done' }),
    ]);
    expect(xs[xs.length - 1]).toBe('waiting');
    expect(threadAvatarInput(emptyThread, 'someone-else').pendingApproval).toBe(false);
  });

  it('writes data-state once per change while rendering every token', () => {
    const events = reply(120);
    let s: ThreadState = emptyThread;
    const view = (st: ThreadState) => <AgentAvatar agent={{ id: AGENT, name: 'Ada' }} derive={{ status: 'idle', ...threadAvatarInput(st, AGENT) }} />;
    const { container, rerender } = render(view(s));
    const root = container.querySelector('[data-agent-avatar]')!;
    const writes: string[] = [];
    // Each record's old value: the state it left.
    const mo = new MutationObserver((list) => {
      for (const m of list) if (m.attributeName === 'data-state') writes.push(String(m.oldValue));
    });
    mo.observe(root, { attributes: true, attributeOldValue: true });
    for (const e of events) {
      s = reduceThread(s, e);
      act(() => rerender(view(s)));
    }
    for (const m of mo.takeRecords()) if (m.attributeName === 'data-state') writes.push(String(m.oldValue));
    mo.disconnect();
    // Two writes for 120 tokens: idle to talking at the start, talking to idle at the end.
    expect(writes).toEqual(['idle', 'talking']);
    expect(root.getAttribute('data-state')).toBe('idle');
  });
});
