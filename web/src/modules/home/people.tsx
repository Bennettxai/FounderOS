import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Muted } from '@/components/ui/typography';
import { Link } from '@tanstack/react-router';
import { AgentAvatar, type DerivedStatus } from '@/avatars';
import type { HomePayload } from './api';
import { SectionCard, useHrefNav } from './section-card';

/**
 * W04 §3.5: Agents (recent runs, left column) and Agents live (right
 * column), each agent drawn as its W05 avatar, never initials (W05-15).
 */

type Sections = HomePayload['sections'];

const STATE_LABEL: Record<string, string> = {
  running: 'Running',
  idle: 'Idle',
  needs_setup: 'Needs set up',
  error: 'Failed last run',
  paused: 'Paused',
};

/** Recent runs with avatar, summary, a dot and the age (home.agents). */
export function AgentsCard({ section }: { section: Sections['agents'] | undefined }) {
  const nav = useHrefNav();
  const d = section?.data;
  return (
    <SectionCard
      name="agents"
      title="Agents"
      section={section}
      description={d ? `${d.runs_7d ?? 'No'} runs · 7d` : undefined}
      action={
        d && d.rows.length ? (
          <Badge tone={d.all_ok ? 'ok' : 'warn'} size="xs">
            {d.all_ok ? 'all ok' : 'a run failed'}
          </Badge>
        ) : undefined
      }
      data-layout="home.agents"
      data-region="home.agents"
    >
      {d && d.rows.length ? (
        <ItemGroup divided>
          {d.rows.map((r, i) => (
            <Item key={`${r.agent_id}-${i}`} href={r.href} onClick={nav(r.href)} data-agent-id={r.agent_id} data-testid="home-agent-run">
              <AgentAvatar agent={{ id: r.agent_id, name: r.name, avatar: r.avatar }} size="sm" decorative state={r.ok ? 'idle' : 'error'} showStatus />
              <ItemContent>
                <ItemTitle>{r.name}</ItemTitle>
                <ItemDescription className="truncate">{r.summary || (r.ok ? 'Finished' : 'Failed')}</ItemDescription>
              </ItemContent>
              <Muted className="text-cap tabular-nums">{r.age}</Muted>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>No agent runs recorded yet. Runs show here once an agent has a job.</Muted>
      )}
    </SectionCard>
  );
}

/** Agents live: avatars, name, state, "+N more" to /agents (home.agents-live). */
export function AgentsLiveCard({ section }: { section: Sections['agents_live'] | undefined }) {
  const nav = useHrefNav();
  const d = section?.data;
  return (
    <SectionCard
      name="agents_live"
      title="Agents live"
      section={section}
      action={
        d ? (
          <Badge size="xs" variant="outline">
            {d.live}
          </Badge>
        ) : undefined
      }
      data-layout="home.agents-live"
      data-region="home.agents-live"
    >
      {d && d.rows.length ? (
        <ItemGroup>
          {d.rows.map((a) => (
            <Item key={a.agent_id} href={a.href} onClick={nav(a.href)} data-agent-id={a.agent_id} data-testid="home-agent-live" size="sm">
              <AgentAvatar agent={{ id: a.agent_id, name: a.name, avatar: a.avatar }} size="sm" decorative derive={{ status: a.state as DerivedStatus }} showStatus />
              <ItemContent>
                <ItemTitle>{a.name}</ItemTitle>
              </ItemContent>
              <Muted className="text-cap">{STATE_LABEL[a.state] ?? a.state}</Muted>
            </Item>
          ))}
          {d.more > 0 ? (
            <Button size="sm" variant="ghost" render={<Link to="/agents" />} data-testid="home-agents-more">
              +{d.more} more
            </Button>
          ) : null}
        </ItemGroup>
      ) : (
        <Muted>{d && d.total > 0 ? `None of the ${d.total} agents can run right now.` : 'No agents yet.'}</Muted>
      )}
    </SectionCard>
  );
}
