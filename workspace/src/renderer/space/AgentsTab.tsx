import { ArrowUpRight, Brain, Folder } from 'lucide-react';
import { Activity, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { agentSections, type AgentPage } from '../shell/nav';
import { PresetIcon } from '../terminal/PresetIcon';
import { agentProjects, isRunningSession, projectTask } from './agent-projects';
import { sessionLabel, type BuildSession } from './sessions';
import { AgentsBoard, type OrgFeed } from './tiles/AgentsBoard';
import { PageBody } from './tiles/PageBody';

export type AgentNav = { page: AgentPage; onPage(page: AgentPage): void };

type Props = AgentNav & {
  base: string;
  reloadSeq: number;
  feed: OrgFeed;
  sessions: BuildSession[];
  error: string | null;
  loading: boolean;
  onReveal(id: string): void;
  onGraph(): void;
  children?: ReactNode;
};

function projectSummary(sessions: BuildSession[], running: number) {
  const count = sessions.length;
  if (running) return running === count ? count + ' running' : `${running} of ${count} running`;
  const state = sessions[0]!.state;
  if (['starting', 'waiting', 'idle'].includes(state) && sessions.every(s => s.state === state)) return count + ' ' + state;
  return count === 1 ? '1 session' : count + ' sessions';
}

function ProjectSession({ session, stale, onReveal }: { session: BuildSession; stale: boolean; onReveal: Props['onReveal'] }) {
  const id = session.agent!.trim().toLowerCase();
  const provider = id === 'claude' || id === 'codex' ? id : 'shell';
  const agent = id.charAt(0).toUpperCase() + id.slice(1);
  const { task, attention } = projectTask(session.title);
  const state = attention ? 'Action required' : session.state === 'live' ? 'Activity unknown' : session.state.replace(/[_-]/g, ' ');
  const location = [session.title.toLowerCase() !== id && agent, session.device, session.workspace].filter(Boolean).join(' · ');
  const label = `Show on canvas · ${agent} · ${sessionLabel(session)} · ${stale ? 'Last reported ' : ''}${state}`;
  return (
    <button type="button" data-agent-session={session.paneId} data-agent-state={session.state}
      title={label} aria-label={label} onClick={() => onReveal(session.paneId)}
      className="glass-row flex h-10 w-full items-center gap-2 rounded-input px-2 text-start text-cap hover:glass-row-hover focus-visible:glass-focus">
      <PresetIcon id={provider} className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-g-ink">{task || agent}</span>
        <span className="block truncate text-faint text-g-muted">{location}</span>
      </span>
      <span className={cn('max-w-[44%] truncate text-faint first-letter:uppercase',
        stale ? 'text-g-muted' : attention ? 'text-g-warn' : isRunningSession(session) ? 'text-g-ok' : 'text-g-muted')}>{state}</span>
    </button>
  );
}

export function AgentsTab({ feed, sessions, error, loading, onReveal, onGraph, page, onPage, base, reloadSeq, children }: Props) {
  const overview = page === '/agents';
  const { projects, running, idle, needsInput } = agentProjects(sessions);
  const [showIdle, setShowIdle] = useState(false);
  const idleOnly = showIdle && idle > 0;
  const working = projects.filter(p => p.running).length;
  const status = error ? projects.length ? 'stale' : 'error' : loading ? projects.length ? 'refreshing' : 'loading' : 'ready';
  const summary = [running && `${running} running in ${working} ${working === 1 ? 'project' : 'projects'}`,
    needsInput && (needsInput === 1 ? '1 needs input' : needsInput + ' need input')].filter(Boolean).join(' · ')
    || (projects.length ? 'No running agents reported' : 'No agent sessions');
  const visible = projects.map(p => ({ ...p, sessions: p.sessions.filter(s => (s.state === 'idle') === idleOnly) }))
    .filter(p => p.sessions.length);

  return (
    <div data-agents-tab className="flex h-full min-h-0 min-w-0 flex-col bg-[color-mix(in_srgb,var(--reading-color)_var(--reading-tint),transparent)] text-body text-g-ink">
      <div data-agent-sessions data-session-status={status} data-running={error || status === 'loading' ? undefined : running}
        data-idle={idle} className="shrink-0">
        <header className="flex h-12 items-center gap-3 px-4 [-webkit-app-region:drag]">
          <h1 className="text-[17px] font-semibold tracking-tight">Agents</h1>
          <div role="group" aria-label="Agent sections" className="glass-well inline-flex shrink-0 rounded-pill p-0.5 [-webkit-app-region:no-drag]">
            {agentSections.map(({ route, label }) => <button type="button" key={route} data-agent-section={route} aria-pressed={page === route}
              onClick={() => onPage(route)} className={cn('glass-row glass-transition rounded-pill px-3 py-1.5 text-cap focus-visible:glass-focus',
                page === route ? 'glass-convex text-g-ink' : 'text-g-muted hover:glass-row-hover hover:text-g-ink')}>
              {label}
            </button>)}
          </div>
          <span role="status" className="flex min-w-0 items-center gap-2 text-cap text-g-muted">
            <span className="dot" data-tone={error || needsInput ? 'warn' : running ? 'ok' : undefined} />
            <span className="truncate">{status === 'loading' ? 'Checking sessions…' : status === 'error' ? 'Sessions unavailable'
              : status === 'stale' ? 'Last reported · ' + summary : summary}</span>
          </span>
          {overview && idle > 0 && <button type="button" data-agent-idle aria-pressed={idleOnly} onClick={() => setShowIdle(!idleOnly)}
            title={idleOnly ? 'Return to current work' : 'Show idle agents by project'}
            className="glass-row shrink-0 rounded-pill border border-g-line px-2.5 py-1 text-cap text-g-muted [-webkit-app-region:no-drag] hover:glass-row-hover focus-visible:glass-focus aria-pressed:bg-g-card-2 aria-pressed:text-g-ink">
            {idleOnly ? 'Back to work' : idle + ' idle'}
          </button>}
          <Button size="sm" data-agents-graph onClick={onGraph} className="ms-auto [-webkit-app-region:no-drag]">
            <Brain /> Memory <ArrowUpRight className="size-3" />
          </Button>
        </header>
        {overview && error && <p className="mx-4 mb-2 truncate text-cap text-g-warn select-text" title={error}>{error}</p>}
        {overview && visible.length > 0 && <div role="group" aria-label={idleOnly ? 'Idle agents by project' : 'Current work by project'}
          data-project-count={visible.length} className="@container/jobs mx-4 flex gap-2 overflow-x-auto pb-3 [scrollbar-width:thin]">
          {visible.map(project => (
            <article key={project.name} data-agent-project={project.name}
              className="w-[calc(50%-4px)] max-w-96 shrink-0 rounded-nested border border-g-line bg-g-card-2 p-1.5 @[810px]/jobs:w-[calc(33.333%-6px)] @[1100px]/jobs:w-[calc(25%-6px)]">
              <h2 className="flex h-6 items-center gap-2 px-2 font-medium">
                <Folder className="size-3.5 shrink-0 text-g-muted" />
                <span className="truncate" title={project.name}>{project.name}</span>
                <span className="ms-auto shrink-0 text-faint text-g-muted">
                  {!error && projectSummary(project.sessions, idleOnly ? 0 : project.running)}
                </span>
              </h2>
              <div className="h-20 overflow-y-auto [scrollbar-width:thin] [@media(max-height:740px)]:h-10">
                {project.sessions.map(s => <ProjectSession key={s.paneId} session={s} stale={!!error} onReveal={onReveal} />)}
              </div>
            </article>
          ))}
        </div>}
      </div>
      <div className="relative min-h-0 min-w-0 flex-1">
        <Activity mode={overview ? 'visible' : 'hidden'}>
          {children ?? <div className="glass-float mx-4 h-[calc(100%-1rem)] rounded-nested pt-3"><AgentsBoard feed={feed} active /></div>}
        </Activity>
        {!overview && <div className="glass-well mx-4 h-[calc(100%-1rem)] overflow-hidden rounded-nested p-1">
          <PageBody key={page} base={base} route={page} reloadSeq={reloadSeq} />
        </div>}
      </div>
    </div>
  );
}
