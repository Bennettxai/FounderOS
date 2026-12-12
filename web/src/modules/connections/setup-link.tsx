import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { connectionsQuery } from './api';
import { CONNECTIONS_PATH, badgeTone, connectionStatus, resolveSlug, safeReturn, setupHrefFor, type ConnectionState } from './model';

/**
 * The Set up link contract (§5.6): a library outline button rendered as a
 * router link to setupHrefFor(slug), with the raw diagnostic in a tooltip.
 */
export function SetupLink({ slug, hint, label = 'Set up', returnTo }: { slug: string; hint?: string; label?: string; returnTo?: string }) {
  const s = resolveSlug(slug);
  const back = safeReturn(returnTo);
  const button = (
    <Button
      size="sm"
      variant="outline"
      render={<Link to={CONNECTIONS_PATH} hash={s ?? undefined} search={back ? { return: back } : {}} />}
      data-setup-slug={s ?? slug}
    >
      {label}
    </Button>
  );
  if (!hint) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{button}</TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

/** A Set up link for something with no connection slug (web push): the board, with the docs pointer as its hint. */
export function BoardSetupLink({ hint, label = 'Set up' }: { hint: string; label?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Button size="sm" variant="outline" render={<Link to={CONNECTIONS_PATH} />}>
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  );
}

/** One connection's state as the library badge, in the one wording, plus "Fake" when faked. */
export function StateBadge({ state, fake }: { state: ConnectionState; fake?: boolean }) {
  const st = connectionStatus(state);
  const tone = badgeTone(st.tone);
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge tone={tone} variant={tone === 'neutral' ? 'outline' : 'default'} live={state === 'live'} dot={state !== 'live' && tone !== 'neutral'}>
        {st.label}
      </Badge>
      {fake ? <Badge tone="warn" variant="outline">Fake</Badge> : null}
    </span>
  );
}

/** useConnection's answer (§5.6). */
export type ConnectionInfo = { state: ConnectionState; usable: boolean; fake: boolean; detail: string; href: string; isLoading: boolean };

/**
 * One connection's honest state from the one cached GET /connections query
 * (the connections topic invalidates it). Unknown while loading: Not set up
 * and not usable, never a guess.
 */
export function useConnection(slug: string): ConnectionInfo {
  const q = useQuery(connectionsQuery);
  const s = resolveSlug(slug);
  const href = setupHrefFor(slug);
  const e = s ? q.data?.items.find((i) => i.slug === s) : undefined;
  if (!e) return { state: 'not_set_up', usable: false, fake: false, detail: q.isPending ? 'Checking.' : 'Not set up.', href, isLoading: q.isPending };
  return { state: e.state, usable: e.usable, fake: e.fake, detail: e.detail, href, isLoading: false };
}

/** A connection's badge for any module. */
export function ConnectionBadge({ slug }: { slug: string }) {
  const c = useConnection(slug);
  return <StateBadge state={c.state} fake={c.fake} />;
}
