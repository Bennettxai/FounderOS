import * as React from 'react';
import '@/graph/graph.css';
import './home.css';
import { useQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ArrowLeft, Users } from 'lucide-react';
import { AgentAvatar, resolveAvatar, type AvatarAgent, type DerivedStatus } from '@/avatars';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Small } from '@/components/ui/typography';
import { useInView } from '@/hooks/use-in-view';
import { useReducedMotionNow } from '@/graph/engine/reduced-motion';
import { countTeam, focusOrder, layoutTeam, NO_DEPARTMENT, teamOrbit, type Placed, type TeamLayout } from '@/graph/layout/team';
import { deptToken } from '@/graph/scene/palette';
import type { GraphPayload } from '@/graph/types';
import { useModuleStates } from '@/lib/modules';
import { agentsQuery, sheetHref } from '@/modules/agents/api';
import { teamGraphQuery, type HomePayload } from './api';
import type { Tier } from './model';
import { plural } from './model';
import { SAMPLE_REASON, SectionCard, useHome, useHrefNav } from './section-card';

const STATUS_LABEL: Record<string, string> = { running: 'Running', idle: 'Idle', paused: 'Paused', needs_setup: 'Needs setup', error: 'Error', archived: 'Archived', live: 'Live' };
const LEGEND = ['running', 'idle', 'needs_setup', 'error', 'paused'] as const;

/** "4 departments · 11 agents · 3 running". */
export function countsLine(t: { departments: number; agents: number; running: number }): string {
  return `${plural(t.departments, 'department', 'departments')} · ${plural(t.agents, 'agent', 'agents')} · ${t.running} running`;
}

