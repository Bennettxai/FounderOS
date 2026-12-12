import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { studioKeys, type Edit, type Ref, type Run } from '../api';
import { refKey } from '../model';
import { fireEvent } from '@testing-library/react';
import { approvalRenderer } from '@/modules/agents/tool-renderers';
import { CARD_KINDS, STUDIO_PROPOSALS, StudioApproval, StudioCard, StudioToolRenderer, cardOf, receiptOf, registerStudioRenderers, type CardKind } from './index';
import type { CardJson } from './shared';

/**
 * M02-T04, the card contract harness: every card kind renders from a ref on
 * fixture data, live and deleted. A deleted object keeps its snapshot,
 * greyed, with "No longer exists".
 */
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const NOW = '2026-11-23T10:00:00Z';
const edit: Edit = {
  id: 'e1', kind: 'video', name: 'Austin reel', name_state: 'provisional', format: 'short-form', stage: 'review', display_stage: 'review', progress: null, stage_changed_at: NOW,
  idea_id: null, style_id: null, due_on: '2026-11-24', owner_user_id: 'u1', handoff: 'owner_only', handoff_at: null, handoff_user_id: null, set_aside: false, pillar: null,
  approved_version: null, approved_at: null, approved_by: null, created_by: 'u1', created_at: NOW, updated_at: NOW, duration_s: 42, latest_version: 3, open_jobs: 0, open_notes: 2,
  poster_url: null, preview_url: null, shoot_ids: ['s1'],
};
const run: Run = {
  id: 'r1', job_id: 'j1', edit_id: 'e1', worker_id: 'w1', origin: 'job', kind: 'revise', label: 'Austin reel v4', format: 'short-form', phase: 'Rendering', phase_index: 3, phase_count: 5,
  unit: 'frames', done: 1200, total: 2400, pct: 0.5, eta_s: null, message: 'Rendering the final', steps: [], samples: [], segments: [], question: null, answer: null, answered_by: null, answered_at: null,
  outcome: null, error: null, started_at: NOW, updated_at: NOW, finished_at: null,
};

const IDEA = {
  id: 'i1', title: 'Night routine in Austin', day: null, pillar: 'Lifestyle', hook: '', body: '', format: '', cta: '', tam: '', type: 'main', length_s: null, platforms: [],
  notes: '', footage_url: '', edit_id: null, archived: false, created_at: NOW, updated_at: NOW, shoot_ids: [], tags: ['night'], source: 'chat', captured_from: null,
  merged_into: null, used_count: 0, last_used_at: null, archived_at: null, made: false,
};

