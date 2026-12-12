import * as React from 'react';
import '@/graph/graph.css';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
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
import { focusOrder, layoutTeam, NO_DEPARTMENT, type Placed, type TeamLayout } from '@/graph/layout/team';
import type { GraphPayload } from '@/graph/types';
import { agentsQuery } from '@/modules/agents/api';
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

function hrefOf(n: Placed): string | null {
  const h = n.node?.data.href;
  return typeof h === 'string' ? h : null;
}

/** The compact canvas (§3.3): glyphs and edges in token colours; glass only on the chrome (hover card, chips). */
function TeamCanvas({ layout, height, onSelect }: { layout: TeamLayout; height: number; onSelect: (id: string | null) => void }) {
  const nav = useHrefNav();
  const order = React.useMemo(() => focusOrder(layout), [layout]);
  const byId = React.useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);
  const [focus, setFocus] = React.useState<string>(order[0] ?? 'core');
  const refs = React.useRef(new Map<string, HTMLElement | null>());
  const pos = (id: string) => byId.get(id) ?? layout.nodes[0]!;
  const move = (dir: 1 | -1) => {
    const i = order.indexOf(focus);
    const next = order[(i + dir + order.length) % order.length]!;
    setFocus(next);
    onSelect(next);
    refs.current.get(next)?.focus();
  };
  const { w, h } = layout.size;
  // Agents are their W05 avatars over the map (W05-15), joined by id to the agents query.
  const agents = useQuery(agentsQuery);
  const known = React.useMemo(() => new Map((agents.data ?? []).map((a) => [a.id, a])), [agents.data]);
  return (
    <div className="kg-stage fos-team-stage" style={{ height }} data-testid="team-canvas">
      <svg className="kg-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" aria-hidden>
        <g className="kg-backdrop">
          <circle className="kg-ring" cx={layout.centre.x} cy={layout.centre.y} r={layout.rings.department} />
          <circle className="kg-ring" cx={layout.centre.x} cy={layout.centre.y} r={layout.rings.agent} />
        </g>
        <g>
          {layout.edges.map((e) => {
            const a = pos(e.source);
            const b = pos(e.target);
            return <line key={`${e.source}>${e.target}`} className="kg-edge" data-kind={e.kind} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
          })}
        </g>
        <g>
          {layout.nodes.map((n) => (
            <g key={n.id} className="kg-node" data-node={n.id} data-kind={n.kind === 'chip' ? 'department' : n.kind} data-status={n.status} transform={`translate(${n.x.toFixed(2)} ${n.y.toFixed(2)})`}>
              {n.kind === 'core' ? <circle className="kg-disc" r={n.r} /> : n.kind === 'agent' ? null : <circle className="kg-glyph" r={n.r} />}
              {(n.kind === 'agent' || n.kind === 'chip') && n.status !== 'idle' ? <circle className="kg-status" data-status={n.status} cx={n.r * 0.72} cy={-n.r * 0.72} r={2.6} /> : null}
              {n.kind !== 'agent' ? (
                <text className="kg-label" data-size={n.kind === 'department' || n.kind === 'core' ? 'lg' : undefined} y={n.kind === 'core' ? 4 : n.r + 12}>
                  {n.kind === 'core' ? '' : n.label}
                </text>
              ) : null}
            </g>
          ))}
        </g>
      </svg>
      {/* The hit layer: one focusable link per node, over its glyph. Tab enters, arrows move, Enter opens. */}
      <div className="fos-team-hits" role="group" aria-label="Team map" onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          move(1);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          move(-1);
        }
      }}>
        {order.map((id) => {
          const n = byId.get(id)!;
          const href = hrefOf(n);
          const style = { left: `${(n.x / w) * 100}%`, top: `${(n.y / h) * 100}%`, width: Math.max(20, n.r * 2 + 8), height: Math.max(20, n.r * 2 + 8) };
          const dept = n.sector ? byId.get(n.sector)?.label : null;
          const task = typeof n.node?.data.current_task === 'string' ? n.node.data.current_task : null;
          const name = n.kind === 'core' ? 'Team' : n.label;
          return (
            <HoverCard key={id}>
              <HoverCardTrigger
                delay={250}
                render={
                  <a
                    ref={(el) => void refs.current.set(id, el)}
                    href={href ?? undefined}
                    tabIndex={id === focus ? 0 : -1}
                    className="fos-team-hit"
                    style={style}
                    data-hit={id}
                    data-kind={n.kind}
                    aria-label={`${name}${n.kind === 'agent' ? `, ${STATUS_LABEL[n.status] ?? n.status}` : ''}`}
                    onFocus={() => {
                      setFocus(id);
                      onSelect(id);
                    }}
                    onClick={href ? nav(href) : (e) => e.preventDefault()}
                  />
                }
              >
                {n.kind === 'agent' ? <AgentAvatar agent={teamAgent(n, known)} size="xs" decorative className="fos-team-avatar" derive={{ status: n.status as DerivedStatus }} /> : null}
              </HoverCardTrigger>
              <HoverCardContent side="top">
                <div className="flex flex-col gap-1 text-[13px]" data-testid="team-hover">
                  <span className="text-g-ink">{n.kind === 'chip' ? `${n.label} in ${dept ?? 'this department'}` : name}</span>
                  {n.kind === 'agent' ? (
                    <>
                      <span className="text-g-muted">{dept ?? 'No department'}</span>
                      <span className="text-g-muted">{STATUS_LABEL[n.status] ?? n.status}</span>
                      <span className="text-g-muted">{task ? `Working on: ${task}` : 'No current task'}</span>
                    </>
                  ) : n.kind === 'department' ? (
                    <span className="text-g-muted">{plural(layout.sectors.find((s) => s.key === n.id)?.agents.length ?? 0, 'agent', 'agents')}</span>
                  ) : null}
                </div>
              </HoverCardContent>
            </HoverCard>
          );
        })}
      </div>
      <ScreenReaderTable layout={layout} known={known} />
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
  const label = (id: string | null) => (id ? (layout.nodes.find((n) => n.id === id)?.label ?? '') : 'No department');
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
              <TableCell>{n.kind === 'core' ? 'Team' : n.label}</TableCell>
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
function TeamList({ graph }: { graph: GraphPayload | undefined }) {
  const nav = useHrefNav();
  const rows = React.useMemo(() => {
    if (!graph) return [];
    const l = layoutTeam(graph, { w: 400, h: 400 });
    return l.sectors.map((s) => ({ key: s.key, label: s.label, agents: s.agents.length, running: s.agents.filter((id) => graph.nodes.find((n) => n.id === id)?.status === 'running').length, href: s.key === NO_DEPARTMENT ? null : (graph.nodes.find((n) => n.id === s.key)?.data.href as string | undefined) ?? null }));
  }, [graph]);
  if (!rows.length) return null;
  return (
    <ItemGroup divided data-testid="team-list">
      {rows.map((r) => (
        <Item key={r.key} size="sm" href={r.href ?? undefined} onClick={r.href ? nav(r.href) : undefined}>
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

/** Team map (§3.2, §3.3): fetched after first paint, when the card scrolls into view. */
export function TeamCard({ section, tier, onHide }: { section: HomePayload['sections']['team'] | undefined; tier: Tier; onHide?: () => void }) {
  const { sample, onSelect } = useHome();
  const [ref, inView] = useInView<HTMLDivElement>({ once: true });
  const d = section?.data;
  const ready = section?.state === 'ready';
  const g = useQuery({ ...teamGraphQuery, enabled: inView && ready && !sample });
  const [width, setWidth] = React.useState(600);
  const box = React.useRef<HTMLDivElement | null>(null);
  React.useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready, tier]);
  const height = tier === 'wide' ? 360 : 320;
  const layout = React.useMemo(() => (g.data ? layoutTeam(g.data, { w: width, h: height }) : null), [g.data, width, height]);
  const narrow = tier === 'narrow';

  return (
    <SectionCard
      name="team"
      title="Team map"
      section={section}
      description={d ? countsLine(d) : undefined}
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
        {section?.state === 'empty' ? (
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
        ) : narrow ? (
          g.isError ? <ErrorLine>{g.error.message}</ErrorLine> : <TeamList graph={g.data} />
        ) : (
          <div ref={box} className="min-w-0">
            {g.isError ? (
              <>
                <ErrorLine
                  action={
                    <Button size="sm" variant="ghost" onClick={() => void g.refetch()}>
                      Retry
                    </Button>
                  }
                >
                  {g.error.message}
                </ErrorLine>
                <TeamList graph={undefined} />
              </>
            ) : layout ? (
              <>
                <TeamCanvas layout={layout} height={height} onSelect={onSelect} />
                <div className="flex flex-wrap gap-1.5" aria-label="Status legend">
                  {LEGEND.map((s) => (
                    <Chip key={s} size="compact" disabled data-legend={s}>
                      <span className="kg-legend-dot" data-status={s} aria-hidden />
                      {STATUS_LABEL[s]}
                    </Chip>
                  ))}
                </div>
              </>
            ) : (
              <Skeleton className="w-full" style={{ height }} data-testid="team-stage-skeleton" />
            )}
          </div>
        )}
        {ready ? (
          <Link to="/agents" className="w-fit text-cap text-g-accent-ink no-underline outline-none hover:underline focus-visible:glass-focus">
            Open the full map
          </Link>
        ) : null}
      </div>
    </SectionCard>
  );
}
