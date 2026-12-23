import { useState, type ReactNode } from 'react';
import { oneLine } from '../../shared/activity';
import { CONDUCTOR_ID } from '../../shared/org';
import { GlassAgent } from './GlassAgent';
import { arc, arm, guides, isAgentRunning, orbitPoint, pair, type Member, type Team } from './agent-map';
import { sessionLabel, type BuildSession } from './sessions';
import { agentProjects, projectTask } from './agent-projects';

type Point = { x: number; y: number };
const move = ({ x, y }: Point) => 'translate(' + x + 'px,' + y + 'px)';
const agentCount = (count: number) => count === 1 ? '1 agent' : count + ' agents';
const PAGE_SIZE = 9;
const sectorSpan = (count: number) => Math.min(26, 157 / Math.max(1, count));

function agentLabel(agent: Member) {
  const state = agent.status.trim().toLowerCase() || 'unknown';
  const status = state === 'active' ? 'Enabled' : state[0]!.toUpperCase() + state.slice(1);
  const stale = !agent.running && isAgentRunning(state);
  return [agent.name, stale ? 'Last reported ' + status : status, agent.tier,
    agent.event?.summary || agent.role, agent.tools.join(', ')].filter(Boolean).join(' · ');
}

function AgentNode({ r, team, agent, moving }: { r: number; team: Team; agent: Member; moving: boolean }) {
  const color = agent.running ? 'var(--dashboard-blue)' : team.color;
  const inactive = /^(planned|off|disabled)$/i.test(agent.status);
  return <g className="orbit-node" style={{ transform: 'scale(' + r / 10 + ')' }} opacity={inactive ? .62 : 1}>
    {moving && agent.recent && <circle key={agent.event?.at} data-agent-result={agent.id} className="orbit-result"
      r="11" fill="none" stroke={agent.event?.ok === false ? 'var(--g-err)' : color} strokeWidth="1.6" />}
    <circle r="11.6" className="orbit-face" fill="var(--g-bg)" stroke={color} strokeOpacity={agent.running ? .8 : .28} />
    <g transform="translate(-12 -12)"><GlassAgent id={agent.id} size={24} running={agent.running} moving={moving} sales={/^sales\b/i.test(team.name)} /></g>
  </g>;
}

export function MapButton({ label, onClick, children, ...attributes }: {
  label: string; onClick(): void; children: ReactNode;
}) {
  return <g className="orbit-hit" role="button" aria-label={label} tabIndex={0} {...attributes} onClick={onClick}
    onKeyDown={e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) onClick(); }
    }}>
    <title>{label}</title>{children}
  </g>;
}

type Props = {
  teams: Team[]; focus?: Team; selected?: string; studio: boolean; moving: boolean; live: BuildSession[];
  conductorRunning?: boolean; onAsk?: () => void;
  onFocus(id: string | null): void; onAgent(id: string): void; onReveal(id: string): void; onMemory(): void;
};