const FIXTURES: Record<CardKind, CardJson> = {
  edit: { kind: 'edit', ref: { kind: 'edit', id: 'e1', version: 3 }, snapshot: edit, versions: [], open_notes: [], latest_run: null, posts: [] },
  edit_list: { kind: 'edit_list', filter: { stage: ['review'] }, items: [{ id: 'e1', kind: 'edit', name: 'Austin reel', stage: 'review', version: 3, open_notes: 2, due_on: null, poster_url: null, preview_url: null, score: 1, why: ['shoot Austin'] }] },
  compare: { kind: 'compare', ref: { kind: 'edit', id: 'e1' }, compare: { a: null, b: null, resolved_between: [] } },
  files: { kind: 'files', ref: { kind: 'edit', id: 'e1' }, versions: [], clips: [{ clip_id: 'c1', filename: 'C0001.MP4', path: 'Austin/C0001.MP4', duration_ms: 12000, size_bytes: 2_000_000, url: null }] },
  notes: { kind: 'notes', ref: { kind: 'edit', id: 'e1', version: 3 }, notes: [{ id: 'n1', edit_id: 'e1', version: 3, at_ms: 14000, body: 'cut the pause', status: 'open', reason: null, job_id: null, lesson: null, scope: null, author_kind: 'user', author_user_id: 'u1', resolved_by: null, resolved_at: null, created_at: NOW, updated_at: NOW }] },
  shots: { kind: 'shots', mode: 'hybrid', items: [{ shot_id: 'sh1', clip_id: 'c1', shoot_id: 's1', shoot_title: 'Austin', filename: 'C0001.MP4', t_in_ms: 2000, t_out_ms: 9000, thumb_url: null, caption: 'Night walk downtown', tags: { shot_type: ['wide'] }, time_of_day: 'night', setting: 'outdoor', transcript_snippet: null, score: 1, why: [], edl_clip: { src: 'c1', in: 2, out: 9 } }] },
  photos: { kind: 'photos', items: [{ photo_id: 'p1', clip_id: 'c2', thumb_url: null, caption: 'Skyline', tags: {}, score: 1 }] },
  run: { kind: 'run', ref: { kind: 'run', id: 'r1' }, snapshot: { ...run, outcome: 'done' } },
  runs: { kind: 'runs', runs: [{ kind: 'run', ref: { kind: 'run', id: 'r1' }, snapshot: { ...run, outcome: 'done' } }] },
  question: { kind: 'question', ref: { kind: 'run', id: 'r1' }, question: 'Use the second take?' },
  brief: { kind: 'brief', brief: { computed_at: NOW, lines: [{ key: 'review', count: 1, items: [{ ref: { kind: 'edit', id: 'e1' }, snapshot: { name: 'Austin reel' } }] }] } },
  pick: { kind: 'pick', candidates: [{ ref: { kind: 'edit', id: 'e1' }, snapshot: { name: 'Austin reel', display_stage: 'review' } }, { ref: { kind: 'edit', id: 'e2' }, snapshot: { name: 'Austin teaser', display_stage: 'finished' } }] },
  rule_draft: { kind: 'rule_draft', text: 'Never put captions over my face', why: 'It hides me', scope: 'global', hard: true, category: 'captions' },
  not_configured: { kind: 'not_configured', capability: 'people', message: "People aren't indexed. Faces are off in this build.", setup: null },
  idea: { kind: 'idea', idea: IDEA, looks_like: [{ id: 'i2', title: 'Night routine', similarity: 0.7, via: 'trigram' }] },
  idea_list: { kind: 'idea_list', filter: { q: 'night' }, items: [IDEA], index: 'postgres', oe: null, more: false },
};

function refsOf(card: CardJson): Ref[] {
  const out: Ref[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as Record<string, unknown>;
    if (o.ref && typeof o.ref === 'object' && typeof (o.ref as Ref).id === 'string') out.push(o.ref as Ref);
    Object.values(o).forEach(walk);
  };
  walk(card);
  return out;
}

