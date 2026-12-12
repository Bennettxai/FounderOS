import * as React from 'react';
import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Item, ItemContent, ItemGroup, ItemTitle, KeyValue } from '@/components/ui/item';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Muted } from '@/components/ui/typography';
import type { GraphNode, GraphPayload } from '@/graph/types';

/** A node the card shows: the graph node, its kind on the stage, and its department's name. */
export type CardNode = { node: GraphNode; kind: 'agent' | 'skill' | 'file' | 'support'; department: string | null };

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function when(iso: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

const STATUS: Record<string, string> = { running: 'Running', idle: 'Idle', needs_setup: 'Needs setup', error: 'Error', live: 'Live', draft: 'Draft' };

/** The skill's slug: data.slug, else from `skill:<slug>@<dept>`. */
function skillSlug(n: GraphNode): string {
  const raw = str(n.data.slug) || (n.id.startsWith('skill:') ? n.id.slice(6).split('@')[0] : '');
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(raw) ? raw : '';
}

function Body({ item, payload, onOpenFile, onAsk }: { item: CardNode; payload: Pick<GraphPayload, 'nodes' | 'edges'>; onOpenFile: (uri: string, title: string) => void; onAsk: (q: string) => void }) {
  const n = item.node;
  if (item.kind === 'file') {
    const title = str(n.data.title) || n.label;
    const uri = str(n.data.uri);
    const rows = [
      { label: 'Department', value: item.department ?? 'Unmapped' },
      { label: 'Folder', value: str(n.data.node) || (n.parent_id ?? '').replace(/^kf:/, '') || 'None' },
      { label: 'Links', value: num(n.data.degree) ?? 'Not reported' },
      { label: 'Changed', value: when(str(n.data.modified_at)) ?? 'Not reported' },
    ];
    return (
      <>
        {str(n.data.abstract) ? <Muted className="mb-2">{str(n.data.abstract)}</Muted> : null}
        <KeyValue items={rows} />
        <CardFooter className="flex-wrap">
          <Button size="sm" variant="primary" disabled={!uri} disabledReason="This file has no address in the brain" onClick={() => onOpenFile(uri, title)} data-testid="brain-card-open">
            Open
          </Button>
          <Button size="sm" variant="outline" onClick={() => onAsk(`What does ${title} say?`)} data-testid="brain-card-ask">
            Ask about this
          </Button>
        </CardFooter>
      </>
    );
  }
  if (item.kind === 'skill') {
    // M08's contributor (W06-16): the description, group, version and the agents that use it.
    const ids = new Set([...payload.edges.filter((e) => e.kind === 'uses_skill' && e.target === n.id).map((e) => e.source), ...(Array.isArray(n.data.used_by) ? n.data.used_by.filter((x): x is string => typeof x === 'string') : [])]);
    const owners = [...ids].map((id) => payload.nodes.find((x) => x.id === id)?.label).filter((x): x is string => !!x);
    const slug = skillSlug(n);
    const version = str(n.data.version);
    return (
      <>
        {str(n.data.description) ? <Muted className="mb-2">{str(n.data.description)}</Muted> : null}
        <KeyValue
          items={[
            { label: 'Department', value: item.department ?? 'None' },
            ...(str(n.data.group) ? [{ label: 'Group', value: str(n.data.group) }] : []),
            ...(version ? [{ label: 'Version', value: version.slice(0, 12) }] : []),
            { label: 'State', value: n.data.draft === true || n.status === 'draft' ? 'Draft' : (STATUS[n.status] ?? n.status) },
          ]}
        />
        <Muted className="mt-3">Used by</Muted>
        {owners.length ? (
          <ItemGroup>
            {owners.map((o) => (
              <Item key={o} size="sm">
                <ItemContent>
                  <ItemTitle>{o}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Muted>No agent here uses it yet.</Muted>
        )}
        {slug ? (
          <CardFooter>
            <Button size="sm" variant="outline" render={<Link to="/skills/$slug" params={{ slug }} />}>
              Open the skill
            </Button>
          </CardFooter>
        ) : null}
      </>
    );
  }
  const skills = payload.edges.filter((e) => e.kind === 'uses_skill' && e.source === n.id).map((e) => payload.nodes.find((x) => x.id === e.target)?.label).filter((x): x is string => !!x);
  const agentId = str(n.data.agent_id) || n.id.replace(/^agent:/, '');
  return (
    <>
      <KeyValue
        items={[
          { label: 'Department', value: item.department ?? (item.kind === 'support' ? 'Works across departments' : 'None') },
          { label: 'Role', value: str(n.data.role) || 'Not set' },
          { label: 'Model', value: str(n.data.model) || 'Not set' },
          { label: 'State', value: STATUS[n.status] ?? n.status },
        ]}
      />
      <Muted className="mt-3">Skills</Muted>
      {skills.length ? (
        <ItemGroup>
          {skills.map((s) => (
            <Item key={s} size="sm">
              <ItemContent>
                <ItemTitle>{s}</ItemTitle>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>No skills yet.</Muted>
      )}
      <CardFooter>
        <Button size="sm" variant="outline" render={<Link to="/agents" search={{ agent: agentId }} />}>
          Open in Agents
        </Button>
      </CardFooter>
    </>
  );
}

const KIND_LABEL = { agent: 'Agent', skill: 'Skill', file: 'File', support: 'Support agent' } as const;

/**
 * The detail card (W06-29): docked at the stage's right edge, 360 px wide and
 * inset 16, the only panel that ever covers the stage. Below 1,000 px of
 * stage width it is a bottom sheet instead.
 */
export function DetailCard({
  item,
  payload,
  sheet,
  onClose,
  onOpenFile,
  onAsk,
}: {
  item: CardNode;
  payload: Pick<GraphPayload, 'nodes' | 'edges'>;
  sheet: boolean;
  onClose: () => void;
  onOpenFile: (uri: string, title: string) => void;
  onAsk: (q: string) => void;
}) {
  const title = item.kind === 'file' ? str(item.node.data.title) || item.node.label : item.node.label;
  if (sheet) {
    return (
      <Sheet open onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="bottom" data-testid="brain-card" data-kind={item.kind}>
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            <Badge variant="outline">{KIND_LABEL[item.kind]}</Badge>
          </SheetHeader>
          <SheetBody>
            <Body item={item} payload={payload} onOpenFile={onOpenFile} onAsk={onAsk} />
          </SheetBody>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Card as="section" padding="none" className="brain-card flex flex-col" data-kg-part="card" data-testid="brain-card" data-kind={item.kind} aria-label={`${KIND_LABEL[item.kind]}: ${title}`}>
      <CardHeader className="p-5 pb-3">
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          <Badge variant="outline">{KIND_LABEL[item.kind]}</Badge>
        </CardDescription>
        <CardAction>
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={onClose} data-testid="brain-card-close">
            <X />
          </Button>
        </CardAction>
      </CardHeader>
      <ScrollArea className="min-h-0 flex-1">
        <CardContent className="px-5 pb-5">
          <Body item={item} payload={payload} onOpenFile={onOpenFile} onAsk={onAsk} />
        </CardContent>
      </ScrollArea>
    </Card>
  );
}
