import { ArrowLeft, ArrowUpRight, ChevronRight, Columns3, Layers, Network, Orbit as OrbitIcon, Pause, Play, RefreshCw, Route, X } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { cn } from '@/lib/utils';
import { recentFor } from '../../shared/activity';
import { CONDUCTOR_ID } from '../../shared/org';
import { ago, timeOfDay } from '../format';
import { agentProjects, projectTask } from './agent-projects';
import { buildTeams, isAgentRunning, type Member } from './agent-map';
import { GlassAgent } from './GlassAgent';
import { ConductorBubble } from './ConductorBubble';
import { MemoryView } from './MemoryGraph';
import { Orbit } from './Orbit';
import type { BuildSession } from './sessions';
import { AgentsBoard, type OrgFeed } from './tiles/AgentsBoard';

const modes = [
  ['orbit', 'Orbit', OrbitIcon], ['memory', 'Memory', Network], ['relay', 'Relay', Route],
  ['studio', 'Studio', Layers], ['board', 'Board', Columns3],
] as const;
type View = typeof modes[number][0];
const button = 'glass-row glass-transition inline-flex shrink-0 items-center justify-center gap-1.5 rounded-pill px-2.5 py-1.5 text-cap text-g-muted hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus [&_svg]:size-3.5';
type Props = {
  feed: OrgFeed; sessions: BuildSession[]; active: boolean; onReveal(id: string): void;
  warning?: string | null; chatPanel?: ReactNode; chatRunning?: boolean;
};

function Profile({ member, feed, close, moving }: { member: Member; feed: OrgFeed; close(): void; moving: boolean }) {
  const recent = recentFor(feed.data?.activity ?? [], member.id, 5);
  return <aside aria-label="Agent details" data-orbit-profile
    className="glass-float absolute inset-y-3 end-3 z-10 w-[min(310px,90%)] overflow-y-auto rounded-card p-4 text-cap text-g-muted [--gl-float-face:var(--gl-solid)]">
    <div className="flex items-center gap-2">
      <GlassAgent id={member.id} size={54} running={member.running} moving={moving} />
      <div className="min-w-0 flex-1 break-words">
        <h3 className="text-[16px] font-medium text-g-ink">{member.name}</h3>
        {member.role && <p>{member.role}</p>}
      </div>
      <button type="button" autoFocus className={button} onClick={close} aria-label="Close agent details"><X /></button>
    </div>
    <div className="mt-3 flex items-center gap-1.5 capitalize">
      <span className="dot" data-tone={member.running ? 'ok' : undefined} />
      {feed.error ? 'Last reported · ' : ''}{member.status === 'active' ? 'Enabled' : member.status} · {member.tier}
    </div>
    <p className="my-3 select-text break-words leading-relaxed">{member.description}</p>
    {member.tools.length > 0 && <><h4 className="mb-2 text-g-ink">Tools</h4>
      <ul className="flex flex-wrap gap-1.5 select-text">{member.tools.map((tool, i) =>
        <li key={i} className="glass-well max-w-full break-words rounded-input px-2 py-1">{tool}</li>)}</ul></>}
    <h4 className="mb-1 mt-5 text-g-ink">Recent activity</h4>
    {recent.map((e,i) => <div key={i} className="border-t border-g-line py-2.5">
      <span className={e.ok === false ? 'text-g-err' : 'text-g-dim'}>{ago(e.at, Date.now())} · {e.kind}{e.ok === false && ' failed'}</span>
      <p className="mt-1 select-text break-words leading-relaxed">{e.summary}</p>
    </div>)}
    {!recent.length && (feed.data?.activity ? 'No recent activity.' : 'Activity unavailable.')}
  </aside>;
}