function harness(ui: ReactNode, card: CardJson, exists: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  for (const r of refsOf(card)) {
    const snap = r.kind === 'edit' ? edit : r.kind === 'run' ? { ...run, outcome: 'done' } : null;
    qc.setQueryData(studioKeys.refs([refKey(r)]), { items: [{ ref: r, exists, snapshot: snap }], next_cursor: null });
  }
  const root = createRootRoute({ component: () => <TooltipProvider>{ui}</TooltipProvider> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe('every card kind renders from its ref, live and gone (M02-T04)', () => {
  // Nothing may reach the network in this harness.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 599 })));
  for (const kind of Object.keys(CARD_KINDS) as CardKind[]) {
    for (const exists of [true, false]) {
      it(`${kind} · ${exists ? 'live' : 'gone'}`, async () => {
        const card = FIXTURES[kind];
        harness(<StudioCard card={card} />, card, exists);
        const el = await screen.findByTestId('studio-card');
        expect(el.getAttribute('data-kind')).toBe(kind);
        expect(el.textContent?.length ?? 0).toBeGreaterThan(0);
        const refd = kind === 'edit' || kind === 'run' || kind === 'runs';
        if (refd) expect(!!el.querySelector('[data-testid="card-gone"]')).toBe(!exists);
        else expect(el.querySelector('[data-testid="card-gone"]')).toBeNull();
      });
    }
  }

  it('a gone edit keeps its snapshot, greyed, with its actions hidden', async () => {
    harness(<StudioCard card={FIXTURES.edit} />, FIXTURES.edit, false);
    expect(await screen.findByText('Austin reel')).toBeTruthy();
    expect(screen.getByText('No longer exists')).toBeTruthy();
    expect(screen.queryByTestId('card-approve')).toBeNull();
  });

  it('a live review edit offers Approve; the stage reads from live data', async () => {
    harness(<StudioCard card={FIXTURES.edit} />, FIXTURES.edit, true);
    expect(await screen.findByTestId('card-approve')).toBeTruthy();
    expect(screen.getByTestId('stage-chip').textContent).toBe('Review');
  });

  it('people never become a face control: the not-configured card has no Set up', async () => {
    harness(<StudioCard card={FIXTURES.not_configured} />, FIXTURES.not_configured, true);
    expect(await screen.findByText("People aren't indexed. Faces are off in this build.")).toBeTruthy();
    expect(screen.queryByText('Set up')).toBeNull();
  });
});

describe('the studio_* tool renderer (R4)', () => {
  const message = (parts: Record<string, unknown>[], role = 'tool') =>
    ({ id: 'm1', thread_id: 't1', seq: 4, role, author_user_id: null, agent_id: null, run_id: null, content: 'Note saved.', parts, routed_agent_id: null, route_reason: null, route_note: null, screen_context: null, status: 'done', error_code: null, error_message: null, edited_at: null, created_at: NOW }) as never;

  it('finds the card on the tool part, or on a later tool part of a system or receipt message', () => {
    const card = { kind: 'brief', brief: { lines: [] } };
    expect(cardOf({ type: 'tool', card }, [])).toBe(card);
    expect(cardOf({ type: 'tool' }, [{ type: 'receipt' }, { type: 'tool', card }])).toBe(card);
    expect(receiptOf([{ type: 'receipt', action_id: 'a1' }])?.action_id).toBe('a1');
  });

  it('draws a receipt with Undo and its countdown while undo_until is ahead', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-23T10:00:00Z'), shouldAdvanceTime: true });
    const parts = [{ type: 'receipt', action_id: 'a1', tool: 'studio_add_note', ok: true, summary: 'Note saved at 0:14.', undo_until: '2026-11-23T10:10:00Z' }];
    const part = { type: 'tool', run_id: 'r', step: 1, tool: 'studio_add_note', class: 'write', status: 'ok', summary: 'Note saved at 0:14.' } as never;
    harness(<StudioToolRenderer part={part} message={message(parts, 'receipt')} />, { kind: 'x' }, true);
    expect(await screen.findByText('Note saved at 0:14.')).toBeTruthy();
    expect(screen.getByTestId('receipt-undo').textContent).toBe('Undo · 10:00 left');
  });

  it('an expired receipt shows no Undo; a failed one shows its error', async () => {
    const parts = [{ type: 'receipt', action_id: 'a1', tool: 'studio_approve', ok: false, summary: 'Approve refused', error: 'Approve is refused while notes are open.', undo_until: null }];
    const part = { type: 'tool', run_id: 'r', step: 1, tool: 'studio_approve', class: 'write', status: 'ok', summary: '' } as never;
    harness(<StudioToolRenderer part={part} message={message(parts, 'receipt')} />, { kind: 'x' }, true);
    expect(await screen.findByText('Approve is refused while notes are open.')).toBeTruthy();
    expect(screen.queryByTestId('receipt-undo')).toBeNull();
  });
});

describe("Studio's approval renderer (M02-C11, §7.3)", () => {
  const approval = (o: Record<string, unknown> = {}) =>
    ({
      id: 'ap1',
      kind: 'studio.request_revision',
      class: 'spend',
      summary: 'Studio asks for approval in a private chat',
      estimate_cents: 40,
      statement: 'Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)',
      expires_at: '2026-11-23T12:00:00Z',
      status: 'pending',
      reason: null,
      reason_required: true,
      payload: {
        tool: 'studio_request_revision',
        args: { targets: ['e1', 'e2'], ask: 'swap the B-roll at 0:14', shots: [{ shot_id: 'sh1', at_ms: 14000 }], style: 'st2', worker: 'w-cloud' },
        summary_detail: 'Request a revision of 2 videos',
        effects: ['Starts a render on Studio worker 2', 'Changes the style (an admin or owner must confirm)'],
        targets: [
          { kind: 'edit', id: 'e1', version: 3 },
          { kind: 'edit', id: 'e2', version: 1 },
        ],
        shots: [{ shot_id: 'sh1', clip_id: 'c1', filename: 'C0007.MP4', t_in_ms: 3000, t_out_ms: 9000, at_ms: 14000 }],
        style: { id: 'st2', name: 'Night vlog' },
        cost: { cents: 40, statement: 'Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)' },
        ...o,
      },
    }) as never;
  const view = (card: unknown, onApprove = vi.fn(async () => undefined), onReject = vi.fn()) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(studioKeys.refs([refKey({ kind: 'edit', id: 'e1' }), refKey({ kind: 'edit', id: 'e2' })]), {
      items: [
        { ref: { kind: 'edit', id: 'e1', version: 3 }, exists: true, snapshot: edit },
        { ref: { kind: 'edit', id: 'e2', version: 1 }, exists: true, snapshot: { ...edit, id: 'e2', name: 'Austin teaser' } },
      ],
      next_cursor: null,
    });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <StudioApproval card={card as never} part={null} message={{} as never} onApprove={onApprove} onReject={onReject} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return { onApprove, onReject };
  };

  it('is the renderer for every studio.* proposal kind', () => {
    registerStudioRenderers();
    for (const kind of STUDIO_PROPOSALS) expect(approvalRenderer({ kind, payload: {} })).toBe(StudioApproval);
    expect(approvalRenderer({ kind: 'agents.dispatch', payload: {} })).toBeUndefined();
  });

  it('shows the summary, effects, each target, each shot, the style change, the cost line and the exact args', async () => {
    view(approval());
    expect(screen.getByRole('group', { name: 'Request a revision of 2 videos' })).toBeTruthy();
    expect(screen.getByTestId('approval-effects').textContent).toContain('Starts a render on Studio worker 2');
    expect(screen.getAllByTestId('approval-target').map((t) => t.textContent)).toEqual(['Austin reel v3', 'Austin teaser v1']);
    expect(screen.getByTestId('approval-shot').textContent).toBe('C0007.MP4 0:03 to 0:09 · at 0:14');
    expect(screen.getByTestId('approval-style').textContent).toContain('Changes the style to Night vlog');
    expect(screen.getByTestId('approval-cost').textContent).toContain('Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)');
    expect(screen.getByRole('group', { name: 'Request a revision of 2 videos' }).textContent).toContain('$0.40');
    fireEvent.click(screen.getByTestId('approval-args-toggle'));
    expect((await screen.findByText(/"worker": "w-cloud"/)).textContent).toContain('"at_ms": 14000');
  });

  it('no cost line when none is known; Confirm and Reject are the host’s', async () => {
    const { onApprove, onReject } = view({ ...(approval({ cost: null, shots: undefined, style: undefined }) as object), estimate_cents: null, statement: null });
    expect(screen.queryByTestId('approval-cost')).toBeNull();
    expect(screen.queryByTestId('approval-shot')).toBeNull();
    expect(screen.queryByTestId('approval-style')).toBeNull();
    // Reject first: a pending Confirm holds Reject until it settles.
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onReject).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it('a decided card shows its outcome and no buttons', () => {
    view({ ...(approval() as object), status: 'rejected', reason: 'Wrong video' });
    expect(screen.getByText('Rejected: Wrong video')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });
});
