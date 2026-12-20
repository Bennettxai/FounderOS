import { memo, useState, type ReactNode } from 'react';
import { oneLine } from '../../shared/activity';
import { CONDUCTOR_ID, type Agent } from '../../shared/org';
import { GlassAgent } from './GlassAgent';
import { arc, arm, isAgentRunning, orbitPoint, pair, type Member, type Team } from './agent-map';
import { sessionLabel, type BuildSession } from './sessions';
import { agentProjects, projectTask } from './agent-projects';

type Point = { x: number; y: number };
const move = ({ x, y }: Point) => 'translate(' + x + 'px,' + y + 'px)';
const agentCount = (count: number) => count === 1 ? '1 agent' : count + ' agents';
const PAGE_SIZE = 9;

function agentLabel(agent: Member) {
  const state = agent.status.trim().toLowerCase() || 'unknown';
  const status = state === 'active' ? 'Enabled' : state[0]!.toUpperCase() + state.slice(1);
  const stale = !agent.running && isAgentRunning(state);
  return [agent.name, stale ? 'Last reported ' + status : status, agent.tier,
    agent.event?.summary || agent.role, agent.tools.join(', ')].filter(Boolean).join(' · ');
}

function AgentNode({ r, color, agent, moving }: { r: number; color: string; agent: Member; moving: boolean }) {
  const inactive = /^(planned|off|disabled)$/i.test(agent.status);
  return <g className="orbit-node" style={{ transform: 'scale(' + r / 10 + ')' }} opacity={inactive ? .62 : 1}>
    {moving && agent.recent && <circle key={agent.event?.at} data-agent-result={agent.id} className="orbit-result"
      r="11" fill="none" stroke={agent.event?.ok === false ? 'var(--g-err)' : color} strokeWidth="1.6" />}
    <circle r="11.6" className="orbit-face" fill="var(--g-bg)" stroke={color} strokeOpacity={agent.running ? .8 : .28} />
    <g transform="translate(-12 -12)"><GlassAgent id={agent.id} size={24} running={agent.running} moving={moving} /></g>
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
  conductor?: Agent; conductorRunning?: boolean;
  onFocus(id: string | null): void; onAgent(id: string): void; onReveal(id: string): void; onMemory(): void;
};

// Reuse the visible agents as endpoints. Only departments and tools need new dots.
const RelationshipWeb = memo(function RelationshipWeb({teams, conductor, span}: Pick<Props,'teams'|'conductor'> & {span:number}) {
  const agents = new Map<string,{agent:Agent; point:Point}>();
  const tools = new Map<string,Point[]>();
  const links: {kind:'member'|'reports'|'uses'; from:Point; to:Point}[]=[];
  const dots: {kind:'department'|'tool'; point:Point; count:number; color:string}[]=[];
  if (conductor) agents.set(conductor.id,{agent:conductor,point:orbitPoint(0,0)});
  teams.forEach((team,index)=>{
    const visible=team.agents.slice(0,PAGE_SIZE);
    const department=orbitPoint(92+index*19%39,team.angle+span*(index%2 ? -.35 : .35));
    let count=0;
    visible.forEach((agent,i)=>{
      const point=arm(team.angle,i,visible.length,false,span).head;
      agents.set(agent.id,{agent,point});
      if (team.isDepartment && agent.departmentId===team.id) {
        links.push({kind:'member',from:point,to:department});
        count++;
      }
    });
    if (count) dots.push({kind:'department',point:department,count,color:team.color});
  });
  for (const {agent,point} of agents.values()) {
    const manager=agent.parentId && agents.get(agent.parentId);
    if (manager && manager.point!==point) links.push({kind:'reports',from:point,to:manager.point});
    for (const name of new Set(agent.tools.map(t=>t.trim()).filter(Boolean))) {
      const users=tools.get(name);
      if (users) users.push(point);
      else tools.set(name,[point]);
    }
  }
  // A golden angle distributes unique tools evenly. Shared tools sit closer to the hub.
  const ranked=[...tools].sort(([a,x],[b,y])=>y.length-x.length || a.localeCompare(b));
  ranked.forEach(([,users],i)=>{
    const radius=Math.sqrt(76**2+(i+.5)/ranked.length*(140**2-76**2));
    const point=orbitPoint(radius,i*137.508-67);
    dots.push({kind:'tool',point,count:users.length,color:'var(--g-ink)'});
    for (const from of users) links.push({kind:'uses',from,to:point});
  });
  if (!links.length) return null;
  return <g data-orbit-network="" aria-hidden="true" pointerEvents="none" stroke="var(--g-muted)"
    strokeWidth=".85" strokeOpacity={Math.min(.42,3.5/Math.sqrt(links.length))}>
    {links.map(({kind,from,to},i)=><line key={i} data-network-link={kind} x1={from.x} y1={from.y} x2={to.x} y2={to.y}/>)}
    {dots.map(({kind,point,count,color},i)=><circle key={i} data-network-node={kind} cx={point.x} cy={point.y}
      r={1.4+Math.min(3,Math.sqrt(count))} stroke="none" fill={color} fillOpacity={kind==='tool' ? .56 : .88}/>)}
  </g>;
});