export function AgentViews({ feed, sessions, active, onReveal, warning, chatPanel, chatRunning }: Props) {
  const [mode, setView] = useState<View>('orbit');
  const root = useRef<HTMLDivElement>(null);
  const [department, setDepartment] = useState<string | null>(null);
  const [selected, select] = useState<string | null>(null);
  const [preview, setPreview] = useState('');
  const [asking, ask] = useState(false);
  const [paused, setPaused] = useState(false);
  const reduce = useReducedMotion();
  const moving = active && !reduce && !paused;
  const teams = useMemo(() => feed.data ? buildTeams(feed.data, !!feed.error) : [], [feed.data, feed.error]);
  const conductor = feed.data?.agents.find(agent => agent.id === CONDUCTOR_ID);
  const focus = teams.find(t => t.id === department);
  const member = teams.flatMap(t => t.agents).find(a => a.id === selected);
  const { live } = agentProjects(sessions);
  const view = focus ? 'orbit' : mode;
  const map = view === 'orbit' || view === 'studio';
  const choose = (id: string | null) => {
    root.current?.focus({ preventScroll: true });
    ask(false);
    setDepartment(id);
    select(null);
  };
  const closeChat = () => {
    ask(false);
    root.current?.querySelector<SVGElement>('[data-orbit-conductor]')?.parentElement?.focus({ preventScroll: true });
  };
  const close = () => {
    root.current?.querySelector<SVGElement | HTMLButtonElement>('[data-map-agent][aria-pressed="true"]')?.focus({ preventScroll: true });
    select(null);
  };
  return <div ref={root} tabIndex={-1} data-agent-views className="@container/views relative flex h-full min-h-0 flex-col overflow-hidden rounded-nested outline-none"
    onKeyDown={e => {
      if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      if (asking) { e.stopPropagation(); closeChat(); return; }
      if (!member && !focus) return;
      e.stopPropagation();
      if (member) close(); else choose(null);
    }}>
    <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-1.5">
      {focus && <button type="button" data-orbit-back className={cn(button, 'text-g-ink')} aria-label="All departments" onClick={() => choose(null)}>
        <ArrowLeft /><span className="hidden @[760px]/views:inline">Departments</span>
      </button>}
      <div role="group" aria-label="Agent view" className="glass-well inline-flex shrink-0 items-center rounded-pill p-0.5">
        {modes.map(([id,label,Icon]) => <button type="button" key={id} data-agent-view={id} aria-label={label} title={label}
          aria-pressed={view === id} className={cn(button, view === id && 'glass-convex text-g-ink')}
          onClick={() => { setView(id); setDepartment(null); select(null); ask(false); }}>
          <Icon /><span className="hidden @[610px]/views:inline">{label}</span>
        </button>)}
      </div>
      <span className="min-w-0 flex-1 truncate text-end text-faint text-g-dim">
        {map && preview ? <span data-agent-preview className="text-cap text-g-ink">{preview}</span>
          : view !== 'memory' && feed.data && 'Updated ' + timeOfDay(feed.data.fetchedAt)}
      </span>
      {view !== 'memory' && !reduce && <button type="button" className={button} aria-label={paused ? 'Resume motion' : 'Pause motion'}
        title={paused ? 'Resume motion' : 'Pause motion'} onClick={() => setPaused(!paused)}>{paused ? <Play /> : <Pause />}</button>}
      {view !== 'board' && view !== 'memory' && <button type="button" aria-label="Refresh" title="Refresh"
        className={button} onClick={() => feed.refresh()}>
        <RefreshCw className={feed.loading ? 'motion-safe:animate-spin' : ''} /></button>}
    </div>
    {warning && map && <p role="status" className="truncate px-4 py-1 text-cap text-g-warn" title={warning}>{warning}</p>}
    {view === 'memory' ? <MemoryView active={active} />
      : view === 'board' || (!feed.data && (!map || !live.length)) ? <div className="min-h-0 flex-1 pt-1"><AgentsBoard active={active} feed={feed} moving={moving} /></div>
      : <>
        {(feed.error || feed.data?.activityError) && <p role="status" className="px-4 py-1 text-cap text-g-warn">
          {feed.error ? feed.data ? 'Refresh failed. Showing the last roster.' : 'Roster offline. Showing connected projects.' : 'Recent activity unavailable.'}
        </p>}
        <div className="relative min-h-0 flex-1"
          onFocus={e => setPreview(e.target.closest('[data-map-agent]')?.ariaLabel ?? '')}
          onBlur={() => setPreview('')}
          onMouseOver={e => setPreview((e.target as Element).closest('[data-map-agent]')?.ariaLabel ?? '')}
          onMouseOut={() => setPreview('')}>
          {map ? <Orbit teams={teams} focus={focus} selected={member?.id} studio={view === 'studio'} moving={moving}
            conductorRunning={chatRunning || (!feed.error && !!conductor && isAgentRunning(conductor.status))}
            onAsk={chatPanel ? () => { select(null); ask(!asking); } : undefined}
            onFocus={choose} onAgent={id => { ask(false); select(id); }} onMemory={() => { setView('memory'); select(null); }} live={live} onReveal={onReveal} />
          : <div className="h-full overflow-auto px-5 pb-4 text-body">
            {teams.map(t => <section key={t.id} className="mb-4">
              <button type="button" className={button} onClick={() => choose(t.id)}><span className="size-2 rounded-full" style={{ background: t.color }} />{t.name}<ChevronRight /></button>
              {t.agents.map(a => <button type="button" key={a.id} data-map-agent={a.id} aria-pressed={a.id === selected} onClick={() => select(a.id)}
                className="glass-row grid w-full grid-cols-[1.4fr_20px_1.6fr_20px_1.1fr] items-center gap-2 rounded-input px-3 py-2.5 text-start text-cap text-g-muted hover:glass-row-hover focus-visible:glass-focus [&>svg]:size-3.5">
                <span className="flex min-w-0 items-center gap-2 text-g-ink">
                  <GlassAgent id={a.id} size={28} running={a.running} moving={moving} selected={a.id === selected} />
                  <span className="truncate">{a.name}</span>
                </span><ChevronRight /><span className="truncate">{a.role || a.tier}</span><ChevronRight />
                <span className="truncate">{a.tools.join(' · ') || 'No tool listed'}</span>
              </button>)}
            </section>)}
          </div>}
          {asking && !focus && view === 'orbit' && chatPanel && (
            <ConductorBubble context="Orbit" busy={chatRunning} moving={moving} close={closeChat}>{chatPanel}</ConductorBubble>
          )}
          {member && <Profile key={member.id} member={member} feed={feed} close={close} moving={moving} />}
        </div>
        {map && <div className="flex min-h-10 shrink-0 items-center gap-2 overflow-x-auto border-t border-g-line px-4 text-cap text-g-muted [scrollbar-width:thin]">
          {live.length ? live.map(s => {
            const { attention, task } = projectTask(s.title);
            return <button type="button" key={s.paneId} title={s.title} className={cn(button, 'max-w-[75%]')} onClick={() => onReveal(s.paneId)}>
              <span className="dot shrink-0" data-tone={attention ? 'warn' : 'ok'} />
              <span className="truncate text-g-ink">{s.project || s.workspace}</span>
              <span className="truncate">{attention ? 'Action required' : s.agent} · {task}</span><ArrowUpRight />
            </button>;
          }) : <span className="truncate">{focus ? focus.name + ' · Select an agent for activity' :
            feed.data?.agents.length + ' agents · ' + teams.length + ' departments · Select a department to expand'}</span>}
        </div>}
      </>}
  </div>;
}
