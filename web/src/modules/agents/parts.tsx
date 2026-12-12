import { useQuery } from '@tanstack/react-query';
import { Context } from '@/components/ui/context';
import { CitedText } from '@/components/ui/inline-citation';
import { Sources, type Source } from '@/components/ui/sources';
import { Subagent, type SubagentStatus } from '@/components/ui/subagent';
import { AgentAvatar } from '@/avatars';
import { agentsQuery, runQuery, type Message } from './api';
import { cost } from './model';
import { partsOf } from './thread-state';
import { registerToolRenderer, type ToolRendererProps } from './tool-renderers';

/**
 * The W5 chat parts (M05 §3.2, U08): brain citations under replies
 * (`sources`, `inline-citation`), delegated runs (`subagent`), and the
 * context meter (`context`). The model selector lives in the agent sheet.
 */

/** A link that points into the brain (OptimalEngine), as a brain tool returns it. */
export function isBrainLink(href: string): boolean {
  return href.startsWith('optimal://') || href.startsWith('/brain');
}

/**
 * The sources a reply cites: the brain links of the tool rows in the same
 * run, numbered in reading order (each href once). [n] markers in the reply
 * refer to them.
 */
export function citationSources(all: Message[], reply: Message): Source[] {
  if (!reply.run_id) return [];
  const out: Source[] = [];
  const seen = new Set<string>();
  for (const m of all) {
    if (m.role !== 'tool' || m.run_id !== reply.run_id) continue;
    const { tool } = partsOf(m);
    if (!tool || tool.status !== 'ok') continue;
    const brainTool = tool.tool.startsWith('brain_');
    for (const l of tool.links ?? []) {
      if (!(brainTool || isBrainLink(l.href)) || seen.has(l.href)) continue;
      seen.add(l.href);
      out.push({ n: out.length + 1, title: l.label || l.href, uri: l.href, kind: isBrainLink(l.href) ? 'file' : 'web' });
    }
  }
  return out;
}

function openSource(src: Source | { n: number }) {
  const s = src as { uri?: string };
  if (!s.uri) return;
  if (s.uri.startsWith('/')) window.location.assign(s.uri);
  else if (s.uri.startsWith('optimal://')) window.location.assign(`/brain/files?uri=${encodeURIComponent(s.uri)}`);
  else window.open(s.uri, '_blank', 'noopener');
}

/** A reply with its citations: [n] chips inline, the sources listed under it. */
export function CitedReply({ text, sources }: { text: string; sources: Source[] }) {
  return (
    <div className="flex flex-col gap-2" data-testid="cited-reply">
      <span>
        <CitedText text={text} sources={sources} onOpen={openSource} />
      </span>
      <Sources sources={sources} onOpen={openSource} label="From the brain" />
    </div>
  );
}

// ---- delegated runs (agents_delegate) ----

function runIdOf(links: { href: string }[] | undefined): string | null {
  for (const l of links ?? []) {
    const m = /[?&]run=([0-9a-f-]{36})/.exec(l.href);
    if (m) return m[1]!;
  }
  return null;
}

export function subagentStatus(run: { status: string; ok: boolean | null } | undefined): SubagentStatus {
  switch (run?.status) {
    case undefined:
    case 'queued':
      return 'queued';
    case 'running':
      return 'running';
    case 'waiting_approval':
      return 'awaiting';
    case 'done':
      return run.ok === false ? 'error' : 'done';
    default:
      return 'error';
  }
}

/** agents_delegate's row: the other agent, the request, and its run as it goes. */
export function DelegateRow({ part }: ToolRendererProps) {
  const runId = runIdOf(part.links);
  const live = (s: string | undefined) => s === 'queued' || s === 'running';
  const q = useQuery({
    ...runQuery(runId ?? ''),
    enabled: !!runId,
    refetchInterval: (query) => (live(query.state.data?.status) ? 2000 : false),
  });
  const run = q.data;
  const args = (part.args ?? {}) as { slug?: string; request?: string };
  const name = part.summary.replace(/^Sent to /, '').replace(/ as a task\.?$/, '') || args.slug || 'Another agent';
  const href = part.links?.[0]?.href;
  // W05-12 (L-W05-2): the agent's character in the kit's avatar slot, never its initials. The run names the
  // agent once it exists; before that the slug the call named finds it in the roster.
  const roster = useQuery(agentsQuery);
  const slug = args.slug?.replace(/^@/, '');
  const target = roster.data?.find((a) => (run?.agent_id ? a.id === run.agent_id : a.slug === slug));
  return (
    <Subagent
      data-testid="subagent"
      agent={{ name: target?.name ?? name, avatar: target ? <AgentAvatar agent={target} size="sm" state={subagentStatus(run) === 'running' ? 'working' : 'idle'} decorative /> : null }}
      request={args.request ?? part.args_summary ?? ''}
      status={subagentStatus(run)}
      result={run?.summary ? run.summary : run?.error_message ?? undefined}
      onOpen={href ? () => window.location.assign(href) : undefined}
      openLabel="Open the run"
    />
  );
}

let registered = false;
/** Register M05's own tool renderers once (the thread view calls it). */
export function registerAgentRenderers() {
  if (registered) return;
  registered = true;
  registerToolRenderer('agents_delegate', DelegateRow);
}

// ---- the context meter ----

/** Context windows of the models in the price table (input tokens). */
export const CONTEXT_WINDOWS: Record<string, number> = {
  'claude-opus-5-5': 1_000_000,
  'claude-sonnet-5-5': 1_000_000,
  'claude-haiku-5-5': 1_000_000,
};

export function contextWindow(model: string | null | undefined): number | null {
  if (!model) return null;
  const bare = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model;
  return CONTEXT_WINDOWS[bare] ?? null;
}

export type LastUsage = { tokens_in: number; tokens_out: number; cost_cents: number | null; model: string | null };

/** How full the last turn's prompt was. Absent until a turn reports its usage, and for unknown models. */
export function ContextMeter({ usage, fallbackModel }: { usage: LastUsage | null; fallbackModel?: string | null }) {
  const model = usage?.model ?? fallbackModel ?? null;
  const window = contextWindow(model);
  if (!window) return null;
  return (
    <span data-testid="context-meter" className="inline-flex">
      <Context
        used={usage ? usage.tokens_in : null}
        window={window}
        model={model ?? undefined}
        cost={usage ? cost(usage.cost_cents) : null}
        parts={usage ? [{ label: 'Last prompt', tokens: usage.tokens_in }, { label: 'Last reply', tokens: usage.tokens_out }] : []}
      />
    </span>
  );
}

