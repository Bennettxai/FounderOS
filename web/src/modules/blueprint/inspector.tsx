import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { ChevronDown, Route as RouteIcon, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Blob, type BlobState } from '@/components/ui/blob';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ErrorLine } from '@/components/ui/error-line';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle, KeyValue } from '@/components/ui/item';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Muted } from '@/components/ui/typography';
import { nodeQuery } from './api';
import { KIND_LABEL, statusLabel, statusTone } from './model';

const SOURCE_LABEL: Record<string, string> = {
  workspace: 'Workspace',
  departments: 'Departments (Settings)',
  agents: 'Agents',
  people: 'Members (Settings)',
  skills: 'Skills',
  connectors: 'Connections',
  models: 'Models (Settings)',
  computers: 'Compute',
  services: 'This install (FounderOS services)',
};

/**
 * The inspector (M09 §3.3, U03): name, kind, status and its reason, facts,
 * relations by edge kind (click-through), the source registry with a link
 * to the owning page, Trace to the top, and the problems on this item.
 * Stores and daemons show their health as the library's blob (W6).
 */
const BLOB: Record<string, BlobState> = { live: 'live', configured: 'configured', error: 'error', not_set_up: 'not_set_up', off: 'off' };
export function Inspector({ id, onFocus, onTrace, onClose }: { id: string; onFocus: (id: string) => void; onTrace: () => void; onClose: () => void }) {
  const q = useQuery(nodeQuery(id));
  const router = useRouter();
  const d = q.data;
  const kind = d?.node.kind ?? '';
  return (
    <Card data-testid="bp-inspector" data-inspecting={id} padding="sm" className="flex h-full min-h-0 w-full flex-col gap-3">
      <CardHeader>
        <CardTitle>{d ? d.node.name : <Skeleton className="h-5 w-40" />}</CardTitle>
        <CardDescription>{d ? (KIND_LABEL[kind] ?? kind) : 'Loading'}</CardDescription>
        <CardAction>
          <Button size="icon-sm" variant="ghost" aria-label="Close the inspector" data-testid="bp-inspector-close" onClick={onClose}>
            <X aria-hidden />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="min-h-0 flex-1">
        {q.isError ? (
          <ErrorLine action={<Button size="sm" variant="ghost" onClick={() => void q.refetch()}>Retry</Button>}>{q.error.message}</ErrorLine>
        ) : !d ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : (
          <ScrollArea className="h-full">
            <div className="flex flex-col gap-4 pe-2">
              {d.node.status ? (
                <div className="flex flex-col gap-1" data-testid="bp-inspector-status">
                  <div className="flex items-center gap-2">
                    {kind === 'store' || kind === 'daemon' ? (
                      <Blob state={BLOB[d.node.status] ?? 'off'} label={`${d.node.name}: ${statusLabel(kind, d.node.status)}`} size={22} data-testid="bp-health-blob" />
                    ) : null}
                    <Badge tone={statusTone(d.node.status)} dot>
                      {statusLabel(kind, d.node.status)}
                    </Badge>
                  </div>
                  {d.node.status_reason ? <Muted>{d.node.status_reason}</Muted> : null}
                </div>
              ) : (
                <Muted>{d.node.what}</Muted>
              )}
              {Object.keys(d.node.facts).length > 0 ? (
                <KeyValue items={Object.entries(d.node.facts).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ key: k, label: k, value: v }))} />
              ) : null}
              {Object.keys(d.relations).length > 0 ? (
                <div className="flex flex-col gap-1" data-testid="bp-relations">
                  {Object.entries(d.relations)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([edge, rels]) => (
                      <Collapsible key={edge} defaultOpen>
                        <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="w-full justify-between" />}>
                          <span>
                            {edge.replaceAll('_', ' ')} ({rels.length})
                          </span>
                          <ChevronDown aria-hidden />
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <ItemGroup>
                            {rels.map((r) => (
                              <Item key={`${r.dir}-${r.other_id}`} size="sm" data-relation={r.other_id} onClick={() => onFocus(r.other_id)}>
                                <ItemContent>
                                  <ItemTitle>
                                    {r.dir === 'out' ? '→ ' : '← '}
                                    {r.label}
                                  </ItemTitle>
                                  <ItemDescription>
                                    {KIND_LABEL[r.kind] ?? r.kind}, {statusLabel(r.kind, r.status)}
                                  </ItemDescription>
                                </ItemContent>
                              </Item>
                            ))}
                          </ItemGroup>
                        </CollapsibleContent>
                      </Collapsible>
                    ))}
                </div>
              ) : null}
              {d.inside.length > 0 ? <Muted>{d.inside.length} things inside.</Muted> : null}
              <div className="flex flex-col gap-2">
                {d.source ? <Muted>Source: {SOURCE_LABEL[d.source] ?? d.source}</Muted> : null}
                <div className="flex flex-wrap gap-2">
                  {d.href ? (
                    <Button
                      size="sm"
                      variant="outline"
                      data-testid="bp-owning-page"
                      render={<a href={d.href} onClick={(e) => (e.preventDefault(), router.history.push(d.href!))} />}
                    >
                      Open its page
                    </Button>
                  ) : null}
                  {d.path.length > 1 ? (
                    <Button size="sm" variant="ghost" data-testid="bp-trace-button" onClick={onTrace}>
                      <RouteIcon aria-hidden />
                      Trace to the top
                    </Button>
                  ) : null}
                </div>
              </div>
              {d.problems.length > 0 ? (
                <div className="flex flex-col" data-testid="bp-inspector-problems">
                  {d.problems.map((p, i) => (
                    <ErrorLine key={i}>{p.message}</ErrorLine>
                  ))}
                </div>
              ) : null}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}