function Branch({ team, span, open, agent, i, count, onAgent, moving, selected }: {
  team: Team; span: number; open: boolean; agent: Member; i: number; count: number;
} & Pick<Props,'onAgent'|'moving'|'selected'>) {
  const { tools } = agent;
  const toolCount = Math.min(tools.length, open || count <= 3 ? 3 : 1);
  const { head, knee, tip, path, tools: satellites, radius } = arm(team.angle, i, count, open, span, toolCount);
  const color = agent.running ? 'var(--dashboard-blue)' : team.color;
  const showFace = open || i === 0;
  const hot = moving && agent.running;
  const width = Math.min(151, 760 / Math.max(1, count - 1));
  const name = oneLine(agent.name, Math.floor((width - 10) / 7.2));
  const limit = Math.max(3, Math.floor(width / 8.3));
  const work = oneLine(agent.event?.summary || agent.role || agent.tier, limit * 2);
  const cut = work.length > limit ? Math.max(work.lastIndexOf(' ', limit), 0) || limit : 0;
  const extra = tools.length > 1 ? ' +' + (tools.length - 1) : '';
  return <MapButton data-map-agent={agent.id} aria-pressed={selected === agent.id} label={agentLabel(agent)} onClick={() => onAgent(agent.id)}>
    {open && <path d={path} fill="none" stroke="transparent" className="orbit-change" strokeWidth="20" />}
    <path data-agent-path={agent.id} d={path} fill="none" stroke={color} className="orbit-change orbit-face"
      pointerEvents={open ? undefined : 'none'} strokeWidth={agent.running ? 1.8 : 1.25} opacity={agent.running || selected === agent.id ? .9 : .52} />
    {hot && <path d={path} pathLength="1" fill="none" stroke="var(--dashboard-reply)" strokeWidth="2" strokeDasharray=".045 .955"
      className="orbit-change orbit-flow" pointerEvents="none" />}
    {showFace && <g className="orbit-change" style={{ transform: move(head) }}>
      <circle r={radius + 3} fill="transparent" />
      <AgentNode r={radius} agent={agent} team={team} moving={moving} />
    </g>}
    <g className="orbit-change" style={{ transform: move(knee) }}>
      {open && <g className="orbit-caption">
        <rect width={width} height="28" x={-width/2} y="-14" rx="11" fill="var(--gl-layer)" stroke={color} strokeOpacity=".55" />
        <text data-branch-name={agent.id} fontFamily="var(--font-code)" fontSize="12" y="4" fill="var(--g-ink)">{name}</text>
      </g>}
    </g>
    <g className="orbit-change" style={{ transform: move(tip) }}>
      <circle r={open ? 9 : count > 9 ? 8 : 13} fill="transparent" />
      {!showFace && moving && agent.recent && <circle key={agent.event?.at} className="orbit-result"
        data-agent-result={agent.id} r="6" fill="none" stroke={agent.event?.ok === false ? 'var(--g-err)' : color} />}
      {!open && agent.running && <circle r="7" fill={color} fillOpacity=".25" stroke={color} />}
      {!tools.length && <circle className="orbit-face" r="3.5" fill={color} />}
      {open && <g className="orbit-caption">
        <text fontFamily="var(--font-code)" fontSize="13.5" fill="var(--g-ink)">
          <tspan x="0" y={cut ? -40 : -22}>{cut ? work.slice(0, cut) : work}</tspan>
          {!!cut && <tspan x="0" y="-22">{oneLine(work.slice(cut), limit)}</tspan>}
        </text>
        <text fontFamily="var(--font-code)" fontSize="12" y="30" fill="var(--g-muted)">
          {oneLine(tools[0] || 'No tools', Math.min(limit, 17) - extra.length) + extra}
        </text>
      </g>}
    </g>
    {satellites.map(({ point, path }, index) =>
      <g key={tools[index]} data-agent-tool={tools[index]}>
        <title>{tools[index] + ' · ' + agent.name}</title>
        {path && <path d={path} className="orbit-change" fill="none" stroke={color} strokeOpacity=".7" />}
        <g className="orbit-change" style={{ transform: move(point) }}>
          <circle className="orbit-face" r={open ? 9 : 4} fill="var(--gl-layer)" stroke={color} />
          <circle r={open ? 4.5 : 2} fill={color} />
        </g>
      </g>)}
  </MapButton>;
}

