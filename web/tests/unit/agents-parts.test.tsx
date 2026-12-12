import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ModelSelector } from '@/components/ui/model-selector';
import { Subagent } from '@/components/ui/subagent';
import { CitedReply, ContextMeter, citationSources, contextWindow, isBrainLink, subagentStatus } from '@/modules/agents/parts';
import type { Message } from '@/modules/agents/api';

// M05-U08: the W5 chat parts. One snapshot per part, plus the rules that feed them.

function msg(over: Partial<Message>): Message {
  return {
    id: 'm', thread_id: 't', seq: 1, role: 'assistant', author_user_id: null, agent_id: 'a', run_id: 'run-1', content: '', parts: [],
    routed_agent_id: null, route_reason: null, route_note: null, screen_context: null, status: 'done', error_code: null, error_message: null,
    edited_at: null, created_at: '2026-11-22T10:00:00Z', ...over,
  } as Message;
}

const toolRow = (tool: string, links: { label: string; href: string }[], run = 'run-1', status = 'ok') =>
  msg({ id: `tool-${tool}-${run}`, role: 'tool', run_id: run, parts: [{ type: 'tool', run_id: run, step: 1, tool, class: 'read', status, summary: '', links }] as never });

describe('citationSources', () => {
  it('numbers the brain links of the same run, each once, in reading order', () => {
    const reply = msg({ id: 'reply', content: 'It is $49 [1] from Friday [2].' });
    const all = [
      toolRow('brain_search', [
        { label: 'Pricing notes', href: 'optimal://ws/pricing.md' },
        { label: 'Pricing notes', href: 'optimal://ws/pricing.md' },
        { label: 'Launch plan', href: '/brain/files?uri=launch' },
      ]),
      toolRow('compute_list', [{ label: 'Box', href: '/compute/1' }]),
      toolRow('brain_search', [{ label: 'Other run', href: 'optimal://ws/other.md' }], 'run-2'),
      toolRow('brain_search', [{ label: 'Failed', href: 'optimal://ws/failed.md' }], 'run-1', 'error'),
      reply,
    ];
    expect(citationSources(all, reply)).toEqual([
      { n: 1, title: 'Pricing notes', uri: 'optimal://ws/pricing.md', kind: 'file' },
      { n: 2, title: 'Launch plan', uri: '/brain/files?uri=launch', kind: 'file' },
    ]);
    expect(citationSources(all, msg({ run_id: null }))).toEqual([]);
    expect(isBrainLink('https://example.com')).toBe(false);
  });
});

describe('the parts', () => {
  const qc = new QueryClient();
  const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);

  it('sources and inline citations', () => {
    const { container } = wrap(<CitedReply text="It is $49 [1], live Friday [2]." sources={[{ n: 1, title: 'Pricing notes', uri: 'optimal://ws/pricing.md', kind: 'file' }, { n: 2, title: 'Launch plan', uri: 'optimal://ws/launch.md', kind: 'file' }]} />);
    expect(container.querySelectorAll('[data-slot="inline-citation"]')).toHaveLength(2);
    expect(container.querySelector('[data-slot="sources"]')?.textContent).toContain('Pricing notes');
    expect(container.firstChild).toMatchSnapshot();
  });

  it('subagent', () => {
    const { container } = wrap(<Subagent agent={{ name: 'Bo' }} request="Write the FAQ" status={subagentStatus({ status: 'done', ok: true })} result="Done: six questions." />);
    expect(container.textContent).toContain('Write the FAQ');
    expect(container.firstChild).toMatchSnapshot();
    expect(subagentStatus(undefined)).toBe('queued');
    expect(subagentStatus({ status: 'running', ok: null })).toBe('running');
    expect(subagentStatus({ status: 'waiting_approval', ok: true })).toBe('awaiting');
    expect(subagentStatus({ status: 'done', ok: false })).toBe('error');
    expect(subagentStatus({ status: 'interrupted', ok: false })).toBe('error');
  });

  it('model selector', () => {
    const { container } = wrap(
      <ModelSelector
        models={[{ id: 'claude-sonnet-5-5', name: 'claude-sonnet-5-5', provider: 'anthropic', cost: '$2/$10 per M tokens' }]}
        value={null}
        onValueChange={() => undefined}
        role="agent"
        roleModel="claude-sonnet-5-5"
        aria-label="Model"
      />,
    );
    expect(container.firstChild).toMatchSnapshot();
  });

  it('context meter: absent for an unknown model, unknown until a turn reports', () => {
    expect(wrap(<ContextMeter usage={null} fallbackModel="gpt-unknown" />).container.innerHTML).toBe('');
    expect(contextWindow('anthropic/claude-haiku-5-5')).toBe(1_000_000);
    const known = wrap(<ContextMeter usage={{ tokens_in: 250_000, tokens_out: 900, cost_cents: null, model: 'claude-sonnet-5-5' }} />);
    expect(known.container.querySelector('[data-testid="context-meter"]')).not.toBeNull();
    expect(known.container.firstChild).toMatchSnapshot();
  });
});