function Branch({ team, span, open, agent, i, count, onAgent, moving, selected }: {
  team: Team; span: number; open: boolean; agent: Member; i: number; count: number;
} & Pick<Props,'onAgent'|'moving'|'selected'>) {
  const { head, knee, tip, path } = arm(team.angle, i, count, open, span);
  const color = team.color;
  const hot = moving && agent.running;
  const width = Math.min(151, 760 / Math.max(1, count - 1));
  const name = oneLine(agent.name, Math.floor((width - 10) / 7.2));
  const limit = Math.max(3, Math.floor(width / 8.3));
  const work = oneLine(agent.event?.summary || agent.role || agent.tier, limit * 2);
  const cut = work.length > limit ? Math.max(work.lastIndexOf(' ', limit), 0) || limit : 0;
  const tools = agent.tools.filter(t => t.trim());
  const satellites = tools.slice(0, open || count < 6 ? 3 : 1);
  const extra = tools.length > 1 ? ' +' + (tools.length - 1) : '';
  const radius = open ? 21 : Math.min(18, 3 * (span - 3) / Math.max(count - 1, 1));
  return <MapButton data-map-agent={agent.id} aria-pressed={selected === agent.id} label={agentLabel(agent)} onClick={() => onAgent(agent.id)}>
    <path d={path} fill="none" stroke="transparent" className="orbit-change" strokeWidth={open ? 20 : 12} />
    <path data-agent-path={agent.id} d={path} fill="none" stroke={color} className="orbit-change orbit-face"
      strokeWidth={agent.running ? 1.8 : 1.25} opacity={agent.running || selected === agent.id ? .9 : open ? .54 : .4} />
    {hot && <path d={path} pathLength="1" fill="none" stroke="var(--g-ink)" strokeWidth="2" strokeDasharray=".045 .955"
      className="orbit-change orbit-flow" pointerEvents="none" />}
    <g className="orbit-change" style={{ transform: move(head) }}>
      <circle r={radius + 3} fill="transparent" />
      <AgentNode r={radius} agent={agent} color={color} moving={moving} />
    </g>
    <g className="orbit-change" style={{ transform: move(knee) }}>
      {open && <g className="orbit-caption">
        <rect width={width} height="28" x={-width/2} y="-14" rx="11" fill="var(--gl-layer)" stroke={color} strokeOpacity=".55" />
        <text data-branch-name={agent.id} fontFamily="var(--font-code)" fontSize="12" y="4" fill="var(--g-ink)">{name}</text>
      </g>}
    </g>
    <g className="orbit-change" style={{ transform: move(tip) }}>
      <circle r="9" fill="transparent" />
      {!tools.length && <circle r="3" fill={color} />}
      <g transform={open ? undefined : 'rotate(' + (team.angle + 90) + ')'}>
        {satellites.map((tool, index) => {
          const x = (index - (satellites.length - 1) / 2) * (open ? 24 : 10);
          return <g key={index} data-agent-tool={tool}>
            <title>{tool + ' · ' + agent.name}</title>
            <path d={'M0 ' + (open ? 16 : 6) + 'L' + x + ' 0'} stroke={color} strokeOpacity=".65" />
            <circle cx={x} r={open ? 9 : 4} fill="var(--gl-layer)" stroke={color} />
            <circle cx={x} r={open ? 4.5 : 2} fill={color} />
          </g>;
        })}
      </g>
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
  </MapButton>;
}

function Department({ team, span, focus, onFocus, onAgent, moving, selected }: { team: Team; span: number } & Pick<Props,'focus'|'onFocus'|'onAgent'|'moving'|'selected'>) {
  const { name, color, angle, agents } = team;
  const open = focus === team;
  const [page, setPage] = useState(0);
  const pages = Math.ceil(agents.length / PAGE_SIZE);
  const current = open && page < pages ? page : 0;
  const visible = agents.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const side = Math.cos(angle * Math.PI / 180) >= 0 ? 1 : -1;
  const label = orbitPoint(298, angle);
  label.y = Math.max(31, Math.min(602, label.y));
  const n = agents.filter(a => a.running).length;
  const count = agents.length > PAGE_SIZE ? `Showing ${PAGE_SIZE} of ${agents.length}` : agentCount(agents.length);
  return <g className="orbit-change" aria-hidden={!!focus && !open} style={{ opacity: !focus || open ? 1 : 0, visibility: focus && !open ? 'hidden' : 'visible' }}>
    <g className="orbit-change" aria-hidden={!!focus} style={{ opacity: focus ? 0 : 1, visibility: focus ? 'hidden' : 'visible' }}>
      <MapButton data-orbit-team={team.id} label={'Explore ' + name} onClick={() => { setPage(0); onFocus(team.id); }}>
        <path d={arc(232, angle, span)} fill="none" stroke="transparent" strokeWidth="102" />
        <path className="orbit-face" d={arc(270, angle, span + 1)} fill="none" stroke={color} strokeOpacity=".66" strokeWidth="1.5" />
        <g transform={'translate(' + pair(label) + ')'} textAnchor={side > 0 ? 'start' : 'end'}>
          <path d={'M0 0h' + side * 22} stroke={color} /><circle r="2.5" fill={color} />
          <rect x={side > 0 ? 0 : -206} y="-35" width="206" height="70" fill="transparent" />
          <text x={side * 30} y="-13" fontSize="13.5" fill={n ? 'var(--g-ok)' : 'var(--g-muted)'}>
            {count}{n > 0 && ' · ' + n + ' working'}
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
    {moving && working > 0 && <path className="orbit-flow" d={path} pathLength="1" stroke="var(--g-ink)" strokeWidth="2" strokeDasharray=".045 .955" />}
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
            <AgentNode r={13} color={team.color} agent={agent} moving={moving} />
          </g>
        </MapButton>;
      })}
    </g>
  </g>;
}

