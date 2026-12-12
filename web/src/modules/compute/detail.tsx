import { useRef, useState } from 'react';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, Maximize, RotateCw } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { CodeBlock } from '@/components/ui/code-block';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Glow } from '@/components/ui/glow';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle, KeyValue } from '@/components/ui/item';
import { NumberField } from '@/components/ui/number-field';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TickStrip } from '@/components/ui/tick-strip';
import { Muted, Small } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import { computeKeys, patchComputer, revokeToken, rotateToken, type ComputeSize, type ComputerDetail, type LifecycleAction } from './api';
import { ConfirmActionDialog } from './confirm';
import { KIND_LABEL, ago, statusTone, ttlLeft } from './format';
import { atLeast, useComputeAction, useComputer, useMyRole, useNow, useViewer } from './hooks';
import { AssignDialog, ResizeDialog } from './manage';
import { ComputerEditor, ComputerTerminal } from './ide';
import { ActivityTab, FilesTab } from './tabs';

const ACTION_LABEL: Record<LifecycleAction, string> = { start: 'Start', stop: 'Stop', restart: 'Restart', pause: 'Pause', resume: 'Resume', extend: 'Extend', resize: 'Resize' };
const TAG = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Tags (§3.2, P6): add or remove, manager and up. */
function Tags({ c, canEdit }: { c: ComputerDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const save = async (tags: string[]) => {
    setErr(null);
    try {
      await patchComputer(c.id, { tags });
      await qc.invalidateQueries({ queryKey: computeKeys.all });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Saving failed.');
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="compute-tags">
      <Muted>Tags</Muted>
      <div className="flex flex-wrap items-center gap-2">
        {c.tags.length === 0 && !canEdit ? <Muted>No tags</Muted> : null}
        {c.tags.map((t) => (
          <Chip key={t} size="compact" onRemove={canEdit ? () => void save(c.tags.filter((x) => x !== t)) : undefined} removeLabel={`Remove ${t}`}>
            {t}
          </Chip>
        ))}
        {canEdit && c.tags.length < 20 ? (
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value.toLowerCase())}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && TAG.test(draft) && !c.tags.includes(draft)) {
                e.preventDefault();
                void save([...c.tags, draft]);
                setDraft('');
              }
            }}
            placeholder="Add a tag"
            aria-label="Add a tag"
            aria-invalid={(draft !== '' && !TAG.test(draft)) || undefined}
            className="w-40"
          />
        ) : null}
      </div>
      {err ? <ErrorLine live>{err}</ErrorLine> : null}
    </div>
  );
}

