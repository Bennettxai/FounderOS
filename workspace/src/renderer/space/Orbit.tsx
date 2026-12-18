import type { ReactNode } from 'react';
import { oneLine } from '../../shared/activity';
import mark from '../assets/founderos-mark.png';
import { arc, arm, orbitPoint, pair, type Member, type Team } from './agent-map';
import { sessionLabel, type BuildSession } from './sessions';
import { agentProjects, projectTask } from './agent-projects';

type Point = { x: number; y: number };
const move = ({ x, y }: Point) => 'translate(' + x + 'px,' + y + 'px)';
const agentCount = (count: number) => count === 1 ? '1 agent' : count + ' agents';

function agentLabel(agent: Member) {
  const state = agent.status.trim().toLowerCase() || 'unknown';
  const status = state === 'active' ? 'Enabled' : state[0]!.toUpperCase() + state.slice(1);
  return [agent.name, status, agent.tier, agent.event?.summary || agent.role].filter(Boolean).join(' · ');
}

function AgentNode({ r, color, agent, moving }: { r: number; color: string; agent: Member; moving: boolean }) {
  const initials = agent.name.trim().split(/\s+/, 2).map(word => [...word][0]).join('').toUpperCase();
  const inactive = /^(planned|off|disabled)$/i.test(agent.status);
  return <g className="orbit-node" style={{ transform: 'scale(' + r / 10 + ')' }} opacity={inactive ? .56 : 1}>
    {moving && agent.recent && <circle key={agent.event?.at} data-agent-result={agent.id} className="orbit-result"
      r="11" fill="none" stroke={agent.event?.ok === false ? 'var(--g-err)' : color} strokeWidth="1.6" />}
    <circle r="10.5" className="orbit-face" fill="var(--g-bg)" stroke={color} strokeOpacity={agent.running ? 1 : .58} />
    <text y=".34em" fontSize="9" fontWeight="600" fill="var(--g-ink)" aria-hidden="true">{initials}</text>
    {agent.running && <circle cx="8" cy="-8" r="3.4" fill="var(--g-ok)" stroke="var(--g-bg)" />}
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
  onFocus(id: string | null): void; onAgent(id: string): void; onReveal(id: string): void; onMemory(): void;
};

function Branch({ team, span, open, agent, i, onAgent, moving, selected }: {
  team: Team; span: number; open: boolean; agent: Member; i: number;
} & Pick<Props,'onAgent'|'moving'|'selected'>) {
  const { head, knee, tip, path } = arm(team.angle, i, team.agents.length, open, span);
  const color = team.color;
  const hot = moving && agent.running;
  const width = Math.min(151, 760 / Math.max(1, team.agents.length - 1));
  const name = oneLine(agent.name, Math.floor((width - 10) / 7.2));
  const limit = Math.max(3, Math.floor(width / 8.3));
  const work = oneLine(agent.event?.summary || agent.role || agent.name, limit * 2);
  const cut = work.length > limit ? Math.max(work.lastIndexOf(' ', limit), 0) || limit : 0;
  return <g>
    <path data-agent-path={agent.id} d={path} fill="none" stroke={color} className="orbit-change" pointerEvents="none"
      strokeWidth={agent.running ? 1.8 : 1.25} opacity={agent.running ? .84 : open ? .54 : .35} />
    {hot && <path d={path} pathLength="1" fill="none" stroke="var(--g-ink)" strokeWidth="2" strokeDasharray=".045 .955"
      className="orbit-change orbit-flow" pointerEvents="none" />}
    <MapButton data-map-agent={agent.id} aria-pressed={selected === agent.id} label={agentLabel(agent)} onClick={() => onAgent(agent.id)}>
      <g className="orbit-change" style={{ transform: move(head) }}>
        <circle r={open ? 22 : 13.5} fill="transparent" />
        <AgentNode r={open ? 17 : 11.5} agent={agent} color={color} moving={moving} />
      </g>
      <g className="orbit-change" style={{ transform: move(knee) }}>
        {open && <g className="orbit-caption">
          <rect width={width} height="26" x={-width/2} y="-13" rx="9" fill="var(--g-bg)" stroke={color} strokeOpacity=".5" />
          <text data-branch-name={agent.id} fontFamily="var(--font-code)" fontSize="12" y="4" fill="var(--g-ink)">{name}</text>
        </g>}
      </g>
      <g className="orbit-change" style={{ transform: move(tip) }}>
        <circle r="9" fill="transparent" />
        <circle r={open ? 4 : 3} fill={color} />
        {open && <g className="orbit-caption">
          <text fontFamily="var(--font-code)" fontSize="13.5" fill="var(--g-ink)">
            <tspan x="0" y={cut ? -40 : -22}>{cut ? work.slice(0, cut) : work}</tspan>
            {!!cut && <tspan x="0" y="-22">{oneLine(work.slice(cut), limit)}</tspan>}
          </text>
          <text fontFamily="var(--font-code)" fontSize="12" y="24" fill="var(--g-muted)">
            {oneLine(agent.tools[0] || agent.tier, Math.min(limit, 17))}
          </text>
        </g>}
      </g>
    </MapButton>
  </g>;
}