function ProjectPaths({ studio, row, live, moving, onReveal }: Pick<Props, 'studio'|'live'|'moving'|'onReveal'> & { row: boolean }) {
  const { projects } = agentProjects(live);
  const visible = projects.slice(0, studio ? 3 : 4);
  return <>{visible.map(({ name, sessions, running }, i) => {
    const s = sessions[0]!;
    const { task, attention } = projectTask(s.title);
    const agent = oneLine(s.agent || 'Agent', 12).replace(/^./, letter => letter.toUpperCase());
    const tone = attention ? 'var(--g-warn)' : 'var(--g-ok)';
    const left = i % 2 === 0, top = i < 2;
    const x = row ? 540 + (i - (visible.length - 1) / 2) * 260 : left ? 119 : 961;
    const y = row ? 714 : top ? 156 : 484;
    const path = row ? 'M' + (x - 112) + ' 683h224' : 'M540 320L' + (left ? 261 : 819) + ' ' + y + 'H' + x;
    return <g key={name}>
      <g stroke={tone} fill="none" pointerEvents="none">
        <path d={path} stroke="var(--g-muted)" strokeOpacity=".28" strokeWidth="1.5"/>
        {moving && !attention && <path data-project-flow="" className="orbit-flow" d={path} pathLength="1" strokeOpacity=".76" strokeWidth="2" strokeDasharray=".092 .908" />}
      </g>
      <MapButton data-live-project={name} label={'Open ' + sessionLabel(s)} onClick={() => onReveal(s.paneId)}>
        <g transform={'translate(' + x + ' ' + y + ')'}>
          <rect className="orbit-face" width="228" x="-114" y="-30" height="64" rx="13" fill="var(--g-bg)" stroke="var(--g-line)" />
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
  const span = Math.max(6, Math.min(26, 157 / Math.max(teams.length, 1)));
  const row = studio || (!focus && teams.length >= 5 && live.length > 0);
  const center = focus ? { x: 540, y: 549 } : orbitPoint(0, 0);
  return <svg data-orbit="" data-agent-studio={studio || undefined} role="group" aria-label={focus?.name ?? (studio ? 'Studio' : 'Department orbit')}
    className="orbit-map h-full w-full bg-[radial-gradient(ellipse_at_center,var(--gl-pool-top),transparent_67%)]" data-static={!moving || undefined} textAnchor="middle"
    viewBox={row ? '0 0 1080 760' : '0 0 1080 640'}>
    {!focus && !studio && <RelationshipWeb teams={teams} conductor={props.conductor} span={span}/>}
    {!focus && <ProjectPaths studio={studio} row={row} live={live} moving={moving} onReveal={onReveal} />}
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
      <MapButton onClick={() => focus ? onFocus(null) : onMemory()} label={focus ? 'All departments' : 'Explore memory'}>
        <circle className="orbit-face" r="48" fill="var(--g-bg)" stroke="var(--g-line)" />
        <g data-core-rim="" transform="translate(-540 -320)">
          {teams.map((t,i) => <path key={t.id} d={arc(40, 360*i/teams.length, span)} fill="none" stroke={t.color}
            strokeOpacity=".66" strokeWidth="2"/>)}
        </g>
        <g transform="translate(-42 -42)">
          <GlassAgent id={CONDUCTOR_ID} size={84} running={props.conductorRunning} moving={moving} />
        </g>
        {focus ? <text fill="var(--g-ink)" fontSize="16" y="74">{focus.name} · {agentCount(focus.agents.length)}</text>
          : <text y="66" fontSize="14" fontWeight="550" fill="var(--g-ink)" stroke="var(--g-bg)" strokeWidth="4" paintOrder="stroke">Memory</text>}
      </MapButton>
    </g>
  </svg>;
}
