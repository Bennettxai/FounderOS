/**
 * The Agents card: every agent FounderOS reports, as a board with one column
 * per pillar. Each agent is a small card with an honest status light and the
 * last thing it did; click one for its details and recent activity.
 *
 * Live data only. While FounderOS does not answer the board says so and
 * draws nothing; if a refresh fails it keeps the last good read and says when
 * that was.
 */
import { RotateCw, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { activityTone, latestPerAgent, oneLine, recentFor, type ActivityEvent } from '../../../shared/activity';
import type { OrgResult } from '../../../shared/channels';
import { buildOrg, flattenNodes, type Agent, type AgentNode, type Department } from '../../../shared/org';
import { agentTone, statusLabel } from '../../../shared/status';
import { ago, hostOf, timeOfDay } from '../../format';
import { isAgentRunning } from '../agent-map';
import { GlassAgent } from '../GlassAgent';

export type OkOrg = Extract<OrgResult, { ok: true }>;
export type FailedOrg = Extract<OrgResult, { ok: false }>;

export type OrgFeed = {
  data: OkOrg | null;
  error: FailedOrg | null;
  loading: boolean;
  refresh(): void;
};

const FAILURE_TITLE: Record<FailedOrg['reason'], string> = {
  unreachable: 'FounderOS is unreachable',
  http: 'FounderOS answered with an error',
  invalid: 'FounderOS sent something unexpected',
};

const DETAIL_ROWS = 6;

type Column = { id: string; name: string; tagline: string; agents: Agent[] };

const rosterStatus = (status: string) => status.trim().toLowerCase() === 'active' ? 'Enabled' : statusLabel(status);

export function AgentsBoard({ feed, active, moving = active }: { feed: OrgFeed; active: boolean; moving?: boolean }) {
  const { data, error, loading, refresh } = feed;
  const model = useMemo(() => (data ? buildOrg(data.departments, data.agents) : null), [data]);
  const agentsById = useMemo(() => new Map((data?.agents ?? []).map((a) => [a.id, a])), [data]);
  const deptById = useMemo(() => new Map((data?.departments ?? []).map((d) => [d.id, d])), [data]);
  const last = useMemo(() => {
    const map = new Map<string, ActivityEvent>();
    if (data?.activity) for (const e of latestPerAgent(data.activity, data.activity.length)) map.set(e.agentId, e);
    return map;
  }, [data]);
  const [selected, setSelected] = useState<string | null>(null);
  // "4m ago" keeps moving between reads.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [active, data]);

  const columns = useMemo<Column[]>(() => {
    if (!model) return [];
    const flat = (nodes: AgentNode[]) => flattenNodes(nodes).map((n) => n.agent);
    const cols: Column[] = model.pillars.map((p) => ({
      id: p.department.id,
      name: p.department.name,
      tagline: p.department.tagline,
      agents: flat(p.roots),
    }));
    if (model.unassigned.length > 0)
      cols.push({
        id: 'unassigned',
        name: 'Unassigned',
        tagline: '',
        agents: flat(model.unassigned),
      });
    return cols;
  }, [model]);

  const state = model ? (error ? 'stale' : 'ok') : error ? 'unreachable' : 'loading';
  const selectedAgent = selected ? (agentsById.get(selected) ?? null) : null;
  const portrait = (agent: Agent, size: number) => <GlassAgent id={agent.id} size={size} selected={selected === agent.id}
    running={!error && isAgentRunning(agent.status)} moving={moving} />;

  return (
    <div className="flex h-full min-h-0 flex-col text-body" data-org-state={state} data-agent-total={model?.totalAgents ?? 0}
      onKeyDown={e => {
        if (e.key !== 'Escape' || !selectedAgent) return;
        e.stopPropagation();
        e.currentTarget.querySelector<HTMLButtonElement>('[data-agent-card][aria-pressed="true"]')?.focus({ preventScroll: true });
        setSelected(null);
      }}>
      {!model && state === 'loading' ? (
        <div className="m-auto flex flex-col items-center gap-1 text-g-muted">
          <span className="text-g-ink">Loading agents</span>
          <span className="text-cap">Reading agents and pillars from FounderOS…</span>
        </div>
      ) : null}

      {!model && error ? (
        <div className="m-auto flex max-w-[520px] flex-col items-start gap-2 p-6 select-text">
          <span className="text-g-err">{FAILURE_TITLE[error.reason]}</span>
          <span className="break-words text-cap text-g-muted">{error.message}</span>
          <span className="break-words text-cap text-g-dim">
            {error.url} · tried at {timeOfDay(error.fetchedAt)}. No data is shown until it answers.
          </span>
          <Button size="sm" onClick={refresh} busy={loading}>
            <RotateCw /> Retry
          </Button>
        </div>
      ) : null}

      {model && data ? (
        <>
          <div className="flex flex-none flex-wrap items-center gap-3 px-4 pb-2 text-cap text-g-muted">
            <span className="text-g-ink">
              {model.totalAgents} {model.totalAgents === 1 ? 'agent' : 'agents'} · {model.activeAgents} enabled · {model.pillars.length} {model.pillars.length === 1 ? 'pillar' : 'pillars'}
            </span>
            {model.conductor ? (
              <AgentChip agent={model.conductor} portrait={portrait(model.conductor, 23)} selected={selected === model.conductor.id} onSelect={setSelected} />
            ) : null}
            <span className="flex-1" />
            <span className="truncate text-faint text-g-dim">
              {hostOf(data.url)} · read {timeOfDay(data.fetchedAt)} · {data.ms} ms
            </span>
            <Button size="sm" variant="ghost" onClick={refresh} busy={loading} title="Read again from FounderOS (⌘R)">
              <RotateCw /> Refresh
            </Button>
          </div>

          {error ? (
            <div
              role="status"
              className="mx-4 mb-2 flex flex-none items-center gap-3 rounded-input bg-g-well px-3 py-2 text-cap text-g-warn"
            >
              <span className="min-w-0 flex-1">
                Could not refresh: {error.message}. Showing what FounderOS reported at {timeOfDay(data.fetchedAt)}.
              </span>
              <Button size="sm" onClick={refresh} busy={loading}>
                Retry
              </Button>
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 gap-3 overflow-auto px-4 pb-4">
              {columns.map((col) => (
                <section
                  key={col.id}
                  data-pillar={col.id}
                  className="glass-well relative flex w-[210px] min-w-[190px] flex-1 flex-col rounded-well p-2"
                >
                  <svg aria-hidden="true" viewBox="0 0 200 56"
                    className="pointer-events-none absolute inset-x-0 bottom-3 hidden w-full text-g-ink opacity-[0.17] @[760px]/views:block">
                    <text data-department-backdrop="" x="100" y="28" textAnchor="middle" dominantBaseline="central"
                      fill="currentColor" fontWeight="700" fontSize={Math.min(48, 265 / col.name.length)} letterSpacing="-.035em">{col.name}</text>
                  </svg>
                  <header className="flex items-baseline gap-2 px-1.5 pb-2 pt-1">
                    <span className="truncate font-medium text-g-ink" title={col.tagline || undefined}>
                      {col.name}
                    </span>
                    <span className="text-faint text-g-dim">{col.agents.length}</span>
                  </header>
                  <div className="relative flex min-h-0 flex-col gap-1.5 overflow-y-auto">
                    {col.agents.length === 0 ? <span className="px-1.5 text-cap text-g-dim">No agents.</span> : null}
                    {col.agents.map((a) => (
                      <AgentCard
                        key={a.id}
                        agent={a}
                        portrait={portrait(a, 34)}
                        last={last.get(a.id) ?? null}
                        now={now}
                        selected={selected === a.id}
                        onSelect={setSelected}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>

            {selectedAgent ? (
              <AgentDetails
                agent={selectedAgent}
                portrait={portrait(selectedAgent, 42)}
                department={selectedAgent.departmentId ? (deptById.get(selectedAgent.departmentId) ?? null) : null}
                parent={selectedAgent.parentId ? (agentsById.get(selectedAgent.parentId) ?? null) : null}
                activity={data.activity ? recentFor(data.activity, selectedAgent.id, DETAIL_ROWS) : null}
                activityError={data.activityError}
                now={now}
                onClose={() => setSelected(null)}
              />
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function AgentCard(props: {
  agent: Agent;
  portrait: ReactNode;
  last: ActivityEvent | null;
  now: number;
  selected: boolean;
  onSelect(id: string): void;
}) {
  const { agent: a, last, now, selected } = props;
  return (
    <button
      type="button"
      data-agent-card={a.id}
      aria-pressed={selected}
      title={`${a.name} · ${rosterStatus(a.status)}`}
      onClick={() => props.onSelect(a.id)}
      className={cn(
        'glass-convex glass-transition flex flex-none flex-col gap-1 rounded-input bg-g-card-2 px-2.5 py-2 text-start outline-none hover:glass-hl focus-visible:glass-focus',
        selected && 'glass-on',
      )}
    >
      <span className="flex items-center gap-2">
        {props.portrait}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-g-ink">{a.name}</span>
          <span className={cn('block truncate text-faint text-g-muted', agentTone(a.status) === 'err' && 'text-g-err')}>
            {a.tier} · {rosterStatus(a.status)}
          </span>
        </span>
      </span>
      {a.role && <span className="truncate text-cap text-g-muted">{a.role}</span>}
      {last ? (
        <span className="flex items-center gap-1.5 text-faint text-g-dim">
          <span className="dot" data-tone={activityTone(last)} />
          <span className="flex-none">{ago(last.at, now)}</span>
          <span className="min-w-0 truncate">{oneLine(last.summary, 80) || last.kind}</span>
        </span>
      ) : null}
    </button>
  );
}

/** The Conductor sits above the pillars, so it is a chip in the board's header. */
function AgentChip({ agent, portrait, selected, onSelect }: { agent: Agent; portrait: ReactNode; selected: boolean; onSelect(id: string): void }) {
  return (
    <button
      type="button"
      data-agent-card={agent.id}
      aria-pressed={selected}
      title={`${agent.name} · ${rosterStatus(agent.status)}`}
      onClick={() => onSelect(agent.id)}
      className={cn(
        'glass-convex glass-transition inline-flex h-7 items-center gap-2 rounded-pill bg-g-card-2 px-3 text-cap text-g-ink outline-none hover:glass-hl focus-visible:glass-focus',
        selected && 'glass-on',
      )}
    >
      {portrait}
      {agent.name}
    </button>
  );
}

function AgentDetails(props: {
  agent: Agent;
  portrait: ReactNode;
  department: Department | null;
  parent: Agent | null;
  activity: ActivityEvent[] | null;
  activityError: string | null;
  now: number;
  onClose(): void;
}) {
  const { agent, department, parent, activity, activityError, now } = props;
  const rows: Array<[string, string]> = [
    ['Status', rosterStatus(agent.status)],
    ['Tier', agent.tier],
    ['Pillar', department?.name ?? 'Unassigned'],
    ['Reports to', parent?.name ?? '—'],
    ['Role', agent.role || '—'],
    ['Model', agent.model || '—'],
    ['Runs on', agent.instance || '—'],
    ['Tools', agent.tools.length > 0 ? agent.tools.join(', ') : '—'],
    ['Id', agent.id],
  ];
  return (
    <aside
      aria-label={`${agent.name} details`}
      data-agent-details={agent.id}
      className="glass-well me-4 mb-4 flex w-[290px] flex-none flex-col gap-3 overflow-y-auto rounded-well p-3 text-cap select-text"
    >
      <div className="flex items-center gap-2">
        {props.portrait}
        <span className="min-w-0 flex-1 truncate text-body font-medium text-g-ink">{agent.name}</span>
        <Button autoFocus size="icon-sm" variant="ghost" aria-label="Close details" onClick={props.onClose}>
          <X />
        </Button>
      </div>
      <dl className="m-0 grid grid-cols-[84px_minmax(0,1fr)] gap-x-2 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-g-dim">{k}</dt>
            <dd className="m-0 break-words text-g-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {agent.description ? <p className="m-0 text-g-muted">{agent.description}</p> : null}
      <div className="flex flex-col gap-1.5">
        <span className="eyebrow">Recent activity</span>
        {activity === null ? (
          <span className="text-g-dim">Could not read activity: {activityError ?? 'no reason given'}</span>
        ) : null}
        {activity?.length === 0 ? <span className="text-g-dim">Nothing in the latest activity from FounderOS.</span> : null}
        {activity?.map((e, i) => (
          <div key={`${e.at}-${i}`} className="flex items-baseline gap-1.5" title={timeOfDay(e.at)}>
            <span className="dot translate-y-[-1px]" data-tone={activityTone(e)} />
            <span className="flex-none text-g-dim">{ago(e.at, now)}</span>
            <span className="min-w-0 break-words text-g-muted">
              {e.kind !== 'run' ? <span className="text-g-dim">{e.kind} · </span> : null}
              {oneLine(e.summary, 220) || '—'}
            </span>
          </div>
        ))}
      </div>
    </aside>
  );
}
