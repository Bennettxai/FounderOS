import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { ErrorLine } from '@/components/ui/error-line';
import { KeyValue } from '@/components/ui/item';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Muted, P, Small } from '@/components/ui/typography';
import { domainOf, groupNameOf } from '@/graph/layout/skills-group';
import type { GraphNode } from '@/graph/types';
import { skillQuery } from '../api';
import { arr, firstSeen, str } from '../model';
import { IndexState, SkillStatusBadge } from '../states';

/** The reader shows the first 2,000 characters of the body (W07-07). */
export const BODY_CHARS = 2000;

/**
 * The reader sheet (W07-07), `?skill=<slug>`: name, `Domain / Group`,
 * description, status, version (12 chars), used by, builds on, runs in 30
 * days, the first 2,000 characters of the body, and Open skill page. It opens
 * from a leaf or a grid card; closing it clears the param and puts focus back
 * where it came from.
 */
export function SkillReader({ slug, node, onClose, returnFocus }: { slug: string | null; node: GraphNode | null; onClose: () => void; returnFocus: React.RefObject<HTMLElement | null> }) {
  return (
    // Non-modal, as 2.0's skill card was: the tree stays usable beside it and the chat can ask about the open skill.
    <Sheet open={!!slug} modal={false} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetContent side="right" size={460} scrim={false} data-testid="skills-reader" finalFocus={returnFocus}>
        {slug ? <ReaderBody slug={slug} node={node} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function ReaderBody({ slug, node }: { slug: string; node: GraphNode | null }) {
  const q = useQuery(skillQuery(slug));
  const s = q.data;
  const name = s?.name ?? node?.label ?? slug;
  const domain = s?.domain ?? (node ? domainOf(node) : '');
  const group = s?.group ?? (node ? groupNameOf(node) : '');
  const description = s?.description ?? str(node?.data.description);
  const status = s?.status ?? node?.status ?? 'live';
  const version = (s?.version ?? str(node?.data.version)).slice(0, 12);
  const runs = s?.runs_30d ?? (typeof node?.data.runs_30d === 'number' ? (node.data.runs_30d as number) : null);
  const usedBy = s ? s.used_by.map((u) => u.name) : [];
  const buildsOn = s?.builds_on ?? arr(node?.data.builds_on);
  const body = s?.body ?? null;
  const seen = node ? firstSeen(node) : '';
  return (
    <>
      <SheetHeader>
        <Small>Skill</Small>
        <SheetTitle data-testid="skills-reader-name">{name}</SheetTitle>
        <SheetDescription data-testid="skills-reader-path">
          {domain} / {group}
        </SheetDescription>
      </SheetHeader>
      <SheetBody className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <SkillStatusBadge status={status} />
          {version ? (
            <Badge variant="outline" data-testid="skills-reader-version">
              {version}
            </Badge>
          ) : null}
          {s ? <IndexState state={s.oe_state} compact /> : null}
        </div>
        {description ? <P data-testid="skills-reader-description">{description}</P> : null}
        <KeyValue
          items={[
            { label: 'Used by', value: q.isPending ? 'Loading' : usedBy.length ? usedBy.join(', ') : 'No agent uses it', key: 'used' },
            { label: 'Builds on', value: buildsOn.length ? buildsOn.join(', ') : 'Nothing', key: 'builds' },
            { label: 'Runs, 30 days', value: runs === null ? 'Not reported' : String(runs), key: 'runs' },
            ...(seen ? [{ label: 'First seen', value: seen, key: 'seen' }] : []),
          ]}
          data-testid="skills-reader-fields"
        />
        <Small>The skill</Small>
        {q.error ? (
          <ErrorLine>{q.error.message}</ErrorLine>
        ) : body === null ? (
          <Skeleton lines={5} />
        ) : body.trim() ? (
          <div data-testid="skills-reader-body">
            <CodeBlock code={body.slice(0, BODY_CHARS)} language="markdown" wrap maxHeight={420} />
            {body.length > BODY_CHARS ? <Muted>The first 2,000 characters. The skill page has the rest.</Muted> : null}
          </div>
        ) : (
          <Muted>The body is empty.</Muted>
        )}
      </SheetBody>
      <SheetFooter>
        <Button size="sm" variant="primary" render={<Link to="/skills/$slug" params={{ slug }} />} data-testid="skills-reader-open">
          Open skill page
        </Button>
      </SheetFooter>
    </>
  );
}