function Department({ team, span, focus, onFocus, onAgent, moving, selected }: { team: Team; span: number } & Pick<Props,'focus'|'onFocus'|'onAgent'|'moving'|'selected'>) {
  const { name, color, angle, agents } = team;
  const open = focus === team;
  const side = Math.cos(angle * Math.PI / 180) >= 0 ? 1 : -1;
  const label = orbitPoint(298, angle);
  label.y = Math.max(31, Math.min(602, label.y));
  const n = agents.filter(a => a.running).length;
  return <g className="orbit-change" aria-hidden={!!focus && !open} style={{ opacity: !focus || open ? 1 : 0, visibility: focus && !open ? 'hidden' : 'visible' }}>
    <g className="orbit-change" aria-hidden={!!focus} style={{ opacity: focus ? 0 : 1, visibility: focus ? 'hidden' : 'visible' }}>
      <MapButton data-orbit-team={team.id} label={'Explore ' + name} onClick={() => onFocus(team.id)}>
        <path d={arc(232, angle, span)} fill="none" stroke="transparent" strokeWidth="102" />
        <path className="orbit-face" d={arc(270, angle, span + 1)} fill="none" stroke={color} strokeOpacity=".66" strokeWidth="1.5" />
        <g transform={'translate(' + pair(label) + ')'} textAnchor={side > 0 ? 'start' : 'end'}>
          <path d={'M0 0h' + side * 22} stroke={color} /><circle r="2.5" fill={color} />
          <rect x={side > 0 ? 0 : -206} y="-35" width="206" height="70" fill="transparent" />
          <text x={side * 30} y="-13" fontSize="13.5" fill={n ? 'var(--g-ok)' : 'var(--g-muted)'}>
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
    {agents.map((a, i) => <Branch key={a.id} i={i} team={team} span={span} open={open} agent={a} moving={moving} selected={selected} onAgent={onAgent} />)}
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
        <text y={ty < 240 ? -78 : 97} fill="var(--g-ink)" fontSize="18" fontWeight="520">{team.name}</text>
        <text y={ty < 240 ? -60 : 116} fill="var(--g-muted)" fontSize="12">
          {agentCount(team.agents.length)}{working > 0 && ' · ' + working + ' working'}
        </text>
      </MapButton>
      {team.agents.map((agent,i) => {
        const row = Math.floor(i / 3), pos = i % 3;
        const x = (pos - row) * 33, y = (pos + row) * 17 - 32;
        return <MapButton key={agent.id} label={agentLabel(agent)} data-map-agent={agent.id} aria-pressed={selected === agent.id} onClick={() => onAgent(agent.id)}>
          <g transform={'translate(' + x + ' ' + y + ')'}>
            <circle r="16" fill="transparent" />
            <AgentNode r={12} color={team.color} agent={agent} moving={moving} />
          </g>
        </MapButton>;
      })}
    </g>
  </g>;
}

function ProjectPaths({ studio, live, moving, onReveal }: Pick<Props, 'studio'|'live'|'moving'|'onReveal'>) {
  const { projects } = agentProjects(live);
  const visible = projects.slice(0, studio ? 3 : 4);
  return <>{visible.map(({ name, sessions, running }, i) => {
    const s = sessions[0]!;
    const { task, attention } = projectTask(s.title);
    const agent = oneLine(s.agent || 'Agent', 12).replace(/^./, letter => letter.toUpperCase());
    const tone = attention ? 'var(--g-warn)' : 'var(--g-ok)';
    const left = i % 2 === 0, top = i < 2;
    const x = studio ? 540 + (i - (visible.length - 1) / 2) * 260 : left ? 119 : 961;
    const y = studio ? 714 : top ? 156 : 484;
    const path = studio ? 'M' + (x - 112) + ' 683h224' : 'M540 320L' + (left ? 261 : 819) + ' ' + y + 'H' + x;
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
  const span = Math.min(26, 157 / Math.max(teams.length, 1));
  const center = focus ? { x: 540, y: 549 } : orbitPoint(0, 0);
  return <svg data-orbit="" data-agent-studio={studio || undefined} role="group" aria-label={focus?.name ?? (studio ? 'Studio' : 'Department orbit')}
    className="orbit-map h-full w-full" data-static={!moving || undefined} textAnchor="middle"
    viewBox={studio ? '0 0 1080 760' : '0 0 1080 640'}>
    {!focus && <ProjectPaths studio={studio} live={live} moving={moving} onReveal={onReveal} />}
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
        <image href={mark} className="founderos-mark" x="-18" y="-18" width="36" height="36" />
        {focus && <text fill="var(--g-ink)" fontSize="16" y="74">{focus.name} · {agentCount(focus.agents.length)}</text>}
      </MapButton>
    </g>
  </svg>;
}