/** Compact Home, the Agents tab and Work all draw the same graph. */
function TeamCanvas({ graph, compactHeight }: { graph: GraphPayload; compactHeight?: number }) {
  const { onSelect } = useHome();
  const expanded = compactHeight === undefined;
  const nav = useHrefNav();
  const router = useRouter();
  const reduced = useReducedMotionNow();
  const [width, setWidth] = React.useState(600);
  const box = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => {
      if (e?.contentRect.width) setWidth(Math.round(e.contentRect.width));
    });
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const height = compactHeight ?? Math.max(320, Math.min(560, Math.round(width * 0.76)));
  const [department, setDepartment] = React.useState<string | null>(null);
  const layout = React.useMemo(() => teamOrbit(graph, { w: width, h: height }, { expanded, department }), [graph, width, height, expanded, department]);
  const { active, focused, labels, rx, ry, centre } = layout;
  const order = React.useMemo(() => focusOrder(layout), [layout]);
  const byId = React.useMemo(() => new Map(layout.nodes.map(n => [n.id, n])), [layout]);
  const [focus, setFocus] = React.useState('core');
  const refs = React.useRef(new Map<string, HTMLElement>());
  const restore = React.useRef<string | null>(null);
  const enter = (key: string | null) => {
    restore.current = key ? 'core' : focused?.key ?? 'core';
    setDepartment(key);
  };
  React.useLayoutEffect(() => {
    if (!restore.current) return;
    (refs.current.get(restore.current) ?? refs.current.get('core'))?.focus();
    restore.current = null;
  }, [focused]);
  const agents = useQuery(agentsQuery);
  const known = React.useMemo(() => new Map((agents.data ?? []).map(a => [a.id, a])), [agents.data]);
  const colours = new Map(layout.sectors.map((s, i) => {
    const token = graph.nodes.find(n => n.id === s.key)?.data.colour_token;
    return [s.key, `var(${deptToken(i, typeof token === 'string' ? token : null)})`];
  }));
  const href = (n: Placed) => {
    const id = n.id.replace(/^agent:/, '');
    const loc = router.state.location;
    if (expanded) return sheetHref(loc.pathname, loc.searchStr, id);
    const target = n.node?.data.href;
    return typeof target === 'string' && target.startsWith('/agents?agent=') ? target : sheetHref('/agents', '', id);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const { key } = event;
    if (key === 'Escape' && focused) {
      event.preventDefault();
      event.stopPropagation();
      enter(null);
    }
    if (layout.list) return;
    const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const next = order[(order.indexOf(focus) + step + order.length) % order.length]!;
    refs.current.get(next)?.focus();
  };

  return (
    <div ref={box} className="min-w-0" onKeyDown={onKeyDown}>
      {focused ? (
        <div className="flex min-w-0 items-center gap-2 text-cap text-g-muted" aria-live="polite">
          <span className="truncate font-medium text-g-ink">{focused.label}</span>
          <span className="shrink-0">{plural(focused.agents.length, 'agent', 'agents')} · {active.size} running</span>
        </div>
      ) : null}
      {layout.list ? (
        focused ? (
          <>
            <Button size="sm" variant="ghost" ref={el => { if (el) refs.current.set('core', el); }} onClick={() => enter(null)}>
              <ArrowLeft /> All departments
            </Button>
            <ItemGroup divided>
              {layout.nodes.slice(1).map(n => (
                <Item key={n.id} size="sm" href={href(n)} onClick={nav(href(n))}>
                  <ItemContent><ItemTitle>{n.label}</ItemTitle></ItemContent>
                  <ItemActions>{STATUS_LABEL[n.status] ?? n.status}</ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </>
        ) : <TeamList graph={graph} />
      ) : (
        <div className="kg-stage fos-team-stage" style={{ height }} data-testid="team-canvas">
          <svg className="kg-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden>
            <g className="kg-backdrop">
              {!focused && !layout.grouped && <ellipse className="kg-ring" cx={centre.x} cy={centre.y} rx={rx * 0.52} ry={ry * 0.52} />}
              <ellipse className="kg-ring" cx={centre.x} cy={centre.y} rx={rx} ry={ry} />
            </g>
            {layout.edges.map(e => {
              const pillar = e.kind === 'pillar';
              const a = byId.get(pillar ? e.source : e.target)!;
              const b = byId.get(pillar ? e.target : e.source)!;
              const running = active.has(b.id);
              const d = `M${a.x} ${a.y} Q${(a.x + b.x) / 2 + (b.y - a.y) * 0.08} ${(a.y + b.y) / 2 - (b.x - a.x) * 0.08} ${b.x} ${b.y}`;
              const tint = colours.get(b.sector ?? NO_DEPARTMENT);
              return (
                <g key={b.id}>
                  <path className="kg-edge" d={d} data-kind={e.kind} data-active={running ? '' : undefined}
                    style={{ stroke: running ? 'var(--kg-accent)' : tint, strokeOpacity: running ? 0.8 : 0.28, strokeWidth: running ? 1.8 : 1 }} />
                  {running && !reduced ? (
                    <circle r="2.5" fill="var(--kg-accent)">
                      <animateMotion dur={pillar ? '1.6s' : '2.2s'} repeatCount="indefinite" path={d} />
                    </circle>
                  ) : null}
                </g>
              );
            })}
            {layout.nodes.map(n => (
              <g key={n.id} className="kg-node" data-node={n.id} data-kind={n.kind === 'chip' ? 'department' : n.kind} data-status={n.status} transform={`translate(${n.x} ${n.y})`}>
                {n.kind === 'core' ? <circle className="kg-disc" r={n.r} /> : (
                  <circle className="kg-glyph" r={n.r} style={{ fill: 'var(--kg-ground)', stroke: active.has(n.id) ? 'var(--kg-accent)' : colours.get(n.sector ?? NO_DEPARTMENT) }} />
                )}
                {n.kind === 'agent' && n.status !== 'idle' ? (
                  <circle className="kg-status" data-status={n.status} cx={n.r * 0.8} cy={-n.r * 0.8} r={3.5} />
                ) : null}
              </g>
            ))}
          </svg>
          <div className="fos-team-hits" role="group" aria-label="Team map">
            {order.map(id => {
              const n = byId.get(id)!;
              const sector = focused ?? layout.sectors.find(s => s.key === (n.sector ?? NO_DEPARTMENT));
              const agent = n.kind === 'agent';
              const core = n.kind === 'core';
              const target = agent ? href(n) : core && !focused ? (expanded ? '/agents' : '/agents?tab=map') : null;
              const name = agent ? `${n.label}, ${STATUS_LABEL[n.status] ?? n.status}` : core ? (focused ? 'All departments' : expanded ? 'Open roster' : 'Open team map') : `Focus ${sector?.label ?? n.label}`;
              const task = n.node?.data.current_task;
              const label = labels.get(id);
              const hit = {
                ref: (el: HTMLElement | null) => { if (el) refs.current.set(id, el); else refs.current.delete(id); },
                tabIndex: id === (byId.has(focus) ? focus : order[0]) ? 0 : -1,
                className: 'fos-team-hit flex cursor-pointer items-center justify-center text-[12px] font-medium text-g-ink',
                style: { left: n.x, top: n.y, width: n.r * 2, height: n.r * 2 },
                'data-hit': id, 'data-kind': n.kind, 'aria-label': name,
                onFocus: () => { setFocus(id); onSelect(id); },
              };
              return (
                <HoverCard key={id}>
                  <HoverCardTrigger delay={250} render={target
                    ? <a {...hit} href={target} onClick={nav(target)} />
                    : <button {...hit} type="button" onClick={() => enter(core ? null : sector!.key)} />
                  }>
                    {agent ? (
                      <AgentAvatar agent={teamAgent(n, known)} size={expanded ? 'sm' : 'xs'} decorative className="fos-team-avatar" derive={{ status: n.status as DerivedStatus }} />
                    ) : core ? (focused ? <ArrowLeft size={18} /> : <Users size={18} />) : sector?.agents.length}
                    {label ? (
                      <span className="absolute truncate text-center text-[12px] leading-[18px] text-g-ink" aria-hidden
                        style={{ left: label.x - n.x + n.r, top: label.y - n.y + n.r, width: label.w }}>{n.label}</span>
                    ) : null}
                  </HoverCardTrigger>
                  <HoverCardContent side="top">
                    <div className="flex flex-col gap-1 text-[13px] break-words" data-testid="team-hover">
                      <span className="text-g-ink">{core ? name : agent ? n.label : sector?.label}</span>
                      {agent ? (
                        <>
                          <span className="text-g-muted">{sector?.label ?? 'No department'}</span>
                          <span className="text-g-muted">{STATUS_LABEL[n.status] ?? n.status}</span>
                          <span className="text-g-muted">{typeof task === 'string' && task ? `Working on: ${task}` : 'No current task'}</span>
                        </>
                      ) : !core ? <span className="text-g-muted">{plural(sector?.agents.length ?? 0, 'agent', 'agents')}</span> : null}
                    </div>
                  </HoverCardContent>
                </HoverCard>
              );
            })}
          </div>
          <ScreenReaderTable layout={layout} known={known} />
        </div>
      )}
      <div className="flex flex-wrap gap-1.5" aria-label="Status legend">
        {LEGEND.map(s => (
          <Chip key={s} size="compact" disabled data-legend={s}>
            <span className="kg-legend-dot" data-status={s} aria-hidden />
            {STATUS_LABEL[s]}
          </Chip>
        ))}
      </div>
    </div>
  );
}

type Known = { name: string; avatar?: AvatarAgent['avatar'] };

/** A team map agent (`agent:<uuid>`) as W05's avatar agent. */
function teamAgent(n: Placed, known: ReadonlyMap<string, Known>): AvatarAgent {
  const id = n.id.replace(/^agent:/, '');
  const k = known.get(id);
  return { id, name: k?.name ?? n.label, avatar: k?.avatar ?? null };
}

/** Every drawn node for screen readers (SPEC §6.6). */
function ScreenReaderTable({ layout, known }: { layout: TeamLayout; known: ReadonlyMap<string, Known> }) {
  const label = (id: string | null) => layout.sectors.find(s => s.key === id)?.label ?? 'No department';
  return (
    <div className="pointer-events-none absolute -left-[99999px] top-0" data-testid="team-sr-table">
      <Table>
        <TableCaption>Every node drawn in the team map</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Kind</TableHead>
            <TableHead>Name</TableHead>
            <TableHead>Department</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {layout.nodes.map((n) => (
            <TableRow key={n.id} data-sr-node={n.id} data-agent-id={n.kind === 'agent' ? teamAgent(n, known).id : undefined} data-agent-avatar={n.kind === 'agent' ? resolveAvatar(teamAgent(n, known)).character : undefined}>
              <TableCell>{n.kind === 'chip' ? 'Agents' : n.kind}</TableCell>
              <TableCell>{n.label}</TableCell>
              <TableCell>{n.kind === 'agent' || n.kind === 'chip' ? label(n.sector) : ''}</TableCell>
              <TableCell>{STATUS_LABEL[n.status] ?? n.status}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** The list form (under 640 px, and the fallback when the map fails): departments with agent counts. */
function TeamList({ graph }: { graph: GraphPayload }) {
  const nav = useHrefNav();
  const rows = React.useMemo(() => {
    const l = layoutTeam(graph, { w: 400, h: 400 });
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    return l.sectors.map(s => {
      const slug = byId.get(s.key)?.data.slug;
      const href = typeof slug === 'string' && slug ? `/agents?dept=${encodeURIComponent(slug)}` : '/agents';
      const running = s.agents.filter(id => byId.get(id)?.status === 'running').length;
      return { key: s.key, label: s.label, agents: s.agents.length, running, href };
    });
  }, [graph]);
  if (!rows.length) return null;
  return (
    <ItemGroup divided data-testid="team-list">
      {rows.map((r) => (
        <Item key={r.key} size="sm" href={r.href} onClick={nav(r.href)}>
          <ItemContent>
            <ItemTitle>{r.label}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <Small>
              {plural(r.agents, 'agent', 'agents')}
              {r.running ? ` · ${r.running} running` : ''}
            </Small>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}

/** A full map in Agents and Work, or the compact map inside a Home card. */
export function TeamMap({ tier }: { tier?: Tier }) {
  const modules = useModuleStates();
  const enabled = modules.isSuccess && modules.data?.agents !== false;
  const g = useQuery({ ...teamGraphQuery, enabled });
  const height = tier === 'wide' ? 360 : tier === 'narrow' ? 120 : 320;
  if (modules.data?.agents === false) return <Small>Agents is turned off.</Small>;
  if (modules.isError || (enabled && g.isError)) {
    const failed = modules.isError ? modules : g;
    return <ErrorLine action={<Button size="sm" variant="ghost" onClick={() => void failed.refetch()}>Retry</Button>}>{failed.error?.message}</ErrorLine>;
  }
  if (!enabled || !g.data) return <Skeleton className="w-full" style={{ height }} data-testid="team-stage-skeleton" />;
  if (tier === 'narrow') return <TeamList graph={g.data} />;
  const team = countTeam(g.data);
  if (!team.agents && !team.departments) return <Small>No agents or departments yet.</Small>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!tier && <Small>{countsLine(team)}</Small>}
      <TeamCanvas graph={g.data} compactHeight={tier ? height : undefined} />
    </div>
  );
}

/** Team map (§3.2, §3.3): fetched after first paint, when the card scrolls into view. */
export function TeamCard({ section, tier, onHide }: { section: HomePayload['sections']['team'] | undefined; tier: Tier; onHide?: () => void }) {
  const { sample } = useHome();
  const modules = useModuleStates();
  const off = modules.data?.agents === false;
  const [ref, inView] = useInView<HTMLDivElement>({ once: true });
  const d = section?.data;
  const ready = section?.state === 'ready';
  const height = tier === 'wide' ? 360 : 320;
  const narrow = tier === 'narrow';

  return (
    <SectionCard
      name="team"
      title="Team map"
      section={section}
      description={d && !off ? countsLine(d) : undefined}
      action={
        onHide ? (
          <Button size="sm" variant="ghost" onClick={onHide} disabled={sample} disabledReason={sample ? SAMPLE_REASON : undefined}>
            Hide
          </Button>
        ) : undefined
      }
      skeleton={<Skeleton className="w-full" style={{ height: narrow ? 120 : height }} />}
    >
      <div ref={ref} className="flex min-w-0 flex-col gap-3">
        {off ? <Small>Agents is turned off.</Small> : section?.state === 'empty' ? (
          d && d.departments === 0 ? (
            <Empty inline>
              <EmptyHeader>
                <EmptyDescription>No departments yet.</EmptyDescription>
              </EmptyHeader>
              <Button size="sm" variant="outline" render={<Link to="/settings" />} nativeButton={false}>
                Add departments in Settings
              </Button>
            </Empty>
          ) : (
            <Empty inline>
              <EmptyHeader>
                <EmptyDescription>No agents yet.</EmptyDescription>
              </EmptyHeader>
              <Button size="sm" variant="outline" render={<Link to="/agents" />} nativeButton={false}>
                Add an agent
              </Button>
            </Empty>
          )
        ) : sample ? (
          <Small>The team map draws your own departments and agents.</Small>
        ) : inView && ready ? (
          <TeamMap tier={tier} />
        ) : <Skeleton className="w-full" style={{ height: narrow ? 120 : height }} data-testid="team-stage-skeleton" />}
        {ready && !off && !sample ? (
          <Link to="/agents" search={{ tab: 'map' }} className="w-fit text-cap text-g-accent-ink no-underline outline-none hover:underline focus-visible:glass-focus">
            Open the full map
          </Link>
        ) : null}
      </div>
    </SectionCard>
  );
}