/** The live desktop (§6.3): framed, renewed silently before expiry. */
function Desktop({ c }: { c: ComputerDetail }) {
  const running = c.status === 'running';
  const v = useViewer(c.id, running);
  const frame = useRef<HTMLIFrameElement>(null);
  const actions = useComputeAction();
  if (!running) {
    const start = c.actions_allowed.find((a) => a.action === 'start');
    return (
      <Empty data-testid="viewer-not-live">
        <EmptyHeader>
          <EmptyTitle>The desktop isn't live</EmptyTitle>
          <EmptyDescription>
            This computer is {c.status_text.toLowerCase()}. Start it to see its desktop here.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button disabled={!start?.allowed} title={start?.reason ?? undefined} onClick={() => void actions.ask(c.id, 'start')}>
            Start
          </Button>
        </EmptyContent>
        <ConfirmActionDialog pending={actions.pending} onConfirm={actions.confirm} onDismiss={actions.dismiss} />
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="viewer">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={v.reconnect}>
          <RotateCw /> Reconnect
        </Button>
        <Button size="sm" variant="outline" disabled={v.state !== 'ready'} onClick={() => void frame.current?.requestFullscreen?.()}>
          <Maximize /> Full screen
        </Button>
        <Button size="sm" variant="outline" disabled={v.state !== 'ready'} onClick={() => v.state === 'ready' && window.open(v.viewer.url, 'fos-desktop', 'noopener,noreferrer')}>
          <ExternalLink /> Open in a window
        </Button>
      </div>
      {v.state === 'loading' || v.state === 'idle' ? (
        <div className="flex items-center gap-2" data-testid="viewer-loading">
          <Spinner />
          <Muted>Opening the desktop...</Muted>
        </div>
      ) : v.state === 'error' ? (
        <ErrorLine
          align="start"
          data-testid="viewer-error"
          action={
            <Button size="sm" variant="ghost" onClick={v.reconnect}>
              Reconnect
            </Button>
          }
        >
          {v.message}
        </ErrorLine>
      ) : (
        <Card className="overflow-hidden p-0">
          <iframe
            ref={frame}
            key={v.viewer.url}
            data-testid="viewer-frame"
            title={`${c.name} desktop`}
            src={v.viewer.url}
            className="aspect-video w-full border-0"
            sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups"
            allow="clipboard-read; clipboard-write; fullscreen"
            referrerPolicy="no-referrer"
          />
        </Card>
      )}
    </div>
  );
}

function Details({ c, onExtend, onAssign, canAssign }: { c: ComputerDetail; onExtend: () => void; onAssign: () => void; canAssign: boolean }) {
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const save = async (body: { idle_stop_min?: number; always_on?: boolean }) => {
    setErr(null);
    try {
      await patchComputer(c.id, body);
      await qc.invalidateQueries({ queryKey: computeKeys.all });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Saving failed.');
    }
  };
  const now = useNow();
  const res = c.resources;
  const ttl = c.ttl_expires_at;
  const ttlTotal = 86400;
  const ttlPct = ttl ? Math.max(0, Math.min(100, ((Date.parse(ttl) - now) / 1000 / ttlTotal) * 100)) : null;
  const cloud = c.kind !== 'own_machine';
  const extend = c.actions_allowed.find((a) => a.action === 'extend');
  return (
    <div className="flex flex-col gap-4" data-testid="compute-details">
      <KeyValue
        items={[
          { label: 'Kind', value: KIND_LABEL[c.kind] },
          { label: 'Size', value: c.size ?? 'Not reported' },
          { label: 'Resources', value: res ? `${res.cpu_count} vCPU, ${Math.round(res.memory_mb / 1024)} GB memory${res.disk_gb ? `, ${res.disk_gb} GB disk` : ''}` : 'Not reported' },
          ...(cloud ? [{ label: 'Template', value: c.template ?? 'Not reported' }, { label: 'Region', value: c.region ?? 'Not reported' }] : []),
          { label: 'Made', value: `${new Date(c.created_at).toLocaleDateString()} by ${c.created_by.kind}` },
          ...(c.provider_id ? [{ label: 'Provider id', value: <code>{c.provider_id}</code> }] : []),
          {
            label: 'Rate',
            value: (
              <HoverCard>
                <HoverCardTrigger render={<span />}>{c.rate.text}</HoverCardTrigger>
                <HoverCardContent className="max-w-xs">
                  <Muted>{c.rate.source ? `From ${c.rate.source.replace('_', ' ')}, read ${ago(c.rate.at) ?? 'once'} ago.` : c.kind === 'own_machine' ? 'Macs never bill FounderOS Compute.' : "FounderOS Compute hasn't reported this machine's rate."}</Muted>
                </HoverCardContent>
              </HoverCard>
            ),
          },
        ]}
      />
      {c.kind === 'miosa_sandbox' ? (
        <div className="flex flex-col gap-2">
          <Progress value={ttlPct} label={ttlLeft(ttl, now) ?? 'No time to live'} />
          <div>
            <Button size="sm" variant="outline" disabled={!extend?.allowed} title={extend?.reason ?? undefined} onClick={onExtend}>
              Extend
            </Button>
          </div>
        </div>
      ) : null}
      <ItemGroup>
        <Item>
          <ItemContent>
            <ItemTitle>Assigned to</ItemTitle>
            <ItemDescription data-testid="compute-assigned">{c.assigned ? c.assigned.label : 'No one'}</ItemDescription>
          </ItemContent>
          {canAssign && c.status !== 'gone' ? (
            <Button size="sm" variant="outline" onClick={onAssign} data-testid="compute-change-assignment">
              Change
            </Button>
          ) : null}
        </Item>
      </ItemGroup>
      <Tags c={c} canEdit={canAssign && c.status !== 'gone'} />
      {cloud ? (
        <div className="flex flex-col gap-3" data-testid="compute-autostop">
          <Muted>Auto-stop</Muted>
          <div className="flex flex-wrap items-center gap-4">
            <NumberField aria-label="Idle minutes before it sleeps" min={5} max={1440} value={c.idle_stop_min} onValueChange={(v) => v !== null && void save({ idle_stop_min: v })} disabled={c.always_on} />
            <Switch checked={c.always_on} onCheckedChange={(v) => void save({ always_on: v })}>
              Always on
            </Switch>
          </div>
        </div>
      ) : null}
      {err ? <ErrorLine live>{err}</ErrorLine> : null}
    </div>
  );
}

function Worker({ c }: { c: ComputerDetail }) {
  const qc = useQueryClient();
  const w = c.worker;
  const [token, setToken] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  if (!w) return null;
  const beats = w.beats;
  return (
    <div className="flex flex-col gap-4" data-testid="compute-worker">
      <ItemGroup divided>
        <Item>
          <ItemContent>
            <ItemTitle>Machine token</ItemTitle>
            <ItemDescription>{w.token ? `ending ${w.token.hint}, made ${w.token.created_at.slice(0, 10)}` : 'No live token'}</ItemDescription>
          </ItemContent>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                setErr(null);
                try {
                  const r = await rotateToken(c.id);
                  setToken(r.token);
                  await qc.invalidateQueries({ queryKey: computeKeys.all });
                } catch (e) {
                  setErr(e instanceof Error ? e.message : 'Rotating failed.');
                }
              }}
            >
              Rotate
            </Button>
            <Button size="sm" variant="outline" disabled={!w.token} onClick={() => setRevoking(true)}>
              Revoke
            </Button>
          </div>
        </Item>
        <Item>
          <ItemContent>
            <ItemTitle>Heartbeats</ItemTitle>
            <ItemDescription>{w.online ? 'Online' : c.last_seen_at ? `Offline, last seen ${ago(c.last_seen_at)} ago` : 'Waiting for its first heartbeat'}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
      {token ? (
        <div className="flex flex-col gap-2">
          <Muted>The new token. You won't see this again; the old one stopped working.</Muted>
          <CodeBlock code={token} language="text" filename="Machine token" wrap />
        </div>
      ) : null}
      {beats.length ? <TickStrip label="Last 40 heartbeats" runs={beats.map((b) => (b.ok ? 'ok' : 'failed'))} titles={beats.map((b) => b.at)} /> : null}
      <div className="flex flex-wrap gap-2">
        {w.caps.length ? (
          w.caps.map((cap) => (
            <Chip key={cap} size="compact">
              {cap}
            </Chip>
          ))
        ) : (
          <Muted>No capabilities reported yet</Muted>
        )}
      </div>
      {w.failing.length ? <ErrorLine align="start">Failing self-checks: {w.failing.join(', ')}</ErrorLine> : null}
      <Muted>Bundle {w.bundle_version ?? 'not reported'}</Muted>
      {err ? <ErrorLine live>{err}</ErrorLine> : null}
      <AlertDialog open={revoking} onOpenChange={setRevoking} tone="danger">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {c.name}'s token?</AlertDialogTitle>
            <AlertDialogDescription>{c.kind === 'own_machine' ? 'This Mac goes offline on its next heartbeat and leaves the registry. Its history stays.' : 'The worker stops answering until it gets a new token.'}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel />
            <AlertDialogAction
              onAction={async () => {
                await revokeToken(c.id);
                await qc.invalidateQueries({ queryKey: computeKeys.all });
              }}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** /compute/$computerId (M06 §3.2, thin): header and actions, Desktop, Details, the Worker panel. */
export function ComputerScreen({ id }: { id: string }) {
  const q = useComputer(id);
  const actions = useComputeAction();
  const role = useMyRole();
  const [resizing, setResizing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const c = q.data;
  if (q.isLoading) {
    return (
      <Page data-module="compute">
        <PageHeader title="Computer" />
        <PageBody>
          <Skeleton shape="input" />
        </PageBody>
      </Page>
    );
  }
  if (q.isError || !c) {
    const notFound = q.error && 'status' in q.error && (q.error as { status: number }).status === 404;
    return (
      <Page data-module="compute">
        <PageHeader title="Computer" />
        <PageBody>
          <Card>
            {notFound ? (
              <Empty data-testid="computer-not-found">
                <EmptyHeader>
                  <EmptyTitle>No computer here</EmptyTitle>
                  <EmptyDescription>It may be in another workspace.</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button variant="outline" render={<Link to="/compute" />}>
                    Back to Compute
                  </Button>
                </EmptyContent>
              </Empty>
            ) : (
              <ErrorLine align="start">{q.error?.message ?? 'Loading failed.'}</ErrorLine>
            )}
          </Card>
        </PageBody>
      </Page>
    );
  }
  const tone = statusTone(c.status);
  const notSetUp = c.kind !== 'own_machine' && c.actions_allowed.every((a) => a.reason === "FounderOS Compute isn't set up." || a.action === 'open');
  const allowed = (a: string) => c.actions_allowed.find((x) => x.action === a);
  const headerActions = (['start', 'stop', 'restart', 'pause', 'resume'] as const).filter((a) => allowed(a)?.allowed);
  const isAdmin = atLeast(role, 'admin');
  // While the role loads the tabs show (the server refuses a member anyway),
  // so a ?tab=terminal link opens on its tab.
  const isManager = role === null || atLeast(role, 'manager');
  const cloud = c.kind !== 'own_machine';
  const gone = c.status === 'gone';
  const badge = (
    <Badge tone={tone} variant={tone === 'neutral' ? 'outline' : 'default'} live={c.status === 'running'} dot={c.status !== 'running' && tone !== 'neutral'} data-testid="computer-status">
      {c.status_text}
    </Badge>
  );
  return (
    <Page data-module="compute">
      <PageHeader
        title={c.name}
        eyebrow={KIND_LABEL[c.kind]}
        actions={
          gone ? null : (
            <ButtonGroup>
              {headerActions.map((a) => (
                <Button key={a} variant="outline" onClick={() => void actions.ask(c.id, a)} data-testid={`computer-action-${a}`}>
                  {ACTION_LABEL[a]}
                </Button>
              ))}
              {cloud && isAdmin && allowed('resize')?.allowed ? (
                <Button variant="outline" onClick={() => setResizing(true)} data-testid="computer-action-resize">
                  Resize
                </Button>
              ) : null}
              {isAdmin && allowed('delete')?.allowed ? (
                <Button variant="outline" onClick={() => void actions.ask(c.id, 'delete')} data-testid="computer-action-delete">
                  Delete
                </Button>
              ) : null}
            </ButtonGroup>
          )
        }
      />
      <PageBody>
        <div className="flex flex-wrap items-center gap-2" data-testid="computer-header-line" data-region="compute.detail.header">
          {c.status === 'running' ? <Glow tone="ok">{badge}</Glow> : badge}
          <Small data-depends={c.kind === 'own_machine' ? undefined : 'miosa'}>{notSetUp ? 'Rate not given' : c.rate.text}</Small>
          {c.assigned ? <Small>Assigned to {c.assigned.label}</Small> : null}
        </div>
        {/* display: contents keeps the grid as it was; a later mount inside it doesn't replay PageBody's arrival (W03-05). */}
        <div className="contents">
          {c.deleted_at ? (
            <ErrorLine align="start" data-testid="computer-gone">
              Deleted on {c.deleted_at.slice(0, 10)}. It's read only.
            </ErrorLine>
          ) : c.superseded_by && gone ? (
            <ErrorLine align="start" data-testid="computer-superseded">
              Replaced by{' '}
              <Link to="/compute/$computerId" params={{ computerId: c.superseded_by }}>
                {c.superseded_by_name ?? 'its new copy'}
              </Link>{' '}
              when it was resized on {c.status_at.slice(0, 10)}.
            </ErrorLine>
          ) : c.superseded_by ? (
            <ErrorLine align="start" data-testid="computer-left-behind">
              The old copy a resize left behind when{' '}
              <Link to="/compute/$computerId" params={{ computerId: c.superseded_by }}>
                {c.superseded_by_name ?? 'its new copy'}
              </Link>{' '}
              changed size on {c.created_at.slice(0, 10)}. It bills storage until you delete it.
            </ErrorLine>
          ) : null}
        </div>
        <div className="contents">
          {notSetUp ? (
            <div className="flex flex-wrap items-center gap-2" data-depends="miosa" data-testid="computer-not-configured">
              <Badge variant="outline">Not set up</Badge>
              <Muted>FounderOS Compute isn't set up, so cloud actions are off.</Muted>
              <SetupLink slug="miosa" />
            </div>
          ) : null}
        </div>
        <div className="contents">{actions.error ? <ErrorLine live>{actions.error}</ErrorLine> : null}</div>
        <Tabs defaultValue={c.kind === 'miosa_computer' && !gone ? 'desktop' : 'details'} syncParam="tab" data-region="compute.detail.tabs">
          <TabsList>
            {c.kind === 'miosa_computer' && !gone ? <TabsTrigger value="desktop">Desktop</TabsTrigger> : null}
            <TabsTrigger value="details">Details</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            {cloud && isManager && !gone ? <TabsTrigger value="files">Files</TabsTrigger> : null}
            {cloud && isManager && !gone ? <TabsTrigger value="terminal">Terminal</TabsTrigger> : null}
            {cloud && isManager && !gone ? <TabsTrigger value="editor">Editor</TabsTrigger> : null}
            {c.worker ? <TabsTrigger value="worker">Worker</TabsTrigger> : null}
          </TabsList>
          {c.kind === 'miosa_computer' && !gone ? (
            <TabsContent value="desktop" className="mt-4">
              <Desktop c={c} />
            </TabsContent>
          ) : null}
          <TabsContent value="details" className="mt-4">
            <Card>
              <Details c={c} onExtend={() => void actions.ask(c.id, 'extend', 14400)} onAssign={() => setAssigning(true)} canAssign={isManager} />
            </Card>
          </TabsContent>
          <TabsContent value="activity" className="mt-4">
            <Card>
              <ActivityTab c={c} />
            </Card>
          </TabsContent>
          {cloud && isManager && !gone ? (
            <>
              <TabsContent value="files" className="mt-4">
                <Card>
                  <FilesTab c={c} />
                </Card>
              </TabsContent>
              {/* W13-13, W13-16: kept mounted, so a shell and an unsaved edit survive a tab switch. */}
              <TabsContent value="terminal" className="mt-4" keepMounted>
                <ComputerTerminal c={c} />
              </TabsContent>
              <TabsContent value="editor" className="mt-4" keepMounted>
                <ComputerEditor c={c} />
              </TabsContent>
            </>
          ) : null}
          {c.worker ? (
            <TabsContent value="worker" className="mt-4">
              <Card>
                <Worker c={c} />
              </Card>
            </TabsContent>
          ) : null}
        </Tabs>
      </PageBody>
      <ConfirmActionDialog pending={actions.pending} onConfirm={actions.confirm} onDismiss={actions.dismiss} />
      <ResizeDialog c={resizing ? c : null} onOpenChange={(o) => !o && setResizing(false)} onAsk={(size: ComputeSize, allowRecreate) => void actions.ask(c.id, 'resize', undefined, { size, allowRecreate })} />
      <AssignDialog c={assigning ? c : null} onOpenChange={(o) => !o && setAssigning(false)} />
    </Page>
  );
}