function Department({ team, span, focus, onFocus, onAgent, moving, selected }: { team: Team; span: number } & Pick<Props,'focus'|'onFocus'|'onAgent'|'moving'|'selected'>) {
  const { name, color, angle, agents } = team;
  const open = focus === team;
  const [page, setPage] = useState(0);
  const pages = Math.ceil(agents.length / PAGE_SIZE);
  const current = open && page < pages ? page : 0;
  const visible = open ? agents.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE) : agents;
  const side = Math.cos(angle * Math.PI / 180) >= 0 ? 1 : -1;
  const label = orbitPoint(298, angle);
  label.y = Math.max(31, Math.min(602, label.y));
  const n = agents.filter(a => a.running).length;
  return <g className="orbit-change" data-orbit-tree={team.id} aria-hidden={!!focus && !open} style={{ opacity: !focus || open ? 1 : 0, visibility: focus && !open ? 'hidden' : 'visible' }}>
    <g className="orbit-change" aria-hidden={!!focus} style={{ opacity: focus ? 0 : 1, visibility: focus ? 'hidden' : 'visible' }}>
      <MapButton data-orbit-team={team.id} label={'Explore ' + name} onClick={() => { setPage(0); onFocus(team.id); }}>
        <path d={arc(232, angle, span)} fill="none" stroke="transparent" strokeWidth="102" />
        {!focus && guides.map((r, index) => <path key={r} data-orbit-guide={r} d={arc(r, angle, span + 1)}
          pointerEvents="none" fill="none" stroke={color} strokeOpacity={index ? .32 : .21} />)}
        <path className="orbit-face" d={arc(270, angle, span + 1)} fill="none" stroke={color} strokeOpacity=".66" strokeWidth="1.5" />
        <g transform={'translate(' + pair(label) + ')'} textAnchor={side > 0 ? 'start' : 'end'}>
          <path d={'M0 0h' + side * 22} stroke={color} /><circle r="2.5" fill={color} />
          <rect x={side > 0 ? 0 : -206} y="-35" width="206" height="70" fill="transparent" />
          <text x={side * 30} y="-13" fontSize="13.5" fill={n ? 'var(--dashboard-blue)' : 'var(--g-muted)'}>
            {agentCount(agents.length)}{n > 0 && ' · ' + n + ' working'}
          </text>
          <text x={side * 30} y="10" fontWeight="530" fontSize="18.5" fill="var(--g-ink)">{oneLine(name, 19)}</text>
          <text x={side * 30} y="30" fontSize="12.5" fill="var(--g-muted)">
            {oneLine(agents.find(a => a.running)?.name ?? agents.filter(a => a.event).sort((a,b) =>
              b.event!.at.localeCompare(a.event!.at))[0]?.event?.summary ?? '', 27)}
          </text>
        </g>
      </MapButton>
    </g>
    {open && pages > 1 && <g transform="translate(540 30)">
      <text y="5" fill="var(--g-muted)" fontSize="14">{current + 1} of {pages}</text>
      {[-1, 1].map(step => <MapButton key={step} label={step < 0 ? 'Previous agents' : 'Next agents'}
        onClick={() => { if (selected) onFocus(team.id); setPage((current + step + pages) % pages); }}>
        <g transform={`translate(${step * 64} 0) scale(${step} 1)`}>
          <circle className="orbit-face" r="19" fill="var(--gl-layer)" stroke="var(--g-ring)" />
          <path d="M-2 -5L3 0L-2 5" stroke="var(--g-ink)" fill="none" strokeWidth="2" />
        </g>
      </MapButton>)}
    </g>}
    {visible.map((a, i) => <Branch key={a.id} i={i} count={visible.length} team={team} span={span} open={open} agent={a} moving={moving} selected={selected} onAgent={onAgent} />)}
  </g>;
}

function Platform({ team, onFocus, onAgent, moving, selected }: { team: Team } & Pick<Props,'onFocus'|'onAgent'|'moving'|'selected'>) {
  const { x, y } = orbitPoint(1, team.angle);
  const tx = 540 + (x - 540) * 371, ty = 320 + (y - 320) * 217;
  const deck = 'M0 -56L107 0 0 56 -107 0Z';
  const working = team.agents.filter(a => a.running).length;
  const path = 'M540 318 L' + tx + ' ' + ty;
  return <g>
    <path d={path} stroke={team.color} strokeOpacity=".33" strokeWidth="1.5" />
    {moving && working > 0 && <path className="orbit-flow" d={path} pathLength="1" stroke="var(--dashboard-blue)" strokeWidth="2" strokeDasharray=".045 .955" />}
    <g transform={'translate(' + tx + ' ' + ty + ')'}>
      <MapButton label={'Open ' + team.name} onClick={() => onFocus(team.id)}>
        <path d={deck} fill="var(--g-bg)" />
        <path className="orbit-face" d={deck} stroke={team.color} strokeOpacity=".55" fill={team.color} fillOpacity=".06" />
        <text y={ty < 240 ? -78 : 97} fill="var(--g-ink)" fontSize="18" fontWeight="520">{oneLine(team.name, 19)}</text>
        <text y={ty < 240 ? -60 : 116} fill="var(--g-muted)" fontSize="12">
          {agentCount(team.agents.length)}{working > 0 && ' · ' + working + ' working'}
        </text>
      </MapButton>
      {team.agents.slice(0, PAGE_SIZE).map((agent,i) => {
        const row = Math.floor(i / 3), pos = i % 3;
        const x = (pos - row) * 33, y = (pos + row) * 17 - 32;
        return <MapButton key={agent.id} label={agentLabel(agent)} data-map-agent={agent.id} aria-pressed={selected === agent.id} onClick={() => onAgent(agent.id)}>
          <g transform={'translate(' + x + ' ' + y + ')'}>
            <circle r="16" fill="transparent" />
            <AgentNode r={13} team={team} agent={agent} moving={moving} />
          </g>
        </MapButton>;
      })}
    </g>
  </g>;
}

