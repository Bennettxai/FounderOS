import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setWorkspaceId } from '@/api/workspace';
import type { ApprovalCard, Message } from '@/modules/agents/api';
import { registerApprovalRenderer, registerToolRenderer, undoOpen, type ApprovalRendererProps, type ToolRendererProps } from '@/modules/agents/public';
import { ApprovalRow } from '@/modules/agents/thread-view';
import { approvalRenderer, messageRenderer } from '@/modules/agents/tool-renderers';

// The renderer hooks (R4): a module's tool renderer draws its system notices
// and receipts too, and registerApprovalRenderer draws its approval cards.

const calls = vi.hoisted(() => {
  const list: { method: string; path: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const path = new URL(req.url).pathname;
    list.push({ method: req.method, path });
    if (path === '/api/v1/auth/csrf') return Response.json({ csrf_token: 'unit-csrf' });
    return Response.json({ id: 'ap-1', status: 'approved' });
  }) as typeof fetch;
  return list;
});

function msg(over: Partial<Message>): Message {
  return {
    id: 'm1', thread_id: 't', seq: 1, role: 'system', author_user_id: null, agent_id: null, run_id: null, content: 'Saved.', parts: [],
    routed_agent_id: null, route_reason: null, route_note: null, screen_context: null, status: 'done', error_code: null, error_message: null,
    edited_at: null, created_at: '2026-11-23T10:00:00Z', ...over,
  } as Message;
}

const off: (() => void)[] = [];
afterEach(() => {
  cleanup();
  while (off.length) off.pop()!();
});

describe('registerToolRenderer: system messages and receipts', () => {
  function NoteRenderer({ part, receipt }: ToolRendererProps) {
    return (
      <div data-testid="note-card">
        {part.summary}
        {part.card?.kind ? ` [${String(part.card.kind)}]` : ''}
        {undoOpen(receipt) ? <button type="button">Undo</button> : null}
      </div>
    );
  }

  it('sends a receipt naming a registered tool to its renderer, with the receipt for Undo', () => {
    off.push(registerToolRenderer('studio_test_add_note', NoteRenderer));
    const later = new Date(Date.now() + 5 * 60_000).toISOString();
    const m = msg({ role: 'receipt', content: 'Note saved.', parts: [{ type: 'receipt', action_id: 'a1', tool: 'studio_test_add_note', ok: true, summary: 'Note saved at 0:14.', undo_until: later }] as never });
    const r = messageRenderer(m);
    expect(r?.part).toMatchObject({ type: 'tool', tool: 'studio_test_add_note', status: 'ok', summary: 'Note saved at 0:14.' });
    expect(r?.receipt?.action_id).toBe('a1');
    const C = r!.Component;
    render(<C part={r!.part} message={m} receipt={r!.receipt} />);
    expect(screen.getByTestId('note-card').textContent).toContain('Note saved at 0:14.');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it("sends a system message's tool part, with its card, to the renderer", () => {
    off.push(registerToolRenderer('studio_test_get_edit', NoteRenderer));
    const m = msg({ content: 'v3 is ready.', parts: [{ type: 'tool', tool: 'studio_test_get_edit', card: { kind: 'edit' } }] as never });
    const r = messageRenderer(m)!;
    render(<r.Component part={r.part} message={m} receipt={r.receipt} />);
    expect(screen.getByTestId('note-card').textContent).toBe('v3 is ready. [edit]');
  });

  it('leaves everything else as text: no renderer, a tool row, a past or undone Undo', () => {
    expect(messageRenderer(msg({ parts: [{ type: 'tool', tool: 'nobody_registered' }] as never }))).toBeNull();
    expect(messageRenderer(msg({ role: 'tool', parts: [{ type: 'tool', tool: 'studio_test_get_edit' }] as never }))).toBeNull();
    expect(messageRenderer(msg({ role: 'receipt', parts: [{ type: 'receipt', ok: true }] as never }))).toBeNull();
    expect(undoOpen({ undo_until: '2020-01-01T00:00:00Z' })).toBe(false);
    expect(undoOpen({ undo_until: new Date(Date.now() + 60_000).toISOString(), undone_at: '2026-11-23T10:00:00Z' })).toBe(false);
    expect(undoOpen(null)).toBe(false);
  });
});

describe('registerApprovalRenderer', () => {
  const card = (over: Partial<ApprovalCard> = {}): ApprovalCard =>
    ({ id: 'ap-1', kind: 'studio.test_start_edit', class: 'spend', summary: 'Start an edit', payload: { tool: 'studio_test_start_edit', args: { edit: 'e1' } }, estimate_cents: 120, statement: 'About $1.20.', expires_at: '2026-11-26T10:00:00Z', status: 'pending', reason: null, reason_required: false, ...over }) as ApprovalCard;
  const tool = { type: 'tool' as const, run_id: 'r', step: 1, tool: 'studio_test_start_edit', class: 'spend', status: 'pending_approval', summary: 'Waiting for approval' };
  const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

  function StartEdit({ card: c, onApprove, onReject }: ApprovalRendererProps) {
    return (
      <div data-testid="module-approval">
        {c.summary} costs {c.estimate_cents} cents
        <button type="button" onClick={() => void onApprove()}>
          Start
        </button>
        <button type="button" onClick={onReject}>
          Not now
        </button>
      </div>
    );
  }

  it('draws the module card by kind, wired to approve and to the reject dialog', async () => {
    setWorkspaceId('ws-unit');
    off.push(registerApprovalRenderer('studio.test_start_edit', StartEdit));
    let rejected = '';
    wrap(<ApprovalRow card={card()} onReject={(c) => (rejected = c.id)} part={tool} message={msg({ role: 'tool' })} />);
    expect(screen.getByTestId('approval-card').getAttribute('data-renderer')).toBe('module');
    expect(screen.getByTestId('module-approval').textContent).toContain('Start an edit costs 120 cents');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(rejected).toBe('ap-1');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/api/v1/fos/approvals/ap-1/approve')).toBe(true));
  });

  it('falls back to the tool name, then to the default card', () => {
    off.push(registerApprovalRenderer('studio_test_start_edit', StartEdit));
    expect(approvalRenderer(card({ kind: 'agents.tool_spend' }))).toBe(StartEdit);
    off.pop()!();
    expect(approvalRenderer(card({ kind: 'agents.tool_spend' }))).toBeUndefined();
    wrap(<ApprovalRow card={card({ kind: 'agents.tool_spend' })} onReject={() => undefined} part={tool} message={msg({ role: 'tool' })} />);
    expect(screen.getByTestId('approval-card').getAttribute('data-renderer')).toBeNull();
    expect(screen.getByTestId('approval-statement').textContent).toBe('About $1.20.');
    expect(() => registerApprovalRenderer('Bad Key', StartEdit)).toThrow();
  });

  it('the default card shows an estimate under a dollar in cents, never rounded to $0', () => {
    wrap(<ApprovalRow card={card({ kind: 'agents.tool_spend', estimate_cents: 40, statement: 'About 40 cents.' })} onReject={() => undefined} part={tool} message={msg({ role: 'tool' })} />);
    const text = screen.getByTestId('approval-card').textContent ?? '';
    expect(text).toContain('$0.40');
    expect(text).not.toMatch(/\$0(?![.\d])/);
  });
});
