import { useQuery } from '@tanstack/react-query';
import { Box, Cloud, Laptop, Monitor, RotateCw, SquareTerminal, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useWorkspaceId } from '@/api/workspace';
import { useUi, type CanvasEngine, type OpenSpec } from '@/canvas';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { useLocalOperator } from '@/lib/launch';
import { useModuleStates } from '@/lib/modules';
import { atLeast, useRole } from '@/modules/agents/role';
import { useRowDrag } from '@/modules/apps/drag';
import { computersQuery } from '@/modules/compute/api';
import { KIND_LABEL } from '@/modules/compute/format';
import { SetupLink } from '@/modules/connections/setup-link';
import { isSessionCreator, useLocalSessions } from '@/modules/terminals/window/session-access';
import { goSessionsQuery } from '@/modules/terminals/api';
import { STATUS_LABEL, termBridge, type TermStatus } from '@/modules/terminals/bridge';
import { useOnline } from '@/pwa/runtime';
import { TITLE_LOCAL } from '@/modules/terminals/window/terminal-window';

type Entry = { spec: OpenSpec & { ref: NonNullable<OpenSpec['ref']>; props: Record<string, unknown> }; name: string; detail: string; icon: LucideIcon };

function ResourceRow({ engine, entry, onError }: { engine: CanvasEngine; entry: Entry; onError: (message: string) => void }) {
  const { spec, name, detail, icon: Icon } = entry;
  const { consumeDrag, ...drag } = useRowDrag(spec);
  const focused = useUi(engine, (u) => u.focusedId);
  const selected = focused && engine.getWindow(focused);
  return (
    <Item
      as="button"
      size="sm"
      className="touch-pan-y select-none px-2"
      selected={!!selected && selected.kind === spec.kind && selected.ref?.id === spec.ref?.id}
      title={`${name} · ${detail}`}
      {...drag}
      onClick={() => {
        if (consumeDrag()) return;
        onError('');
        void engine.openWindow(spec).catch((e) => onError(e instanceof Error ? e.message : 'Could not open the window.'));
      }}
    >
      <ItemMedia>
        <Icon aria-hidden />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

/** The bridge lists every shell on this Mac. Only the workspace API can grant a row here. */
export function SessionPane({ engine, workspaceId }: { engine: CanvasEngine; workspaceId: string }) {
  const [error, setError] = useState('');
  const modules = useModuleStates();
  const current = useWorkspaceId() === workspaceId && modules.isSuccess;
  const online = useOnline();
  const compute = online && current && modules.data?.compute !== false;
  const terminals = current && modules.data?.terminals !== false;
  const { role, userId } = useRole();
  const { operator } = useLocalOperator();
  const term = terminals && userId && engine.operator && operator ? termBridge() : null;
  const canCloud = !!userId && compute && terminals && atLeast(role, 'manager');
  const machines = useQuery({ ...computersQuery(), enabled: compute });
  const sessions = useQuery({ ...goSessionsQuery, enabled: !!term || canCloud });
  const local = useLocalSessions(term, workspaceId);
  const refreshLocal = local.refetch;
  const active = new Map(local.data?.map((s) => [s.id, s.status]));
  const shells: Entry[] = [];
  for (const s of sessions.isSuccess ? sessions.data.rows : []) {
    if (!isSessionCreator(s, userId) || s.ended_at || s.status === 'exited' || (s.transport !== 'local' && s.transport !== 'cloud')) continue;
    const cloud = s.transport === 'cloud';
    const id = cloud ? s.id : s.daemon_session_id;
    if (!id || (cloud ? !canCloud || !s.computer_id : !term || !local.isSuccess || !active.has(id))) continue;
    const status = cloud ? s.status : active.get(id)!;
    const name = s.title || 'Terminal';
    shells.push({
      name,
      icon: cloud ? Cloud : SquareTerminal,
      detail: `${cloud ? 'Cloud' : 'This Mac'} · ${STATUS_LABEL[status as TermStatus] ?? status}`,
      spec: {
        kind: cloud ? 'terminal_cloud' : 'terminal_local',
        ref: { type: cloud ? 'exec_session' : 'pty_session', id },
        props: { session_ids: [id] },
        title: cloud ? 'Cloud terminal' : TITLE_LOCAL,
      },
    });
  }
  const devices: Entry[] =
    compute && machines.isSuccess
      ? machines.data.items
          .filter((c) => c.status !== 'gone' && !c.deleted_at && !c.superseded_by)
          .map((c) => ({
            name: c.name,
            icon: c.kind === 'miosa_sandbox' ? Box : c.kind === 'own_machine' ? Laptop : Monitor,
            detail: `${KIND_LABEL[c.kind]} · ${c.status_text}`,
            spec: { kind: 'computer', ref: { type: 'miosa_computer', id: c.id }, props: {}, title: c.name },
          }))
      : [];
  const source = machines.data?.source;
  const renderRow = (entry: Entry) => <ResourceRow key={`${entry.spec.kind}:${entry.spec.ref.id}`} engine={engine} entry={entry} onError={setError} />;
  return (
    <Card
      as="section"
      id="work-sessions"
      aria-label="Sessions and computers"
      padding="none"
      className="ms-2 me-3 flex w-[clamp(12rem,23vw,17rem)] shrink-0 flex-col overflow-hidden @max-3xl:absolute @max-3xl:inset-y-0 @max-3xl:start-0 @max-3xl:z-30 @max-3xl:bg-[var(--gl-layer)]"
    >
      <div className="flex items-center justify-between px-4 pt-3">
        <h2 className="text-body font-medium">Sessions</h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Refresh sessions and computers"
          onClick={() => {
            if (term) void refreshLocal();
            if (online && (term || canCloud)) void sessions.refetch();
            if (compute) void machines.refetch();
            if (modules.isError) void modules.refetch();
          }}
        >
          <RotateCw aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto px-2 pb-3">
        {!online ? (
          <p role="status" className="px-2 py-3 text-cap text-g-muted">
            Offline. Reconnect to see cloud sessions and computers.
          </p>
        ) : null}
        {modules.isError ? <ErrorLine>Could not check workspace settings.</ErrorLine> : null}
        {!online && !term ? null : modules.isPending || sessions.isLoading || local.isLoading ? (
          <Skeleton lines={2} className="p-2" />
        ) : sessions.isError || sessions.data?.available === false || local.isError ? (
          <ErrorLine>Some sessions could not load.</ErrorLine>
        ) : !shells.length ? (
          <p className="px-2 py-3 text-cap text-g-muted">No active sessions</p>
        ) : null}
        <ItemGroup>{shells.map(renderRow)}</ItemGroup>
        {compute ? (
          <>
            <h2 className="mt-3 border-t border-g-line px-2 pt-4 pb-2 text-body font-medium">Computers</h2>
            {machines.isLoading ? (
              <Skeleton lines={2} className="p-2" />
            ) : machines.isError || source?.state === 'error' || source?.sandbox_error ? (
              <ErrorLine>Some computers could not load.</ErrorLine>
            ) : source?.state === 'not_set_up' ? (
              <div className="flex items-center gap-2 px-2 text-cap text-g-muted">
                Not configured <SetupLink slug="miosa" returnTo="/work" />
              </div>
            ) : source?.state === 'fake' ? (
              <p className="px-2 text-cap text-g-muted">Sample computers</p>
            ) : !devices.length ? (
              <p className="px-2 py-3 text-cap text-g-muted">No computers yet</p>
            ) : null}
            <ItemGroup>{devices.map(renderRow)}</ItemGroup>
          </>
        ) : null}
      </div>
      <div className="mt-auto border-t border-g-line px-4 py-3 text-cap text-g-muted">{error ? <ErrorLine live>{error}</ErrorLine> : 'Click to open or drag onto the canvas.'}</div>
    </Card>
  );
}