// Follow the gap between neighboring departments until the route clears the outer rim.
function projectRoute(index: number, count: number, gutter: number) {
  const left = index % 2 === 0;
  const target = left ? 150 : 30;
  const step = 360 / Math.max(1, count);
  const gap = (Math.floor(target / step) + .5) * step;
  const room = Math.max(0, step / 2 - sectorSpan(count) - 4);
  const angle = Math.max(gap - room, Math.min(gap + room, target)) * (index < 2 ? -1 : 1);
  const point = (r: number) => pair(orbitPoint(r, angle));
  const offset = Math.round(Math.abs(orbitPoint(328, angle).y - 320));
  const x = left ? 119 - gutter : 961 + gutter;
  // The status above the card shifts its visual center up by eight.
  const y = 328 + Math.sign(angle) * Math.min(214, Math.max(68, offset));
  const edge = x + (left ? 114 : -114);
  const path = `M${point(48)}L${point(278)}C${point(306)} ${edge + (left ? 28 : -28)} ${y} ${edge} ${y}`;
  return { x, y, path };
}

function ProjectPaths({ studio, teams, live, moving, onReveal, gutter }: Pick<Props, 'studio'|'teams'|'live'|'moving'|'onReveal'> & { gutter: number }) {
  const { projects } = agentProjects(live);
  const visible = projects.slice(0, studio ? 3 : 4);
  return <>{visible.map(({ name, sessions, running }, i) => {
    const s = sessions[0]!;
    const { task, attention } = projectTask(s.title);
    const agent = oneLine(s.agent || 'Agent', 12).replace(/^./, letter => letter.toUpperCase());
    const tone = attention ? 'var(--g-warn)' : 'var(--dashboard-blue)';
    const column = 540 + (i - (visible.length - 1) / 2) * 260;
    const { x, y, path } = studio ? { x: column, y: 714, path: `M${column - 112} 683h224` } : projectRoute(i, teams.length, gutter);
    return <g key={name}>
      <g stroke={tone} fill="none" strokeLinecap="round" pointerEvents="none">
        {!studio && <path d={path} strokeOpacity=".15" strokeWidth="7" />}
        <path data-project-route={studio ? undefined : attention ? 'waiting' : 'working'} d={path}
          strokeOpacity={studio ? .3 : .92} vectorEffect="non-scaling-stroke" strokeWidth="1.6" />
        {moving && !attention && <path data-project-flow="" className="orbit-flow" d={path} pathLength="1"
          stroke="var(--dashboard-reply)" strokeWidth="2" strokeDasharray=".11 .89" style={{ animationDelay: -460 * i + 'ms' }} />}
      </g>
      <MapButton data-live-project={name} label={'Open ' + sessionLabel(s)} onClick={() => onReveal(s.paneId)}>
        <g transform={'translate(' + x + ' ' + y + ')'}>
          <rect className="orbit-face" width="228" x="-114" y="-30" height="64" rx="13" fill="var(--g-bg)" stroke="var(--g-line)" />
          {!studio && <circle cx={x < 540 ? 114 : -114} r="3.5" fill={tone} stroke="var(--g-bg)" />}
          <g transform="translate(-89 0)" stroke={tone} strokeLinecap="round">
            <rect x="-12" y="-12" width="24" height="24" rx="6" fill={tone} fillOpacity=".08" strokeOpacity=".42" />
            <path d={attention ? 'M-3 -4V4M3 -4V4' : 'M-6 -4L-2 0L-6 4M1 4H6'} fill="none" strokeWidth="2" />
          </g>
          <g textAnchor="start">
            <text fill="var(--g-ink)" x="-65" y="-4" fontWeight="520" fontSize="14.5">{oneLine(name, 20)}</text>
            <text fill="var(--g-muted)" x="-65" y="17" fontSize="12">{oneLine(task, 23)}</text>
            <text fill={attention ? tone : 'var(--g-muted)'} x="-65" y="-38" fontSize="13">
              {attention ? 'Action required' : (running > 1 ? running : agent) + ' working'}
            </text>
          </g>
        </g>
      </MapButton>
    </g>;
  })}</>;
}

export function Orbit(props: Props) {
  const { teams, focus, studio, live, onMemory, onReveal, onFocus, moving } = props;
  const span = sectorSpan(teams.length);
  // Beyond eight sectors a card no longer fits between adjacent department labels.
  const gutter = !studio && !focus && teams.length > 8 ? 208 : 0;
  const ask = !focus && !studio ? props.onAsk : undefined;
  const center = focus ? { x: 540, y: 549 } : orbitPoint(0, 0);
  return <svg data-orbit="" data-agent-studio={studio || undefined} role="group" aria-label={focus?.name ?? (studio ? 'Studio' : 'Department orbit')}
    className="orbit-map h-full w-full bg-[radial-gradient(ellipse_at_center,var(--gl-pool-top),transparent_67%)]" data-static={!moving || undefined} textAnchor="middle"
    viewBox={studio ? '0 0 1080 760' : `${-gutter} 0 ${1080 + 2 * gutter} 640`}>
    {!focus && <ProjectPaths studio={studio} teams={teams} live={live} moving={moving} onReveal={onReveal} gutter={gutter} />}
    {focus && teams.length > 1 && [-1, 1].map(step => {
      const target = teams[(teams.indexOf(focus) + step + teams.length) % teams.length]!;
      const label = (step < 0 ? 'Previous' : 'Next') + ' department · ' + target.name;
      return <MapButton key={step} label={label} onClick={() => onFocus(target.id)}>
        <g transform={`translate(${540 + step * 370} 549)`}>
          <rect className="orbit-face" x="-116" y="-22" width="232" height="44" rx="10" stroke="var(--g-line)" fill="var(--g-bg)" />
          <path d="M89 -5L94 0L89 5" transform={`scale(${step} 1)`} stroke="var(--g-muted)" strokeWidth="2" fill="none" />
          <text x={-step * 10} y="5" fontFamily="var(--font-code)" fontSize="15" fill="var(--g-ink)">{oneLine(target.name, 18)}</text>
        </g>
      </MapButton>;
    })}
    {!studio && <>
      {focus && <g className="orbit-caption">
        <text data-department-backdrop="" aria-hidden="true" pointerEvents="none" x="540" y="446" dominantBaseline="central"
          fill="var(--g-muted)" fillOpacity=".24" fontSize={Math.min(116, 680 / focus.name.length)}
          fontWeight="700" letterSpacing="-.035em">{focus.name}</text>
      </g>}
      {teams.map(team => <Department key={team.id} {...props} span={span} team={team} />)}
    </>}
    {studio && teams.map(team => <Platform key={team.id} {...props} team={team} />)}
    <g className="orbit-change" style={{ transform: move(center) }}>
      <MapButton onClick={focus ? () => onFocus(null) : ask ?? onMemory}
        label={focus ? 'All departments' : ask ? 'Ask Conductor' : 'Explore memory'}>
        <circle data-orbit-conductor={!focus && !studio ? '' : undefined} className="orbit-face" r="48" fill="var(--g-bg)" stroke="var(--g-line)" />
        <g data-core-rim="" transform="translate(-540 -320)">
          {teams.map((t,i) => <path key={t.id} d={arc(40, 360*i/teams.length, span)} fill="none" stroke={t.color}
            strokeOpacity=".66" strokeWidth="2"/>)}
        </g>
        <g transform="translate(-31 -31)">
          <GlassAgent id={CONDUCTOR_ID} size={62} running={props.conductorRunning} moving={moving} />
        </g>
        {focus ? <text fill="var(--g-ink)" fontSize="16" y="74">{focus.name} · {agentCount(focus.agents.length)}</text>
          : !ask && <text y="66" fontSize="14" fontWeight="550" fill="var(--g-ink)" stroke="var(--g-bg)" strokeWidth="4" paintOrder="stroke">Memory</text>}
      </MapButton>
    </g>
  </svg>;
}
